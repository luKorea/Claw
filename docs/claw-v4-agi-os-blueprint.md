# Claw v4.0「桌面级全能 AGI OS」完整终态工程蓝图

> 文档状态：经 `/grill-me` 5 大架构分支对齐拍板（2026-12-31），作为 Claw v4.0 实施单一事实源（SSOT），配套活规格契约 `.opc/spec.json`。  
> 基线版本：`v3.0.0`（commit `ad7a2eb`，已落地多 Provider BYOK、本地 stdio MCP、FTS5 RAG、AGI DAG/Swarm、长视频线性导演台、本机 Chrome CDP 与记忆/Skill 进化）。  
> 安全与性能红线：`CREATE_NO_WINDOW`、SSRF 防护、AES-256-GCM 静态加密、本机服务仅绑定 `127.0.0.1`、零 `'unsafe-inline'`、主入口 JS 体积 `<= 550 KB`（`pnpm check:bundle`）、`pnpm@8 --frozen-lockfile` 兼容。

---

## 1. 五大终态支柱拍板决策（5/5）

| 支柱 | 终态架构方案 | 关键边界与安全护栏 |
| --- | --- | --- |
| **Pillar 1 · OS 桌面操控与实时看屏语音（Jarvis 模式）** | 混合双引擎（优先原生无障碍树 macOS AX / Windows UIA / Linux AT-SPI，盲区自动降级截屏视觉坐标点击）+ 双模全双工语音（支持 Realtime/Live API 直连，任意中转站自动降级本地 VAD + 流式 STT/LLM/TTS） | 全局急停热键（`⌘⇧⎋` / `Ctrl+Shift+Esc`）、分应用白名单/黑名单、高危桌面操作二次审批、禁止自动操作密码管理器与系统安全弹窗 |
| **Pillar 2 · 7×24 无人值守事件代理 + 手机 IM 双向遥控** | 零公网原生出站长连接全家桶（飞书 WS + 钉钉 Stream + Telegram Long-Polling + Discord Gateway）+ 可选企业微信 Webhook 中转；全事件触发源（文件监控 / 网页 DOM Diff 监控 / Cron / 本机 Webhook） | 仅允许已配对的 `allowed_chat_ids` 触发任务；高危操作推卡片审批并带幂等键；Token/Secret 全量走 AES-256-GCM 加密落 SQLite |
| **Pillar 3 · 远程 MCP 2025 + 开放生态 + 本地 Daemon/CLI** | 完整 MCP 2025 Streamable HTTP / SSE + OAuth 2.1 PKCE（`127.0.0.1:<free_port>` 回调）+ Sampling/Elicitation + 去中心化 GitHub Skill/Agent/模板市场（安装前安全 Diff 审阅）+ 本机 Daemon HTTP/WS API（`127.0.0.1:18789`）与 `claw` CLI | OAuth Token 加密存库；Daemon 强制 `127.0.0.1` 绑定 + 恒定时间 Bearer Token 校验 + 分级作用域（`read` / `chat` / `mission` / `admin`） |
| **Pillar 4 · 长视频导演台 2.0（多轨 NLE × 定妆库 × 唇形同步）** | 可视化多轨时间轴（主视频 / B-Roll 画中画 / 多角色对白 / BGM `sidechaincompress` 自动闪避 / 动态字幕）+ SQLite 角色定妆库 + **无 `libass` 依赖的 Canvas 透明 PNG 花字叠加引擎** + 可插拔唇形同步/数字人协议适配 | 100% 兼容无 `libass` 的 Homebrew FFmpeg 9.1（PNG 透明叠加 + `mov_text` 软字幕 + `.srt` 三级兜底）；远端素材严格过 SSRF 校验 |
| **Pillar 5 · 深度工程与科研超级大脑** | Swarm Coder 独立 **Git Worktree 沙箱并行编码**（多文件 Diff 审阅 / 冲突检测 / 一键合入与自动清理）+ 零容器纯 SQLite **向量 + 实体关系图谱（GraphRAG）**（复用云端 Embedding 或本机 Ollama）+ **任务时间旅行回放与多模型评测实验室** | Worktree 严格限制在目标 Git 仓库的 `.claw-worktrees/` 下且自动回收；零 Docker / 零外部向量库进程 |

---

## 2. 数据库迁移契约（`src-tauri/src/db/migrations/0006_v4_agi_os.sql`）

全部表采用幂等 `CREATE TABLE IF NOT EXISTS` 与索引：

