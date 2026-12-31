//! Real live end-to-end tests against an OpenAI/Anthropic-compatible relay.
//!
//! Strictly opt-in (`#[ignore]`): requires runtime environment variables
//! `CLAW_E2E_BASE_URL` and `CLAW_E2E_API_KEY`. No secrets are ever persisted
//! in source files or outside ephemeral `tempfile::TempDir` directories.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde_json::json;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

use crate::commands::conversation::{
    create_conversation, get_usage_analytics, save_message, search_messages, NewConversation,
    NewMessage,
};
use crate::commands::custom_provider::{
    create_custom_provider, list_custom_provider_models, list_custom_providers,
    test_custom_provider_chat, CustomProviderChatTestInput, CustomProviderConfigInput,
    CustomProviderModelsInput, CustomProviderProtocol, CustomProviderStreamMode,
};
use crate::commands::media::{
    generate_image, generate_video, list_media_generations, poll_video_generation,
    save_media_to_dir, GenerateImageInput, GenerateVideoInput,
};
use crate::commands::tool::{
    edit_file_patch, find_files, grep_search, list_file_checkpoints, read_file_tree,
    revert_file_checkpoint, EditFilePatchInput, FindFilesInput, GrepSearchInput,
};
use crate::commands::workstation::{
    create_knowledge_base, create_workspace, ingest_kb_paths, list_artifacts, list_local_skills,
    list_memories, load_workspace_context, record_automation_run, save_artifact, save_memory,
    search_knowledge_base, upsert_automation, ArtifactInput, AutomationInput, AutomationRunInput,
    MemoryInput, WorkspaceInput,
};
use crate::db;

fn require_live_env() -> (String, String) {
    let base_url = std::env::var("CLAW_E2E_BASE_URL")
        .expect("CLAW_E2E_BASE_URL must be set for ignored live E2E test");
    let api_key = std::env::var("CLAW_E2E_API_KEY")
        .expect("CLAW_E2E_API_KEY must be set for ignored live E2E test");
    assert!(!base_url.trim().is_empty(), "CLAW_E2E_BASE_URL is empty");
    assert!(!api_key.trim().is_empty(), "CLAW_E2E_API_KEY is empty");
    (base_url, api_key)
}

async fn init_isolated_db() -> tempfile::TempDir {
    let dir = tempfile::tempdir().expect("tempdir for isolated E2E sqlite");
    let db_path = dir.path().join("claw-e2e.db");
    let url = format!("sqlite://{}?mode=rwc", db_path.display());
    let opts: SqliteConnectOptions = url
        .parse::<SqliteConnectOptions>()
        .unwrap()
        .create_if_missing(true)
        .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
        .busy_timeout(Duration::from_secs(5));
    let pool = SqlitePoolOptions::new()
        .max_connections(4)
        .connect_with(opts)
        .await
        .expect("connect isolated sqlite");
    db::apply_migrations(&pool).await.expect("apply migrations");
    db::set_test_pool(pool);
    dir
}

