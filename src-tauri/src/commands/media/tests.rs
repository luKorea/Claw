use std::path::PathBuf;

use serde_json::json;
use sqlx::sqlite::SqlitePoolOptions;
use sqlx::SqlitePool;

use crate::db;

use super::types::resolve_media_provider_inner;
use super::*;

async fn setup_test_pool() -> SqlitePool {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    db::apply_migrations(&pool).await.unwrap();
    pool
}

fn make_record(id: &str, kind: &str, created_at: i64) -> MediaGeneration {
    MediaGeneration {
        id: id.to_string(),
        kind: kind.to_string(),
        mode: if kind == "image" { "t2i" } else { "t2v" }.to_string(),
        provider: "openai".to_string(),
        model: if kind == "image" {
            "gpt-image-1"
        } else {
            "sora-2"
        }
        .to_string(),
        prompt: "Architectural studio daylight".to_string(),
        negative_prompt: Some("blurry".to_string()),
        aspect_ratio: "16:9".to_string(),
        resolution: if kind == "image" { "2K" } else { "1080p" }.to_string(),
        duration_secs: if kind == "video" { Some(5) } else { None },
        status: if kind == "image" {
            "succeeded"
        } else {
            "running"
        }
        .to_string(),
        progress: if kind == "image" { 100 } else { 15 },
        remote_task_id: if kind == "video" {
            Some("task_123".to_string())
        } else {
            None
        },
        output_urls: if kind == "image" {
            vec!["data:image/png;base64,iVBORw0KGgo=".to_string()]
        } else {
            Vec::new()
        },
        thumbnail_url: None,
        source_image_url: None,
        error_message: None,
        base_url_override: if kind == "video" {
            Some("https://relay.example.com/v1".to_string())
        } else {
            None
        },
        created_at,
        updated_at: created_at,
    }
}

