# Changelog

本文件记录 Claw 桌面客户端的所有重要变更。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [4.0.0] - 2027-01-01

### Claw v4.0 桌面级全能 AGI OS（五大终态支柱全量落地）

#### Added

- **Pillar 1 · OS 级桌面操控与 Jarvis 实时看屏语音**：
  - 新增 `src-tauri/src/commands/computer_use.rs`（9 命令）与 `src/components/jarvis/JarvisOverlay.tsx`（`React.lazy` 懒加载，快捷键 `⌘⇧J` / 全局急停 `⌘⇧⎋`）：融合原生无障碍树（macOS AX / Windows UIA / Linux AT-SPI）与视觉坐标兜底操控桌面应用，内置双模全双工语音（Realtime 直连 + 本地 VAD/STT/LLM/TTS 降级）、硬编码密码管理器与安全弹窗屏蔽、分应用 `allow/ask/deny` 策略与审计日志。
  - 将 6 项 `desktop_*` OS 操控工具统一注册进 Chat Agent 与 AGI Swarm（内置自主工具总数升级至 **27 项**）。
- **Pillar 2 · 7×24 事件触发器与零公网手机 IM 双向遥控**：
  - 新增 `src-tauri/src/commands/im_bridge.rs`（13 命令）与 `src/components/studios/ImBridgeView.tsx`：零公网出站长连接直连飞书 WS、钉钉 Stream、Telegram Long-Polling、Discord Gateway（外加可选企微中转），支持 `allowed_chat_ids` 白名单、AES-256-GCM 密文凭据、幂等手机卡片审批，以及文件监控 / 网页 Diff / Webhook / Cron 7×24 事件触发器。
- **Pillar 3 · 远程 MCP 2025 全协议 + GitHub 开放市场 + 本机 Daemon / CLI**：
  - 新增 `src-tauri/src/commands/remote_mcp.rs`（11 命令）：完整支持 MCP 2025 Streamable HTTP / SSE、OAuth 2.1 PKCE S256（`127.0.0.1:0` 回调与加密存库）、7 大云端 MCP 一键预设，以及去中心化 GitHub Skill/Agent/模板市场（安装前安全 Diff 与风险扫描）。
  - 新增 `src-tauri/src/commands/local_daemon.rs`（6 命令）与 `scripts/claw-cli.mjs`：严格绑定 `127.0.0.1` 的本地 HTTP Daemon 与 SHA-256 恒定时间校验的分级 Bearer Token（`read/chat/mission/admin`），支持外部 IDE / 脚本调用。
- **Pillar 4 · 长视频导演台 2.0（多轨 NLE × 角色定妆库 × 唇形同步）**：
  - 新增 `src-tauri/src/commands/media/nle_timeline.rs`（7 命令）、`NleTimelineEditor.tsx` 与 `CastLibraryPanel.tsx`：支持 5 轨可视化时间轴（主视频 / B-Roll 画中画 / 多角色对白 / BGM `sidechaincompress` 自动闪避 / 动态字幕）、SQLite 角色定妆库、**无 `libass` 依赖的 Canvas 透明 PNG 花字字幕叠加烧录**（配 `mov_text`/`.srt` 兜底）以及可插拔唇形同步/数字人中转适配。
- **Pillar 5 · 深度工程与科研超级大脑（Git Worktree × GraphRAG × 回放评测）**：
  - 新增 `src-tauri/src/commands/worktree.rs`（5 命令）与 `WorktreeDiffPanel.tsx`：Swarm 独立 `.claw-worktrees/` 沙箱并行编码、统一 Diff 审阅与一键合入清理。
  - 新增 `src-tauri/src/commands/graph_rag.rs`（7 命令）、`KnowledgeGraphPane.tsx` 与 `EvalReplayLab.tsx`：纯本地 SQLite Float32 向量 + 实体关系图谱三路混合召回（FTS5 + Cosine + 2-hop GraphRAG）、交互式椭圆径向 SVG 知识图谱，以及任务时间旅行分叉回放与多模型 Pareto 评测矩阵。
- **SQLite v4 幂等迁移与 OPC 活规格**：新增 `0006_v4_agi_os.sql`（15 张 v4.0 幂等表与索引，零新增 Cargo 依赖）及 `docs/claw-v4-agi-os-blueprint.md`、`.opc/spec.json`。

#### Changed

- **侧栏标签与媒体模型预设选择器细节打磨**：统一聊天侧栏筛选胶囊与行内圆点微胶囊视觉语言并对齐置顶标题缩进；将媒体工坊「推荐预设模型」升级为全宽单列结构化选项列表（含能力说明、和谐徽章与选中勾选，消除不规则换行与撞色）。

