mod commands;
mod db;
mod error;
mod util;
#[cfg(test)]
mod e2e_live_tests;

pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_log::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_sql::Builder::new().build())
        .plugin(tauri_plugin_notification::init());

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = {
        use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut, ShortcutState};
        // macOS 保留 ⌥+Space；Windows / Linux 使用 Alt+Shift+Space，避免劫持 Windows 原生 Alt+Space 系统窗口菜单
        #[cfg(target_os = "macos")]
        let spotlight_shortcut = Shortcut::new(Some(Modifiers::ALT), Code::Space);
        #[cfg(not(target_os = "macos"))]
        let spotlight_shortcut =
            Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::Space);
        builder.plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state == ShortcutState::Pressed && shortcut == &spotlight_shortcut {
                        if let Err(e) = commands::desktop::toggle_spotlight_window_inner(app) {
                            log::warn!("global shortcut toggle spotlight failed: {e}");
                        }
                    }
                })
                .build(),
        )
    };

    builder
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let should_hide = (window.label() == "main"
                    && commands::desktop::is_close_to_tray_enabled())
                    || window.label() == "spotlight";
                if should_hide {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            // 初始化 SQLite 池并执行 Claw 2.0 迁移
            let app_handle = app.handle().clone();
            let db_init_res = tauri::async_runtime::block_on(async move {
                db::init_pool(&app_handle).await
            });
            if let Err(e) = db_init_res {
                log::error!("failed to init db pool: {e}");
                use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
                app.dialog()
                    .message(format!("本地数据库初始化失败，部分持久化功能将不可用：{e}"))
                    .title("Claw 启动警告")
                    .kind(MessageDialogKind::Error)
                    .show(|_| {});
            }

            // 初始化系统托盘与全局快捷键（在无头环境优雅降级）
            commands::desktop::setup_desktop_os(app);

            // 启动后台定时自动化 Cron 调度循环
            commands::workstation::spawn_automation_ticker(app.handle().clone());

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Settings & Keyring
            commands::settings::get_api_key_status,
            commands::settings::list_api_key_statuses,
            commands::settings::set_api_key,
            commands::settings::delete_api_key,
            commands::settings::get_api_key,
            commands::settings::sync_api_key_status,
            commands::settings::list_configured_providers,
            // Conversations, Search & Usage Analytics
            commands::conversation::list_conversations,
            commands::conversation::get_conversation,
            commands::conversation::create_conversation,
            commands::conversation::update_conversation,
            commands::conversation::delete_conversation,
            commands::conversation::delete_conversations,
            commands::conversation::list_messages,
            commands::conversation::save_message,
            commands::conversation::delete_message,
            commands::conversation::search_messages,
            commands::conversation::get_usage_analytics,
            // Prompt Presets
            commands::prompt::list_prompt_presets,
            commands::prompt::create_prompt_preset,
            commands::prompt::update_prompt_preset,
            commands::prompt::delete_prompt_preset,
            // Models & Providers
            commands::models::list_provider_models,
            commands::minimax::stream_minimax_anthropic,
            commands::minimax::cancel_minimax_stream,
            commands::custom_provider::stream_custom_provider,
            commands::custom_provider::cancel_custom_provider_stream,
            commands::custom_provider::list_custom_provider_models,
            commands::custom_provider::test_custom_provider_chat,
            commands::custom_provider::list_custom_providers,
            commands::custom_provider::create_custom_provider,
            commands::custom_provider::update_custom_provider,
            commands::custom_provider::delete_custom_provider,
            // MCP 2025 Host
            commands::mcp::list_mcp_servers,
            commands::mcp::create_mcp_server,
            commands::mcp::update_mcp_server,
            commands::mcp::test_mcp_server,
            commands::mcp::list_mcp_tools,
            commands::mcp::call_mcp_tool,
            commands::mcp::delete_mcp_server,
            commands::mcp::set_mcp_server_enabled,
            commands::mcp::refresh_mcp_server_tools,
            commands::mcp::list_mcp_resources,
            commands::mcp::read_mcp_resource,
            commands::mcp::list_mcp_prompts,
            commands::mcp::get_mcp_prompt,
            commands::mcp::get_mcp_catalog,
            // Local Tools & File Checkpoints
            commands::tool::read_text_file,
            commands::tool::list_dir,
            commands::tool::write_text_file,
            commands::tool::pick_directory,
            commands::tool::edit_file_patch,
            commands::tool::revert_file_checkpoint,
            commands::tool::list_file_checkpoints,
            commands::tool::grep_search,
            commands::tool::find_files,
            commands::tool::read_file_tree,
            commands::tool::get_git_status,
            commands::tool::get_git_diff,
            commands::tool::extract_attachment_text,
            // Streaming Shell
            commands::shell::run_shell_command,
            commands::shell::cancel_shell_command,
            // Web Fetch, Search & Local Model Discovery
            commands::web::web_fetch,
            commands::web::web_search,
            commands::web::discover_local_models,
            // Workstation: Workspaces, Agents, Skills, Artifacts, KB, Memories, Automations
            commands::workstation::list_workspaces,
            commands::workstation::create_workspace,
            commands::workstation::update_workspace,
            commands::workstation::delete_workspace,
            commands::workstation::load_workspace_context,
            commands::workstation::list_agent_profiles,
            commands::workstation::upsert_agent_profile,
            commands::workstation::delete_agent_profile,
            commands::workstation::list_local_skills,
            commands::workstation::read_skill_content,
            commands::workstation::save_local_skill,
            commands::workstation::delete_local_skill,
            commands::workstation::list_artifacts,
            commands::workstation::save_artifact,
            commands::workstation::delete_artifact,
            commands::workstation::list_knowledge_bases,
            commands::workstation::create_knowledge_base,
            commands::workstation::delete_knowledge_base,
            commands::workstation::list_kb_documents,
            commands::workstation::ingest_kb_paths,
            commands::workstation::delete_kb_document,
            commands::workstation::search_knowledge_base,
            commands::workstation::list_memories,
            commands::workstation::save_memory,
            commands::workstation::update_memory,
            commands::workstation::toggle_memory_pin,
            commands::workstation::delete_memory,
            commands::workstation::list_automations,
            commands::workstation::upsert_automation,
            commands::workstation::delete_automation,
            commands::workstation::list_automation_runs,
            commands::workstation::record_automation_run,
            // Desktop OS Window, External Links, File Export, Proxy, Diagnostics & Spotlight
            commands::desktop::open_external_url,
            commands::desktop::save_text_file,
            commands::desktop::read_image_as_data_url,
            commands::desktop::read_clipboard_content,
            commands::desktop::fetch_image_url_as_data_url,
            commands::desktop::set_close_to_tray,
            commands::desktop::get_system_proxy,
            commands::desktop::set_network_proxy_config,
            commands::desktop::get_network_proxy_config,
            commands::desktop::test_network_proxy,
            commands::desktop::export_diagnostics_bundle,
            commands::desktop::open_logs_directory,
            commands::desktop::toggle_spotlight_window,
            commands::desktop::promote_spotlight_to_main,
            commands::desktop::send_desktop_notification,
            // Cloud Sync (WebDAV & S3 with AES-256-GCM envelope encryption)
            commands::sync::cloud_sync_test,
            commands::sync::cloud_sync_pull,
            commands::sync::cloud_sync_push,
            // Voice (STT & TTS)
            commands::voice::transcribe_audio,
            commands::voice::synthesize_speech,
            // AI Image & Video Generation Studio & Long-Video FFmpeg Stitch Engine
            commands::media::list_media_generations,
            commands::media::generate_image,
            commands::media::generate_video,
            commands::media::poll_video_generation,
            commands::media::delete_media_generation,
            commands::media::save_media_to_disk,
            commands::media::ffmpeg_stitch::detect_ffmpeg_status,
            commands::media::ffmpeg_stitch::extract_video_last_frame,
            commands::media::ffmpeg_stitch::stitch_storyboard_video,
            // Claw v4.0 Long-Video Director 2.0 (Cast Bible, Multi-Track NLE & Lip-Sync)
            commands::media::nle_timeline::list_cast_profiles,
            commands::media::nle_timeline::upsert_cast_profile,
            commands::media::nle_timeline::delete_cast_profile,
            commands::media::nle_timeline::get_nle_timeline,
            commands::media::nle_timeline::save_nle_timeline,
            commands::media::nle_timeline::render_nle_timeline,
            commands::media::nle_timeline::submit_lipsync_job,
            // Claw v4.0 Superbrain GraphRAG & Mission Eval Replay
            commands::graph_rag::kb_index_embeddings,
            commands::graph_rag::kb_extract_graph,
            commands::graph_rag::kb_hybrid_graph_search,
            commands::graph_rag::kb_get_graph_snapshot,
            commands::graph_rag::list_mission_eval_runs,
            commands::graph_rag::save_mission_eval_run,
            commands::graph_rag::delete_mission_eval_run,
            // Claw v4.0 Pillar 1 OS Computer Use
            commands::computer_use::desktop_list_windows,
            commands::computer_use::desktop_capture_screen,
            commands::computer_use::desktop_ui_tree,
            commands::computer_use::desktop_perform_action,
            commands::computer_use::desktop_emergency_stop,
            commands::computer_use::desktop_get_kill_switch_state,
            commands::computer_use::desktop_list_app_policies,
            commands::computer_use::desktop_set_app_policy,
            commands::computer_use::desktop_list_action_logs,
            // Claw v4.0 Pillar 5 Git Worktree Sandbox
            commands::worktree::worktree_create,
            commands::worktree::worktree_list,
            commands::worktree::worktree_diff,
            commands::worktree::worktree_merge,
            commands::worktree::worktree_cleanup,
            // Claw v4.0 Pillar 2 Zero-Server IM Remote Bridge & Event Triggers
            commands::im_bridge::list_im_channels,
            commands::im_bridge::upsert_im_channel,
            commands::im_bridge::delete_im_channel,
            commands::im_bridge::test_im_channel,
            commands::im_bridge::start_im_channel,
            commands::im_bridge::stop_im_channel,
            commands::im_bridge::send_im_message,
            commands::im_bridge::list_event_triggers,
            commands::im_bridge::upsert_event_trigger,
            commands::im_bridge::delete_event_trigger,
            commands::im_bridge::run_event_trigger_now,
            commands::im_bridge::list_im_approvals,
            commands::im_bridge::resolve_im_approval,
            // Claw v4.0 Pillar 3 Remote MCP 2025 & Open Ecosystem Hub
            commands::remote_mcp::remote_mcp_list_presets,
            commands::remote_mcp::remote_mcp_connect_test,
            commands::remote_mcp::remote_mcp_list_tools,
            commands::remote_mcp::remote_mcp_call_tool,
            commands::remote_mcp::remote_mcp_start_oauth,
            commands::remote_mcp::remote_mcp_get_oauth_status,
            commands::remote_mcp::remote_mcp_revoke_oauth,
            commands::remote_mcp::ecosystem_list_sources,
            commands::remote_mcp::ecosystem_upsert_source,
            commands::remote_mcp::ecosystem_delete_source,
            commands::remote_mcp::ecosystem_fetch_catalog,
            // Claw v4.0 Pillar 3 Local 127.0.0.1 Daemon & Scoped Tokens
            commands::local_daemon::daemon_get_status,
            commands::local_daemon::daemon_start,
            commands::local_daemon::daemon_stop,
            commands::local_daemon::daemon_create_token,
            commands::local_daemon::daemon_list_tokens,
            commands::local_daemon::daemon_revoke_token,
            // Claw v3.0 AGI Missions & Storyboard Persistence
            commands::mission::list_missions,
            commands::mission::get_mission_detail,
            commands::mission::create_mission,
            commands::mission::update_mission,
            commands::mission::delete_mission,
            commands::mission::upsert_mission_nodes,
            commands::mission::update_mission_node,
            commands::mission::list_storyboards,
            commands::mission::get_storyboard_detail,
            commands::mission::upsert_storyboard,
            commands::mission::upsert_storyboard_shots,
            commands::mission::delete_storyboard,
            // Claw v3.0 Native CDP Browser Agent
            commands::browser_cdp::browser_detect_runtime,
            commands::browser_cdp::browser_navigate,
            commands::browser_cdp::browser_snapshot,
            commands::browser_cdp::browser_click,
            commands::browser_cdp::browser_type,
            commands::browser_cdp::browser_scroll,
            commands::browser_cdp::browser_screenshot,
            commands::browser_cdp::browser_extract,
            commands::browser_cdp::browser_close,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                commands::browser_cdp::cleanup_all_browser_sessions();
                commands::im_bridge::cleanup_all_im_bridges();
                commands::local_daemon::cleanup_local_daemon();
            }
        });
}
