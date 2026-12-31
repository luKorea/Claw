use serde_json::Value;

use crate::error::{AppError, AppResult};

use super::types::{extract_remote_error_message, VideoPollOutcome, VideoSubmitOutcome};

pub fn is_minimax_video_target(provider: &str, model: &str) -> bool {
    let trimmed = provider.trim();
    if trimmed.starts_with("custom:") {
        return false;
    }
    trimmed == "minimaxi"
        || model
            .trim()
            .to_ascii_lowercase()
            .starts_with("minimax-hailuo")
}

/// 判断视频提交/轮询在某个兼容路由失败后是否应继续尝试下一条兼容端点。
///
/// 鉴权、余额、配额与限流错误始终不切换路由；路由缺失与路由/协议/分发器不匹配允许自动回退。
pub fn should_try_next_video_endpoint(status_code: u16, err_msg: &str) -> bool {
    if matches!(status_code, 401 | 402 | 403 | 429) {
        return false;
    }
    let lower = err_msg.to_ascii_lowercase();
    const NON_RETRYABLE_KEYWORDS: [&str; 6] = [
        "insufficient",
        "balance",
        "quota",
        "invalid_api_key",
        "unauthorized",
        "rate_limit",
    ];
    if NON_RETRYABLE_KEYWORDS
        .iter()
        .any(|keyword| lower.contains(keyword))
    {
        return false;
    }
    matches!(status_code, 400 | 404 | 405 | 422 | 500 | 501 | 502 | 503)
        || lower.contains("invalid url")
        || lower.contains("unrecognized request url")
}

pub fn is_missing_video_route_error(status_code: u16, err_msg: &str) -> bool {
    if matches!(status_code, 404 | 405 | 501) {
        return true;
    }
    let lower = err_msg.to_ascii_lowercase();
    lower.contains("invalid url") || lower.contains("unrecognized request url")
}

/// 在多路由回退链路中，优先保留来自真实有效端点的业务/参数校验错误（如 400/422），
/// 避免后续尝试不存在路由返回 404/405/501 `Invalid URL` 把真实根因吞掉。
pub fn record_video_route_error(
    preferred_business_err: &mut Option<String>,
    status_code: u16,
    err_msg: &str,
) {
    if !is_missing_video_route_error(status_code, err_msg) && preferred_business_err.is_none() {
        *preferred_business_err = Some(err_msg.to_string());
    }
}

/// 识别万相 3.x（`wan3.0-video` / `wan-3` / `wanx-3`）模型，其图生视频需通过 `metadata.input.media` 传递首尾帧，
/// 且 `size` 字段必须为 `480P` / `720P` / `1080P`（不可传 `1280x720`）。
pub fn is_wan3_video_model(model: &str) -> bool {
    let lower = model.trim().to_ascii_lowercase();
    lower.starts_with("wan3")
        || lower.starts_with("wan-3")
        || lower.starts_with("wanx3")
        || lower.starts_with("wanx-3")
        || lower.contains("/wan3")
        || lower.contains("-wan3")
}

pub fn map_wan3_video_size(resolution: &str) -> &'static str {
    let lower = resolution.trim().to_ascii_lowercase();
    if lower.contains("1080") {
        "1080P"
    } else if lower.contains("480") {
        "480P"
    } else {
        "720P"
    }
}

pub fn map_video_size_for_model(
    model: &str,
    aspect_ratio: &str,
    resolution: &str,
) -> &'static str {
    if is_wan3_video_model(model) {
        map_wan3_video_size(resolution)
    } else {
        map_video_aspect_to_size(aspect_ratio, resolution)
    }
}

pub fn map_video_aspect_to_size(aspect_ratio: &str, resolution: &str) -> &'static str {
    let high_res = resolution.to_ascii_lowercase().contains("1080");
    match (aspect_ratio.trim(), high_res) {
        ("9:16", true) => "1080x1920",
        ("1:1", true) => "1080x1080",
        (_, true) => "1920x1080",
        ("9:16", false) => "720x1280",
        ("1:1", false) => "720x720",
        _ => "1280x720",
    }
}

pub const MIN_VIDEO_DURATION_SECS: i64 = 3;
pub const MAX_VIDEO_DURATION_SECS: i64 = 30;

pub fn normalize_minimax_duration(duration_secs: i64) -> i64 {
    if duration_secs >= 8 {
        10
    } else {
        6
    }
}

/// 按上游视频模型族映射单段时长（前端已放宽为 5/8/10/15s）：
/// - MiniMax Hailuo 原生端点安全映射为 6s / 10s（避免 400 参数拒绝）；
/// - Wan / Kling / Seedance / Sora-2 / Veo-3 / 自定义中转站透传用户所选秒数并钳制在 3..=30。
pub fn normalize_video_duration_for_target(
    provider: &str,
    model: &str,
    duration_secs: i64,
) -> i64 {
    let clamped = duration_secs.clamp(MIN_VIDEO_DURATION_SECS, MAX_VIDEO_DURATION_SECS);
    if is_minimax_video_target(provider, model) {
        normalize_minimax_duration(clamped)
    } else {
        clamped
    }
}