---

## [3.0.0] - 2026-12-31

### AGI 自主工作站 × 全链路长视频导演台

#### Added

- **AGI 任务台与自主长程任务引擎（Modules B & C）**：
  - 左侧 `ActivityRail` 新增独立 **「AGI 任务台（Missions）」** 一级入口（`React.lazy` 按需懒加载，主入口 JS 体积保持 `506.75 KB` ≤ `550 KB` 预算），并支持在 Chat 中通过 `/mission <目标>` 或消息操作栏一键「升级为自主任务」。
  - 新增 SQLite v3 幂等迁移 `0005_v3_agi_director.sql`（`missions`、`mission_nodes`、`storyboards`、`storyboard_shots` 与级联触发器）及 12 个 Rust 持久化命令。
  - 实现 DAG 目标拆解与 Kahn 拓扑环校验、最大并发 2 调度、失败带摘要自动重试、3 档自治审批（`plan_first` / `guard_risky` / `full_auto`）、步数与费用熔断上限以及暂停/恢复/改词/跳过/终止接管。
  - 内置 5 角色 Swarm 协同编队（`architect` / `researcher` / `coder` / `reviewer` / `director`，支持按角色覆写模型）、3 套高价值任务模板（全栈功能开发、竞品深度调研、30 秒品牌宣传长视频）、交互式 `MissionDagGraph` 流程图与横向 `SwarmSwimlane` 泳道看板。
- **全链路长视频导演台（Module A）**：
  - 单段视频时长放宽至 `5s / 8s / 10s / 15s`（MiniMax Hailuo 安全映射 `6/10s`，Wan/Kling/Seedance/Sora-2/Veo-3/自定义中转 `clamp(3, 30)`）。
  - 新增零依赖前端 `<video>` + `<canvas>` 尾帧提取（CORS 失败自动回退 Rust FFmpeg 抽帧），在 Media Studio 视频画板新增一键 **「续写下一段」**。
  - 新增 **「长视频导演台（StoryboardDirectorView）」**：支持 AI 一键拆镜（15s–60s）、角色/画风定妆锚点图、尾帧接力队列、逐镜 `synthesize_speech` TTS 旁白合成与本地 `ffmpeg_stitch.rs` 合成引擎（异构分辨率/30fps/yuv420p 规整、硬切与 `0.35s xfade` 转场、`libass` 硬烧或原生 `mov_text` 软字幕轨自动降级 + `.srt` 伴随文件）；无 FFmpeg 环境内置双 `<video>` 无缝连播与素材包导出。
- **零重型依赖本机 CDP Browser Agent（Module D）**：
  - 新增 `src-tauri/src/commands/browser_cdp.rs`，自动探测三端 Chrome / Edge / Chromium 并支持设置页路径覆写；独立临时 Profile 隔离、空闲端口 `127.0.0.1:0`、`CREATE_NO_WINDOW`、退出自动回收与 SSRF / `localhost` 白名单安全守卫。
  - 统一注册 8 项浏览器工具进入 Chat Agent 与 AGI Swarm（内置自主工具总数升级为 21 项），并在任务台右栏提供 `BrowserLivePane` 实时截屏视窗。
- **主动记忆与 `SKILL.md` 自我进化（Module E）**：
  - 新增 `reflection.ts` 与 `EvolutionDrawer` 进化审阅抽屉，任务结案或长对话复盘可结构化提炼候选长期记忆与标准 YAML frontmatter `SKILL.md`，用户勾选/编辑后一键落盘复用。

#### Changed

- 补齐 `package.json` 显式开发依赖 `@eslint/js` 以兼容 pnpm 严格提升；升级中英双语 i18n、Playwright E2E（新增 v3.0 端到端用例）及真机 Rust E2E（SQLite v3 + FFmpeg + Chrome CDP + 真实网关尾帧接力成片）。

---

## [2.2.2] - 2026-12-31

### Fixed