#[tokio::test]
#[ignore = "live relay E2E test; set CLAW_E2E_BASE_URL and CLAW_E2E_API_KEY"]
async fn full_claw_2_backend_live_e2e() {
    let (base_url, api_key) = require_live_env();
    let _db_dir = init_isolated_db().await;
    let pool = db::pool().expect("test pool initialized");
    let out_dir = std::env::var("CLAW_E2E_ARTIFACT_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir().join("claw-e2e-out"));
    std::fs::create_dir_all(&out_dir).expect("create artifact output dir");

    println!("=== [RUST E2E 1] Remote Model Discovery (list_custom_provider_models) ===");
    let t0 = Instant::now();
    let models_input: CustomProviderModelsInput = serde_json::from_value(json!({
        "protocol": "openai-compatible",
        "baseUrl": base_url,
        "apiKey": api_key,
    }))
    .unwrap();
    let models = list_custom_provider_models(models_input)
        .await
        .expect("list_custom_provider_models failed");
    println!(
        "PASS [Models]: discovered {} models in {}ms (sample: {:?})",
        models.len(),
        t0.elapsed().as_millis(),
        &models[..models.len().min(6)]
    );
    assert!(models.len() >= 10, "expected >= 10 models from relay");

    println!("\n=== [RUST E2E 2] Custom Provider CRUD + API Key Persistence ===");
    let provider_id = "custom:quwork_live_e2e";
    let create_input: CustomProviderConfigInput = serde_json::from_value(json!({
        "id": provider_id,
        "name": "QuWork Live E2E",
        "protocol": "openai-compatible",
        "baseUrl": base_url,
        "modelIds": models,
        "selectedModelId": "qwen3.8-flash",
        "supportsThinking": true,
        "supportsTools": true,
        "streamMode": "auto"
    }))
    .unwrap();
    let _created = create_custom_provider(create_input)
        .await
        .expect("create_custom_provider failed");
    sqlx::query(
        "INSERT OR REPLACE INTO api_keys (provider, api_key, storage, preview, updated_at)
         VALUES (?1, ?2, 'plain', 'sk-***e2e', ?3)",
    )
    .bind(provider_id)
    .bind(&api_key)
    .bind(chrono::Utc::now().timestamp_millis())
    .execute(&pool)
    .await
    .expect("save api key into temp sqlite");
    let listed = list_custom_providers().await.expect("list_custom_providers");
    assert_eq!(listed.len(), 1);
    println!("PASS [Provider CRUD]: stored custom provider + key in isolated SQLite");

    println!("\n=== [RUST E2E 3] Connectivity Check (OpenAI + Anthropic Protocols) ===");
    for (label, proto) in [
        ("openai-compatible", CustomProviderProtocol::OpenAiCompatible),
        (
            "anthropic-compatible",
            CustomProviderProtocol::AnthropicCompatible,
        ),
    ] {
        let t = Instant::now();
        let chat_input: CustomProviderChatTestInput = serde_json::from_value(json!({
            "protocol": proto,
            "streamMode": CustomProviderStreamMode::Auto,
            "baseUrl": base_url,
            "apiKey": api_key,
            "model": "qwen3.8-flash",
        }))
        .unwrap();
        let res = test_custom_provider_chat(chat_input)
            .await
            .unwrap_or_else(|e| panic!("test_custom_provider_chat ({label}) failed: {e}"));
        let serialized = serde_json::to_value(&res).unwrap();
        println!(
            "PASS [Chat Test {label}]: {}ms -> {}",
            t.elapsed().as_millis(),
            serialized
        );
        assert_eq!(serialized["hasText"], json!(true));
    }

    println!("\n=== [RUST E2E 4] Workspace + File Tools + Patch Checkpoint + Rollback ===");
    let ws_dir = tempfile::tempdir().expect("temp workspace dir");
    let ws_root = ws_dir.path().to_string_lossy().to_string();
    std::fs::write(
        ws_dir.path().join("AGENTS.md"),
        "# Test Rules\nAlways keep strict TypeScript.\n",
    )
    .unwrap();
    let sample_file = ws_dir.path().join("app.ts");
    let original_content = "export const VERSION = '1.0.0';\nexport const FEATURE = 'alpha';\n";
    std::fs::write(&sample_file, original_content).unwrap();

    let ws = create_workspace(WorkspaceInput {
        name: "Live E2E Workspace".to_string(),
        root_path: ws_root.clone(),
        default_model: Some(format!("{provider_id}/qwen3.8-flash")),
        approval_mode: Some("workspace-auto".to_string()),
    })
    .await
    .expect("create_workspace");
    let ws_ctx = load_workspace_context(ws.id.clone())
        .await
        .expect("load_workspace_context");
    assert_eq!(ws_ctx.rules_files.len(), 1);

    let tree = read_file_tree(ws_root.clone(), Some(3))
        .await
        .expect("read_file_tree");
    assert!(tree.len() >= 2);
    let found = find_files(FindFilesInput {
        pattern: "*.ts".to_string(),
        root_path: ws_root.clone(),
        max_results: Some(20),
    })
    .await
    .expect("find_files");
    assert_eq!(found.files.len(), 1);

    let grep = grep_search(GrepSearchInput {
        pattern: "VERSION".to_string(),
        root_path: ws_root.clone(),
        glob: None,
        case_sensitive: Some(true),
        max_results: Some(10),
    })
    .await
    .expect("grep_search");
    assert_eq!(grep.matches.len(), 1);

    let conv = create_conversation(NewConversation {
        title: "Live E2E Session".to_string(),
        model: format!("{provider_id}/qwen3.8-flash"),
        system_prompt: None,
        thinking_enabled: true,
        thinking_budget: Some(8192),
        workspace_id: Some(ws.id.clone()),
        agent_profile_id: None,
        approval_mode: Some("ask".to_string()),
        pinned: Some(0),
        tags: None,
    })
    .await
    .expect("create_conversation");

    let patch_res = edit_file_patch(EditFilePatchInput {
        path: sample_file.to_string_lossy().to_string(),
        target: "1.0.0".to_string(),
        replacement: "2.0.0".to_string(),
        replace_all: false,
        workspace_root: Some(ws_root.clone()),
        conversation_id: Some(conv.id.clone()),
        message_id: Some("msg_e2e_1".to_string()),
        tool_use_id: Some("tu_e2e_1".to_string()),
    })
    .await
    .expect("edit_file_patch");
    assert!(patch_res.diff.contains("-export const VERSION = '1.0.0';"));
    assert!(patch_res.diff.contains("+export const VERSION = '2.0.0';"));
    assert!(std::fs::read_to_string(&sample_file).unwrap().contains("2.0.0"));

    let cps = list_file_checkpoints(conv.id.clone())
        .await
        .expect("list_file_checkpoints");
    assert_eq!(cps.len(), 1);
    let rev = revert_file_checkpoint(patch_res.checkpoint_id.clone())
        .await
        .expect("revert_file_checkpoint");
    assert!(rev.restored);
    assert_eq!(std::fs::read_to_string(&sample_file).unwrap(), original_content);
    println!("PASS [Workspace + Patch + Checkpoint Revert]: unified diff verified & exact bytes restored");

    println!("\n=== [RUST E2E 5] Hybrid RAG + Memory + Artifacts + Skills + FTS5 + Analytics + Automations ===");
    let kb_doc = ws_dir.path().join("claw-handbook.md");
    std::fs::write(
        &kb_doc,
        "# Claw 2.0 Architecture\n\nClaw 2.0 supports Wan3.0 video generation via metadata.input.media and SQLite FTS5 hybrid RAG retrieval.\n",
    )
    .unwrap();
    let kb = create_knowledge_base(
        "E2E KB".to_string(),
        "Live E2E Knowledge Base".to_string(),
        Some("local-hybrid-fts5".to_string()),
    )
    .await
    .expect("create_knowledge_base");
    let docs = ingest_kb_paths(kb.id.clone(), vec![kb_doc.to_string_lossy().to_string()])
        .await
        .expect("ingest_kb_paths");
    assert_eq!(docs.len(), 1);
    let hits = search_knowledge_base(vec![kb.id.clone()], "Wan3.0 metadata".to_string(), Some(5))
        .await
        .expect("search_knowledge_base");
    assert!(!hits.is_empty(), "expected RAG hit for Wan3.0 metadata");

    let mem = save_memory(MemoryInput {
        scope: "workspace".to_string(),
        workspace_id: Some(ws.id.clone()),
        category: "decision".to_string(),
        content: "Prefer qwen-image-2.0 for fast T2I and wan3.0-video for video studio.".to_string(),
        source_conversation_id: Some(conv.id.clone()),
        enabled: true,
        pinned: false,
    })
    .await
    .expect("save_memory");
    assert_eq!(list_memories(Some(ws.id.clone())).await.unwrap().len(), 1);
    assert!(!mem.id.is_empty());

    let art = save_artifact(ArtifactInput {
        id: None,
        conversation_id: conv.id.clone(),
        message_id: Some("msg_e2e_1".to_string()),
        title: "E2E Architecture Diagram".to_string(),
        kind: "mermaid".to_string(),
        language: Some("mermaid".to_string()),
        content: "flowchart LR\n  A[Claw 2.0] --> B[llm.quwork.cn]".to_string(),
        version: None,
    })
    .await
    .expect("save_artifact");
    assert_eq!(list_artifacts(conv.id.clone()).await.unwrap().len(), 1);
    assert_eq!(art.version, 1);

    let skills = list_local_skills(Some(ws_root.clone()))
        .await
        .expect("list_local_skills");
    println!("PASS [Skills Scanner]: discovered {} local SKILL.md skills", skills.len());

    save_message(NewMessage {
        id: "msg_e2e_u1".to_string(),
        conversation_id: conv.id.clone(),
        parent_id: None,
        role: "user".to_string(),
        content: json!([{"type": "text", "text": "验证全栈工作站中文全文检索与用量统计"}]).to_string(),
        thinking: None,
        tool_calls: None,
        tool_results: None,
        model: None,
        usage: None,
        attachments: None,
    })
    .await
    .expect("save_message user");
    save_message(NewMessage {
        id: "msg_e2e_a1".to_string(),
        conversation_id: conv.id.clone(),
        parent_id: Some("msg_e2e_u1".to_string()),
        role: "assistant".to_string(),
        content: json!([{"type": "text", "text": "已完成全链路校验"}]).to_string(),
        thinking: Some("分析完成".to_string()),
        tool_calls: None,
        tool_results: None,
        model: Some(format!("{provider_id}/qwen3.8-flash")),
        usage: Some(json!({"input_tokens": 322, "output_tokens": 53, "reasoning_tokens": 28}).to_string()),
        attachments: None,
    })
    .await
    .expect("save_message assistant");

    let fts_hits = search_messages("全文检索".to_string(), Some(10))
        .await
        .expect("search_messages");
    assert!(!fts_hits.is_empty(), "expected CJK FTS5 search hit");
    let analytics = get_usage_analytics(Some(7))
        .await
        .expect("get_usage_analytics");
    assert_eq!(analytics.total_input_tokens, 322);
    assert_eq!(analytics.total_output_tokens, 53);

    let auto_task = upsert_automation(AutomationInput {
        id: None,
        name: "E2E Daily Check".to_string(),
        cron_expr: "0 9 * * *".to_string(),
        prompt: "Check repo health".to_string(),
        workspace_id: Some(ws.id.clone()),
        agent_profile_id: None,
        model: Some(format!("{provider_id}/qwen3.8-flash")),
        enabled: true,
    })
    .await
    .expect("upsert_automation");
    let auto_run = record_automation_run(AutomationRunInput {
        id: None,
        automation_id: auto_task.id.clone(),
        status: "success".to_string(),
        started_at: None,
        finished_at: None,
        summary: Some("E2E OK".to_string()),
        conversation_id: Some(conv.id.clone()),
        error_message: None,
    })
    .await
    .expect("record_automation_run");
    assert_eq!(auto_run.status, "success");
    println!(
        "PASS [RAG + Memory + Artifacts + FTS5 + Analytics + Automations]: KB hits={}, FTS hits={}, total_in={}, total_out={}",
        hits.len(),
        fts_hits.len(),
        analytics.total_input_tokens,
        analytics.total_output_tokens
    );

    println!("\n=== [RUST E2E 6] AI Image Studio — T2I (qwen-image-2.0) + Disk Export ===");
    let t_img = Instant::now();
    let t2i = generate_image(GenerateImageInput {
        provider: provider_id.to_string(),
        model: "qwen-image-2.0".to_string(),
        mode: "t2i".to_string(),
        prompt: "Minimalist architectural cobalt glass pavilion beside calm mirror pool at golden twilight, studio photography".to_string(),
        negative_prompt: Some("text, watermark, blurry".to_string()),
        aspect_ratio: "16:9".to_string(),
        resolution: "1K".to_string(),
        count: 1,
        source_image_data_url: None,
        strength: None,
        base_url_override: None,
    })
    .await
    .expect("generate_image t2i command");
    assert_eq!(
        t2i.status, "succeeded",
        "qwen-image-2.0 T2I failed: {:?}",
        t2i.error_message
    );
    assert!(!t2i.output_urls.is_empty());
    let saved_t2i = save_media_to_dir(&out_dir, &t2i.output_urls[0], "e2e-qwen-image-t2i.png")
        .await
        .expect("save_media_to_dir t2i");
    let t2i_bytes = std::fs::read(&saved_t2i).expect("read saved t2i png");
    assert!(t2i_bytes.starts_with(b"\x89PNG\r\n\x1a\n"), "valid PNG magic bytes");
    println!(
        "PASS [Image T2I qwen-image-2.0]: {}ms, saved {} ({} bytes)",
        t_img.elapsed().as_millis(),
        saved_t2i,
        t2i_bytes.len()
    );

    println!("\n=== [RUST E2E 7] AI Image Studio — I2I (qwen-image-2.0 using generated image URL) ===");
    let t_i2i = Instant::now();
    let i2i = generate_image(GenerateImageInput {
        provider: provider_id.to_string(),
        model: "qwen-image-2.0".to_string(),
        mode: "i2i".to_string(),
        prompt: "Same architectural pavilion under crisp snowy winter dawn with warm interior glow".to_string(),
        negative_prompt: Some("watermark, distorted".to_string()),
        aspect_ratio: "16:9".to_string(),
        resolution: "1K".to_string(),
        count: 1,
        source_image_data_url: Some(t2i.output_urls[0].clone()),
        strength: Some(0.65),
        base_url_override: None,
    })
    .await
    .expect("generate_image i2i command");
    assert_eq!(
        i2i.status, "succeeded",
        "qwen-image-2.0 I2I failed: {:?}",
        i2i.error_message
    );
    let saved_i2i = save_media_to_dir(&out_dir, &i2i.output_urls[0], "e2e-qwen-image-i2i.png")
        .await
        .expect("save_media_to_dir i2i");
    let i2i_bytes = std::fs::read(&saved_i2i).expect("read saved i2i png");
    assert!(i2i_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
    println!(
        "PASS [Image I2I qwen-image-2.0]: {}ms, saved {} ({} bytes)",
        t_i2i.elapsed().as_millis(),
        saved_i2i,
        i2i_bytes.len()
    );

    println!("\n=== [RUST E2E 8] AI Video Studio — I2V Handoff (wan3.0-video metadata.input.media + Poll) ===");
    let t_vid = Instant::now();
    let mut vid = generate_video(GenerateVideoInput {
        provider: provider_id.to_string(),
        model: "wan3.0-video".to_string(),
        mode: "i2v".to_string(),
        prompt: "Slow cinematic camera push forward toward the illuminated cobalt glass pavilion, gentle ripples on the water".to_string(),
        aspect_ratio: "16:9".to_string(),
        resolution: "720p".to_string(),
        duration_secs: 5,
        camera_motion: Some("缓慢推近".to_string()),
        first_frame_data_url: Some(t2i.output_urls[0].clone()),
        last_frame_data_url: None,
        base_url_override: None,
    })
    .await
    .expect("generate_video i2v command");
    assert_ne!(
        vid.status, "failed",
        "wan3.0-video I2V submit failed: {:?}",
        vid.error_message
    );
    println!(
        "SUBMITTED [Video I2V wan3.0-video]: {}ms, id={}, task_id={:?}, status={}",
        t_vid.elapsed().as_millis(),
        vid.id,
        vid.remote_task_id,
        vid.status
    );

    // Poll up to 240s (10s interval) to verify real end-to-end completion & downloadable MP4!
    let poll_start = Instant::now();
    while vid.status != "succeeded" && vid.status != "failed" && poll_start.elapsed() < Duration::from_secs(240) {
        tokio::time::sleep(Duration::from_secs(10)).await;
        vid = poll_video_generation(vid.id.clone())
            .await
            .expect("poll_video_generation");
        println!(
            "  POLL [wan3.0-video I2V] +{}s -> status={}, progress={}%, urls={}",
            poll_start.elapsed().as_secs(),
            vid.status,
            vid.progress,
            vid.output_urls.len()
        );
    }
    assert_eq!(
        vid.status, "succeeded",
        "wan3.0-video I2V did not succeed: status={}, err={:?}",
        vid.status, vid.error_message
    );
    assert!(!vid.output_urls.is_empty(), "expected playable MP4 URL");
    let saved_vid = save_media_to_dir(&out_dir, &vid.output_urls[0], "e2e-wan3-i2v.mp4")
        .await
        .expect("save_media_to_dir video");
    let vid_bytes = std::fs::read(&saved_vid).expect("read saved mp4");
    assert!(vid_bytes.len() > 50_000, "expected real MP4 video bytes");
    assert!(
        vid_bytes.windows(4).take(32).any(|w| w == b"ftyp"),
        "expected ISO BMFF ftyp box in MP4 header"
    );
    println!(
        "PASS [Video I2V wan3.0-video Complete]: total {}s, saved {} ({} bytes, valid ftyp MP4)",
        t_vid.elapsed().as_secs(),
        saved_vid,
        vid_bytes.len()
    );

    let all_media = list_media_generations(None, Some(20))
        .await
        .expect("list_media_generations");
    assert_eq!(all_media.len(), 3);
    println!("PASS [Media DB Persistence]: {} media records persisted cleanly", all_media.len());
}

#[tokio::test]
#[ignore = "native v3 runtime E2E; requires local ffmpeg and Chrome/Edge"]
async fn full_claw_3_native_runtime_e2e() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use crate::commands::browser_cdp::{
        browser_click, browser_close, browser_detect_runtime, browser_extract, browser_navigate,
        browser_scroll, browser_snapshot, browser_type, BrowserClickInput, BrowserExtractInput,
        BrowserNavigateInput, BrowserScrollInput, BrowserSessionInput, BrowserTypeInput,
    };
    use crate::commands::media::{
        decode_data_url, detect_ffmpeg_status, extract_video_last_frame, stitch_storyboard_video,
        StitchShotInput, StitchStoryboardInput,
    };
    use crate::commands::mission::{
        create_mission, delete_mission, delete_storyboard, get_mission_detail,
        get_storyboard_detail, list_missions, list_storyboards, update_mission,
        update_mission_node, upsert_mission_nodes, upsert_storyboard, upsert_storyboard_shots,
        CreateMissionInput, MissionNodeInput, StoryboardInput, StoryboardShotInput,
        UpdateMissionInput, UpdateMissionNodeInput,
    };

    let _db_dir = init_isolated_db().await;
    let work_dir = tempfile::tempdir().expect("tempdir for v3 native artifacts");

    println!("=== [V3 NATIVE E2E 1] SQLite Missions & Storyboards Real CRUD + Cascade ===");
    let mission_in: CreateMissionInput = serde_json::from_value(json!({
        "title": "Claw v3 Native E2E Mission",
        "goal": "Validate real FFmpeg stitching and Chrome CDP browser automation",
        "approvalMode": "guard_risky",
        "maxSteps": 20,
        "maxCostUsd": 2.5
    }))
    .unwrap();
    let created_m = create_mission(mission_in).await.expect("create_mission");
    let nodes_in: Vec<MissionNodeInput> = serde_json::from_value(json!([
        { "id": "n1", "seq": 1, "title": "Plan", "description": "Decompose", "role": "architect", "deps": [] },
        { "id": "n2", "seq": 2, "title": "Direct", "description": "Stitch MP4", "role": "director", "deps": ["n1"] }
    ]))
    .unwrap();
    let upserted_nodes = upsert_mission_nodes(created_m.id.clone(), nodes_in, Some(true))
        .await
        .expect("upsert_mission_nodes");
    assert_eq!(upserted_nodes.len(), 2);

    let update_node_in: UpdateMissionNodeInput = serde_json::from_value(json!({
        "id": "n1",
        "status": "completed",
        "outputMarkdown": "Plan approved"
    }))
    .unwrap();
    let updated_node = update_mission_node(update_node_in)
        .await
        .expect("update_mission_node");
    assert_eq!(updated_node.status, "completed");

    let update_m_in: UpdateMissionInput = serde_json::from_value(json!({
        "id": created_m.id,
        "status": "completed",
        "stepsUsed": 2,
        "summary": "All native checks green"
    }))
    .unwrap();
    let updated_m = update_mission(update_m_in).await.expect("update_mission");
    assert_eq!(updated_m.status, "completed");
    let detail = get_mission_detail(created_m.id.clone())
        .await
        .expect("get_mission_detail");
    assert_eq!(detail.nodes.len(), 2);
    assert_eq!(list_missions(None).await.expect("list_missions").len(), 1);

    let sb_in: StoryboardInput = serde_json::from_value(json!({
        "title": "Native FFmpeg Demo",
        "concept": "Two heterogeneous clips stitched with xfade + SRT",
        "targetDurationSecs": 10,
        "aspectRatio": "16:9",
        "resolution": "720p",
        "videoProvider": "custom",
        "videoModel": "wan3.0-video",
        "subtitleEnabled": true,
        "transition": "fade"
    }))
    .unwrap();
    let sb = upsert_storyboard(sb_in).await.expect("upsert_storyboard");
    let shots_in: Vec<StoryboardShotInput> = serde_json::from_value(json!([
        { "seq": 1, "prompt": "Opening sunrise", "narrationText": "第一镜：破晓微光", "durationSecs": 2 },
        { "seq": 2, "prompt": "City skyline", "narrationText": "第二镜：城市苏醒", "durationSecs": 2 }
    ]))
    .unwrap();
    let shots = upsert_storyboard_shots(sb.id.clone(), shots_in, Some(true))
        .await
        .expect("upsert_storyboard_shots");
    assert_eq!(shots.len(), 2);
    assert_eq!(
        get_storyboard_detail(sb.id.clone())
            .await
            .expect("get_storyboard_detail")
            .shots
            .len(),
        2
    );
    delete_mission(created_m.id.clone())
        .await
        .expect("delete_mission");
    delete_storyboard(sb.id.clone())
        .await
        .expect("delete_storyboard");
    assert!(list_missions(None).await.unwrap().is_empty());
    assert!(list_storyboards().await.unwrap().is_empty());
    println!("PASS [SQLite v3]: Missions & Storyboards CRUD + cascade delete verified");

    println!("\n=== [V3 NATIVE E2E 2] Real FFmpeg 9.1 Detect, Last-Frame Extract & xfade+SRT Stitch ===");
    let ff_status = detect_ffmpeg_status()
        .await
        .expect("detect_ffmpeg_status");
    assert!(
        ff_status.available,
        "expected real ffmpeg installed: {ff_status:?}"
    );
    let ffmpeg_bin = ff_status.ffmpeg_path.clone().expect("ffmpeg_path");
    let ffprobe_bin = ff_status.ffprobe_path.clone().expect("ffprobe_path");
    println!(
        "PASS [FFmpeg Detect]: {:?} ({:?})",
        ff_status.version, ffmpeg_bin
    );

    // Synthesize 2 heterogeneous clips (640x360 @ 24fps and 480x270 @ 30fps) with audio
    let clip1 = work_dir.path().join("shot1.mp4");
    let clip2 = work_dir.path().join("shot2.mp4");
    for (path, size, fps, freq) in [
        (&clip1, "640x360", "24", "440"),
        (&clip2, "480x270", "30", "554"),
    ] {
        let out = tokio::process::Command::new(&ffmpeg_bin)
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                &format!("testsrc2=size={size}:rate={fps}:duration=2"),
                "-f",
                "lavfi",
                "-i",
                &format!("sine=frequency={freq}:duration=2"),
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-shortest",
                path.to_str().unwrap(),
            ])
            .output()
            .await
            .expect("spawn ffmpeg synth clip");
        assert!(
            out.status.success(),
            "synth clip failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    let last_frame_data_url = extract_video_last_frame(clip1.to_string_lossy().to_string())
        .await
        .expect("extract_video_last_frame");
    assert!(last_frame_data_url.starts_with("data:image/png;base64,"));
    let (png_bytes, mime) = decode_data_url(&last_frame_data_url).expect("decode last frame png");
    assert_eq!(mime, "image/png");
    assert!(png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
    println!(
        "PASS [Extract Last Frame]: PNG {} bytes verified",
        png_bytes.len()
    );

    let stitch_out_dir = work_dir.path().join("stitched");
    std::fs::create_dir_all(&stitch_out_dir).unwrap();
    let stitched = stitch_storyboard_video(StitchStoryboardInput {
        title: "Claw v3 Native Stitch".to_string(),
        shots: vec![
            StitchShotInput {
                video_source: clip1.to_string_lossy().to_string(),
                duration_secs: 2.0,
                narration_text: Some("第一镜：破晓微光".to_string()),
                audio_source: None,
            },
            StitchShotInput {
                video_source: clip2.to_string_lossy().to_string(),
                duration_secs: 2.0,
                narration_text: Some("第二镜：城市苏醒".to_string()),
                audio_source: None,
            },
        ],
        aspect_ratio: "16:9".to_string(),
        resolution: "720p".to_string(),
        transition: "fade".to_string(),
        burn_subtitles: true,
        output_dir: Some(stitch_out_dir.to_string_lossy().to_string()),
    })
    .await
    .expect("stitch_storyboard_video");

    assert!(stitched.file_size_bytes > 5_000);
    assert_eq!(stitched.shot_count, 2);
    assert_eq!(stitched.width, 1280);
    assert_eq!(stitched.height, 720);
    assert!(stitched.srt_path.is_some());
    assert!(std::path::Path::new(&stitched.output_path).exists());

    let probe = tokio::process::Command::new(&ffprobe_bin)
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=codec_name,width,height,pix_fmt",
            "-of",
            "csv=p=0",
            &stitched.output_path,
        ])
        .output()
        .await
        .expect("ffprobe stitched mp4");
    assert!(probe.status.success());
    let probe_line = String::from_utf8_lossy(&probe.stdout).trim().to_string();
    assert!(
        probe_line.contains("h264") && probe_line.contains("1280,720") && probe_line.contains("yuv420p"),
        "unexpected ffprobe output: {probe_line}"
    );
    println!(
        "PASS [FFmpeg Stitch xfade+SRT]: {} ({} bytes, ffprobe: {}, hasSubtitles={})",
        stitched.output_path, stitched.file_size_bytes, probe_line, stitched.has_subtitles
    );

    println!("\n=== [V3 NATIVE E2E 3] Real Chrome CDP WebSocket Automation + SSRF Guard ===");
    let runtime = browser_detect_runtime(None)
        .await
        .expect("browser_detect_runtime");
    assert!(
        runtime.available,
        "expected local Chrome/Edge detected: {runtime:?}"
    );
    println!(
        "PASS [Browser Detect]: {:?} at {:?}",
        runtime.browser_name, runtime.executable_path
    );

    // Spin up local HTTP test page on 127.0.0.1:0
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind local http");
    let addr = listener.local_addr().unwrap();
    let html_body = r#"<!doctype html><html><head><meta charset="utf-8"><title>Claw CDP Native Test</title></head><body style="height:2000px"><h1>Claw v3 Native CDP</h1><input id="q" placeholder="Enter query" /><button id="go" onclick="document.getElementById('result').textContent='Submitted: ' + document.getElementById('q').value">Run Check</button><div id="result">Idle</div></body></html>"#;
    let server_task = tokio::spawn(async move {
        for _ in 0..8 {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf).await;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    html_body.len(),
                    html_body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            }
        }
    });

    let test_url = format!("http://127.0.0.1:{}/", addr.port());

    // SSRF guard must block localhost when allow_localhost=false
    let blocked_local = browser_navigate(BrowserNavigateInput {
        url: test_url.clone(),
        session_id: Some("e2e-ssrf".to_string()),
        headless: true,
        allow_localhost: false,
        executable_path: None,
        wait_ms: Some(100),
    })
    .await;
    assert!(blocked_local.is_err(), "localhost must be blocked when allow_localhost=false");

    // SSRF guard must ALWAYS block cloud metadata even when allow_localhost=true
    let blocked_meta = browser_navigate(BrowserNavigateInput {
        url: "http://169.254.169.254/latest/meta-data/".to_string(),
        session_id: Some("e2e-ssrf".to_string()),
        headless: true,
        allow_localhost: true,
        executable_path: None,
        wait_ms: Some(100),
    })
    .await;
    assert!(blocked_meta.is_err(), "cloud metadata must always be blocked");
    println!("PASS [CDP SSRF Guard]: localhost (disabled) & cloud metadata blocked");

    // Real headless Chrome CDP session
    let sid = "e2e-cdp-live".to_string();
    let nav = browser_navigate(BrowserNavigateInput {
        url: test_url.clone(),
        session_id: Some(sid.clone()),
        headless: true,
        allow_localhost: true,
        executable_path: None,
        wait_ms: Some(300),
    })
    .await
    .expect("browser_navigate");
    assert_eq!(nav.title, "Claw CDP Native Test");

    let snap = browser_snapshot(Some(BrowserSessionInput {
        session_id: Some(sid.clone()),
        max_elements: Some(20),
        max_chars: Some(2000),
    }))
    .await
    .expect("browser_snapshot");
    let input_ref = snap
        .elements
        .iter()
        .find(|el| el.tag == "input")
        .expect("expected input element in snapshot")
        .ref_id
        .clone();
    let btn_ref = snap
        .elements
        .iter()
        .find(|el| el.tag == "button")
        .expect("expected button element in snapshot")
        .ref_id
        .clone();

    let typed = browser_type(BrowserTypeInput {
        session_id: Some(sid.clone()),
        target: input_ref.clone(),
        text: "Claw v3.0 Native E2E".to_string(),
        clear: Some(true),
        submit: Some(false),
        wait_ms: Some(100),
    })
    .await
    .expect("browser_type");
    assert!(typed.ok);

    let clicked = browser_click(BrowserClickInput {
        session_id: Some(sid.clone()),
        target: btn_ref.clone(),
        wait_ms: Some(150),
    })
    .await
    .expect("browser_click");
    assert!(clicked.ok);

    let extracted = browser_extract(Some(BrowserExtractInput {
        session_id: Some(sid.clone()),
        selector: Some("#result".to_string()),
        max_chars: Some(500),
    }))
    .await
    .expect("browser_extract");
    assert_eq!(extracted.text.trim(), "Submitted: Claw v3.0 Native E2E");

    let scrolled = browser_scroll(BrowserScrollInput {
        session_id: Some(sid.clone()),
        direction: "down".to_string(),
        amount: Some(400),
    })
    .await
    .expect("browser_scroll");
    assert!(scrolled.ok);

    let closed = browser_close(Some(BrowserSessionInput {
        session_id: Some(sid),
        max_elements: None,
        max_chars: None,
    }))
    .await
    .expect("browser_close");
    assert!(closed);

    server_task.abort();
    println!("PASS [Chrome CDP Live E2E]: navigate -> snapshot ({input_ref}/{btn_ref}) -> type -> click -> extract ('{}') -> scroll -> close", extracted.text.trim());
}

