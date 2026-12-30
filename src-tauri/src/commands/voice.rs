use std::time::{Duration, Instant};

use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::util::{
    apply_configured_proxy, decode_base64, encode_base64, normalize_openai_api_key,
    sanitize_secret,
};

const VOICE_REQUEST_TIMEOUT_SECS: u64 = 60;
const MAX_AUDIO_INPUT_BYTES: usize = 25 * 1024 * 1024;
const MAX_TTS_TEXT_CHARS: usize = 16_000;
const VOICE_USER_AGENT: &str = "claw-client/2.1-voice";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeAudioInput {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub audio_base64: String,
    pub mime_type: String,
    #[serde(default)]
    pub filename: Option<String>,
    #[serde(default)]
    pub language: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeAudioResult {
    pub text: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SynthesizeSpeechInput {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub text: String,
    pub voice: String,
    #[serde(default)]
    pub speed: Option<f32>,
    #[serde(default)]
    pub response_format: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SynthesizeSpeechResult {
    pub audio_data_url: String,
    pub mime_type: String,
    pub size_bytes: usize,
}

/// 智能拼接 OpenAI 兼容语音端点（`/v1/audio/transcriptions` 或 `/v1/audio/speech`），避免出现重复 `/v1/v1`。
pub(crate) fn build_audio_endpoint(base_url: &str, leaf: &str) -> AppResult<String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("语音 API Base URL 不能为空".into()));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::InvalidInput("语音 API URL 包含非法控制字符".into()));
    }

    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| AppError::InvalidInput(format!("无效的语音 API URL: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(AppError::InvalidInput(
            "语音 API URL 仅支持 http:// 或 https:// 协议".into(),
        ));
    }

    let exact_suffix = format!("/audio/{leaf}");
    if trimmed.ends_with(&exact_suffix) {
        return Ok(trimmed.to_string());
    }
    if trimmed.ends_with("/audio") {
        return Ok(format!("{trimmed}/{leaf}"));
    }

    let path_trimmed = parsed.path().trim_end_matches('/');
    let has_v1_suffix = path_trimmed == "/v1" || path_trimmed.ends_with("/v1");
    if has_v1_suffix {
        Ok(format!("{trimmed}/audio/{leaf}"))
    } else {
        Ok(format!("{trimmed}/v1/audio/{leaf}"))
    }
}

fn default_audio_filename(mime_type: &str) -> &'static str {
    let clean = mime_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match clean.as_str() {
        "audio/mpeg" | "audio/mp3" => "recording.mp3",
        "audio/wav" | "audio/x-wav" | "audio/wave" => "recording.wav",
        "audio/mp4" | "audio/m4a" | "audio/x-m4a" => "recording.m4a",
        "audio/ogg" | "audio/opus" => "recording.ogg",
        "audio/flac" => "recording.flac",
        _ => "recording.webm",
    }
}

fn mime_for_tts_format(format: &str) -> &'static str {
    match format {
        "opus" => "audio/opus",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "pcm" => "audio/pcm",
        _ => "audio/mpeg",
    }
}

fn sanitize_header_token(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|&c| !c.is_control() && c != '"' && c != '\\')
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

fn strip_data_url_prefix(raw: &str) -> &str {
    let trimmed = raw.trim();
    if trimmed.starts_with("data:") {
        if let Some((_, b64)) = trimmed.split_once(",") {
            return b64.trim();
        }
    }
    trimmed
}

/// 纯 Rust RFC 7578 `multipart/form-data` 请求体构造器（零额外 crate 依赖，离岸可用）。
pub(crate) fn build_multipart_transcription_body(
    boundary: &str,
    audio_bytes: &[u8],
    filename: &str,
    mime_type: &str,
    model: &str,
    language: Option<&str>,
) -> Vec<u8> {
    let safe_filename = sanitize_header_token(filename, "recording.webm");
    let safe_mime = sanitize_header_token(
        mime_type.split(';').next().unwrap_or("audio/webm"),
        "audio/webm",
    );

    let mut body = Vec::with_capacity(audio_bytes.len() + 512);

    // 1. file part
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"file\"; filename=\"{safe_filename}\"\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(format!("Content-Type: {safe_mime}\r\n\r\n").as_bytes());
    body.extend_from_slice(audio_bytes);
    body.extend_from_slice(b"\r\n");

    // 2. model part
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(b"Content-Disposition: form-data; name=\"model\"\r\n\r\n");
    body.extend_from_slice(model.trim().as_bytes());
    body.extend_from_slice(b"\r\n");

    // 3. optional language part
    if let Some(lang) = language.map(str::trim).filter(|s| !s.is_empty()) {
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        body.extend_from_slice(b"Content-Disposition: form-data; name=\"language\"\r\n\r\n");
        body.extend_from_slice(lang.as_bytes());
        body.extend_from_slice(b"\r\n");
    }

    // closing boundary
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    body
}

