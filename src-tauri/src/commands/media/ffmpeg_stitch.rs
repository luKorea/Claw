use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::process::Command;
use uuid::Uuid;

use crate::commands::web::{is_blocked_ssrf_ip, validate_public_fetch_url_lexical};
use crate::error::{AppError, AppResult};
use crate::util::{
    apply_configured_proxy, configure_no_window_tokio, encode_base64, enriched_path,
    is_sensitive_system_path,
};

use super::storage::{decode_data_url, extension_for_mime, sanitize_download_filename};
use super::types::now_ms;

pub const XFADE_DURATION_SECS: f64 = 0.35;
const MAX_STITCH_SHOTS: usize = 50;
const MAX_REMOTE_VIDEO_BYTES: usize = 300 * 1024 * 1024;
const MAX_REMOTE_AUDIO_BYTES: usize = 50 * 1024 * 1024;
const FFMPEG_PROBE_TIMEOUT_SECS: u64 = 10;
const FFMPEG_EXTRACT_TIMEOUT_SECS: u64 = 60;
const FFMPEG_ENCODE_TIMEOUT_SECS: u64 = 300;
const MEDIA_FETCH_UA: &str = "claw-client/3.0-ffmpeg";

fn default_shot_duration() -> f64 {
    5.0
}

fn default_aspect_ratio() -> String {
    "16:9".to_string()
}

fn default_resolution() -> String {
    "1080p".to_string()
}