#[tokio::test]
#[ignore = "live Claw v3.0 director relay E2E; set CLAW_E2E_BASE_URL and CLAW_E2E_API_KEY"]
async fn full_claw_3_live_director_relay_e2e() {
    use crate::commands::media::{
        decode_data_url, extract_video_last_frame, stitch_storyboard_video, StitchShotInput,
        StitchStoryboardInput,
    };
    use crate::commands::mission::{
        get_storyboard_detail, upsert_storyboard, upsert_storyboard_shots, StoryboardInput,
        StoryboardShotInput,
    };

    let (base_url, api_key) = require_live_env();
    let _db_dir = init_isolated_db().await;
    let out_dir = std::env::var("CLAW_E2E_ARTIFACT_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir().join("claw-e2e-out"));
    std::fs::create_dir_all(&out_dir).expect("create artifact output dir");

    let provider_id = "custom:quwork_v3_director_e2e";
    let pool = db::pool().expect("test pool initialized");
    let create_input: CustomProviderConfigInput = serde_json::from_value(json!({
        "id": provider_id,
        "name": "Quwork v3 Director E2E",
        "protocol": "openai-compatible",
        "baseUrl": base_url,
        "modelIds": ["qwen-image-2.0", "wan3.0-video"],
        "selectedModelId": "wan3.0-video",
        "supportsThinking": true,
        "supportsTools": true,
        "streamMode": "auto"
    }))
    .unwrap();
    create_custom_provider(create_input)
        .await
        .expect("create_custom_provider");
    sqlx::query(
        "INSERT OR REPLACE INTO api_keys (provider, api_key, storage, preview, updated_at)
         VALUES (?1, ?2, 'plain', 'sk-***v3e2e', ?3)",
    )
    .bind(provider_id)
    .bind(&api_key)
    .bind(chrono::Utc::now().timestamp_millis())
    .execute(&pool)
    .await
    .expect("save api key into temp sqlite");

    // 1. Reuse existing real Shot 1 MP4 from out_dir if already generated, else generate via wan3.0-video
    let shot1_path = out_dir.join("e2e-wan3-i2v.mp4");
    assert!(
        shot1_path.is_file(),
        "expected real Shot 1 MP4 at {} (run full_claw_2_backend_live_e2e first)",
        shot1_path.display()
    );

    println!("=== [V3 LIVE DIRECTOR 1] Real Last-Frame Extraction from AI MP4 ===");
    let last_frame_data_url = extract_video_last_frame(shot1_path.to_string_lossy().to_string())
        .await
        .expect("extract_video_last_frame on real AI MP4");
    let (png_bytes, mime) = decode_data_url(&last_frame_data_url).expect("decode last frame png");
    assert_eq!(mime, "image/png");
    assert!(png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
    let last_frame_file = out_dir.join("v3-shot1-last-frame.png");
    std::fs::write(&last_frame_file, &png_bytes).expect("save shot1 last frame");
    println!(
        "PASS [Shot 1 Last Frame]: saved {} ({} bytes PNG)",
        last_frame_file.display(),
        png_bytes.len()
    );

    println!("\n=== [V3 LIVE DIRECTOR 2] Real Shot 2 Continuation (wan3.0-video I2V from Last Frame) ===");
    let t_shot2 = Instant::now();
    let mut shot2_gen = generate_video(GenerateVideoInput {
        provider: provider_id.to_string(),
        model: "wan3.0-video".to_string(),
        prompt: "Seamless continuation from the last frame: the camera slowly pulls back to reveal glowing amber lanterns drifting upward across the misty night sky, cinematic film look".to_string(),
        mode: "image-to-video".to_string(),
        aspect_ratio: "16:9".to_string(),
        duration_secs: 5,
        resolution: "720p".to_string(),
        camera_motion: None,
        first_frame_data_url: Some(last_frame_data_url.clone()),
        last_frame_data_url: None,
        base_url_override: None,
    })
    .await
    .expect("generate_video shot 2 continuation");
    println!(
        "SUBMITTED [Shot 2 Relay]: {}ms, id={}, task_id={:?}, status={}",
        t_shot2.elapsed().as_millis(),
        shot2_gen.id,
        shot2_gen.remote_task_id,
        shot2_gen.status
    );

    let poll_start = Instant::now();
    while shot2_gen.status != "succeeded"
        && shot2_gen.status != "failed"
        && poll_start.elapsed() < Duration::from_secs(240)
    {
        tokio::time::sleep(Duration::from_secs(10)).await;
        shot2_gen = poll_video_generation(shot2_gen.id.clone())
            .await
            .expect("poll_video_generation shot 2");
        println!(
            "  POLL [Shot 2 Relay] +{}s -> status={}, progress={}%, urls={}",
            poll_start.elapsed().as_secs(),
            shot2_gen.status,
            shot2_gen.progress,
            shot2_gen.output_urls.len()
        );
    }
    assert_eq!(
        shot2_gen.status, "succeeded",
        "Shot 2 continuation did not succeed: status={}, err={:?}",
        shot2_gen.status, shot2_gen.error_message
    );
    let shot2_saved = save_media_to_dir(&out_dir, &shot2_gen.output_urls[0], "v3-shot2-relay.mp4")
        .await
        .expect("save shot 2 mp4");
    println!(
        "PASS [Shot 2 Relay Complete]: {}s -> {}",
        t_shot2.elapsed().as_secs(),
        shot2_saved
    );

    println!("\n=== [V3 LIVE DIRECTOR 3] Real FFmpeg Multi-Shot Stitch (xfade 0.35s + SRT) ===");
    let stitched = stitch_storyboard_video(StitchStoryboardInput {
        title: "claw-v3-director-live-film".to_string(),
        shots: vec![
            StitchShotInput {
                video_source: shot1_path.to_string_lossy().to_string(),
                duration_secs: 5.0,
                narration_text: Some("第一镜：微光初现，镜头缓推进入场景。".to_string()),
                audio_source: None,
            },
            StitchShotInput {
                video_source: shot2_saved.clone(),
                duration_secs: 5.0,
                narration_text: Some("第二镜：尾帧无缝接力，暖光灯笼升入夜空。".to_string()),
                audio_source: None,
            },
        ],
        aspect_ratio: "16:9".to_string(),
        resolution: "720p".to_string(),
        transition: "fade".to_string(),
        burn_subtitles: true,
        output_dir: Some(out_dir.to_string_lossy().to_string()),
    })
    .await
    .expect("stitch_storyboard_video live AI shots");

    assert!(stitched.file_size_bytes > 100_000);
    assert_eq!(stitched.shot_count, 2);
    assert!(stitched.duration_secs >= 8.0);
    assert!(stitched.srt_path.is_some());

    // Persist storyboard + shots into SQLite v3
    let sb = upsert_storyboard(
        serde_json::from_value::<StoryboardInput>(json!({
            "title": "Claw v3.0 Live Relay Film",
            "concept": "Two-shot AI last-frame relay film",
            "targetDurationSecs": 10,
            "aspectRatio": "16:9",
            "resolution": "720p",
            "videoProvider": provider_id,
            "videoModel": "wan3.0-video",
            "subtitleEnabled": true,
            "transition": "fade",
            "finalVideoPath": stitched.output_path,
            "status": "completed"
        }))
        .unwrap(),
    )
    .await
    .expect("upsert_storyboard");
    upsert_storyboard_shots(
        sb.id.clone(),
        serde_json::from_value::<Vec<StoryboardShotInput>>(json!([
            { "seq": 1, "prompt": "Shot 1", "durationSecs": 5, "videoUrl": shot1_path.to_string_lossy(), "lastFrameUrl": last_frame_file.to_string_lossy(), "status": "succeeded" },
            { "seq": 2, "prompt": "Shot 2 continuation", "durationSecs": 5, "firstFrameUrl": last_frame_file.to_string_lossy(), "videoUrl": shot2_saved, "status": "succeeded" }
        ]))
        .unwrap(),
        Some(true),
    )
    .await
    .expect("upsert_storyboard_shots");
    let detail = get_storyboard_detail(sb.id).await.expect("get_storyboard_detail");
    assert_eq!(detail.storyboard.status, "completed");
    assert_eq!(detail.shots.len(), 2);

    println!(
        "PASS [V3 LIVE DIRECTOR FILM]: {} ({} bytes, {:.2}s, srt={:?})",
        stitched.output_path, stitched.file_size_bytes, stitched.duration_secs, stitched.srt_path
    );
}