- **修复模型切换后下次提问回弹旧模型**：在已有会话中切换模型时同步持久化全局 `defaultModel`（`useModelSelection.ts`），Media Studio 手动切换生图/生视频模型同步持久化 `defaultImageModel` / `defaultVideoModel`（并在自定义服务商删除/停用时自动回退重置）。
- **彻底消除 Windows 后台命令黑框弹窗**：为 `powershell`（剪贴板）、`reg`（系统代理）、`rundll32`（外链）、`git`、`cmd` 与 MCP stdio 子进程全量注入 `CREATE_NO_WINDOW`（`0x0800_0000`）。
- **修复 Windows 11 悬浮窗黑标题栏透明残影与 `Alt+Space` 快捷键冲突**：移除启动时静态预建隐藏 `spotlight` 窗口改为按需懒创建；Windows 下关闭 `spotlight` 透明窗标志并启用原生阴影；Windows/Linux 全局快问快捷键改为 `Alt+Shift+Space`（macOS 维持 `⌥+Space`）。
- **修复 Media Studio 左侧视频历史缩略图破图**：视频记录不再将 `.mp4` 传入 `<img>`，无封面图时改用 `<video preload="metadata">` 渲染首帧，并为所有媒体缩略图增加 `onError` 优雅降级。

---

## [2.2.1] - 2026-12-31

### Fixed

- **修复应用内自动更新签名验签失败**：将 `src-tauri/tauri.conf.json` 内置 `plugins.updater.pubkey` 更新为与发布签名私钥匹配的公钥（Key ID `305F1B79494D7DD4`），解决热更新提示 `The signature was created with a different key than the one provided` 的问题。
- **CI 签名密钥一致性前置门禁**：新增 `scripts/verify-updater-key.mjs` 并接入 `.github/workflows/publish-release.yml`，在三端构建前自动校验签名私钥与 `tauri.conf.json` 公钥 Key ID 完全一致。

> **升级提示**：从 `v2.2.0` 及更早版本升级到 `v2.2.1` 需手动覆盖安装一次新安装包以更新内置公钥；安装 `v2.2.1` 后，后续 `v2.2.2+` 版本即可直接使用应用内一键自动更新。

---

## [2.2.0] - 2026-12-30

### GA 1.0 Public Release & Full-Stack Hardening

#### Added

- **首次启动纯 BYOK 2 步向导（Onboarding Wizard）**：支持中转站 / 无密钥分享码一键接入、官方平台（Anthropic / OpenAI / DeepSeek / MiniMax）直连以及本机 Ollama / LM Studio 免 Key 自动探测，并自动按模态分配默认对话 / 生图 / 生视频模型。
- **无密钥服务商分享码（`claw-provider://v1/...`）**：严格按 8 个公开白名单字段编解码，物理隔离 API Key / Secret / URL userinfo 凭据，支持一键复制与导入分享模板。
- **全局网络代理引擎**：Rust 后端统一管理 `reqwest` 代理策略，支持「跟随系统（macOS `scutil` / Windows 注册表 / 环境变量）」「自定义 HTTP/HTTPS 代理」「直连」三种模式、`NO_PROXY` 例外列表与连通性延迟探测。
- **端到端加密多设备云同步（E2EE Cloud Sync）**：支持 WebDAV（坚果云 / Alist / Nextcloud / 群晖）与 S3 兼容对象存储（阿里云 OSS / Cloudflare R2 / MinIO），Rust 客户端侧使用 PBKDF2-HMAC-SHA256（100,000 次迭代）+ AES-256-GCM 加密，采用确定性 `updated_at` LWW + Tombstone 双向增量合并；仅在启用加密、口令 ≥ 6 位且显式勾选时允许同步 API Key。
- **多格式会话导出与标签系统**：支持导出结构化 Markdown (`.md`)、独立浅/深色单文件 HTML (`.html`) 与纯前端 Canvas 2D 高清 2x Retina 长图分享卡片 (`.png`)；支持单条精选问答与全量会话导出，以及会话标签分组与筛选。
- **双引擎语音交互（STT / TTS）**：语音输入支持 Whisper / Transcribe / SenseVoice 等 API 音频转写与浏览器 `SpeechRecognition` 自动降级；消息朗读支持系统语音与 AI 高清 TTS 双引擎及全局单例播放控制。
- **一键脱敏诊断包与日志直达**：在 `设置 → 关于与更新` 提供 `导出脱敏诊断包`（`claw-diagnostics-v1`）与 `打开日志目录`，导出前双轮自动脱敏 `sk-*`、Bearer Token、AWS Key、URL Basic Auth 及常见敏感键值。
- **工程化 CI、产物预算门禁与 E2E 冒烟测试（Wave 3）**：新增 GitHub Actions PR CI 工作流（前端类型检查/Lint/单测/构建/预算校验、Rust 单测与 Clippy、Playwright Chromium E2E）、零依赖产物预算脚本 `scripts/check-bundle-budget.mjs`、Playwright 冒烟测试套件 `e2e/smoke.spec.ts`，以及完整开源文档（`README.md`、`CHANGELOG.md`、`LICENSE`、`SECURITY.md` 与 GitHub Issue 表单模板）。
- **全球化中英双语、长对话窗口化与版本体验升级（Wave 4）**：新增零依赖 219 键强类型中/英双语 i18n（设置与引导向导实时切换并同步 `html[lang]`）；`MessageList` 接入 40 条窗口化渲染与滚动锚点保活；新增 `Claw v2.2.0 更新亮点`（What's New）浮层与 `⌘/`（`Ctrl+/`）快捷键速查面板。