fn default_transition() -> String {
    "cut".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegStatus {
    pub available: bool,
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
    pub version: Option<String>,
    pub install_hint: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StitchShotInput {
    pub video_source: String,
    #[serde(default = "default_shot_duration")]
    pub duration_secs: f64,
    #[serde(default)]
    pub narration_text: Option<String>,
    #[serde(default)]
    pub audio_source: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StitchStoryboardInput {
    pub title: String,
    pub shots: Vec<StitchShotInput>,
    #[serde(default = "default_aspect_ratio")]
    pub aspect_ratio: String,
    #[serde(default = "default_resolution")]
    pub resolution: String,
    #[serde(default = "default_transition")]
    pub transition: String,
    #[serde(default)]
    pub burn_subtitles: bool,
    #[serde(default)]
    pub output_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StitchStoryboardResult {
    pub output_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub srt_path: Option<String>,
    pub duration_secs: f64,
    pub shot_count: usize,
    pub file_size_bytes: u64,
    pub width: u32,
    pub height: u32,
    pub transition: String,
    pub has_audio: bool,
    pub has_subtitles: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StitchFilterPlan {
    pub filter_complex: String,
    pub video_map: String,
    pub audio_map: Option<String>,
    pub effective_transition: String,
    pub xfade_duration: f64,
    pub total_duration: f64,
}

struct TempWorkDir {
    path: PathBuf,
}

impl TempWorkDir {
    async fn create(prefix: &str) -> AppResult<Self> {
        let path = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
        tokio::fs::create_dir_all(&path).await?;
        Ok(Self { path })
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempWorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

// ── Pure Builders & Formatters (Unit-Testable Without FFmpeg Binary) ────────

pub fn platform_ffmpeg_install_hint() -> String {
    #[cfg(target_os = "macos")]
    {
        "brew install ffmpeg".to_string()
    }
    #[cfg(target_os = "windows")]
    {
        "winget install Gyan.FFmpeg".to_string()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        "sudo apt install ffmpeg".to_string()
    }
}

/// 在给定 PATH 字符串中定位可执行文件（兼容 Unix 与 Windows `.exe`）。
pub fn find_binary_in_path(bin_name: &str, path_env: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    let sep = ';';
    #[cfg(not(windows))]
    let sep = ':';

    for dir in path_env.split(sep).map(str::trim).filter(|s| !s.is_empty()) {
        let base = Path::new(dir);
        #[cfg(windows)]
        {
            let with_exe = base.join(format!("{bin_name}.exe"));
            if with_exe.is_file() {
                return Some(with_exe);
            }
        }
        let plain = base.join(bin_name);
        if plain.is_file() {
            return Some(plain);
        }
    }
    None
}

/// 将画幅比例与分辨率档位映射为偶数像素宽高（保证 `yuv420p` / `libx264` 兼容）。
pub fn resolve_target_dimensions(aspect_ratio: &str, resolution: &str) -> (u32, u32) {
    let lower_res = resolution.trim().to_ascii_lowercase();
    let tier = if lower_res.contains("1080") {
        1080u32
    } else if lower_res.contains("480") {
        480u32
    } else {
        720u32
    };

    let (w, h) = match (aspect_ratio.trim(), tier) {
        ("9:16", 1080) => (1080, 1920),
        ("1:1", 1080) => (1080, 1080),
        ("4:3", 1080) => (1440, 1080),
        ("3:4", 1080) => (1080, 1440),
        ("21:9", 1080) => (2520, 1080),
        (_, 1080) => (1920, 1080),

        ("9:16", 480) => (480, 854),
        ("1:1", 480) => (480, 480),
        ("4:3", 480) => (640, 480),
        ("3:4", 480) => (480, 640),
        ("21:9", 480) => (1120, 480),
        (_, 480) => (854, 480),

        ("9:16", _) => (720, 1280),
        ("1:1", _) => (720, 720),
        ("4:3", _) => (960, 720),
        ("3:4", _) => (720, 960),
        ("21:9", _) => (1680, 720),
        _ => (1280, 720),
    };

    (w - (w % 2), h - (h % 2))
}

/// 构建单镜统一化视频滤镜链：保持原画幅缩放 + 黑边补齐 + SAR=1 + 30fps + yuv420p。
pub fn build_normalize_video_filter(width: u32, height: u32) -> String {
    format!(
        "scale={width}:{height}:force_original_aspect_ratio=decrease,\
         pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:black,\
         setsar=1,fps=30,format=yuv420p"
    )
}

/// 转义路径以安全传入 FFmpeg `subtitles='...'` 滤镜（兼容 Windows 盘符冒号与反斜杠）。
pub fn escape_ffmpeg_subtitle_path(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    let mut out = String::with_capacity(raw.len() + 8);
    for ch in raw.chars() {
        match ch {
            ':' => out.push_str("\\:"),
            '\'' => out.push_str("\\'"),
            '[' => out.push_str("\\["),
            ']' => out.push_str("\\]"),
            ',' => out.push_str("\\,"),
            ';' => out.push_str("\\;"),
            other => out.push(other),
        }
    }
    out
}

pub fn format_srt_timestamp(secs: f64) -> String {
    let clamped = if secs.is_finite() && secs > 0.0 {
        secs
    } else {
        0.0
    };
    let total_ms = (clamped * 1000.0).round() as u64;
    let hours = total_ms / 3_600_000;
    let minutes = (total_ms % 3_600_000) / 60_000;
    let seconds = (total_ms % 60_000) / 1_000;
    let millis = total_ms % 1_000;
    format!("{hours:02}:{minutes:02}:{seconds:02},{millis:03}")
}

/// 按分镜时长与 xfade 重叠量生成标准 `.srt` 字幕文本。
pub fn build_srt_content(cues: &[(Option<&str>, f64)], xfade_secs: f64) -> String {
    let mut out = String::new();
    let mut cursor = 0.0f64;
    let mut cue_index = 1usize;
    let safe_xfade = if xfade_secs.is_finite() && xfade_secs > 0.0 {
        xfade_secs
    } else {
        0.0
    };

    for (idx, (narration_opt, raw_dur)) in cues.iter().enumerate() {
        let dur = if raw_dur.is_finite() {
            raw_dur.clamp(0.5, 120.0)
        } else {
            5.0
        };
        let start = if idx == 0 {
            0.0
        } else {
            (cursor - safe_xfade).max(0.0)
        };
        let end = start + dur;
        let display_end = if idx + 1 < cues.len() && safe_xfade > 0.0 {
            (end - safe_xfade * 0.5).max(start + 0.3)
        } else {
            end
        };
        cursor = end;

        if let Some(text) = narration_opt.map(str::trim).filter(|s| !s.is_empty()) {
            let cleaned = text.replace("\r\n", "\n").replace('\r', "\n");
            out.push_str(&format!(
                "{cue_index}\n{} --> {}\n{cleaned}\n\n",
                format_srt_timestamp(start),
                format_srt_timestamp(display_end),
            ));
            cue_index += 1;
        }
    }

    out
}

/// 构建多镜拼接的 FFmpeg `filter_complex`（支持 `cut` 硬切、`fade` 0.35s xfade/acrossfade 以及 `.srt` 烧录）。
pub fn build_stitch_filtergraph(
    durations: &[f64],
    transition: &str,
    has_audio: bool,
    subtitle_srt_path: Option<&Path>,
) -> AppResult<StitchFilterPlan> {
    if durations.is_empty() {
        return Err(AppError::InvalidInput("至少需要 1 个分镜才能合成视频".into()));
    }

    let safe_durs: Vec<f64> = durations
        .iter()
        .map(|d| if d.is_finite() { d.clamp(0.5, 120.0) } else { 5.0 })
        .collect();
    let n = safe_durs.len();
    let use_fade = n >= 2 && transition.trim().eq_ignore_ascii_case("fade");

    let subtitle_filter_suffix = subtitle_srt_path.map(|srt| {
        let escaped = escape_ffmpeg_subtitle_path(srt);
        format!(
            "subtitles='{escaped}':force_style='FontSize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,Outline=2,MarginV=28'"
        )
    });

    if n == 1 {
        let total = safe_durs[0];
        let (filter_complex, video_map) = match subtitle_filter_suffix {
            Some(sub) => (format!("[0:v]{sub}[vout]"), "[vout]".to_string()),
            None => (String::new(), "0:v:0".to_string()),
        };
        return Ok(StitchFilterPlan {
            filter_complex,
            video_map,
            audio_map: if has_audio {
                Some("0:a:0".to_string())
            } else {
                None
            },
            effective_transition: "cut".to_string(),
            xfade_duration: 0.0,
            total_duration: total,
        });
    }

    if use_fade {
        let min_dur = safe_durs
            .iter()
            .copied()
            .fold(f64::INFINITY, f64::min);
        let xfade = XFADE_DURATION_SECS.min((min_dur * 0.4).max(0.1));

        let mut parts: Vec<String> = Vec::new();
        let mut running = safe_durs[0];
        let mut prev_v = "[0:v]".to_string();

        for (idx, dur) in safe_durs.iter().enumerate().skip(1) {
            let offset = (running - xfade).max(0.0);
            let is_last = idx + 1 == n;
            let next_v = if is_last && subtitle_filter_suffix.is_none() {
                "[vout]".to_string()
            } else {
                format!("[v{idx}]")
            };
            parts.push(format!(
                "{prev_v}[{idx}:v]xfade=transition=fade:duration={xfade:.3}:offset={offset:.3}{next_v}"
            ));
            running = offset + *dur;
            prev_v = next_v;
        }

        if let Some(sub) = subtitle_filter_suffix {
            parts.push(format!("{prev_v}{sub}[vout]"));
        }

        let audio_map = if has_audio {
            let mut prev_a = "[0:a]".to_string();
            for idx in 1..n {
                let is_last = idx + 1 == n;
                let next_a = if is_last {
                    "[aout]".to_string()
                } else {
                    format!("[a{idx}]")
                };
                parts.push(format!(
                    "{prev_a}[{idx}:a]acrossfade=d={xfade:.3}:c1=tri:c2=tri{next_a}"
                ));
                prev_a = next_a;
            }
            Some("[aout]".to_string())
        } else {
            None
        };

        return Ok(StitchFilterPlan {
            filter_complex: parts.join(";"),
            video_map: "[vout]".to_string(),
            audio_map,
            effective_transition: "fade".to_string(),
            xfade_duration: xfade,
            total_duration: running,
        });
    }

    // Hard cut concat
    let mut inputs = String::new();
    for idx in 0..n {
        inputs.push_str(&format!("[{idx}:v]"));
        if has_audio {
            inputs.push_str(&format!("[{idx}:a]"));
        }
    }
    let v_stage = if subtitle_filter_suffix.is_some() {
        "[vpre]"
    } else {
        "[vout]"
    };
    let mut filter_complex = if has_audio {
        format!("{inputs}concat=n={n}:v=1:a=1{v_stage}[aout]")
    } else {
        format!("{inputs}concat=n={n}:v=1:a=0{v_stage}")
    };
    if let Some(sub) = subtitle_filter_suffix {
        filter_complex.push_str(&format!(";[vpre]{sub}[vout]"));
    }

    Ok(StitchFilterPlan {
        filter_complex,
        video_map: "[vout]".to_string(),
        audio_map: if has_audio {
            Some("[aout]".to_string())
        } else {
            None
        },
        effective_transition: "cut".to_string(),
        xfade_duration: 0.0,
        total_duration: safe_durs.iter().sum(),
    })
}

fn unique_path_in_dir(dir: &Path, filename: &str) -> PathBuf {
    let initial = dir.join(filename);
    if !initial.exists() {
        return initial;
    }
    let (stem, ext) = match filename.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), Some(e.to_string())),
        _ => (filename.to_string(), None),
    };
    for idx in 1..=999 {
        let candidate = match &ext {
            Some(e) => dir.join(format!("{stem}-{idx}.{e}")),
            None => dir.join(format!("{stem}-{idx}")),
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem}-{}.mp4", now_ms()))
}

// ── SSRF-Safe Media Source Materialization ──────────────────────────────────

async fn validate_remote_media_url(raw: &str) -> AppResult<reqwest::Url> {
    let parsed = validate_public_fetch_url_lexical(raw)?;
    let host = parsed
        .host_str()
        .unwrap_or_default()
        .trim_matches(|c| c == '[' || c == ']');
    let port = parsed.port_or_known_default().unwrap_or(80);

    if host.parse::<IpAddr>().is_err() {
        let lookup = tokio::time::timeout(
            Duration::from_secs(5),
            tokio::net::lookup_host((host, port)),
        )
        .await
        .map_err(|_| AppError::Other(format!("媒体域名 DNS 解析超时: {host}")))?
        .map_err(|e| AppError::Other(format!("媒体域名 DNS 解析失败 ({host}): {e}")))?;

        for addr in lookup {
            if is_blocked_ssrf_ip(addr.ip()) {
                return Err(AppError::InvalidInput(format!(
                    "安全限制：媒体链接域名 {host} 解析到受限内网或元数据地址 ({})",
                    addr.ip()
                )));
            }
        }
    }

    Ok(parsed)
}

fn media_extension_for_mime(mime: &str, fallback_ext: &str) -> String {
    let base = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let mapped = match base.as_str() {
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/wav" | "audio/x-wav" | "audio/wave" => "wav",
        "audio/ogg" | "audio/opus" => "ogg",
        "audio/aac" => "aac",
        "audio/flac" => "flac",
        "audio/mp4" | "audio/m4a" | "audio/x-m4a" => "m4a",
        _ => match extension_for_mime(&base) {
            "bin" => fallback_ext,
            other => other,
        },
    };
    mapped.to_string()
}

async fn download_remote_media_ssrf_safe(
    raw_url: &str,
    work_dir: &Path,
    stem: &str,
    max_bytes: usize,
    fallback_ext: &str,
) -> AppResult<PathBuf> {
    let parsed = validate_remote_media_url(raw_url).await?;

    let redirect_policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("too many redirects");
        }
        if let Err(err) = validate_public_fetch_url_lexical(attempt.url().as_str()) {
            return attempt.error(err.to_string());
        }
        attempt.follow()
    });

    let client = apply_configured_proxy(reqwest::Client::builder())
        .user_agent(MEDIA_FETCH_UA)
        .timeout(Duration::from_secs(180))
        .redirect(redirect_policy)
        .build()
        .map_err(|e| AppError::Other(format!("构建媒体下载 HTTP 客户端失败: {e}")))?;

    let mut resp = client
        .get(parsed)
        .send()
        .await
        .map_err(|e| AppError::Other(format!("下载媒体素材失败: {e}")))?;

    if !resp.status().is_success() {
        return Err(AppError::Other(format!(
            "下载媒体素材返回 HTTP {}",
            resp.status()
        )));
    }
    let _ = validate_public_fetch_url_lexical(resp.url().as_str())?;

    let ext = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|ct| media_extension_for_mime(ct, fallback_ext))
        .unwrap_or_else(|| fallback_ext.to_string());

    let dest = work_dir.join(format!("{stem}.{ext}"));
    let mut bytes = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| AppError::Other(format!("读取媒体数据流失败: {e}")))?
    {
        if bytes.len() + chunk.len() > max_bytes {
            return Err(AppError::InvalidInput(format!(
                "远端媒体体积超过安全上限 ({} MB)",
                max_bytes / (1024 * 1024)
            )));
        }
        bytes.extend_from_slice(&chunk);
    }

    if bytes.is_empty() {
        return Err(AppError::Other("下载的媒体内容为空".into()));
    }
    tokio::fs::write(&dest, &bytes).await?;
    Ok(dest)
}