1. **Pillar 1**：`desktop_app_policies`（`app_id`, `app_name`, `policy: allow|ask|deny`, `updated_at`）、`desktop_action_logs`（审计日志）。
2. **Pillar 2**：`im_channels`（`id`, `platform: feishu|dingtalk|telegram|discord|wecom`, `name`, `config_enc`, `allowed_chat_ids_json`, `enabled`, `status`, `last_error`, `created_at`, `updated_at`）、`event_triggers`（`id`, `name`, `kind: file_watch|web_diff|webhook|cron`, `config_json`, `mission_template_goal`, `enabled`, `last_fired_at`, `last_hash`, `created_at`, `updated_at`）、`im_approval_requests`（幂等远程审批表）。
3. **Pillar 3**：`remote_mcp_oauth_tokens`（`server_id`, `access_token_enc`, `refresh_token_enc`, `expires_at`, `scope`, `issuer`, `updated_at`）、`daemon_tokens`（`id`, `name`, `token_hash`, `scopes_json`, `last_used_at`, `revoked`, `created_at`）、`ecosystem_sources`（GitHub Skill/Agent/Template 市场源）。
4. **Pillar 4**：`director_cast_profiles`（`id`, `name`, `role_tag`, `prompt_anchor`, `reference_images_json`, `voice_id`, `voice_model`, `style_seed`, `created_at`, `updated_at`）、`nle_timelines`（`id`, `storyboard_id`, `tracks_json`, `bgm_url`, `bgm_volume`, `ducking_enabled`, `caption_style_json`, `export_path`, `updated_at`）。
5. **Pillar 5**：`kb_chunk_embeddings`（`chunk_id`, `kb_id`, `model`, `dims`, `vector_blob`）、`kb_entities`（`id`, `kb_id`, `name`, `entity_type`, `summary`, `chunk_ids_json`）、`kb_relations`（`id`, `kb_id`, `source_id`, `target_id`, `relation`, `weight`, `evidence_chunk_id`）、`mission_eval_runs`（`id`, `mission_id`, `baseline_node_id`, `variant_label`, `model`, `prompt_override`, `output_markdown`, `tokens_in`, `tokens_out`, `latency_ms`, `cost_usd`, `score`, `rubric_json`, `created_at`）、`mission_worktrees`（`id`, `mission_id`, `node_id`, `repo_root`, `branch_name`, `worktree_path`, `status`, `created_at`）。

---

## 3. 五大模块 Rust 与前端架构契约

### Pillar 1 — `src-tauri/src/commands/computer_use.rs` + `src/lib/v4/computer-use.ts` + `src/components/jarvis/JarvisOverlay.tsx`
- Rust 命令：`desktop_list_windows`、`desktop_capture_screen`、`desktop_ui_tree`、`desktop_perform_action`（`click` / `double_click` / `type` / `hotkey` / `scroll` / `focus_app`）、`desktop_emergency_stop`、`desktop_list_app_policies`、`desktop_set_app_policy`、`desktop_list_action_logs`。
- 前端：`src/lib/v4/computer-use.ts`（将 6 个 `desktop_*` 工具注册进 Chat Agent 与 AGI Swarm，受分应用策略与急停状态保护）+ `JarvisOverlay.tsx`（实时看屏画中画 + 双模语音 VAD/Realtime 会话 + 急停按钮，通过 `React.lazy` 懒加载）。

### Pillar 2 — `src-tauri/src/commands/im_bridge.rs` + `src/lib/v4/im-bridge.ts` + `src/components/studios/ImBridgeView.tsx`
- Rust 命令：`list_im_channels`、`upsert_im_channel`、`delete_im_channel`、`test_im_channel`、`start_im_channel`、`stop_im_channel`、`send_im_message`、`list_event_triggers`、`upsert_event_trigger`、`delete_event_trigger`、`run_event_trigger_now`、`list_im_approvals`、`resolve_im_approval`。
- 支持飞书 WS / 钉钉 Stream / Telegram Long-Polling / Discord Gateway 出站连接框架、卡片审批消息构造与签名校验、以及文件监控 / 网页内容哈希比对 / Webhook 触发器。

### Pillar 3 — `src-tauri/src/commands/remote_mcp.rs` + `src-tauri/src/commands/local_daemon.rs` + `src/lib/v4/ecosystem.ts` + `src/components/studios/EcosystemHubView.tsx` + `scripts/claw-cli.mjs`
- 远程 MCP 2025：`remote_mcp_connect_test`、`remote_mcp_list_tools`、`remote_mcp_call_tool`、`remote_mcp_start_oauth`（PKCE S256 + `127.0.0.1:0` 回调监听 + AES-256-GCM 存库）、`remote_mcp_list_presets`。
- 本地 Daemon：`daemon_get_status`、`daemon_start`、`daemon_stop`、`daemon_create_token`、`daemon_list_tokens`、`daemon_revoke_token`（严格绑定 `127.0.0.1`，暴露 `/v1/health`、`/v1/missions`、`/v1/chat/completions`）。
- 生态市场：`ecosystem_fetch_catalog`（支持 GitHub 公开/私有仓 `SKILL.md` / Agent / Mission 模板拉取 + 安装前安全 Diff 审查）；配套 `scripts/claw-cli.mjs` 命令行入口。

