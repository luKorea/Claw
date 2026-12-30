use serde_json::{json, Map, Value};
use uuid::Uuid;

use crate::db;
use crate::error::{AppError, AppResult};

use super::storage::{decode_data_url, extension_for_mime, insert_media_generation};
use super::types::{
    build_http_client, extract_remote_error_message, now_ms, resolve_media_provider,
    sanitize_error, GenerateImageInput, MediaGeneration, ResolvedMediaProvider,
};

pub fn is_minimax_image_target(provider: &str, model: &str) -> bool {
    let trimmed = provider.trim();
    if trimmed.starts_with("custom:") {
        return false;
    }
    trimmed == "minimaxi" || model.trim().to_ascii_lowercase().starts_with("image-01")
}

/// 将画面比例与清晰度映射为 OpenAI / 兼容接口标准 `size` 字符串。
///
/// - `gpt-image-*` 家族仅支持 `1024x1024` / `1536x1024` / `1024x1536`（绝不可传 `1792x1024`，官方必 400）；
/// - `dall-e-3` 保留 `1792x1024` / `1024x1792`。
pub fn map_openai_image_size(aspect_ratio: &str, resolution: &str, model: &str) -> &'static str {
    let model_lower = model.trim().to_ascii_lowercase();
    let is_gpt_image = model_lower.starts_with("gpt-image") || model_lower.contains("/gpt-image");
    if is_gpt_image {
        return match aspect_ratio.trim() {
            "1:1" => "1024x1024",
            "16:9" | "21:9" | "4:3" => "1536x1024",
            "9:16" | "3:4" => "1024x1536",
            _ => "1024x1024",
        };
    }

    let res_upper = resolution.trim().to_ascii_uppercase();
    let high_res = res_upper.contains("2K") || res_upper.contains("HD");
    let is_dalle3 = model_lower.contains("dall-e-3");

    match aspect_ratio.trim() {
        "1:1" => "1024x1024",
        "16:9" => {
            if is_dalle3 || high_res {
                "1792x1024"
            } else {
                "1536x1024"
            }
        }
        "21:9" => "1792x1024",
        "4:3" => {
            if is_dalle3 {
                "1792x1024"
            } else {
                "1536x1024"
            }
        }
        "9:16" => {
            if is_dalle3 || high_res {
                "1024x1792"
            } else {
                "1024x1536"
            }
        }
        "3:4" => {
            if is_dalle3 {
                "1024x1792"
            } else {
                "1024x1536"
            }
        }
        _ => "1024x1024",
    }
}

pub fn normalize_minimax_aspect_ratio(aspect_ratio: &str) -> &'static str {
    match aspect_ratio.trim() {
        "1:1" => "1:1",
        "16:9" => "16:9",
        "4:3" => "4:3",
        "3:2" => "3:2",
        "2:3" => "2:3",
        "3:4" => "3:4",
        "9:16" => "9:16",
        "21:9" => "21:9",
        _ => "1:1",
    }
}

fn format_b64_as_data_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with("data:") {
        trimmed.to_string()
    } else {
        format!("data:image/png;base64,{trimmed}")
    }
}

pub fn parse_minimax_image_outputs(body: &Value) -> AppResult<Vec<String>> {
    if let Some(code) = body.pointer("/base_resp/status_code").and_then(Value::as_i64) {
        if code != 0 {
            let msg = body
                .pointer("/base_resp/status_msg")
                .and_then(Value::as_str)
                .unwrap_or("MiniMax 图像生成失败");
            return Err(AppError::Other(format!("MiniMax 错误 ({code}): {msg}")));
        }
    }

    let mut urls = Vec::new();
    if let Some(arr) = body.pointer("/data/image_urls").and_then(Value::as_array) {
        for item in arr {
            if let Some(u) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                urls.push(u.to_string());
            }
        }
    }
    if urls.is_empty() {
        if let Some(arr) = body.pointer("/data/image_base64").and_then(Value::as_array) {
            for item in arr {
                if let Some(b64) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    urls.push(format_b64_as_data_url(b64));
                }
            }
        }
    }

    if urls.is_empty() {
        return Err(AppError::Other(format!(
            "MiniMax 响应中未包含图片数据: {}",
            body.to_string().chars().take(240).collect::<String>()
        )));
    }
    Ok(urls)
}