async fn materialize_media_source(
    source: &str,
    work_dir: &Path,
    stem: &str,
    max_bytes: usize,
    fallback_ext: &str,
) -> AppResult<PathBuf> {
    let trimmed = source.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("媒体源路径或链接不能为空".into()));
    }

    if trimmed.starts_with("data:") {
        let (bytes, mime) = decode_data_url(trimmed)?;
        if bytes.is_empty() {
            return Err(AppError::InvalidInput("data URL 媒体内容为空".into()));
        }
        if bytes.len() > max_bytes {
            return Err(AppError::InvalidInput(format!(
                "data URL 媒体体积超过上限 ({} MB)",
                max_bytes / (1024 * 1024)
            )));
        }
        let ext = media_extension_for_mime(&mime, fallback_ext);
        let dest = work_dir.join(format!("{stem}.{ext}"));
        tokio::fs::write(&dest, &bytes).await?;
        return Ok(dest);
    }

    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return download_remote_media_ssrf_safe(trimmed, work_dir, stem, max_bytes, fallback_ext)
            .await;
    }

    let local_path = PathBuf::from(trimmed);
    if is_sensitive_system_path(&local_path) {
        return Err(AppError::InvalidInput(
            "安全限制：拒绝访问系统敏感路径".into(),
        ));
    }
    if !local_path.is_file() {
        return Err(AppError::NotFound(format!(
            "找不到本地媒体文件: {}",
            local_path.display()
        )));
    }
    let meta = tokio::fs::metadata(&local_path).await?;
    if meta.len() > max_bytes as u64 {
        return Err(AppError::InvalidInput(format!(
            "本地媒体文件超过上限 ({} MB)",
            max_bytes / (1024 * 1024)
        )));
    }
    Ok(local_path)
}