#[tokio::test]
async fn sqlite_media_generations_crud_and_filtering() {
    let pool = setup_test_pool().await;

    let img = make_record("m_img_1", "image", 1000);
    let vid = make_record("m_vid_1", "video", 2000);
    insert_media_generation(&pool, &img).await.unwrap();
    insert_media_generation(&pool, &vid).await.unwrap();

    let all = list_media_generations_from_pool(&pool, None, Some(10))
        .await
        .unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].id, "m_vid_1");
    assert_eq!(all[1].id, "m_img_1");

    let only_images = list_media_generations_from_pool(&pool, Some("image"), None)
        .await
        .unwrap();
    assert_eq!(only_images.len(), 1);
    assert_eq!(
        only_images[0].output_urls,
        vec!["data:image/png;base64,iVBORw0KGgo="]
    );

    // Update video record after poll
    let mut updated_vid = vid.clone();
    updated_vid.status = "succeeded".to_string();
    updated_vid.progress = 100;
    updated_vid.output_urls = vec!["https://cdn.example.com/demo.mp4".to_string()];
    updated_vid.updated_at = 3000;
    update_media_generation_state(&pool, &updated_vid)
        .await
        .unwrap();

    let fetched = get_media_generation_by_id(&pool, "m_vid_1")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(fetched.status, "succeeded");
    assert_eq!(fetched.progress, 100);
    assert_eq!(
        fetched.output_urls,
        vec!["https://cdn.example.com/demo.mp4".to_string()]
    );

    delete_media_generation_from_pool(&pool, "m_img_1")
        .await
        .unwrap();
    assert!(get_media_generation_by_id(&pool, "m_img_1")
        .await
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn resolves_openai_minimax_and_custom_provider_urls() {
    let pool = setup_test_pool().await;

    sqlx::query(
        "INSERT INTO api_keys (provider, api_key, storage, preview, updated_at)
         VALUES ('openai', 'sk-openai-1234', 'plain', 'sk-…1234', 1),
                ('minimaxi', 'sk-cp-5678', 'plain', 'sk-…5678', 1),
                ('custom:relay_1', 'sk-relay-9999', 'plain', '…9999', 1)",
    )
    .execute(&pool)
    .await
    .unwrap();

    sqlx::query(
        "INSERT INTO custom_providers
         (id, name, protocol, base_url, model_ids, selected_model_id, enabled,
          supports_thinking, supports_tools, stream_mode, created_at, updated_at)
         VALUES
         ('custom:relay_1', 'Relay', 'openai-compatible', 'https://relay.example.com/v1/chat/completions',
          '[\"flux-pro-1.1\"]', 'flux-pro-1.1', 1, 0, 0, 'auto', 1, 1)",
    )
    .execute(&pool)
    .await
    .unwrap();

    let openai = resolve_media_provider(&pool, "openai", None).await.unwrap();
    assert_eq!(openai.base_url, "https://api.openai.com/v1");
    assert_eq!(openai.api_key, "sk-openai-1234");

    let minimax = resolve_media_provider(&pool, "minimaxi", None)
        .await
        .unwrap();
    assert_eq!(minimax.base_url, "https://api.minimax.io/v1");
    assert!(is_minimax_image_target("minimaxi", "image-01"));
    assert!(is_minimax_video_target("openai", "MiniMax-Hailuo-02"));

    let custom = resolve_media_provider(&pool, "custom:relay_1", None)
        .await
        .unwrap();
    assert_eq!(custom.base_url, "https://relay.example.com/v1");
    assert_eq!(custom.api_key, "sk-relay-9999");

    // Built-in openai & minimaxi honor base_url_override and normalize it
    let openai_override = resolve_media_provider(&pool, "openai", Some("https://llm.quwork.cn/"))
        .await
        .unwrap();
    assert_eq!(openai_override.base_url, "https://llm.quwork.cn/v1");
    assert_eq!(openai_override.api_key, "sk-openai-1234");

    let minimax_override = resolve_media_provider(
        &pool,
        "minimaxi",
        Some("https://api.minimaxi.com/v1/chat/completions"),
    )
    .await
    .unwrap();
    assert_eq!(minimax_override.base_url, "https://api.minimaxi.com/v1");
    assert_eq!(minimax_override.api_key, "sk-cp-5678");

    // Blank override falls back to official default URL
    let blank_override = resolve_media_provider(&pool, "openai", Some("   "))
        .await
        .unwrap();
    assert_eq!(blank_override.base_url, "https://api.openai.com/v1");

    // Invalid non-https override is rejected
    assert!(resolve_media_provider(
        &pool,
        "openai",
        Some("http://remote-insecure.example.com/v1")
    )
    .await
    .is_err());

    // Root gateway without /v1 gets normalized to /v1
    assert_eq!(
        normalize_media_base_url("https://gateway.example.com/").unwrap(),
        "https://gateway.example.com/v1"
    );
    assert!(normalize_media_base_url("http://remote-insecure.example.com/v1").is_err());
    assert!(normalize_media_base_url("http://localhost:8080").is_ok());
}

#[test]
fn custom_providers_are_never_routed_to_minimax_native_endpoints() {
    assert!(!is_minimax_image_target("custom:relay_1", "image-01"));
    assert!(!is_minimax_image_target(" custom:quwork ", "image-01-live"));
    assert!(!is_minimax_video_target(
        "custom:relay_1",
        "MiniMax-Hailuo-02"
    ));
    assert!(!is_minimax_video_target(
        " custom:quwork ",
        "minimax-hailuo-2.3"
    ));

    // Built-in minimaxi and non-custom providers keep native MiniMax detection
    assert!(is_minimax_image_target("minimaxi", "image-01"));
    assert!(is_minimax_image_target("minimaxi", "any-model"));
    assert!(is_minimax_image_target("openai", "image-01-live"));
    assert!(!is_minimax_image_target("openai", "gpt-image-1"));

    assert!(is_minimax_video_target("minimaxi", "MiniMax-Hailuo-02"));
    assert!(is_minimax_video_target("minimaxi", "any-video"));
    assert!(is_minimax_video_target("openai", "MiniMax-Hailuo-02"));
    assert!(!is_minimax_video_target("openai", "sora-2"));
}

#[test]
fn should_try_next_video_endpoint_respects_auth_billing_and_route_mismatches() {
    // Auth, billing, quota, and rate-limit errors must never retry another endpoint
    assert!(!should_try_next_video_endpoint(401, "Unauthorized"));
    assert!(!should_try_next_video_endpoint(402, "Insufficient Balance"));
    assert!(!should_try_next_video_endpoint(403, "Forbidden"));
    assert!(!should_try_next_video_endpoint(429, "Too Many Requests"));
    assert!(!should_try_next_video_endpoint(
        400,
        "上游返回 HTTP 400: insufficient quota for model"
    ));
    assert!(!should_try_next_video_endpoint(
        500,
        "Upstream balance depleted"
    ));
    assert!(!should_try_next_video_endpoint(
        400,
        "invalid_api_key provided"
    ));
    assert!(!should_try_next_video_endpoint(
        500,
        "rate_limit reached on upstream"
    ));
    assert!(!should_try_next_video_endpoint(400, "Unauthorized token"));

    // Missing routes and route/schema/upstream-distributor mismatches retry next route
    assert!(should_try_next_video_endpoint(404, "Not Found"));
    assert!(should_try_next_video_endpoint(405, "Method Not Allowed"));
    assert!(should_try_next_video_endpoint(501, "Not Implemented"));
    assert!(should_try_next_video_endpoint(
        418,
        "Invalid URL (POST /v1/video/generations)"
    ));
    assert!(should_try_next_video_endpoint(
        418,
        "Unrecognized request URL"
    ));
    assert!(should_try_next_video_endpoint(
        400,
        "invalid field for /v1/video/generations"
    ));
    assert!(should_try_next_video_endpoint(422, "unprocessable entity"));
    assert!(should_try_next_video_endpoint(
        500,
        "channel distributor mismatch on /v1/video/generations"
    ));
    assert!(should_try_next_video_endpoint(502, "Bad Gateway"));
    assert!(should_try_next_video_endpoint(503, "Service Unavailable"));

    // Non-retryable unrelated client errors stay false
    assert!(!should_try_next_video_endpoint(413, "Payload Too Large"));
}

#[test]
fn media_inputs_deserialize_optional_base_url_override() {
    let img_without: GenerateImageInput = serde_json::from_value(json!({
        "provider": "openai",
        "model": "gpt-image-1",
        "mode": "t2i",
        "prompt": "hello",
        "aspectRatio": "1:1",
        "resolution": "1K"
    }))
    .unwrap();
    assert!(img_without.base_url_override.is_none());

    let img_with: GenerateImageInput = serde_json::from_value(json!({
        "provider": "openai",
        "model": "gpt-image-1",
        "mode": "t2i",
        "prompt": "hello",
        "aspectRatio": "1:1",
        "resolution": "1K",
        "baseUrlOverride": "https://llm.quwork.cn"
    }))
    .unwrap();
    assert_eq!(
        img_with.base_url_override.as_deref(),
        Some("https://llm.quwork.cn")
    );

    let vid_with: GenerateVideoInput = serde_json::from_value(json!({
        "provider": "openai",
        "model": "sora-2",
        "mode": "t2v",
        "prompt": "hello",
        "aspectRatio": "16:9",
        "resolution": "720p",
        "baseUrlOverride": "https://llm.quwork.cn/v1"
    }))
    .unwrap();
    assert_eq!(
        vid_with.base_url_override.as_deref(),
        Some("https://llm.quwork.cn/v1")
    );
}

#[test]
fn maps_aspect_ratio_and_resolution_to_standard_sizes() {
    assert_eq!(
        map_openai_image_size("1:1", "1K", "gpt-image-1"),
        "1024x1024"
    );
    assert_eq!(
        map_openai_image_size("16:9", "1K", "gpt-image-1"),
        "1536x1024"
    );
    assert_eq!(
        map_openai_image_size("16:9", "2K", "gpt-image-1"),
        "1536x1024"
    );
    assert_eq!(
        map_openai_image_size("9:16", "1K", "gpt-image-1"),
        "1024x1536"
    );
    assert_eq!(
        map_openai_image_size("9:16", "2K", "gpt-image-1"),
        "1024x1536"
    );
    assert_eq!(
        map_openai_image_size("3:4", "1K", "gpt-image-1"),
        "1024x1536"
    );
    assert_eq!(
        map_openai_image_size("21:9", "1K", "gpt-image-1"),
        "1536x1024"
    );
    assert_eq!(
        map_openai_image_size("16:9", "2K", "gpt-image-2.5"),
        "1536x1024"
    );
    assert_eq!(map_openai_image_size("4:3", "1K", "dall-e-3"), "1792x1024");
    assert_eq!(map_openai_image_size("16:9", "2K", "dall-e-3"), "1792x1024");
    assert_eq!(map_openai_image_size("9:16", "2K", "dall-e-3"), "1024x1792");
    assert_eq!(map_openai_image_size("16:9", "2K", "flux-pro"), "1792x1024");
    assert_eq!(normalize_minimax_aspect_ratio("21:9"), "21:9");
    assert_eq!(normalize_minimax_aspect_ratio("weird"), "1:1");
    assert_eq!(normalize_minimax_duration(5), 6);
    assert_eq!(normalize_minimax_duration(8), 10);
    assert_eq!(normalize_minimax_duration(10), 10);
    assert_eq!(normalize_minimax_duration(15), 10);
    assert_eq!(normalize_minimax_resolution("1080p"), "1080P");
    assert_eq!(normalize_minimax_resolution("720p"), "768P");
}

#[test]
fn normalizes_relaxed_video_durations_per_model_family() {
    // MiniMax Hailuo native target safely maps to 6s / 10s
    assert_eq!(
        normalize_video_duration_for_target("minimaxi", "MiniMax-Hailuo-02", 5),
        6
    );
    assert_eq!(
        normalize_video_duration_for_target("minimaxi", "MiniMax-Hailuo-02", 8),
        10
    );
    assert_eq!(
        normalize_video_duration_for_target("minimaxi", "MiniMax-Hailuo-02", 10),
        10
    );
    assert_eq!(
        normalize_video_duration_for_target("minimaxi", "MiniMax-Hailuo-02", 15),
        10
    );
    assert_eq!(
        normalize_video_duration_for_target("openai", "minimax-hailuo-2.3", 15),
        10
    );

    // Wan / Kling / Seedance / Sora-2 / Veo-3 / custom relays pass through 5/8/10/15s and clamp 3..=30
    for (provider, model) in [
        ("openai", "wan3.0-video"),
        ("openai", "kling-v2-master"),
        ("openai", "seedance-1.0-pro"),
        ("openai", "sora-2"),
        ("openai", "veo-3"),
        ("custom:relay_1", "MiniMax-Hailuo-02"),
        ("custom:relay_1", "sora-2"),
    ] {
        assert_eq!(normalize_video_duration_for_target(provider, model, 1), 3);
        assert_eq!(normalize_video_duration_for_target(provider, model, 5), 5);
        assert_eq!(normalize_video_duration_for_target(provider, model, 8), 8);
        assert_eq!(normalize_video_duration_for_target(provider, model, 10), 10);
        assert_eq!(normalize_video_duration_for_target(provider, model, 15), 15);
        assert_eq!(normalize_video_duration_for_target(provider, model, 45), 30);
    }
}

#[test]
fn builds_valid_multipart_body_for_openai_image_edits() {
    let (ct, body) = build_openai_image_edits_multipart(&OpenAiImageEditMultipart {
        boundary: "TestBound",
        model: "gpt-image-1",
        prompt: "make it sunny",
        count: 1,
        size: "1536x1024",
        image_bytes: b"\x89PNG",
        image_mime: "image/png",
        image_filename: "source.png",
    });
    assert_eq!(ct, "multipart/form-data; boundary=TestBound");
    let text = String::from_utf8_lossy(&body);
    assert!(text.contains("name=\"model\"\r\n\r\ngpt-image-1"));
    assert!(text.contains("name=\"size\"\r\n\r\n1536x1024"));
    assert!(text.contains("name=\"image\"; filename=\"source.png\""));
    assert!(text.contains("Content-Type: image/png"));
    assert!(text.ends_with("--TestBound--\r\n"));
}

#[tokio::test]
async fn persists_base_url_override_and_normalizes_api_key_in_sqlite() {
    let pool = setup_test_pool().await;
    sqlx::query(
        "INSERT INTO api_keys (provider, api_key, storage, preview, updated_at)
         VALUES ('openai', '  Bearer sk-norm-9999  ', 'plain', 'sk-…9999', 1)",
    )
    .execute(&pool)
    .await
    .unwrap();

    let resolved = resolve_media_provider(&pool, "openai", None).await.unwrap();
    assert_eq!(resolved.api_key, "sk-norm-9999");

    let vid = make_record("m_vid_persist", "video", 5000);
    insert_media_generation(&pool, &vid).await.unwrap();
    let loaded = get_media_generation_by_id(&pool, "m_vid_persist")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        loaded.base_url_override.as_deref(),
        Some("https://relay.example.com/v1")
    );
}

