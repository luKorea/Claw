use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Map, Value};
use uuid::Uuid;

use crate::db;
use crate::error::{AppError, AppResult};

use super::storage::{
    get_media_generation_by_id, insert_media_generation, update_media_generation_state,
};
use super::types::{
    build_http_client, extract_remote_error_message, now_ms, resolve_media_provider,
    sanitize_error, GenerateVideoInput, MediaGeneration, ResolvedMediaProvider, VideoPollOutcome,
    VideoSubmitOutcome,
};
use super::video_protocol::{
    is_minimax_video_target, is_wan3_video_model, map_video_size_for_model,
    normalize_minimax_resolution, normalize_video_duration_for_target, parse_video_poll_response,
    parse_video_submit_response, record_video_route_error, should_try_next_video_endpoint,
    MAX_VIDEO_DURATION_SECS, MIN_VIDEO_DURATION_SECS,
};

static VIDEO_TASK_BASE_URL_OVERRIDES: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn remember_video_base_url_override(record_id: &str, base_url_override: Option<&str>) {
    let Some(raw) = base_url_override.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    let map = VIDEO_TASK_BASE_URL_OVERRIDES.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut guard) = map.lock() {
        guard.insert(record_id.to_string(), raw.to_string());
    }
}

fn get_video_base_url_override(record_id: &str) -> Option<String> {
    let map = VIDEO_TASK_BASE_URL_OVERRIDES.get()?;
    map.lock().ok()?.get(record_id).cloned()
}

fn clear_video_base_url_override(record_id: &str) {
    if let Some(map) = VIDEO_TASK_BASE_URL_OVERRIDES.get() {
        if let Ok(mut guard) = map.lock() {
            guard.remove(record_id);
        }
    }
}