// ── FFmpeg Process Helpers ──────────────────────────────────────────────────

async fn run_cmd_with_timeout(
    program: &Path,
    args: &[String],
    timeout_secs: u64,
) -> AppResult<std::process::Output> {
    let mut cmd = Command::new(program);
    configure_no_window_tokio(&mut cmd);
    cmd.args(args)
        .env("PATH", enriched_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let output = tokio::time::timeout(Duration::from_secs(timeout_secs), cmd.output())
        .await
        .map_err(|_| AppError::Other(format!("执行 FFmpeg 超时（>{timeout_secs}s）")))?
        .map_err(|e| AppError::Other(format!("启动 {} 失败: {e}", program.display())))?;

    Ok(output)
}

async fn probe_version_line(program: &Path) -> Option<String> {
    let args = ["-version".to_string()];
    let out = run_cmd_with_timeout(program, &args, FFMPEG_PROBE_TIMEOUT_SECS)
        .await
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    stdout
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(ToString::to_string)
}

async fn probe_media_info(ffprobe: Option<&Path>, media_path: &Path) -> (Option<f64>, bool) {
    let Some(probe_bin) = ffprobe else {
        return (None, false);
    };

    let dur_args = [
        "-v".to_string(),
        "error".to_string(),
        "-show_entries".to_string(),
        "format=duration".to_string(),
        "-of".to_string(),
        "default=noprint_wrappers=1:nokey=1".to_string(),
        media_path.to_string_lossy().to_string(),
    ];
    let duration = run_cmd_with_timeout(probe_bin, &dur_args, FFMPEG_PROBE_TIMEOUT_SECS)
        .await
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| {
            String::from_utf8_lossy(&o.stdout)
                .trim()
                .parse::<f64>()
                .ok()
                .filter(|d| d.is_finite() && *d > 0.05)
        });

    let audio_args = [
        "-v".to_string(),
        "error".to_string(),
        "-select_streams".to_string(),
        "a:0".to_string(),
        "-show_entries".to_string(),
        "stream=codec_type".to_string(),
        "-of".to_string(),
        "default=noprint_wrappers=1:nokey=1".to_string(),
        media_path.to_string_lossy().to_string(),
    ];
    let has_audio = run_cmd_with_timeout(probe_bin, &audio_args, FFMPEG_PROBE_TIMEOUT_SECS)
        .await
        .ok()
        .filter(|o| o.status.success())
        .map(|o| !String::from_utf8_lossy(&o.stdout).trim().is_empty())
        .unwrap_or(false);

    (duration, has_audio)
}