#[tokio::test]
async fn resolves_encrypted_enc_v1_api_key_for_media_provider() {
    let pool = setup_test_pool().await;
    let dir = tempfile::tempdir().unwrap();
    let master_key =
        crate::commands::settings::load_or_create_master_key_at(&dir.path().join("claw.master.key"))
            .unwrap();

    crate::commands::settings::write_api_key_to_pool_with_key(
        &pool,
        "openai",
        "Bearer sk-media-enc-4321",
        &master_key,
    )
    .await
    .unwrap();

    let resolved = resolve_media_provider_inner(&pool, "openai", None, Some(&master_key))
        .await
        .unwrap();
    assert_eq!(resolved.api_key, "sk-media-enc-4321");
}

#[test]
fn parses_openai_and_minimax_media_payloads() {
    let oai_b64 = json!({ "data": [{ "b64_json": "aGVsbG8=" }] });
    assert_eq!(
        parse_openai_image_outputs(&oai_b64).unwrap(),
        vec!["data:image/png;base64,aGVsbG8=".to_string()]
    );

    let mm_urls = json!({
        "base_resp": { "status_code": 0, "status_msg": "success" },
        "data": { "image_urls": ["https://minimax.example/1.png"] }
    });
    assert_eq!(
        parse_minimax_image_outputs(&mm_urls).unwrap(),
        vec!["https://minimax.example/1.png".to_string()]
    );

    let mm_video_submit = json!({
        "task_id": "mm_task_42",
        "base_resp": { "status_code": 0, "status_msg": "success" }
    });
    assert_eq!(
        parse_video_submit_response(&mm_video_submit, true).unwrap(),
        VideoSubmitOutcome::AsyncTask {
            task_id: "mm_task_42".to_string()
        }
    );

    let oai_video_done = json!({
        "status": "completed",
        "video_url": "https://cdn.example.com/out.mp4",
        "thumbnail_url": "https://cdn.example.com/thumb.jpg"
    });
    let polled = parse_video_poll_response(&oai_video_done, false, 40);
    assert_eq!(polled.status, "succeeded");
    assert_eq!(polled.progress, 100);
    assert_eq!(
        polled.output_urls,
        vec!["https://cdn.example.com/out.mp4".to_string()]
    );

    // NewAPI / QuWork /v1/videos/{id} completed payload with metadata.url
    let quwork_done = json!({
        "id": "task_123",
        "status": "completed",
        "progress": 100,
        "metadata": { "url": "https://oss.example.com/wan3.mp4" }
    });
    let polled_qw = parse_video_poll_response(&quwork_done, false, 30);
    assert_eq!(polled_qw.status, "succeeded");
    assert_eq!(
        polled_qw.output_urls,
        vec!["https://oss.example.com/wan3.mp4"]
    );

    // NewAPI /v1/video/generations/{id} IN_PROGRESS with "30%" string & FAILURE with JSON result_url
    let newapi_progress = json!({
        "code": "success",
        "data": { "status": "IN_PROGRESS", "progress": "30%" }
    });
    let polled_prog = parse_video_poll_response(&newapi_progress, false, 10);
    assert_eq!(polled_prog.status, "running");
    assert_eq!(polled_prog.progress, 30);

    let newapi_failure = json!({
        "code": "success",
        "data": {
            "status": "FAILURE",
            "fail_reason": "Image resolution must be at least 240x240",
            "result_url": "{\"error\":{\"message\":\"bad\"}}"
        }
    });
    let polled_fail = parse_video_poll_response(&newapi_failure, false, 30);
    assert_eq!(polled_fail.status, "failed");
    assert!(polled_fail.output_urls.is_empty());
    assert!(polled_fail
        .error_message
        .as_deref()
        .unwrap()
        .contains("240x240"));

    assert!(is_wan3_video_model("wan3.0-video"));
    assert!(!is_wan3_video_model("sora-2"));

    assert_eq!(
        map_video_size_for_model("wan3.0-video", "16:9", "480p"),
        "480P"
    );
    assert_eq!(
        map_video_size_for_model("wan3.0-video", "16:9", "720p"),
        "720P"
    );
    assert_eq!(
        map_video_size_for_model("wan3.0-video", "16:9", "1080p"),
        "1080P"
    );
    assert_eq!(
        map_video_size_for_model("wan3.0-video", "9:16", "auto"),
        "720P"
    );
    assert_eq!(
        map_video_size_for_model("MiniMax-H3", "16:9", "720p"),
        "1280x720"
    );
    assert_eq!(
        map_video_size_for_model("sora-2", "16:9", "1080p"),
        "1920x1080"
    );

    let mut preferred: Option<String> = None;
    record_video_route_error(
        &mut preferred,
        400,
        "上游返回 HTTP 400: Wan3 size must be 480P, 720P, or 1080P",
    );
    record_video_route_error(
        &mut preferred,
        404,
        "上游返回 HTTP 404: Invalid URL (POST /v1/videos/generations)",
    );
    assert_eq!(
        preferred.as_deref(),
        Some("上游返回 HTTP 400: Wan3 size must be 480P, 720P, or 1080P")
    );
}