#### Security

- **本机 API Key 静态加密（Wave 0）**：SQLite `api_keys` 表升级为 `storage = 'enc-v1'`，采用 Rust `ring` AES-256-GCM（12 字节随机 Nonce + `claw-api-key:enc-v1:<provider>` AAD 绑定）加密存储；设备主密钥 `<app_data_dir>/claw.master.key` 通过临时文件 + `fsync` + `hard_link` 原子创建并强制 Unix `0600` 权限，历史 `plain` 记录按 CAS 懒升级，解密失败严格 fail-closed。
- **WebView CSP 与资产协议加固（Wave 0）**：移除 `tauri.conf.json` `script-src` 中的 `'unsafe-inline'`，将首屏主题防闪烁脚本独立外置为 `public/boot-theme.js`；将 `assetProtocol.scope` 从通配放行收紧为显式目录白名单，并显式 `deny` `claw.master.key`、`.claw.master.key.*` 与 `claw.db*`（含 `-wal`/`-shm`/`-journal`），开启 `requireLiteralLeadingDot`。

#### Changed

- **默认主题预设升级为工程钴蓝（Cobalt Blue）**：将默认强调色预设切换为 `cobalt-blue`，同步覆盖首屏引导脚本与设置面板默认值。
- **核心巨石模块重构拆分（Wave 2）**：将 7 个超长 TS / Rust 文件拆分为高内聚子模块：
  - Rust：`src-tauri/src/commands/custom_provider/`（`chat` / `models` / `parser` / `probe` / `types` / `tests`）、`src-tauri/src/commands/media/`（`image` / `video` / `video_protocol` / `storage` / `types` / `tests`）。
  - Frontend：`src/components/chat/composer/`、`src/components/media/composer/`、`src/components/settings/{providers,mcp,backup}/`。
- **仓库根目录卫生清理（Wave 3）**：清理根目录残留草稿 `.docx`、锁文件 `.~*`、预览图及本地缓存目录，补充 `.gitignore` 对 Playwright / staging / Office 临时文件的忽略规则。

#### Performance

- **前端产物体积瘦身 79%（Wave 1）**：对 9 大工作台视图、设置工作区、命令面板、引导向导与 Spotlight 实施 `React.lazy` 按需懒加载；将 `browser-fallback` 从主入口静态依赖解耦；精简 Shiki 高亮器按需加载并优化 Vite 分块策略，消除入口 `.wasm` 与 `vendor-mermaid` 预加载。

---

## [2.1.2] - 2026-12-30

### Fixed

- 对齐 8 个 `@tauri-apps/*` JS 包与 Rust `Cargo.lock` 协议版本（`@tauri-apps/api ~2.12.5`、`@tauri-apps/plugin-updater ~2.10.1` 等），修复桌面端流式空消息与检查更新 `null.available` 报错。
- 在 `chat-engine.ts` 增加底层空流错误护栏，新增 `tauri-plugin-parity.test.ts` 锁定 Channel 与 Updater 真实协议及版本一致性。
- 修复多模型 Arena 视图空闲列未自动同步已配置模型的问题（接入 `syncIdleColumnsWithAvailable`）。
- 修复 `enrichMediaPromptWithLlm` 失败后无法自动回退到已启用自定义中转站文本模型的问题。
- 对齐 `custom.ts` 与 `model-routing.ts` 单一事实源，为已识别的推理模型正确透传思考参数。
- 修复 Spotlight 占位符单行截断/多余滚动条，以及 `MessageList` 异步高度变化时的贴底追随问题。

---

## [2.1.1] - 2026-12-29

### Added

- 新增 Rust `get_system_proxy` 命令，自动探测环境变量、macOS `scutil` 与 Windows 注册表系统代理。
- 新增 `scripts/sync-release-mirror.sh` 脚本，一键同步 GitHub Release 跨平台产物、`SHA256SUMS.txt` 校验码、保留 minisign 签名的 `latest.json` 与国内免代理下载引导页。

### Fixed