// ── Tauri Commands ──────────────────────────────────────────────────────────

/// 探测本机 FFmpeg 是否支持 libass `subtitles` 硬字幕烧录滤镜。
async fn ffmpeg_supports_subtitles_filter(ffmpeg_bin: &Path) -> bool {
    let args = vec!["-hide_banner".to_string(), "-filters".to_string()];
    match run_cmd_with_timeout(ffmpeg_bin, &args, FFMPEG_PROBE_TIMEOUT_SECS).await {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            stdout
                .lines()
                .any(|line| line.split_whitespace().nth(1) == Some("subtitles"))
        }
        _ => false,
    }
}

#[tauri::command]
pub async fn detect_ffmpeg_status() -> AppResult<FfmpegStatus> {
    let path_env = enriched_path();
    let ffmpeg_bin = find_binary_in_path("ffmpeg", &path_env);
    let ffprobe_bin = find_binary_in_path("ffprobe", &path_env);

    let version = match &ffmpeg_bin {
        Some(bin) => probe_version_line(bin).await,
        None => None,
    };

    let available = ffmpeg_bin.is_some() && version.is_some();
    Ok(FfmpegStatus {
        available,
        ffmpeg_path: ffmpeg_bin.map(|p| p.to_string_lossy().to_string()),
        ffprobe_path: ffprobe_bin.map(|p| p.to_string_lossy().to_string()),
        version,
        install_hint: platform_ffmpeg_install_hint(),
    })
}

#[tauri::command]
pub async fn extract_video_last_frame(source: String) -> AppResult<String> {
    let status = detect_ffmpeg_status().await?;
    let Some(ffmpeg_str) = status.ffmpeg_path.filter(|_| status.available) else {
        return Err(AppError::NotFound(format!(
            "本机未检测到 FFmpeg，请先安装（{}）",
            status.install_hint
        )));
    };
    let ffmpeg_bin = PathBuf::from(ffmpeg_str);

    let work_dir = TempWorkDir::create("claw-last-frame").await?;
    let input_path = materialize_media_source(
        &source,
        work_dir.path(),
        "input_video",
        MAX_REMOTE_VIDEO_BYTES,
        "mp4",
    )
    .await?;
    let out_png = work_dir.path().join("last_frame.png");

    // 优先使用 -sseof -0.1 高速定位尾帧；若极短视频失败则回退抽取首帧兜底
    let args_primary = [
        "-y".to_string(),
        "-sseof".to_string(),
        "-0.1".to_string(),
        "-i".to_string(),
        input_path.to_string_lossy().to_string(),
        "-frames:v".to_string(),
        "1".to_string(),
        out_png.to_string_lossy().to_string(),
    ];
    let first_attempt =
        run_cmd_with_timeout(&ffmpeg_bin, &args_primary, FFMPEG_EXTRACT_TIMEOUT_SECS).await?;

    if !first_attempt.status.success() || !out_png.is_file() {
        let args_fallback = [
            "-y".to_string(),
            "-i".to_string(),
            input_path.to_string_lossy().to_string(),
            "-frames:v".to_string(),
            "1".to_string(),
            out_png.to_string_lossy().to_string(),
        ];
        let second =
            run_cmd_with_timeout(&ffmpeg_bin, &args_fallback, FFMPEG_EXTRACT_TIMEOUT_SECS).await?;
        if !second.status.success() || !out_png.is_file() {
            let stderr = String::from_utf8_lossy(&second.stderr);
            let snippet: String = stderr.chars().rev().take(300).collect::<String>()
                .chars()
                .rev()
                .collect();
            return Err(AppError::Other(format!("FFmpeg 抽取视频尾帧失败: {snippet}")));
        }
    }

    let png_bytes = tokio::fs::read(&out_png).await?;
    if png_bytes.is_empty() {
        return Err(AppError::Other("抽取的尾帧 PNG 为空".into()));
    }
    Ok(format!("data:image/png;base64,{}", encode_base64(&png_bytes)))
}