pub(super) async fn generate_video_exec(input: GenerateVideoInput) -> AppResult<MediaGeneration> {
    let prompt = input.prompt.trim().to_string();
    if prompt.is_empty() {
        return Err(AppError::InvalidInput(
            "分镜描述 (Prompt) 不能为空".to_string(),
        ));
    }
    let mode = match input.mode.trim() {
        "i2v" => "i2v".to_string(),
        _ => "t2v".to_string(),
    };
    let duration_secs = input
        .duration_secs
        .clamp(MIN_VIDEO_DURATION_SECS, MAX_VIDEO_DURATION_SECS);
    let now = now_ms();
    let id = format!("media_{}", Uuid::new_v4());
    let pool = db::pool()?;

    let mut effective_prompt = prompt.clone();
    if let Some(motion) = input
        .camera_motion
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if !effective_prompt.contains(motion) {
            effective_prompt.push_str(&format!("，运镜：{motion}"));
        }
    }

    let base_url_override = input
        .base_url_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let mut record = MediaGeneration {
        id,
        kind: "video".to_string(),
        mode: mode.clone(),
        provider: input.provider.trim().to_string(),
        model: input.model.trim().to_string(),
        prompt,
        negative_prompt: None,
        aspect_ratio: input.aspect_ratio.trim().to_string(),
        resolution: input.resolution.trim().to_string(),
        duration_secs: Some(duration_secs),
        status: "queued".to_string(),
        progress: 10,
        remote_task_id: None,
        output_urls: Vec::new(),
        thumbnail_url: input
            .first_frame_data_url
            .as_ref()
            .filter(|u| !u.starts_with("data:"))
            .cloned(),
        source_image_url: input.first_frame_data_url.clone(),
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

    let is_minimax = is_minimax_video_target(&resolved.provider_id, &record.model);
    let result = submit_video_api(
        &resolved,
        is_minimax,
        &record,
        &effective_prompt,
        duration_secs,
        input.first_frame_data_url.as_deref(),
        input.last_frame_data_url.as_deref(),
    )
    .await;

    match result {
        Ok(VideoSubmitOutcome::AsyncTask { task_id }) => {
            record.remote_task_id = Some(task_id);
            record.status = "running".to_string();
            record.progress = 15;
            record.error_message = None;
            record.updated_at = now_ms();
            remember_video_base_url_override(&record.id, input.base_url_override.as_deref());
        }
        Ok(VideoSubmitOutcome::Immediate {
            output_urls,
            thumbnail_url,
        }) => {
            record.status = "succeeded".to_string();
            record.progress = 100;
            record.output_urls = output_urls;
            if thumbnail_url.is_some() {
                record.thumbnail_url = thumbnail_url;
            }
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

async fn submit_video_api(
    resolved: &ResolvedMediaProvider,
    is_minimax: bool,
    record: &MediaGeneration,
    effective_prompt: &str,
    duration_secs: i64,
    first_frame: Option<&str>,
    last_frame: Option<&str>,
) -> AppResult<VideoSubmitOutcome> {
    let client = build_http_client()?;
    let effective_duration =
        normalize_video_duration_for_target(&resolved.provider_id, &record.model, duration_secs);

    if is_minimax {
        let url = format!("{}/video_generation", resolved.base_url);
        let mut payload = Map::new();
        payload.insert("model".to_string(), json!(record.model));
        payload.insert("prompt".to_string(), json!(effective_prompt));
        payload.insert("duration".to_string(), json!(effective_duration));
        payload.insert(
            "resolution".to_string(),
            json!(normalize_minimax_resolution(&record.resolution)),
        );
        payload.insert("prompt_optimizer".to_string(), json!(true));
        if record.mode == "i2v" {
            if let Some(first) = first_frame.filter(|s| !s.trim().is_empty()) {
                payload.insert("first_frame_image".to_string(), json!(first));
            }
        }
        if let Some(last) = last_frame.filter(|s| !s.trim().is_empty()) {
            payload.insert("last_frame_image".to_string(), json!(last));
        }

        let resp = client
            .post(&url)
            .bearer_auth(&resolved.api_key)
            .json(&Value::Object(payload))
            .send()
            .await
            .map_err(|e| AppError::Other(format!("MiniMax 视频任务提交失败: {e}")))?;

        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| AppError::Other(format!("读取 MiniMax 视频响应失败: {e}")))?;
        let json_body: Value = serde_json::from_str(&text)
            .unwrap_or_else(|_| json!({ "message": text.chars().take(240).collect::<String>() }));
        if !status.is_success() {
            return Err(AppError::Other(extract_remote_error_message(
                &json_body,
                Some(status.as_u16()),
            )));
        }
        return parse_video_submit_response(&json_body, true);
    }

    // OpenAI / Custom OpenAI-compatible / NewAPI: try /video/generations -> /videos -> /videos/generations
    let endpoints = [
        (
            "video/generations",
            format!("{}/video/generations", resolved.base_url),
        ),
        ("videos", format!("{}/videos", resolved.base_url)),
        (
            "videos/generations",
            format!("{}/videos/generations", resolved.base_url),
        ),
    ];

    let build_payload = |route: &str, image_mode: &str| -> Value {
        let mut payload = Map::new();
        payload.insert("model".to_string(), json!(record.model));
        payload.insert("prompt".to_string(), json!(effective_prompt));
        payload.insert("aspect_ratio".to_string(), json!(record.aspect_ratio));
        payload.insert("duration".to_string(), json!(effective_duration));
        payload.insert("resolution".to_string(), json!(record.resolution));
        payload.insert(
            "size".to_string(),
            json!(map_video_size_for_model(
                &record.model,
                &record.aspect_ratio,
                &record.resolution
            )),
        );
        if route == "videos" {
            payload.insert(
                "seconds".to_string(),
                json!(effective_duration.to_string()),
            );
        }
        let first_opt = first_frame.map(str::trim).filter(|s| !s.is_empty());
        let last_opt = last_frame.map(str::trim).filter(|s| !s.is_empty());
        match image_mode {
            "wan3_media" => {
                let mut media_items = Vec::new();
                if let Some(first) = first_opt {
                    media_items.push(json!({ "type": "first_frame", "url": first }));
                }
                if let Some(last) = last_opt {
                    media_items.push(json!({ "type": "last_frame", "url": last }));
                }
                if !media_items.is_empty() {
                    payload.insert(
                        "metadata".to_string(),
                        json!({ "input": { "media": media_items } }),
                    );
                }
            }
            "input_reference" => {
                if let Some(first) = first_opt {
                    payload.insert("input_reference".to_string(), json!(first));
                }
                if let Some(last) = last_opt {
                    payload.insert("last_frame_image".to_string(), json!(last));
                }
            }
            _ => {
                if let Some(first) = first_opt {
                    payload.insert("image".to_string(), json!(first));
                    payload.insert("first_frame_image".to_string(), json!(first));
                }
                if let Some(last) = last_opt {
                    payload.insert("last_frame_image".to_string(), json!(last));
                }
            }
        }
        Value::Object(payload)
    };

    let default_image_mode = if is_wan3_video_model(&record.model) {
        "wan3_media"
    } else {
        "standard"
    };

    let mut last_err = AppError::Other("视频任务提交失败".to_string());
    let mut preferred_business_err: Option<String> = None;
    for (idx, (route, endpoint)) in endpoints.iter().enumerate() {
        let mut image_mode = default_image_mode;
        let mut tried_wan3 = image_mode == "wan3_media";
        let mut tried_input_ref = image_mode == "input_reference";

        loop {
            let body_value = build_payload(route, image_mode);
            let resp = client
                .post(endpoint)
                .bearer_auth(&resolved.api_key)
                .json(&body_value)
                .send()
                .await
                .map_err(|e| AppError::Other(format!("视频任务请求失败: {e}")))?;

            let status = resp.status();
            let text = resp
                .text()
                .await
                .map_err(|e| AppError::Other(format!("读取视频任务响应失败: {e}")))?;
            let json_body: Value = serde_json::from_str(&text)
                .unwrap_or_else(|_| json!({ "message": text.chars().take(240).collect::<String>() }));

            if status.is_success() {
                return parse_video_submit_response(&json_body, false);
            }

            let err_msg = extract_remote_error_message(&json_body, Some(status.as_u16()));
            let lower_err = err_msg.to_ascii_lowercase();

            // 网关要求 wan3 metadata.input.media 或 input_reference 传图协议时自动切换重试
            if status.as_u16() == 400
                && first_frame
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .is_some()
            {
                if lower_err.contains("metadata.input.media") && !tried_wan3 {
                    image_mode = "wan3_media";
                    tried_wan3 = true;
                    continue;
                }
                if lower_err.contains("input_reference") && !tried_input_ref {
                    image_mode = "input_reference";
                    tried_input_ref = true;
                    continue;
                }
            }

            record_video_route_error(&mut preferred_business_err, status.as_u16(), &err_msg);
            let try_next = should_try_next_video_endpoint(status.as_u16(), &err_msg);
            last_err = AppError::Other(err_msg);
            if idx + 1 < endpoints.len() && try_next {
                break;
            }
            return Err(preferred_business_err
                .map(AppError::Other)
                .unwrap_or(last_err));
        }
    }

    Err(preferred_business_err
        .map(AppError::Other)
        .unwrap_or(last_err))
}

pub(super) async fn poll_video_generation_exec(id: String) -> AppResult<MediaGeneration> {
    let pool = db::pool()?;
    let Some(mut record) = get_media_generation_by_id(&pool, &id).await? else {
        return Err(AppError::NotFound(format!("未找到媒体生成记录: {id}")));
    };

    if record.status == "succeeded" || record.status == "failed" {
        return Ok(record);
    }

    let Some(task_id) = record.remote_task_id.clone() else {
        record.status = "failed".to_string();
        record.error_message = Some("缺少远程视频任务 ID".to_string());
        record.updated_at = now_ms();
        update_media_generation_state(&pool, &record).await?;
        return Ok(record);
    };

    let base_url_override = record
        .base_url_override
        .clone()
        .or_else(|| get_video_base_url_override(&record.id));
    let resolved =
        resolve_media_provider(&pool, &record.provider, base_url_override.as_deref()).await?;
    let is_minimax = is_minimax_video_target(&resolved.provider_id, &record.model);
    let client = build_http_client()?;

    let poll_result = if is_minimax {
        poll_minimax_video(&client, &resolved, &task_id, record.progress).await
    } else {
        poll_openai_video(&client, &resolved, &task_id, record.progress).await
    };

    match poll_result {
        Ok(outcome) => {
            record.status = outcome.status;
            record.progress = outcome.progress;
            if !outcome.output_urls.is_empty() {
                record.output_urls = outcome.output_urls;
            }
            if outcome.thumbnail_url.is_some() {
                record.thumbnail_url = outcome.thumbnail_url;
            }
            record.error_message = outcome
                .error_message
                .map(|m| sanitize_error(&m, &resolved.api_key));
            record.updated_at = now_ms();
            if record.status == "succeeded" || record.status == "failed" {
                clear_video_base_url_override(&record.id);
            }
            update_media_generation_state(&pool, &record).await?;
            Ok(record)
        }
        Err(err) => Err(AppError::Other(sanitize_error(
            &err.to_string(),
            &resolved.api_key,
        ))),
    }
}

async fn poll_minimax_video(
    client: &reqwest::Client,
    resolved: &ResolvedMediaProvider,
    task_id: &str,
    prev_progress: i64,
) -> AppResult<VideoPollOutcome> {
    let mut url = reqwest::Url::parse(&format!("{}/query/video_generation", resolved.base_url))
        .map_err(|e| AppError::Other(format!("构建 MiniMax 轮询 URL 失败: {e}")))?;
    url.query_pairs_mut().append_pair("task_id", task_id);

    let resp = client
        .get(url)
        .bearer_auth(&resolved.api_key)
        .send()
        .await
        .map_err(|e| AppError::Other(format!("MiniMax 视频轮询失败: {e}")))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::Other(format!("读取 MiniMax 轮询响应失败: {e}")))?;
    let json_body: Value = serde_json::from_str(&text)
        .unwrap_or_else(|_| json!({ "message": text.chars().take(240).collect::<String>() }));
    if !status.is_success() {
        return Err(AppError::Other(extract_remote_error_message(
            &json_body,
            Some(status.as_u16()),
        )));
    }

    let mut outcome = parse_video_poll_response(&json_body, true, prev_progress);

    if outcome.status == "succeeded" && outcome.output_urls.is_empty() {
        if let Some(file_id) = outcome.minimax_file_id.as_deref() {
            let mut file_url =
                reqwest::Url::parse(&format!("{}/files/retrieve", resolved.base_url))
                    .map_err(|e| AppError::Other(format!("构建 MiniMax 文件下载 URL 失败: {e}")))?;
            file_url.query_pairs_mut().append_pair("file_id", file_id);

            let file_resp = client
                .get(file_url)
                .bearer_auth(&resolved.api_key)
                .send()
                .await
                .map_err(|e| AppError::Other(format!("获取 MiniMax 视频下载地址失败: {e}")))?;
            if file_resp.status().is_success() {
                let file_text = file_resp.text().await.unwrap_or_default();
                if let Ok(file_json) = serde_json::from_str::<Value>(&file_text) {
                    if let Some(download_url) = file_json
                        .pointer("/file/download_url")
                        .or_else(|| file_json.get("download_url"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        outcome.output_urls.push(download_url.to_string());
                    }
                }
            }
        }
    }

    Ok(outcome)
}

async fn poll_openai_video(
    client: &reqwest::Client,
    resolved: &ResolvedMediaProvider,
    task_id: &str,
    prev_progress: i64,
) -> AppResult<VideoPollOutcome> {
    let endpoints = [
        format!("{}/videos/{task_id}", resolved.base_url),
        format!("{}/video/generations/{task_id}", resolved.base_url),
        format!("{}/videos/generations/{task_id}", resolved.base_url),
    ];

    let mut last_err = AppError::Other("轮询视频任务失败".to_string());
    let mut preferred_business_err: Option<String> = None;
    let mut fallback_succeeded: Option<VideoPollOutcome> = None;

    for (idx, endpoint) in endpoints.iter().enumerate() {
        let resp = client
            .get(endpoint)
            .bearer_auth(&resolved.api_key)
            .send()
            .await
            .map_err(|e| AppError::Other(format!("轮询视频状态失败: {e}")))?;

        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| AppError::Other(format!("读取视频轮询响应失败: {e}")))?;
        let json_body: Value = serde_json::from_str(&text)
            .unwrap_or_else(|_| json!({ "message": text.chars().take(240).collect::<String>() }));

        if status.is_success() {
            let outcome = parse_video_poll_response(&json_body, false, prev_progress);
            // 若该路由标记成功但尚未给出直链，继续尝试下一个兼容路由（如 /video/generations/{id}）补齐视频地址
            if outcome.status == "succeeded"
                && outcome.output_urls.is_empty()
                && idx + 1 < endpoints.len()
            {
                fallback_succeeded = Some(outcome);
                continue;
            }
            return Ok(outcome);
        }

        let err_msg = extract_remote_error_message(&json_body, Some(status.as_u16()));
        record_video_route_error(&mut preferred_business_err, status.as_u16(), &err_msg);
        let try_next = should_try_next_video_endpoint(status.as_u16(), &err_msg);
        last_err = AppError::Other(err_msg);
        if idx + 1 < endpoints.len() && try_next {
            continue;
        }
        if let Some(prev) = fallback_succeeded {
            return Ok(prev);
        }
        return Err(preferred_business_err
            .map(AppError::Other)
            .unwrap_or(last_err));
    }

    if let Some(prev) = fallback_succeeded {
        return Ok(prev);
    }
    Err(preferred_business_err
        .map(AppError::Other)
        .unwrap_or(last_err))
}