### Pillar 4 — `src-tauri/src/commands/media/nle_timeline.rs` + `src/lib/v4/director-nle.ts` + `src/components/media/NleTimelineEditor.tsx` + `src/components/media/CastLibraryPanel.tsx`
- Rust 命令：`list_cast_profiles`、`upsert_cast_profile`、`delete_cast_profile`、`get_nle_timeline`、`save_nle_timeline`、`render_nle_timeline`（FFmpeg 多轨合成：主视频 + B-Roll 画中画 overlay + 多角色对白混音 + BGM `sidechaincompress` 自动闪避 + Canvas 透明 PNG 字幕帧 overlay 烧录 + `mov_text`/`.srt` 三级字幕兜底）、`submit_lipsync_job`。
- 前端：`NleTimelineEditor.tsx`（多轨时间轴、拖拽排序/裁切/变速、BGM 闪避滑块、Canvas 透明 PNG 花字字幕生成器）+ `CastLibraryPanel.tsx`（角色定妆库管理与唇形同步任务面板），整合进 `StoryboardDirectorView.tsx` 标签页。

### Pillar 5 — `src-tauri/src/commands/worktree.rs` + `src-tauri/src/commands/graph_rag.rs` + `src/lib/v4/superbrain.ts` + `src/components/missions/WorktreeDiffPanel.tsx` + `src/components/missions/EvalReplayLab.tsx` + `src/components/studios/KnowledgeGraphPane.tsx`
- Rust 命令：
  - Worktree：`worktree_create`、`worktree_list`、`worktree_diff`、`worktree_merge`、`worktree_cleanup`（全部强制 `CREATE_NO_WINDOW` 并校验路径位于仓库 `.claw-worktrees/` 下）。
  - GraphRAG：`kb_index_embeddings`（调用已配 Embedding API 或本机 Ollama 写入 `kb_chunk_embeddings`）、`kb_extract_graph`（构建 `kb_entities` / `kb_relations`）、`kb_hybrid_graph_search`（FTS5 BM25 + Float32 Cosine + 2-hop 图谱重排）、`kb_get_graph_snapshot`。
  - Eval & Replay：`list_mission_eval_runs`、`save_mission_eval_run`、`delete_mission_eval_run`。
- 前端：任务台内集成 **Worktree Diff 审阅合入面板** 与 **时间旅行回放 / 模型评测矩阵**；知识库内集成 **交互式 SVG 力导向知识图谱视窗**。

---

## 4. 波次并行实施与全量质量门禁

- **Strict Bundle Hygiene**：所有新视图（`JarvisOverlay`、`ImBridgeView`、`EcosystemHubView`、`NleTimelineEditor`、`KnowledgeGraphPane`、`EvalReplayLab`）全部通过 `React.lazy` 懒加载，主入口 JS 严格保持 `<= 550 KB`。
- **Wave 1 (Parallel Rust Core)**：`v4-rust-db-os`（`0006_v4_agi_os.sql` + `computer_use.rs` + `worktree.rs`）、`v4-rust-im-mcp`（`im_bridge.rs` + `remote_mcp.rs` + `local_daemon.rs`）、`v4-rust-nle-graph`（`nle_timeline.rs` + `graph_rag.rs` + `lib.rs` / `commands/mod.rs` 接线）。
- **Wave 2 (Parallel Frontend Core + UI)**：`v4-fe-engines`（`src/lib/v4/*` + `src/stores/v4*` + 工具注册 + `scripts/claw-cli.mjs`）、`v4-fe-nle-graph`（`NleTimelineEditor` + `CastLibraryPanel` + `StoryboardDirectorView` 集成 + `KnowledgeGraphPane` + `KnowledgeView` 集成）、`v4-fe-os-im-hub`（`JarvisOverlay` + `ImBridgeView` + `EcosystemHubView` + `WorktreeDiffPanel` + `EvalReplayLab` + `MissionsView`/`ActivityRail`/`App.tsx`/`i18n.ts` 接线）。
- **Wave 3 (Real Browser QA + Full CI/Rust/E2E Gate)**：
  - `npm run typecheck && npm run lint && npm run test:run && npm run build && npm run check:bundle`
  - `npm run test:e2e`（扩充 Claw v4.0 E2E 冒烟）
  - `cargo test --lib && cargo clippy --all-targets -- -D warnings && cargo check --bins`
  - 真实浏览器亮/暗双主题实机自动化验收并修复全部缺陷。
