use std::path::{Path, PathBuf};

use sqlx::SqlitePool;

use crate::error::{AppError, AppResult};

use super::types::{build_http_client, now_ms, MediaGeneration, MediaGenerationRow};

// ── SQLite Persistence ──────────────────────────────────────────────────────

pub async fn insert_media_generation(pool: &SqlitePool, item: &MediaGeneration) -> AppResult<()> {
    let output_urls_json = serde_json::to_string(&item.output_urls)?;
    sqlx::query(
        "INSERT INTO media_generations (
           id, kind, mode, provider, model, prompt, negative_prompt,
           aspect_ratio, resolution, duration_secs, status, progress,
           remote_task_id, output_urls_json, thumbnail_url, source_image_url,
           error_message, base_url_override, created_at, updated_at
         ) VALUES (
           ?1, ?2, ?3, ?4, ?5, ?6, ?7,
           ?8, ?9, ?10, ?11, ?12,
           ?13, ?14, ?15, ?16,
           ?17, ?18, ?19, ?20
         )",
    )
    .bind(&item.id)
    .bind(&item.kind)
    .bind(&item.mode)
    .bind(&item.provider)
    .bind(&item.model)
    .bind(&item.prompt)
    .bind(&item.negative_prompt)
    .bind(&item.aspect_ratio)
    .bind(&item.resolution)
    .bind(item.duration_secs)
    .bind(&item.status)
    .bind(item.progress)
    .bind(&item.remote_task_id)
    .bind(&output_urls_json)
    .bind(&item.thumbnail_url)
    .bind(&item.source_image_url)
    .bind(&item.error_message)
    .bind(&item.base_url_override)
    .bind(item.created_at)
    .bind(item.updated_at)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn get_media_generation_by_id(
    pool: &SqlitePool,
    id: &str,
) -> AppResult<Option<MediaGeneration>> {
    let row = sqlx::query_as::<_, MediaGenerationRow>(
        "SELECT id, kind, mode, provider, model, prompt, negative_prompt,
                aspect_ratio, resolution, duration_secs, status, progress,
                remote_task_id, output_urls_json, thumbnail_url, source_image_url,
                error_message, base_url_override, created_at, updated_at
         FROM media_generations
         WHERE id = ?1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;
    Ok(row.map(MediaGeneration::from))
}

pub async fn list_media_generations_from_pool(
    pool: &SqlitePool,
    kind: Option<&str>,
    limit: Option<i64>,
) -> AppResult<Vec<MediaGeneration>> {
    let clamped_limit = limit.unwrap_or(50).clamp(1, 200);
    let rows = match kind.map(str::trim).filter(|k| !k.is_empty()) {
        Some(k) => {
            sqlx::query_as::<_, MediaGenerationRow>(
                "SELECT id, kind, mode, provider, model, prompt, negative_prompt,
                        aspect_ratio, resolution, duration_secs, status, progress,
                        remote_task_id, output_urls_json, thumbnail_url, source_image_url,
                        error_message, base_url_override, created_at, updated_at
                 FROM media_generations
                 WHERE kind = ?1
                 ORDER BY created_at DESC
                 LIMIT ?2",
            )
            .bind(k)
            .bind(clamped_limit)
            .fetch_all(pool)
            .await?
        }
        None => {
            sqlx::query_as::<_, MediaGenerationRow>(
                "SELECT id, kind, mode, provider, model, prompt, negative_prompt,
                        aspect_ratio, resolution, duration_secs, status, progress,
                        remote_task_id, output_urls_json, thumbnail_url, source_image_url,
                        error_message, base_url_override, created_at, updated_at
                 FROM media_generations
                 ORDER BY created_at DESC
                 LIMIT ?1",
            )
            .bind(clamped_limit)
            .fetch_all(pool)
            .await?
        }
    };
    Ok(rows.into_iter().map(MediaGeneration::from).collect())
}

pub async fn update_media_generation_state(
    pool: &SqlitePool,
    item: &MediaGeneration,
) -> AppResult<()> {
    let output_urls_json = serde_json::to_string(&item.output_urls)?;
    sqlx::query(
        "UPDATE media_generations
         SET status = ?1,
             progress = ?2,
             output_urls_json = ?3,
             thumbnail_url = ?4,
             error_message = ?5,
             updated_at = ?6
         WHERE id = ?7",
    )
    .bind(&item.status)
    .bind(item.progress)
    .bind(&output_urls_json)
    .bind(&item.thumbnail_url)
    .bind(&item.error_message)
    .bind(item.updated_at)
    .bind(&item.id)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn delete_media_generation_from_pool(pool: &SqlitePool, id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM media_generations WHERE id = ?1")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

// ── Data URL Decoding & Safe File Export ────────────────────────────────────

fn base64_char_value(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' | b'-' => Some(62),
        b'/' | b'_' => Some(63),
        _ => None,
    }
}

/// 纯 Rust RFC 4648 Base64 解码器（兼容标准与 URL-Safe 字符集，忽略空白符）。
pub fn decode_base64(input: &str) -> AppResult<Vec<u8>> {
    let filtered: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();

    if filtered.is_empty() {
        return Ok(Vec::new());
    }
    if filtered.len() % 4 == 1 {
        return Err(AppError::InvalidInput("无效的 Base64 数据长度".to_string()));
    }

    let mut out = Vec::with_capacity((filtered.len() / 4) * 3 + 3);
    let mut idx = 0;
    while idx < filtered.len() {
        let remaining = filtered.len() - idx;
        let b0 = filtered[idx];
        let b1 = filtered[idx + 1];
        let b2 = if remaining > 2 { filtered[idx + 2] } else { b'=' };
        let b3 = if remaining > 3 { filtered[idx + 3] } else { b'=' };

        let v0 = base64_char_value(b0)
            .ok_or_else(|| AppError::InvalidInput("Base64 包含非法字符".to_string()))?;
        let v1 = base64_char_value(b1)
            .ok_or_else(|| AppError::InvalidInput("Base64 包含非法字符".to_string()))?;

        out.push((v0 << 2) | (v1 >> 4));

        if b2 != b'=' {
            let v2 = base64_char_value(b2)
                .ok_or_else(|| AppError::InvalidInput("Base64 包含非法字符".to_string()))?;
            out.push((v1 << 4) | (v2 >> 2));

            if b3 != b'=' {
                let v3 = base64_char_value(b3)
                    .ok_or_else(|| AppError::InvalidInput("Base64 包含非法字符".to_string()))?;
                out.push((v2 << 6) | v3);
            }
        } else if b3 != b'=' {
            return Err(AppError::InvalidInput("Base64 padding 非法".to_string()));
        }

        idx += 4;
    }

    Ok(out)
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_bytes(input: &str) -> Vec<u8> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    out
}

/// 解析 `data:<mime>[;charset=...][;base64],<payload>`，返回 `(bytes, mime_type)`。
pub fn decode_data_url(data_url: &str) -> AppResult<(Vec<u8>, String)> {
    let Some(rest) = data_url.strip_prefix("data:") else {
        return Err(AppError::InvalidInput("不是合法的 data URL".to_string()));
    };
    let Some((meta, payload)) = rest.split_once(',') else {
        return Err(AppError::InvalidInput("data URL 缺少逗号分隔符".to_string()));
    };

    let mut is_base64 = false;
    let mut mime = "application/octet-stream".to_string();
    for (idx, part) in meta.split(';').enumerate() {
        let token = part.trim();
        if idx == 0 && !token.is_empty() && !token.eq_ignore_ascii_case("base64") {
            mime = token.to_ascii_lowercase();
        } else if token.eq_ignore_ascii_case("base64") {
            is_base64 = true;
        }
    }

    let bytes = if is_base64 {
        decode_base64(payload)?
    } else {
        percent_decode_bytes(payload)
    };
    Ok((bytes, mime))
}

pub fn extension_for_mime(mime: &str) -> &'static str {
    let base = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match base.as_str() {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/svg+xml" => "svg",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "video/quicktime" => "mov",
        _ => "bin",
    }
}

/// 净化用户/调用方建议的文件名：防止目录穿越与非法字符，并自动补全安全后缀。
pub fn sanitize_download_filename(suggested_name: &str, default_ext: &str) -> String {
    let last_segment = suggested_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim();

    let mut cleaned = String::with_capacity(last_segment.len());
    for ch in last_segment.chars() {
        if matches!(
            ch,
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0'
        ) || ch.is_control()
        {
            cleaned.push('-');
        } else {
            cleaned.push(ch);
        }
    }
    let cleaned = cleaned.replace("..", "");
    let cleaned = cleaned.trim_start_matches('.').trim().to_string();

    let safe_base = if cleaned.is_empty() {
        format!("claw-media-{}", now_ms())
    } else {
        cleaned
    };

    let has_extension = safe_base
        .rsplit_once('.')
        .map(|(stem, ext)| {
            !stem.is_empty()
                && (2..=5).contains(&ext.len())
                && ext.bytes().all(|b| b.is_ascii_alphanumeric())
        })
        .unwrap_or(false);

    if has_extension || default_ext.is_empty() {
        safe_base
    } else {
        format!("{safe_base}.{default_ext}")
    }
}

fn unique_destination_path(dir: &Path, filename: &str) -> PathBuf {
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
    dir.join(format!("{stem}-{}.bin", now_ms()))
}

pub async fn save_media_to_dir(
    dir: &Path,
    url_or_data: &str,
    suggested_name: &str,
) -> AppResult<String> {
    let trimmed = url_or_data.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("媒体链接或数据为空".to_string()));
    }

    let (bytes, inferred_ext) = if trimmed.starts_with("data:") {
        let (bytes, mime) = decode_data_url(trimmed)?;
        (bytes, extension_for_mime(&mime).to_string())
    } else if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        let parsed = reqwest::Url::parse(trimmed)
            .map_err(|e| AppError::InvalidInput(format!("媒体下载链接无效: {e}")))?;
        let client = build_http_client()?;
        let resp = client
            .get(parsed.clone())
            .send()
            .await
            .map_err(|e| AppError::Other(format!("下载媒体失败: {e}")))?;
        if !resp.status().is_success() {
            return Err(AppError::Other(format!(
                "下载媒体返回 HTTP {}",
                resp.status()
            )));
        }
        let header_ext = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(extension_for_mime)
            .filter(|ext| *ext != "bin");
        let url_ext = parsed
            .path_segments()
            .and_then(|mut s| s.next_back())
            .and_then(|seg| seg.rsplit_once('.'))
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .filter(|ext| {
                (2..=5).contains(&ext.len()) && ext.bytes().all(|b| b.is_ascii_alphanumeric())
            });

        let bytes = resp
            .bytes()
            .await
            .map_err(|e| AppError::Other(format!("读取媒体字节流失败: {e}")))?
            .to_vec();
        let ext = header_ext
            .map(|s| s.to_string())
            .or(url_ext)
            .unwrap_or_else(|| "png".to_string());
        (bytes, ext)
    } else {
        return Err(AppError::InvalidInput(
            "仅支持 data: URL 或 http(s):// 媒体链接".to_string(),
        ));
    };

    tokio::fs::create_dir_all(dir).await?;
    let filename = sanitize_download_filename(suggested_name, &inferred_ext);
    let dest = unique_destination_path(dir, &filename);
    tokio::fs::write(&dest, &bytes).await?;
    Ok(dest.to_string_lossy().to_string())
}