#[tauri::command]
pub async fn stitch_storyboard_video(
    input: StitchStoryboardInput,
) -> AppResult<StitchStoryboardResult> {
    if input.shots.is_empty() {
        return Err(AppError::InvalidInput("分镜列表不能为空".into()));
    }
    if input.shots.len() > MAX_STITCH_SHOTS {
        return Err(AppError::InvalidInput(format!(
            "单次合成最多支持 {MAX_STITCH_SHOTS} 个分镜"
        )));
    }

    let status = detect_ffmpeg_status().await?;
    let Some(ffmpeg_str) = status.ffmpeg_path.filter(|_| status.available) else {
        return Err(AppError::NotFound(format!(
            "本机未检测到 FFmpeg，无法合成视频。安装命令：{}",
            status.install_hint
        )));
    };
    let ffmpeg_bin = PathBuf::from(ffmpeg_str);
    let ffprobe_bin = status.ffprobe_path.map(PathBuf::from);

    let out_dir = match input
        .output_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => {
            let p = PathBuf::from(raw);
            if is_sensitive_system_path(&p) {
                return Err(AppError::InvalidInput(
                    "安全限制：不允许导出到系统敏感目录".into(),
                ));
            }
            p
        }
        None => dirs::download_dir()
            .or_else(dirs::home_dir)
            .ok_or_else(|| AppError::Other("无法定位本机 Downloads 目录".into()))?,
    };
    tokio::fs::create_dir_all(&out_dir).await?;

    let (width, height) = resolve_target_dimensions(&input.aspect_ratio, &input.resolution);
    let vf_norm = build_normalize_video_filter(width, height);
    let work_dir = TempWorkDir::create("claw-stitch").await?;

    // 1. 拉取/校验每个分镜视频与可选旁白音频，探测时长与音轨
    struct PreparedShot {
        video_path: PathBuf,
        audio_path: Option<PathBuf>,
        duration_secs: f64,
        video_has_audio: bool,
        narration_text: Option<String>,
    }

    let mut prepared: Vec<PreparedShot> = Vec::with_capacity(input.shots.len());
    for (idx, shot) in input.shots.iter().enumerate() {
        let video_path = materialize_media_source(
            &shot.video_source,
            work_dir.path(),
            &format!("shot_{idx}"),
            MAX_REMOTE_VIDEO_BYTES,
            "mp4",
        )
        .await?;

        let audio_path = match shot
            .audio_source
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(src) => Some(
                materialize_media_source(
                    src,
                    work_dir.path(),
                    &format!("audio_{idx}"),
                    MAX_REMOTE_AUDIO_BYTES,
                    "mp3",
                )
                .await?,
            ),
            None => None,
        };

        let (probed_dur, video_has_audio) =
            probe_media_info(ffprobe_bin.as_deref(), &video_path).await;
        let fallback_dur = if shot.duration_secs.is_finite() {
            shot.duration_secs.clamp(0.5, 120.0)
        } else {
            5.0
        };
        let duration_secs = probed_dur.unwrap_or(fallback_dur).clamp(0.5, 120.0);

        prepared.push(PreparedShot {
            video_path,
            audio_path,
            duration_secs,
            video_has_audio,
            narration_text: shot.narration_text.clone(),
        });
    }

    let has_audio = prepared
        .iter()
        .any(|s| s.audio_path.is_some() || s.video_has_audio);

    // 2. 逐镜标准化（分辨率/SAR/30fps/yuv420p + 48kHz stereo 音轨对齐），规避异构模型 concat 报错
    let mut normalized_paths: Vec<PathBuf> = Vec::with_capacity(prepared.len());
    for (idx, shot) in prepared.iter().enumerate() {
        let norm_out = work_dir.path().join(format!("norm_{idx}.mp4"));
        let mut args: Vec<String> = vec![
            "-y".to_string(),
            "-i".to_string(),
            shot.video_path.to_string_lossy().to_string(),
        ];

        if let Some(ref audio) = shot.audio_path {
            args.extend([
                "-i".to_string(),
                audio.to_string_lossy().to_string(),
                "-map".to_string(),
                "0:v:0".to_string(),
                "-map".to_string(),
                "1:a:0".to_string(),
                "-vf".to_string(),
                vf_norm.clone(),
                "-af".to_string(),
                format!(
                    "aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur={:.3},atrim=0:{:.3}",
                    shot.duration_secs, shot.duration_secs
                ),
                "-c:v".to_string(),
                "libx264".to_string(),
                "-preset".to_string(),
                "veryfast".to_string(),
                "-crf".to_string(),
                "18".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
                "-c:a".to_string(),
                "aac".to_string(),
                "-b:a".to_string(),
                "192k".to_string(),
                "-t".to_string(),
                format!("{:.3}", shot.duration_secs),
                norm_out.to_string_lossy().to_string(),
            ]);
        } else if has_audio && shot.video_has_audio {
            args.extend([
                "-map".to_string(),
                "0:v:0".to_string(),
                "-map".to_string(),
                "0:a:0".to_string(),
                "-vf".to_string(),
                vf_norm.clone(),
                "-af".to_string(),
                format!(
                    "aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur={:.3},atrim=0:{:.3}",
                    shot.duration_secs, shot.duration_secs
                ),
                "-c:v".to_string(),
                "libx264".to_string(),
                "-preset".to_string(),
                "veryfast".to_string(),
                "-crf".to_string(),
                "18".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
                "-c:a".to_string(),
                "aac".to_string(),
                "-b:a".to_string(),
                "192k".to_string(),
                norm_out.to_string_lossy().to_string(),
            ]);
        } else if has_audio {
            args.extend([
                "-f".to_string(),
                "lavfi".to_string(),
                "-t".to_string(),
                format!("{:.3}", shot.duration_secs),
                "-i".to_string(),
                "anullsrc=channel_layout=stereo:sample_rate=48000".to_string(),
                "-map".to_string(),
                "0:v:0".to_string(),
                "-map".to_string(),
                "1:a:0".to_string(),
                "-vf".to_string(),
                vf_norm.clone(),
                "-c:v".to_string(),
                "libx264".to_string(),
                "-preset".to_string(),
                "veryfast".to_string(),
                "-crf".to_string(),
                "18".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
                "-c:a".to_string(),
                "aac".to_string(),
                "-b:a".to_string(),
                "192k".to_string(),
                "-shortest".to_string(),
                norm_out.to_string_lossy().to_string(),
            ]);
        } else {
            args.extend([
                "-map".to_string(),
                "0:v:0".to_string(),
                "-vf".to_string(),
                vf_norm.clone(),
                "-c:v".to_string(),
                "libx264".to_string(),
                "-preset".to_string(),
                "veryfast".to_string(),
                "-crf".to_string(),
                "18".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
                "-an".to_string(),
                norm_out.to_string_lossy().to_string(),
            ]);
        }

        let out = run_cmd_with_timeout(&ffmpeg_bin, &args, FFMPEG_ENCODE_TIMEOUT_SECS).await?;
        if !out.status.success() || !norm_out.is_file() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            let tail: String = stderr
                .chars()
                .rev()
                .take(360)
                .collect::<String>()
                .chars()
                .rev()
                .collect();
            return Err(AppError::Other(format!(
                "分镜 #{} 标准化转码失败: {tail}",
                idx + 1
            )));
        }
        normalized_paths.push(norm_out);
    }

    // 3. 构造 SRT 与拼接 filtergraph（探测本机 FFmpeg 是否编译 libass `subtitles` 滤镜；若未编译则优雅降级为 MP4 原生 `mov_text` 软字幕轨 + `.srt` 伴随文件）
    let durations: Vec<f64> = prepared.iter().map(|s| s.duration_secs).collect();
    let preview_plan = build_stitch_filtergraph(&durations, &input.transition, has_audio, None)?;

    let cues: Vec<(Option<&str>, f64)> = prepared
        .iter()
        .map(|s| (s.narration_text.as_deref(), s.duration_secs))
        .collect();
    let srt_content = build_srt_content(&cues, preview_plan.xfade_duration);
    let has_subtitles = input.burn_subtitles && !srt_content.trim().is_empty();

    let temp_srt_path = if !srt_content.trim().is_empty() {
        let p = work_dir.path().join("subtitles.srt");
        tokio::fs::write(&p, &srt_content).await?;
        Some(p)
    } else {
        None
    };

    let can_burn_hard_subtitles = if has_subtitles {
        ffmpeg_supports_subtitles_filter(&ffmpeg_bin).await
    } else {
        false
    };
    let mux_soft_subtitles = has_subtitles && !can_burn_hard_subtitles;

    let final_plan = build_stitch_filtergraph(
        &durations,
        &input.transition,
        has_audio,
        if can_burn_hard_subtitles {
            temp_srt_path.as_deref()
        } else {
            None
        },
    )?;

    let safe_filename = sanitize_download_filename(&input.title, "mp4");
    let final_mp4 = unique_path_in_dir(&out_dir, &safe_filename);

    let mut stitch_args: Vec<String> = vec!["-y".to_string()];
    for path in &normalized_paths {
        stitch_args.push("-i".to_string());
        stitch_args.push(path.to_string_lossy().to_string());
    }
    let soft_srt_input_idx = if mux_soft_subtitles {
        if let Some(ref srt_path) = temp_srt_path {
            let idx = normalized_paths.len();
            stitch_args.push("-i".to_string());
            stitch_args.push(srt_path.to_string_lossy().to_string());
            Some(idx)
        } else {
            None
        }
    } else {
        None
    };

    if !final_plan.filter_complex.is_empty() {
        stitch_args.push("-filter_complex".to_string());
        stitch_args.push(final_plan.filter_complex.clone());
    }

    stitch_args.extend(["-map".to_string(), final_plan.video_map.clone()]);
    if let Some(ref amap) = final_plan.audio_map {
        stitch_args.extend([
            "-map".to_string(),
            amap.clone(),
            "-c:a".to_string(),
            "aac".to_string(),
            "-b:a".to_string(),
            "192k".to_string(),
        ]);
    } else {
        stitch_args.push("-an".to_string());
    }
    if let Some(srt_idx) = soft_srt_input_idx {
        stitch_args.extend([
            "-map".to_string(),
            format!("{srt_idx}:0"),
            "-c:s".to_string(),
            "mov_text".to_string(),
            "-metadata:s:s:0".to_string(),
            "language=zho".to_string(),
        ]);
    }

    stitch_args.extend([
        "-c:v".to_string(),
        "libx264".to_string(),
        "-preset".to_string(),
        "medium".to_string(),
        "-crf".to_string(),
        "20".to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        final_mp4.to_string_lossy().to_string(),
    ]);

    let final_out =
        run_cmd_with_timeout(&ffmpeg_bin, &stitch_args, FFMPEG_ENCODE_TIMEOUT_SECS).await?;
    if !final_out.status.success() || !final_mp4.is_file() {
        let stderr = String::from_utf8_lossy(&final_out.stderr);
        let tail: String = stderr
            .chars()
            .rev()
            .take(400)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        return Err(AppError::Other(format!("FFmpeg 成片合成失败: {tail}")));
    }

    let srt_output_path = if !srt_content.trim().is_empty() {
        let srt_dest = final_mp4.with_extension("srt");
        tokio::fs::write(&srt_dest, &srt_content).await?;
        Some(srt_dest.to_string_lossy().to_string())
    } else {
        None
    };

    let meta = tokio::fs::metadata(&final_mp4).await?;

    Ok(StitchStoryboardResult {
        output_path: final_mp4.to_string_lossy().to_string(),
        srt_path: srt_output_path,
        duration_secs: final_plan.total_duration,
        shot_count: prepared.len(),
        file_size_bytes: meta.len(),
        width,
        height,
        transition: final_plan.effective_transition,
        has_audio,
        has_subtitles,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_even_dimensions_for_aspect_and_resolution() {
        assert_eq!(resolve_target_dimensions("16:9", "1080p"), (1920, 1080));
        assert_eq!(resolve_target_dimensions("9:16", "1080p"), (1080, 1920));
        assert_eq!(resolve_target_dimensions("1:1", "720p"), (720, 720));
        assert_eq!(resolve_target_dimensions("21:9", "720p"), (1680, 720));
        assert_eq!(resolve_target_dimensions("16:9", "480p"), (854, 480));
        assert_eq!(resolve_target_dimensions("9:16", "480p"), (480, 854));
    }

    #[test]
    fn builds_normalize_filter_with_sar_fps_and_yuv420p() {
        let vf = build_normalize_video_filter(1920, 1080);
        assert!(vf.contains("scale=1920:1080:force_original_aspect_ratio=decrease"));
        assert!(vf.contains("pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black"));
        assert!(vf.contains("setsar=1"));
        assert!(vf.contains("fps=30"));
        assert!(vf.contains("format=yuv420p"));
    }

    #[test]
    fn escapes_ffmpeg_subtitle_paths_across_platforms() {
        let unix_path = Path::new("/tmp/claw's [dir]/sub,title;1.srt");
        assert_eq!(
            escape_ffmpeg_subtitle_path(unix_path),
            "/tmp/claw\\'s \\[dir\\]/sub\\,title\\;1.srt"
        );

        let win_like = Path::new(r"C:\Users\Claw\subtitles.srt");
        assert_eq!(
            escape_ffmpeg_subtitle_path(win_like),
            r"C\:/Users/Claw/subtitles.srt"
        );
    }

    #[test]
    fn builds_srt_content_with_and_without_xfade_overlap() {
        let cues = [
            (Some("第一镜：晨光穿透美术馆"), 5.0),
            (None, 5.0),
            (Some("第三镜：镜头缓慢拉远"), 8.0),
        ];
        let srt_cut = build_srt_content(&cues, 0.0);
        assert!(srt_cut.contains("1\n00:00:00,000 --> 00:00:05,000\n第一镜：晨光穿透美术馆"));
        assert!(srt_cut.contains("2\n00:00:10,000 --> 00:00:18,000\n第三镜：镜头缓慢拉远"));

        let srt_fade = build_srt_content(&cues, 0.35);
        assert!(srt_fade.contains("1\n00:00:00,000 --> 00:00:04,825\n第一镜：晨光穿透美术馆"));
        assert!(srt_fade.contains("2\n00:00:09,300 --> 00:00:17,300\n第三镜：镜头缓慢拉远"));
    }

    #[test]
    fn builds_filtergraph_for_cut_fade_audio_and_subtitles() {
        let srt = Path::new("/tmp/demo.srt");

        // Hard cut with audio & subtitles
        let cut_plan =
            build_stitch_filtergraph(&[5.0, 8.0], "cut", true, Some(srt)).unwrap();
        assert_eq!(cut_plan.effective_transition, "cut");
        assert_eq!(cut_plan.video_map, "[vout]");
        assert_eq!(cut_plan.audio_map.as_deref(), Some("[aout]"));
        assert!((cut_plan.total_duration - 13.0).abs() < 1e-6);
        assert!(cut_plan
            .filter_complex
            .contains("[0:v][0:a][1:v][1:a]concat=n=2:v=1:a=1[vpre][aout]"));
        assert!(cut_plan.filter_complex.contains(";[vpre]subtitles='/tmp/demo.srt'"));

        // Fade xfade 0.35s across 3 shots with audio
        let fade_plan =
            build_stitch_filtergraph(&[5.0, 5.0, 5.0], "fade", true, None).unwrap();
        assert_eq!(fade_plan.effective_transition, "fade");
        assert!((fade_plan.xfade_duration - 0.35).abs() < 1e-6);
        assert!((fade_plan.total_duration - 14.3).abs() < 1e-6);
        assert!(fade_plan
            .filter_complex
            .contains("[0:v][1:v]xfade=transition=fade:duration=0.350:offset=4.650[v1]"));
        assert!(fade_plan
            .filter_complex
            .contains("[v1][2:v]xfade=transition=fade:duration=0.350:offset=9.300[vout]"));
        assert!(fade_plan
            .filter_complex
            .contains("[0:a][1:a]acrossfade=d=0.350:c1=tri:c2=tri[a1]"));
        assert!(fade_plan
            .filter_complex
            .contains("[a1][2:a]acrossfade=d=0.350:c1=tri:c2=tri[aout]"));

        // Single shot falls back to cut cleanly
        let single_plan =
            build_stitch_filtergraph(&[10.0], "fade", false, None).unwrap();
        assert_eq!(single_plan.effective_transition, "cut");
        assert_eq!(single_plan.video_map, "0:v:0");
        assert!(single_plan.filter_complex.is_empty());
        assert!(single_plan.audio_map.is_none());
    }

    #[test]
    fn find_binary_in_path_locates_fake_executable() {
        let dir = tempfile::tempdir().unwrap();
        #[cfg(windows)]
        let file = dir.path().join("ffmpeg.exe");
        #[cfg(not(windows))]
        let file = dir.path().join("ffmpeg");
        std::fs::write(&file, b"stub").unwrap();

        let path_str = dir.path().to_string_lossy().to_string();
        assert_eq!(find_binary_in_path("ffmpeg", &path_str), Some(file));
        assert_eq!(find_binary_in_path("nonexistent_bin", &path_str), None);
    }
}