pub fn parse_openai_image_outputs(body: &Value) -> AppResult<Vec<String>> {
    let mut urls = Vec::new();

    if let Some(arr) = body.get("data").and_then(Value::as_array) {
        for item in arr {
            if let Some(b64) = item
                .get("b64_json")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                urls.push(format_b64_as_data_url(b64));
            } else if let Some(u) = item
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                urls.push(u.to_string());
            }
        }
    }

    if urls.is_empty() {
        if let Some(arr) = body.get("images").and_then(Value::as_array) {
            for item in arr {
                if let Some(u) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    urls.push(u.to_string());
                } else if let Some(u) = item
                    .get("url")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    urls.push(u.to_string());
                } else if let Some(b64) = item
                    .get("b64_json")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    urls.push(format_b64_as_data_url(b64));
                }
            }
        }
    }

    if urls.is_empty() {
        return Err(AppError::Other(extract_remote_error_message(body, None)));
    }
    Ok(urls)
}

pub(crate) struct OpenAiImageEditMultipart<'a> {
    pub boundary: &'a str,
    pub model: &'a str,
    pub prompt: &'a str,
    pub count: i64,
    pub size: &'a str,
    pub image_bytes: &'a [u8],
    pub image_mime: &'a str,
    pub image_filename: &'a str,
}

pub(crate) fn build_openai_image_edits_multipart(
    part: &OpenAiImageEditMultipart<'_>,
) -> (String, Vec<u8>) {
    let boundary = part.boundary;
    let mut body = Vec::with_capacity(part.image_bytes.len() + 1024);
    let push_text = |buf: &mut Vec<u8>, name: &str, value: &str| {
        buf.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        buf.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"{name}\"\r\n\r\n").as_bytes(),
        );
        buf.extend_from_slice(value.as_bytes());
        buf.extend_from_slice(b"\r\n");
    };

    push_text(&mut body, "model", part.model);
    push_text(&mut body, "prompt", part.prompt);
    push_text(&mut body, "n", &part.count.to_string());
    push_text(&mut body, "size", part.size);

    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"image\"; filename=\"{}\"\r\n",
            part.image_filename
        )
        .as_bytes(),
    );
    body.extend_from_slice(format!("Content-Type: {}\r\n\r\n", part.image_mime).as_bytes());
    body.extend_from_slice(part.image_bytes);
    body.extend_from_slice(b"\r\n");
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());

    let content_type = format!("multipart/form-data; boundary={boundary}");
    (content_type, body)
}

async fn load_source_image_bytes(
    client: &reqwest::Client,
    source_image: &str,
) -> AppResult<(Vec<u8>, String, String)> {
    let trimmed = source_image.trim();
    if trimmed.starts_with("data:") {
        let (bytes, mime) = decode_data_url(trimmed)?;
        let ext = extension_for_mime(&mime);
        let safe_mime = if mime.starts_with("image/") {
            mime
        } else {
            "image/png".to_string()
        };
        return Ok((bytes, safe_mime, format!("source.{ext}")));
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        let resp = client
            .get(trimmed)
            .send()
            .await
            .map_err(|e| AppError::Other(format!("拉取参考图失败: {e}")))?;
        if !resp.status().is_success() {
            return Err(AppError::Other(format!(
                "拉取参考图返回 HTTP {}",
                resp.status()
            )));
        }
        let mime = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.split(';').next().unwrap_or("image/png").trim().to_string())
            .filter(|s| s.starts_with("image/"))
            .unwrap_or_else(|| "image/png".to_string());
        let ext = extension_for_mime(&mime);
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| AppError::Other(format!("读取参考图字节失败: {e}")))?
            .to_vec();
        return Ok((bytes, mime, format!("source.{ext}")));
    }
    Err(AppError::InvalidInput(
        "参考图必须是 data: URL 或 http(s):// 链接".into(),
    ))
}