fn build_voice_client() -> AppResult<Client> {
    apply_configured_proxy(Client::builder())
        .timeout(Duration::from_secs(VOICE_REQUEST_TIMEOUT_SECS))
        .user_agent(VOICE_USER_AGENT)
        .build()
        .map_err(|e| AppError::Other(format!("构建语音 HTTP 客户端失败: {e}")))
}

#[tauri::command]
pub async fn transcribe_audio(input: TranscribeAudioInput) -> AppResult<TranscribeAudioResult> {
    let started = Instant::now();
    let api_key = normalize_openai_api_key(&input.api_key);
    if api_key.is_empty() {
        return Err(AppError::InvalidInput("语音转写 API Key 不能为空".into()));
    }
    let model = input.model.trim();
    if model.is_empty() {
        return Err(AppError::InvalidInput("语音转写模型名称不能为空".into()));
    }

    let b64 = strip_data_url_prefix(&input.audio_base64);
    let audio_bytes = decode_base64(b64)?;
    if audio_bytes.is_empty() {
        return Err(AppError::InvalidInput("录音音频数据为空".into()));
    }
    if audio_bytes.len() > MAX_AUDIO_INPUT_BYTES {
        return Err(AppError::InvalidInput(format!(
            "音频超过 25MB 限制（当前 {} bytes）",
            audio_bytes.len()
        )));
    }

    let endpoint = build_audio_endpoint(&input.base_url, "transcriptions")?;
    let mime_type = if input.mime_type.trim().is_empty() {
        "audio/webm"
    } else {
        input.mime_type.trim()
    };
    let filename = input
        .filename
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default_audio_filename(mime_type));

    let boundary = format!("----ClawVoiceBoundary{}", uuid::Uuid::new_v4().simple());
    let multipart_body = build_multipart_transcription_body(
        &boundary,
        &audio_bytes,
        filename,
        mime_type,
        model,
        input.language.as_deref(),
    );

    let client = build_voice_client()?;
    let resp = client
        .post(&endpoint)
        .bearer_auth(&api_key)
        .header(
            reqwest::header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(multipart_body)
        .send()
        .await
        .map_err(|e| {
            AppError::Other(sanitize_secret(
                &format!("语音转写请求失败: {e}"),
                &input.api_key,
            ))
        })?;

    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        let snippet: String = body.chars().take(240).collect();
        return Err(AppError::Other(sanitize_secret(
            &format!("语音转写失败（HTTP {code}）: {snippet}"),
            &input.api_key,
        )));
    }

    let raw_text = resp.text().await.map_err(|e| {
        AppError::Other(sanitize_secret(
            &format!("读取语音转写响应失败: {e}"),
            &input.api_key,
        ))
    })?;

    let text = if let Ok(val) = serde_json::from_str::<Value>(&raw_text) {
        val.get("text")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .unwrap_or_else(|| raw_text.trim().to_string())
    } else {
        raw_text.trim().to_string()
    };

    Ok(TranscribeAudioResult {
        text,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

#[tauri::command]
pub async fn synthesize_speech(input: SynthesizeSpeechInput) -> AppResult<SynthesizeSpeechResult> {
    let api_key = normalize_openai_api_key(&input.api_key);
    if api_key.is_empty() {
        return Err(AppError::InvalidInput("语音合成 API Key 不能为空".into()));
    }
    let model = input.model.trim();
    if model.is_empty() {
        return Err(AppError::InvalidInput("语音合成模型名称不能为空".into()));
    }
    let text = input.text.trim();
    if text.is_empty() {
        return Err(AppError::InvalidInput("待合成文本不能为空".into()));
    }
    if text.chars().count() > MAX_TTS_TEXT_CHARS {
        return Err(AppError::InvalidInput(format!(
            "待合成文本超过 {MAX_TTS_TEXT_CHARS} 字符限制"
        )));
    }

    let voice = if input.voice.trim().is_empty() {
        "alloy"
    } else {
        input.voice.trim()
    };
    let response_format = match input
        .response_format
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("opus") => "opus",
        Some("aac") => "aac",
        Some("flac") => "flac",
        Some("wav") => "wav",
        Some("pcm") => "pcm",
        _ => "mp3",
    };

    let mut payload = json!({
        "model": model,
        "input": text,
        "voice": voice,
        "response_format": response_format,
    });
    if let Some(speed) = input.speed.filter(|s| s.is_finite()) {
        let clamped = speed.clamp(0.25, 4.0);
        payload["speed"] = json!(clamped);
    }

    let endpoint = build_audio_endpoint(&input.base_url, "speech")?;
    let client = build_voice_client()?;

    let resp = client
        .post(&endpoint)
        .bearer_auth(&api_key)
        .json(&payload)
        .send()
        .await
        .map_err(|e| {
            AppError::Other(sanitize_secret(
                &format!("语音合成请求失败: {e}"),
                &input.api_key,
            ))
        })?;

    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        let snippet: String = body.chars().take(240).collect();
        return Err(AppError::Other(sanitize_secret(
            &format!("语音合成失败（HTTP {code}）: {snippet}"),
            &input.api_key,
        )));
    }

    let header_mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').next())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|m| m.starts_with("audio/"));

    let bytes = resp.bytes().await.map_err(|e| {
        AppError::Other(sanitize_secret(
            &format!("读取语音合成音频流失败: {e}"),
            &input.api_key,
        ))
    })?;
    if bytes.is_empty() {
        return Err(AppError::Other("语音合成接口返回了空音频".into()));
    }

    let mime_type = header_mime.unwrap_or_else(|| mime_for_tts_format(response_format).to_string());
    let size_bytes = bytes.len();
    let encoded = encode_base64(&bytes);
    let audio_data_url = format!("data:{mime_type};base64,{encoded}");

    Ok(SynthesizeSpeechResult {
        audio_data_url,
        mime_type,
        size_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_audio_endpoint_avoids_double_v1_and_validates_scheme() {
        assert_eq!(
            build_audio_endpoint("https://api.openai.com", "transcriptions").unwrap(),
            "https://api.openai.com/v1/audio/transcriptions"
        );
        assert_eq!(
            build_audio_endpoint("https://api.openai.com/v1", "transcriptions").unwrap(),
            "https://api.openai.com/v1/audio/transcriptions"
        );
        assert_eq!(
            build_audio_endpoint("https://api.openai.com/v1/", "speech").unwrap(),
            "https://api.openai.com/v1/audio/speech"
        );
        assert_eq!(
            build_audio_endpoint("https://api.groq.com/openai/v1", "transcriptions").unwrap(),
            "https://api.groq.com/openai/v1/audio/transcriptions"
        );
        assert_eq!(
            build_audio_endpoint("https://proxy.example.com/v1/audio/speech", "speech").unwrap(),
            "https://proxy.example.com/v1/audio/speech"
        );
        assert!(build_audio_endpoint("", "speech").is_err());
        assert!(build_audio_endpoint("file:///etc/passwd", "speech").is_err());
    }

    #[test]
    fn build_multipart_transcription_body_formats_parts_and_sanitizes_headers() {
        let audio = b"FAKE_WEBM_BYTES";
        let bytes = build_multipart_transcription_body(
            "TESTBOUNDARY",
            audio,
            "voice\"\r\nInjected: bad.webm",
            "audio/webm; codecs=opus",
            "whisper-1",
            Some("zh"),
        );
        let text = String::from_utf8(bytes).unwrap();

        assert!(text.starts_with("--TESTBOUNDARY\r\n"));
        assert!(text.contains("name=\"file\"; filename=\"voiceInjected: bad.webm\"\r\n"));
        assert!(text.contains("Content-Type: audio/webm\r\n\r\nFAKE_WEBM_BYTES\r\n"));
        assert!(text.contains("name=\"model\"\r\n\r\nwhisper-1\r\n"));
        assert!(text.contains("name=\"language\"\r\n\r\nzh\r\n"));
        assert!(text.ends_with("--TESTBOUNDARY--\r\n"));
    }

    #[test]
    fn build_multipart_transcription_body_omits_blank_language() {
        let bytes = build_multipart_transcription_body(
            "B123",
            b"WAV",
            "clip.wav",
            "audio/wav",
            "gpt-4o-mini-transcribe",
            Some("   "),
        );
        let text = String::from_utf8(bytes).unwrap();
        assert!(!text.contains("name=\"language\""));
        assert!(text.contains("gpt-4o-mini-transcribe"));
    }
}