pub fn normalize_minimax_resolution(resolution: &str) -> &'static str {
    if resolution.to_ascii_lowercase().contains("1080") {
        "1080P"
    } else {
        "768P"
    }
}

fn is_valid_media_url(raw: &str) -> bool {
    let t = raw.trim();
    t.starts_with("https://") || t.starts_with("http://") || t.starts_with("data:")
}

fn parse_progress_value(v: &Value) -> Option<i64> {
    if let Some(n) = v.as_i64() {
        return Some(n.clamp(0, 100));
    }
    if let Some(f) = v.as_f64() {
        let pct = if (0.0..=1.0).contains(&f) {
            (f * 100.0).round() as i64
        } else {
            f.round() as i64
        };
        return Some(pct.clamp(0, 100));
    }
    if let Some(s) = v.as_str() {
        let trimmed = s.trim();
        let has_pct = trimmed.ends_with('%');
        let num_str = trimmed.trim_end_matches('%').trim();
        if let Ok(f) = num_str.parse::<f64>() {
            let pct = if !has_pct && (0.0..=1.0).contains(&f) {
                (f * 100.0).round() as i64
            } else {
                f.round() as i64
            };
            return Some(pct.clamp(0, 100));
        }
    }
    None
}

pub fn parse_video_submit_response(body: &Value, is_minimax: bool) -> AppResult<VideoSubmitOutcome> {
    if is_minimax {
        if let Some(code) = body.pointer("/base_resp/status_code").and_then(Value::as_i64) {
            if code != 0 {
                let msg = body
                    .pointer("/base_resp/status_msg")
                    .and_then(Value::as_str)
                    .unwrap_or("MiniMax 视频任务提交失败");
                return Err(AppError::Other(format!("MiniMax 错误 ({code}): {msg}")));
            }
        }
        if let Some(task_id) = body
            .get("task_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Ok(VideoSubmitOutcome::AsyncTask {
                task_id: task_id.to_string(),
            });
        }
        return Err(AppError::Other(format!(
            "MiniMax 未返回 task_id: {}",
            body.to_string().chars().take(240).collect::<String>()
        )));
    }

    // OpenAI / Custom OpenAI-compatible: check immediate URL first
    let mut immediate_urls = Vec::new();
    for ptr in ["/video_url", "/url", "/output_url"] {
        if let Some(u) = body
            .pointer(ptr)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            immediate_urls.push(u.to_string());
        }
    }
    if immediate_urls.is_empty() {
        if let Some(arr) = body.get("data").and_then(Value::as_array) {
            for item in arr {
                if let Some(u) = item
                    .get("url")
                    .or_else(|| item.get("video_url"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    immediate_urls.push(u.to_string());
                }
            }
        }
    }
    if !immediate_urls.is_empty() {
        let thumb = body
            .get("thumbnail_url")
            .or_else(|| body.get("poster_url"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        return Ok(VideoSubmitOutcome::Immediate {
            output_urls: immediate_urls,
            thumbnail_url: thumb,
        });
    }

    // Async task ID lookup
    for ptr in ["/task_id", "/id", "/data/task_id", "/data/id"] {
        if let Some(task_id) = body
            .pointer(ptr)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Ok(VideoSubmitOutcome::AsyncTask {
                task_id: task_id.to_string(),
            });
        }
    }

    Err(AppError::Other(extract_remote_error_message(body, None)))
}

pub fn parse_video_poll_response(
    body: &Value,
    is_minimax: bool,
    prev_progress: i64,
) -> VideoPollOutcome {
    if is_minimax {
        if let Some(code) = body.pointer("/base_resp/status_code").and_then(Value::as_i64) {
            if code != 0 {
                let msg = body
                    .pointer("/base_resp/status_msg")
                    .and_then(Value::as_str)
                    .unwrap_or("MiniMax 视频查询失败");
                return VideoPollOutcome {
                    status: "failed".to_string(),
                    progress: prev_progress,
                    output_urls: Vec::new(),
                    thumbnail_url: None,
                    minimax_file_id: None,
                    error_message: Some(format!("MiniMax 错误 ({code}): {msg}")),
                };
            }
        }
        let raw_status = body
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("Processing")
            .trim();
        let file_id = body
            .get("file_id")
            .and_then(|v| {
                v.as_str()
                    .map(|s| s.to_string())
                    .or_else(|| v.as_i64().map(|n| n.to_string()))
            })
            .filter(|s| !s.is_empty());
        let direct_url = body
            .get("video_url")
            .or_else(|| body.get("download_url"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        return match raw_status.to_ascii_lowercase().as_str() {
            "preparing" | "queueing" | "queued" => VideoPollOutcome {
                status: "queued".to_string(),
                progress: prev_progress.max(20),
                output_urls: Vec::new(),
                thumbnail_url: None,
                minimax_file_id: None,
                error_message: None,
            },
            "processing" | "running" => VideoPollOutcome {
                status: "running".to_string(),
                progress: (prev_progress + 18).clamp(35, 90),
                output_urls: Vec::new(),
                thumbnail_url: None,
                minimax_file_id: None,
                error_message: None,
            },
            "success" | "succeeded" | "completed" => VideoPollOutcome {
                status: "succeeded".to_string(),
                progress: 100,
                output_urls: direct_url.into_iter().collect(),
                thumbnail_url: None,
                minimax_file_id: file_id,
                error_message: None,
            },
            "fail" | "failed" | "error" => VideoPollOutcome {
                status: "failed".to_string(),
                progress: prev_progress,
                output_urls: Vec::new(),
                thumbnail_url: None,
                minimax_file_id: None,
                error_message: Some(extract_remote_error_message(body, None)),
            },
            _ => VideoPollOutcome {
                status: "running".to_string(),
                progress: (prev_progress + 10).clamp(25, 90),
                output_urls: Vec::new(),
                thumbnail_url: None,
                minimax_file_id: None,
                error_message: None,
            },
        };
    }

    // OpenAI / Custom OpenAI-compatible / NewAPI poll parser
    let raw_status = body
        .get("status")
        .or_else(|| body.pointer("/data/status"))
        .or_else(|| body.pointer("/data/data/output/task_status"))
        .or_else(|| body.pointer("/output/task_status"))
        .and_then(Value::as_str)
        .unwrap_or("running")
        .trim()
        .to_ascii_lowercase();

    let reported_progress = body
        .get("progress")
        .or_else(|| body.pointer("/data/progress"))
        .and_then(parse_progress_value);

    let mut urls = Vec::new();
    for ptr in [
        "/video_url",
        "/url",
        "/output_url",
        "/result_url",
        "/metadata/url",
        "/metadata/video_url",
        "/data/video_url",
        "/data/url",
        "/data/result_url",
        "/data/output/video_url",
        "/data/data/video_url",
        "/data/data/url",
        "/data/data/output/video_url",
        "/output/video_url",
    ] {
        if let Some(u) = body
            .pointer(ptr)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| is_valid_media_url(s))
        {
            if !urls.iter().any(|existing| existing == u) {
                urls.push(u.to_string());
            }
        }
    }
    if let Some(arr) = body
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| body.get("outputs").and_then(Value::as_array))
    {
        for item in arr {
            if let Some(u) = item
                .as_str()
                .or_else(|| item.get("url").and_then(Value::as_str))
                .or_else(|| item.get("video_url").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| is_valid_media_url(s))
            {
                if !urls.iter().any(|existing| existing == u) {
                    urls.push(u.to_string());
                }
            }
        }
    }

    let thumbnail = body
        .get("thumbnail_url")
        .or_else(|| body.get("poster_url"))
        .or_else(|| body.pointer("/data/thumbnail_url"))
        .or_else(|| body.pointer("/metadata/thumbnail_url"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| is_valid_media_url(s))
        .map(str::to_string);

    match raw_status.as_str() {
        "queued" | "queue" | "pending" | "submitted" | "waiting" | "not_start" | "created" => {
            VideoPollOutcome {
                status: "queued".to_string(),
                progress: reported_progress.unwrap_or(prev_progress.max(15)).clamp(5, 40),
                output_urls: Vec::new(),
                thumbnail_url: thumbnail,
                minimax_file_id: None,
                error_message: None,
            }
        }
        "completed" | "complete" | "succeeded" | "succeed" | "success" | "successful" | "done"
        | "finished" => VideoPollOutcome {
            status: "succeeded".to_string(),
            progress: 100,
            output_urls: urls,
            thumbnail_url: thumbnail,
            minimax_file_id: None,
            error_message: None,
        },
        "failed" | "failure" | "error" | "cancelled" | "canceled" | "expired" | "rejected"
        | "timeout" => VideoPollOutcome {
            status: "failed".to_string(),
            progress: prev_progress,
            output_urls: Vec::new(),
            thumbnail_url: thumbnail,
            minimax_file_id: None,
            error_message: Some(extract_remote_error_message(body, None)),
        },
        _ => {
            if !urls.is_empty() {
                VideoPollOutcome {
                    status: "succeeded".to_string(),
                    progress: 100,
                    output_urls: urls,
                    thumbnail_url: thumbnail,
                    minimax_file_id: None,
                    error_message: None,
                }
            } else {
                VideoPollOutcome {
                    status: "running".to_string(),
                    progress: reported_progress
                        .unwrap_or((prev_progress + 20).min(90))
                        .clamp(15, 95),
                    output_urls: Vec::new(),
                    thumbnail_url: thumbnail,
                    minimax_file_id: None,
                    error_message: None,
                }
            }
        }
    }
}