async fn call_image_api(
    resolved: &ResolvedMediaProvider,
    is_minimax: bool,
    record: &MediaGeneration,
    count: i64,
    source_image: Option<&str>,
    strength: Option<f64>,
) -> AppResult<Vec<String>> {
    let client = build_http_client()?;

    if is_minimax {
        let url = format!("{}/image_generation", resolved.base_url);
        let mut effective_prompt = record.prompt.clone();
        if let Some(neg) = &record.negative_prompt {
            effective_prompt.push_str(&format!("\nAvoid: {neg}"));
        }
        let mut payload = Map::new();
        payload.insert("model".to_string(), json!(record.model));
        payload.insert("prompt".to_string(), json!(effective_prompt));
        payload.insert(
            "aspect_ratio".to_string(),
            json!(normalize_minimax_aspect_ratio(&record.aspect_ratio)),
        );
        payload.insert("n".to_string(), json!(count));
        payload.insert("response_format".to_string(), json!("url"));
        payload.insert("prompt_optimizer".to_string(), json!(true));
        if record.mode == "i2i" {
            if let Some(img) = source_image.filter(|s| !s.trim().is_empty()) {
                payload.insert(
                    "subject_reference".to_string(),
                    json!([{ "type": "character", "image_file": img }]),
                );
            }
        }

        let resp = client
            .post(&url)
            .bearer_auth(&resolved.api_key)
            .json(&Value::Object(payload))
            .send()
            .await
            .map_err(|e| AppError::Other(format!("MiniMax 生图请求失败: {e}")))?;

        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| AppError::Other(format!("读取 MiniMax 生图响应失败: {e}")))?;
        let json_body: Value = serde_json::from_str(&text)
            .unwrap_or_else(|_| json!({ "message": text.chars().take(240).collect::<String>() }));
        if !status.is_success() {
            return Err(AppError::Other(extract_remote_error_message(
                &json_body,
                Some(status.as_u16()),
            )));
        }
        return parse_minimax_image_outputs(&json_body);
    }

    // OpenAI / Custom OpenAI-compatible
    let size = map_openai_image_size(&record.aspect_ratio, &record.resolution, &record.model);
    let mut effective_prompt = record.prompt.clone();
    let is_official_openai = resolved.provider_id == "openai";
    let model_lower = record.model.trim().to_ascii_lowercase();
    let prefer_multipart_edits = is_official_openai
        || model_lower.starts_with("gpt-image")
        || model_lower.starts_with("dall-e");

    if let Some(neg) = &record.negative_prompt {
        if is_official_openai {
            effective_prompt.push_str(&format!("\nAvoid: {neg}"));
        }
    }

    // OpenAI 官方 / gpt-image / dall-e 图生图走 multipart/form-data `/images/edits`
    // （兼容中转不支持 `/images/edits` 返回 404/405 时自动回退 JSON `/images/generations`）
    if record.mode == "i2i" && prefer_multipart_edits {
        if let Some(img) = source_image.map(str::trim).filter(|s| !s.is_empty()) {
            let (image_bytes, image_mime, image_filename) =
                load_source_image_bytes(&client, img).await?;
            let boundary = format!("ClawMediaBoundary{}", Uuid::new_v4().simple());
            let (content_type, body_bytes) =
                build_openai_image_edits_multipart(&OpenAiImageEditMultipart {
                    boundary: &boundary,
                    model: &record.model,
                    prompt: &effective_prompt,
                    count,
                    size,
                    image_bytes: &image_bytes,
                    image_mime: &image_mime,
                    image_filename: &image_filename,
                });
            let edits_url = format!("{}/images/edits", resolved.base_url);
            let resp = client
                .post(&edits_url)
                .bearer_auth(&resolved.api_key)
                .header(reqwest::header::CONTENT_TYPE, content_type)
                .body(body_bytes)
                .send()
                .await
                .map_err(|e| AppError::Other(format!("图生图 /images/edits 请求失败: {e}")))?;

            let status = resp.status();
            let text = resp
                .text()
                .await
                .map_err(|e| AppError::Other(format!("读取图生图响应失败: {e}")))?;
            if status.is_success() {
                let json_body: Value = serde_json::from_str(&text).unwrap_or_else(|_| {
                    json!({ "message": text.chars().take(240).collect::<String>() })
                });
                return parse_openai_image_outputs(&json_body);
            }
            if !matches!(status.as_u16(), 404 | 405) {
                let json_body: Value = serde_json::from_str(&text).unwrap_or_else(|_| {
                    json!({ "message": text.chars().take(240).collect::<String>() })
                });
                return Err(AppError::Other(extract_remote_error_message(
                    &json_body,
                    Some(status.as_u16()),
                )));
            }
        }
    }

    let url = format!("{}/images/generations", resolved.base_url);
    let mut payload = Map::new();
    payload.insert("model".to_string(), json!(record.model));
    payload.insert("prompt".to_string(), json!(effective_prompt));
    payload.insert("n".to_string(), json!(count));
    payload.insert("size".to_string(), json!(size));

    if !is_official_openai {
        if let Some(neg) = &record.negative_prompt {
            payload.insert("negative_prompt".to_string(), json!(neg));
        }
    }

    if record.mode == "i2i" {
        if let Some(img) = source_image.filter(|s| !s.trim().is_empty()) {
            payload.insert("image".to_string(), json!(img));
            payload.insert("reference_image".to_string(), json!(img));
            if let Some(s) = strength {
                payload.insert("strength".to_string(), json!(s.clamp(0.1, 1.0)));
            }
        }
    }

    let resp = client
        .post(&url)
        .bearer_auth(&resolved.api_key)
        .json(&Value::Object(payload))
        .send()
        .await
        .map_err(|e| AppError::Other(format!("生图请求失败: {e}")))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::Other(format!("读取生图响应失败: {e}")))?;
    let json_body: Value = serde_json::from_str(&text)
        .unwrap_or_else(|_| json!({ "message": text.chars().take(240).collect::<String>() }));
    if !status.is_success() {
        return Err(AppError::Other(extract_remote_error_message(
            &json_body,
            Some(status.as_u16()),
        )));
    }
    parse_openai_image_outputs(&json_body)
}