#[tokio::test]
async fn decodes_data_urls_sanitizes_filenames_and_saves_to_disk() {
    // Base64 decoding
    let (raw_png, mime_png) = decode_data_url("data:image/png;base64,aGVsbG8=").unwrap();
    assert_eq!(raw_png, b"hello");
    assert_eq!(mime_png, "image/png");

    // UTF-8 percent-encoded SVG decoding
    let (raw_svg, mime_svg) =
        decode_data_url("data:image/svg+xml;charset=utf-8,%3Csvg%3Eok%3C%2Fsvg%3E").unwrap();
    assert_eq!(raw_svg, b"<svg>ok</svg>");
    assert_eq!(mime_svg, "image/svg+xml");

    // Filename sanitization prevents path traversal
    assert_eq!(
        sanitize_download_filename("../../etc/passwd", "png"),
        "passwd.png"
    );
    assert_eq!(
        sanitize_download_filename("my:art*01", "svg"),
        "my-art-01.svg"
    );

    // Saving to temp directory
    let dir = tempfile::tempdir().unwrap();
    let saved_path = save_media_to_dir(
        dir.path(),
        "data:image/png;base64,aGVsbG8=",
        "../unsafe/studio-shot",
    )
    .await
    .unwrap();
    let path = PathBuf::from(&saved_path);
    assert!(path.starts_with(dir.path()));
    assert_eq!(
        path.file_name().unwrap().to_str().unwrap(),
        "studio-shot.png"
    );
    assert_eq!(std::fs::read(&path).unwrap(), b"hello");

    // Duplicate filename gets numeric suffix instead of overwriting
    let saved_second = save_media_to_dir(
        dir.path(),
        "data:image/png;base64,d29ybGQ=",
        "studio-shot.png",
    )
    .await
    .unwrap();
    let second_path = PathBuf::from(&saved_second);
    assert_eq!(
        second_path.file_name().unwrap().to_str().unwrap(),
        "studio-shot-1.png"
    );
    assert_eq!(std::fs::read(&second_path).unwrap(), b"world");
}