- 升级 `tauri.conf.json` 更新器为双源容灾架构：主源为国内直连镜像 `https://korealu.top/claw-releases/latest.json`，备源为 GitHub Releases。
- `updater.ts` 直连遇网络/代理错误时自动切换系统代理重试，并将英文原始报错转为可操作中文提示；更新失败时在 `AboutTab` 与 `UpdatePrompt` 提供一键「手动下载最新版」直链兜底。
- 将 `.github/workflows/publish-release.yml` 的 macOS universal 构建调整至 `macos-15-intel`，规避 runner 排队超时取消问题。

---

## [2.1.0] - 2026-12-29

### Added

- **全链路商用级加固**：接入真实 Automations Agent 执行与本地时区 Cron 调度、多引擎 Web Search（Tavily / Brave / SearXNG / DuckDuckGo）、LLM 媒体提示词润色、68 款模型精准模态与思考能力识别。
- **代码与图表渲染升级**：接入 Shiki 语法高亮、Mermaid 串行防抖与明暗主题无闪烁重绘、智能贴底滚动与悬浮滚底按钮、两阶段备份恢复、`MediaLightbox` 跨作品翻页及全站高危操作 `ConfirmDialog`。

### Security

- 为 `claw.db` 强制启用 Unix `0600` 权限，为 `web_fetch` 落地私网/回环/云元数据 SSRF 防护与重定向逐跳校验。
- 补全外链系统浏览器校验、原生保存对话框、`closeToTray` 窗口托盘行为、打包 `.app` PATH 注入与 Shell 进程组清理。

### Fixed

- 重构 `ThinkingBlock` 流式展开/计时/自动折叠与复制；实现双端 `<think>` 拆分状态机与 UTF-8 跨 chunk 解码；多轮工具调用完整回传 `reasoning_content` 与 Anthropic `thinking + signature`；修复 `input_tokens` 归零、`streamViaTauri` 死锁与 `tool_results` 原子 UPSERT 持久化。
- 补齐 Wan3 720P 视频尺寸参数与 OpenAI I2I multipart 协议兼容。

---

## [2.0.1] - 2026-12-29

### Fixed

- 修复多服务商模型路由与中转站 Base URL 覆盖逻辑。
- 修复长流式输出超时中断、工作区路径解析、媒体工坊任务状态及错误提示体验问题。

---

## [2.0.0] - 2026-12-29

### Added

- **Claw 2.0 全能桌面 Agent 工作台**：升级三栏自主 Agent 2.0 引擎，内置 13 项本地与联网工具、MCP 2025 协议支持、文件 `FileCheckpoint` 自动快照回滚与右侧实时工作画布（文件树 / Artifact 预览 / 终端输出 / Unified Diff）。
- **多工作台矩阵**：新增 AI 生图/生视频媒体工坊、多模型 Arena 四宫格并发对比、本地 SQLite FTS5 + 向量混合 RAG 知识库、跨会话长期记忆、`SKILL.md` 技能库、Cron 自动化、Token 用量与成本分析以及全局透明 Spotlight 快问浮窗（`⌥+Space`）。
- **视觉与多模态路由**：落地纯中性纸感/石墨双主题与 6 套强调色预设、`/v1/models` 多模态自愈探测与自动路由、内联与画布同源 Mermaid 渲染及全局 Tailwind v4 过渡动效。

---

## [0.1.6] - 2026-12-28

### Added

- 落地 Claw 三叶汇流品牌视觉资产与 Tauri 全平台应用图标（macOS `.icns` / Windows `.ico` / PNG 套件）。

---

## [0.1.0] - [0.1.5] (2026-06-05 ~ 2026-06-12)

### Added

- 首个 Tauri 2 + React 19 多 Provider（Anthropic / OpenAI / DeepSeek / MiniMax / 自定义兼容端点）桌面聊天客户端发布。
- 实现本地 SQLite 持久化、扩展思考、流式输出、Markdown + KaTeX 渲染、系统提示词预设、首批本地文件工具、MCP 本地命令服务器 MVP 及 GitHub Actions 三端自动发布流水线。

[Unreleased]: https://github.com/luKorea/Claw/compare/v2.1.2...HEAD
[2.1.2]: https://github.com/luKorea/Claw/compare/v2.1.1...v2.1.2
[2.1.1]: https://github.com/luKorea/Claw/compare/v2.1.0...v2.1.1
[2.1.0]: https://github.com/luKorea/Claw/compare/v2.0.1...v2.1.0
[2.0.1]: https://github.com/luKorea/Claw/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/luKorea/Claw/compare/v0.1.6...v2.0.0
[0.1.6]: https://github.com/luKorea/Claw/compare/v0.1.5...v0.1.6