pub(super) async fn generate_image_exec(input: GenerateImageInput) -> AppResult<MediaGeneration> {
    let prompt = input.prompt.trim().to_string();
    if prompt.is_empty() {
        return Err(AppError::InvalidInput(
            "画面描述 (Prompt) 不能为空".to_string(),
        ));
    }
    let mode = match input.mode.trim() {
        "i2i" => "i2i".to_string(),
        _ => "t2i".to_string(),
    };
    let count = input.count.clamp(1, 4);
    let negative_prompt = input
        .negative_prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let now = now_ms();
    let id = format!("media_{}", Uuid::new_v4());
    let pool = db::pool()?;

    let base_url_override = input
        .base_url_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let mut record = MediaGeneration {
        id,
        kind: "image".to_string(),
        mode: mode.clone(),
        provider: input.provider.trim().to_string(),
        model: input.model.trim().to_string(),
        prompt: prompt.clone(),
        negative_prompt: negative_prompt.clone(),
        aspect_ratio: input.aspect_ratio.trim().to_string(),
        resolution: input.resolution.trim().to_string(),
        duration_secs: None,
        status: "running".to_string(),
        progress: 10,
        remote_task_id: None,
        output_urls: Vec::new(),
        thumbnail_url: None,
        source_image_url: input.source_image_data_url.clone(),
        error_message: None,
        base_url_override: base_url_override.clone(),
        created_at: now,
        updated_at: now,
    };

    let resolved =
        match resolve_media_provider(&pool, &record.provider, base_url_override.as_deref()).await {
            Ok(r) => r,
            Err(e) => {
                record.status = "failed".to_string();
                record.progress = 0;
                record.error_message = Some(e.to_string());
                record.updated_at = now_ms();
                insert_media_generation(&pool, &record).await?;
                return Ok(record);
            }
        };

    let is_minimax = is_minimax_image_target(&resolved.provider_id, &record.model);
    let result = call_image_api(
        &resolved,
        is_minimax,
        &record,
        count,
        input.source_image_data_url.as_deref(),
        input.strength,
    )
    .await;

    match result {
        Ok(urls) => {
            record.status = "succeeded".to_string();
            record.progress = 100;
            // b64_json 返回的 data: URI 不再双份写入 thumbnail_url，减少 50% SQLite 膨胀
            record.thumbnail_url = urls.first().filter(|u| !u.starts_with("data:")).cloned();
            record.output_urls = urls;
            record.error_message = None;
            record.updated_at = now_ms();
        }
        Err(err) => {
            record.status = "failed".to_string();
            record.progress = 0;
            record.error_message = Some(sanitize_error(&err.to_string(), &resolved.api_key));
            record.updated_at = now_ms();
        }
    }

    insert_media_generation(&pool, &record).await?;
    Ok(record)
}
