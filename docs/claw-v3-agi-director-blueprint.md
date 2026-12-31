# Claw v3.0「AGI 自主工作站 × 长视频导演台」完整终态工程蓝图

> 文档状态：已对齐拍板（2026-12-31），可直接作为换机后的开工单一事实源（SSOT）。  
> 适用仓库：`apps/claw-client`（`git@github.com:luKorea/Claw.git`，基线版本 `v2.2.2`）。  
> 工程原则：直达完整终态（不做阉割版 v1），严守 Tauri 2 安全基线（`CREATE_NO_WINDOW`、SSRF 防护、无 `'unsafe-inline'`、主入口 JS 体积预算门禁 `pnpm check:bundle`）。

---

## 1. 已对齐的核心设计决策（5/5）

| 维度 | 最终拍板方案 | 关键取舍理由 |
| --- | --- | --- |
| **长视频能力终态** | **全链路长视频导演台**：单段时长放宽至 `5s / 8s / 10s / 15s`（按上游模型族智能映射）+ 一键「尾帧续写 (+5s/+10s)」+ AI 自动拆镜串联（20s–60s）+ 本地无缝合成单支 MP4 | 上游视频模型单次 API 上限普遍为 5–10s，仅调大数字参数无法突破硬上限，必须用「尾帧接力 + 分镜串联 + 本地合成」彻底解决长视频生产 |
| **本地媒体引擎** | **混合最优解**：前端 `<video>` + `<canvas>` 零依赖秒提尾帧（100% 开箱可用）；多段 MP4 拼接 / 转场 / TTS 旁白 / SRT 字幕烧录优先调用本机 FFmpeg（内置一键探测与安装指引；未装 FFmpeg 时优雅降级为无缝连播播放器 + 素材包导出） | 避免内置 Sidecar 带来 35–50 MB 三端安装包膨胀，同时保证未装 FFmpeg 的用户也能 100% 跑通尾帧续写与连续观看 |
| **AGI 五大核心能力** | ① 自主长程任务引擎（Goal / DAG 任务图）② 多 Agent 协同编队（Swarm 团队）③ AGI × 长视频导演联动 ④ 主动记忆与自我进化（长期记忆 + 自动沉淀 `SKILL.md`）⑤ 浏览器自主操控（Browser Agent） | 从「单轮对话 + 工具」跃迁为可自主规划、分工协同、跨网页操控、产生成片并持续自我进化的桌面级 AGI 工作站 |
| **信息架构与入口** | 左侧主导航新增独立 **「AGI 任务台（Missions）」** 一级入口 + Chat 对话内 `/mission` 一键升级为自主任务 + Media Studio 顶栏内置 **「长视频导演台（Storyboard）」** 模式 | 保持 Chat 对话的纯粹静谧，同时为 DAG 流程图、Swarm 泳道、实时浏览器画面与长视频分镜时间轴提供充裕的多栏桌面空间 |
| **Browser 与安全护栏** | 零重型依赖本机 **Chrome / Edge CDP WebSocket 直连**（独立隔离 Profile、可视/无头切换、实时截屏回传）+ **3 档自治审批**（规划确认 / 高危拦截 / 全自主）+ **单任务最大步数与成本熔断上限** | 免除数百 MB 浏览器二进制分发；隔离用户日常登录态；防止自主长程任务与长视频连拍失控烧钱 |

---

## 2. 总体系统架构

```mermaid
flowchart TB
  subgraph UI["Frontend Workstation (React 19 + Zustand + Lazy Views)"]
    Chat["Chat 主对话 (/mission 一键升级)"]
    MissionView["AGI 任务台 (MissionsView)\nDAG 流程图 · Swarm 泳道 · Browser 实时视窗 · 审批/熔断栏"]
    MediaView["Media Studio\nAI 生图 · AI 生视频(5-15s/尾帧续写) · 长视频导演台(Storyboard)"]
    Evolution["主动记忆 & SKILL.md 进化审阅抽屉"]
  end

  subgraph Engine["Frontend Orchestration Engine (src/lib/agi/)"]
    Planner["DAG Mission Runner\n目标拆解 · 拓扑调度 · 失败自愈 · 步数/费用熔断"]
    Swarm["Multi-Agent Swarm Runtime\nArchitect · Researcher · Coder · Reviewer · Director"]
    Director["AI Video Director Pipeline\n剧本拆镜 · 角色定妆图 · 尾帧接力 · TTS 旁白"]
    Reflection["Self-Evolution Engine\n结案复盘 · 记忆提炼 · SKILL.md 沉淀"]
    FrameExt["Zero-Dep Last-Frame Extractor\nHTMLVideoElement + Canvas -> PNG DataURL"]
  end

  subgraph Rust["Tauri 2 Rust Backend (src-tauri/src/commands/)"]
    MediaRS["media/ (video + ffmpeg_stitch)\nFFmpeg 探测 · 抽尾帧兜底 · concat/xfade 拼接 · 混音/字幕"]
    BrowserRS["browser_cdp.rs\n本机 Chrome/Edge 探测 · CDP WebSocket · DOM/操作/截屏"]
    MissionDB["db/migrations + mission.rs\nmissions · mission_nodes · storyboards · storyboard_shots"]
    ToolsRS["现有本地工具 + MCP 2025 + Voice TTS + Memory/Skills"]
  end

  Chat --> Planner
  MissionView --> Planner
  Planner --> Swarm
  Swarm --> Director
  Swarm --> BrowserRS
  Swarm --> ToolsRS
  Planner --> Reflection
  Reflection --> Evolution
  MediaView --> Director
  Director --> FrameExt
  Director --> MediaRS
  Planner --> MissionDB
  MediaView --> MissionDB
```

---

## 3. 数据模型契约（SQLite Migration）

在 `src-tauri/src/db/mod.rs` 新增幂等表迁移（`CREATE TABLE IF NOT EXISTS`）：

### 3.1 `missions` 与 `mission_nodes`

```sql
CREATE TABLE IF NOT EXISTS missions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'planning', -- planning | awaiting_plan | running | paused | awaiting_approval | completed | failed | cancelled
  approval_mode TEXT NOT NULL DEFAULT 'guard_risky', -- plan_first | guard_risky | full_auto
  max_steps INTEGER NOT NULL DEFAULT 40,
  max_cost_usd REAL NOT NULL DEFAULT 3.0,
  steps_used INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0.0,
  workspace_id TEXT,
  summary TEXT,
  reflection_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mission_nodes (
  id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  role TEXT NOT NULL, -- architect | researcher | coder | reviewer | director
  deps_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending', -- pending | running | completed | failed | skipped | awaiting_approval
  attempts INTEGER NOT NULL DEFAULT 0,
  input_json TEXT,
  output_markdown TEXT,
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  tool_logs_json TEXT NOT NULL DEFAULT '[]',
  started_at INTEGER,
  finished_at INTEGER,
  FOREIGN KEY (mission_id) REFERENCES missions(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_mission_nodes_mission ON mission_nodes(mission_id, seq);
```

### 3.2 `storyboards` 与 `storyboard_shots`

```sql
CREATE TABLE IF NOT EXISTS storyboards (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  concept TEXT NOT NULL,
  target_duration_secs INTEGER NOT NULL DEFAULT 25,
  aspect_ratio TEXT NOT NULL DEFAULT '16:9',
  resolution TEXT NOT NULL DEFAULT '1080p',
  style_anchor_image_url TEXT,
  video_provider TEXT NOT NULL,
  video_model TEXT NOT NULL,
  voiceover_enabled INTEGER NOT NULL DEFAULT 0,
  subtitle_enabled INTEGER NOT NULL DEFAULT 0,
  transition TEXT NOT NULL DEFAULT 'cut', -- cut | fade
  final_video_path TEXT,
  status TEXT NOT NULL DEFAULT 'draft', -- draft | rendering | stitching | completed | failed
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS storyboard_shots (
  id TEXT PRIMARY KEY,
  storyboard_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  prompt TEXT NOT NULL,
  camera_motion TEXT,
  narration_text TEXT,
  duration_secs INTEGER NOT NULL DEFAULT 5,
  first_frame_url TEXT,
  last_frame_url TEXT,
  media_generation_id TEXT,
  video_url TEXT,
  audio_path TEXT,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | generating | succeeded | failed
  error_message TEXT,
  FOREIGN KEY (storyboard_id) REFERENCES storyboards(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_storyboard_shots_sb ON storyboard_shots(storyboard_id, seq);
```

---

## 4. 五大模块工程落地明细

### 模块 A：全链路长视频与「长视频导演台」（Media Studio 升级）

1. **单段视频时长放宽与协议适配**
   - 前端 `src/components/media/composer/constants.ts`：`VIDEO_DURATIONS` 从 `[5, 8, 10]` 扩展为 `[5, 8, 10, 15]`。
   - Rust `src-tauri/src/commands/media/video_protocol.rs` 与 `video.rs`：
     - MiniMax Hailuo 继续安全映射为 `6 / 10`（避免 400）；
     - Wan / Kling / Seedance / Sora-2 / Veo-3 / 自定义中转站透传用户所选秒数（`clamp(3, 30)`）。
2. **零依赖尾帧抽取与一键「续写下一段」**
   - 新增 `src/lib/video-frame.ts`：
     - `extractLastFrameFromVideoUrl(url: string): Promise<string>`：创建离屏 `<video crossOrigin="anonymous" muted playsInline>`，seek 到 `Math.max(0, duration - 0.08)`，绘制 `<canvas>` 输出 `image/png` Data URL；
     - 遇到远端 CORS 限制或解码失败时，自动降级调用 Rust `extract_video_last_frame(url_or_path)`（FFmpeg `-sseof -0.1 -frames:v 1`）。
   - 在 `src/components/media/MediaArtboardStage.tsx` 已完成视频的操作栏新增 **`续写下一段`** 按钮：自动提取当前视频尾帧填入 `firstFrameDataUrl`，支持一键 AI 续写下一段剧情提示词并串联生成。
3. **长视频导演台（`src/components/media/StoryboardDirectorView.tsx`）**
   - **入口**：Media Studio 顶部切换栏支持 `AI 生图` | `AI 生视频` | `长视频导演`（或在生视频视图顶部提供「单镜 / 长片导演台」分段切换，确保 248px 侧栏不拥挤）。
   - **AI 一键拆镜**：输入一句话创意 + 目标总时长（`15s / 25s / 40s / 60s`）+ 画风/配音/字幕开关 → 调用当前对话 LLM 输出严格 JSON 分镜列表（每镜：画面提示词、运镜、时长、旁白台词）。
   - **定妆参考图锁定**：先生成 1 张角色/场景定妆图（可重绘或上传本地图），作为第 1 镜首帧与全片画风锚点。
   - **尾帧接力渲染队列**：按序逐镜调用 `generate_video` → 轮询完成 → 自动抽尾帧注入下一镜 `firstFrameUrl` → 实时展示时间轴卡片进度；任意单镜支持重绘、改词、调序或删除。
   - **Rust 本地合成引擎（`src-tauri/src/commands/media/ffmpeg_stitch.rs`）**：
     - `detect_ffmpeg_status()`：复用 `enriched_path()` 与 `configure_no_window_tokio` 探测 `ffmpeg` / `ffprobe` 版本与路径。
     - `extract_video_last_frame(source)`：远端先落临时文件（经 SSRF 校验），再用 FFmpeg 抽最后一帧返回 Base64 PNG。
     - `stitch_storyboard_video(input)`：
       - 先统一各镜分辨率、SAR、帧率（`30fps`）与像素格式（`yuv420p`），避免异构模型片段 `concat` 报错；
       - 支持硬切与 `xfade` 柔和转场（`0.35s`）；
       - 启用旁白时，逐镜调用现有 `synthesize_speech` 合成音频并按时间轴对齐混音；启用字幕时自动生成 `.srt` 并通过 `subtitles` 滤镜烧录；
       - 导出单支完整 `.mp4` 并支持系统文件管理器定位。
     - **无 FFmpeg 优雅降级**：前端内置双 `<video>` 无缝连播预览器 + 一键导出素材包（所有分镜 `.mp4` + `script.md` + `subtitles.srt`）+ 一键复制安装命令（macOS `brew install ffmpeg` / Windows `winget install Gyan.FFmpeg`）。

---

### 模块 B：自主长程任务引擎（Autonomous Goal / DAG Engine）

- **Rust 持久化命令（`src-tauri/src/commands/mission.rs`）**：
  - `list_missions` / `get_mission_detail` / `create_mission` / `update_mission` / `delete_mission`
  - `upsert_mission_nodes` / `update_mission_node`
  - `list_storyboards` / `get_storyboard_detail` / `upsert_storyboard` / `upsert_storyboard_shots` / `delete_storyboard`
- **前端编排引擎（`src/lib/agi/mission-runner.ts`）**：
  - **规划阶段**：Architect 将目标拆解为 2–8 个无环 DAG 节点（校验拓扑无环）；`plan_first` 模式下停在 `awaiting_plan` 让用户编辑/增删节点后点击「批准并开始」。
  - **并发调度**：所有前置 `deps` 已 `completed` 的就绪节点按最大并发度（默认 2）并行执行；单节点失败自动带错误摘要重试最多 2 次。
  - **三档审批与成本熔断**：
    - `plan_first`：规划确认 + 高危动作（写文件 / Shell / 浏览器提交 / 启动批量视频生成）拦截；
    - `guard_risky`：自动开始执行，仅高危动作弹窗确认；
    - `full_auto`：仅在触达 `max_steps` 或 `max_cost_usd` 熔断线时暂停。
  - **中途接管**：任务运行中随时支持「暂停」「编辑某节点指令并重试」「跳过失败节点继续」「恢复」「终止」。

---

### 模块 C：多 Agent 协同编队（Multi-Agent Swarm）

- **5 个内置角色（`src/lib/agi/swarm-roles.ts`，支持按角色覆写绑定模型）**：
  1. `architect`（主控架构师）：目标拆解、依赖编排、最终总结报告。
  2. `researcher`（情报研究员）：`web_search`、`web_fetch`、知识库 FTS5 与 Browser Agent 网页采集。
  3. `coder`（全栈工程师）：工作区文件读写、补丁编辑、Shell 执行与单测验证。
  4. `reviewer`（红队审校官）：独立复核代码/方案/成片脚本缺陷，输出 `PASS` 或打回修订建议。
  5. `director`（视觉导演）：直连模块 A 的长视频导演台，自动完成「剧本拆镜 → 定妆图 → 尾帧接力长视频 → TTS 旁白字幕 → FFmpeg 成片」。
- **AGI 任务台 UI（`src/components/missions/`，通过 `React.lazy` 懒加载）**：
  - **左侧导航栏**：新增独立一级图标 **「AGI 任务台」**；同时在 Chat 输入框支持 `/mission <目标>` 或消息操作栏一键「升级为自主任务」。
  - **三栏布局**：
    - 左栏（248px）：任务列表 + `+ 新建自主任务` + 3 个内置高价值模板（`全栈功能开发`、`竞品深度调研`、`30 秒品牌宣传长视频`）。
    - 中栏：顶部进度/步数/费用/审批模式与控制条 + 可切换 **DAG 任务流程图（`MissionDagGraph.tsx`）** / **Swarm 角色泳道（`SwarmSwimlane.tsx`）** + 实时流式日志。
    - 右栏（可折叠检查器）：节点产物预览（Markdown / Diff / 视频播放 / **Browser 实时截屏画面**）+ 人工审批卡片。

---

### 模块 D：零重型依赖本机 CDP Browser Agent（`src-tauri/src/commands/browser_cdp.rs`）

- **零额外二进制分发**：自动探测本机已安装的 Chrome / Edge / Chromium 路径（macOS `/Applications/...`、Windows `Program Files` / `LocalAppData`、Linux `google-chrome` / `chromium`），并支持设置页手动覆写。
- **隔离与安全红线**：
  - 每次会话使用独立临时 `user-data-dir` 与本地空闲端口（`127.0.0.1:0`），退出任务或关闭应用时自动回收子进程；
  - Windows 强制注入 `CREATE_NO_WINDOW`；
  - 所有 `browser_navigate` URL 强制经过现有 `validate_public_fetch_url_lexical` + SSRF 防护（仅放行本机开发验收 `localhost/127.0.0.1` 白名单开关，拦截云元数据与 `file://` 等危险协议）。
- **6 个统一工具（同步注入 Chat Agent 与 AGI Swarm，`src/lib/agi/browser-tools.ts`）**：
  - `browser_navigate(url, headless?)`
  - `browser_snapshot()`：返回精简可交互元素索引（`[e1] button "搜索"`）+ 页面标题/URL/正文摘要（严格控 token）
  - `browser_click(ref_or_selector)` / `browser_type(ref_or_selector, text, submit?)` / `browser_scroll(direction)`
  - `browser_screenshot()`：通过 CDP `Page.captureScreenshot` 抓取 PNG，推送 Tauri Event 供任务台 `BrowserLivePane` 实时展示
  - `browser_extract(selector?)`
  - `browser_close()`

---

### 模块 E：主动记忆与自我进化（`src/lib/agi/reflection.ts` + `EvolutionDrawer.tsx`）

- 每次 Mission 结案（或长对话手动触发「提炼经验」）后，调用 `quickModel` 进行结构化复盘，返回：
  1. **候选长期记忆**（用户偏好、代码库约定、排坑记录）— 用户在 `EvolutionDrawer` 勾选后一键调用既有 `save_memory` 写入 SQLite。
  2. **候选 `SKILL.md` 技能模板**（自动生成带 YAML frontmatter + 触发条件 + 复现步骤的标准技能文件）— 用户预览/微调后一键调用既有 `save_local_skill` 落盘，全工作台即刻可被 `/skill` 与 Agent 检索复用。

---

## 5. 分波次并发实施路径（换机后直接按此顺序开工）

> 换机拉取仓库后，先确认 `git pull origin main` 在 `v2.2.2+` 基线上，然后按以下 4 个无文件冲突波次推进：

- **Wave 1 — 数据底座与 Rust 原生引擎**
  - 文件：`src-tauri/src/db/mod.rs`、`src-tauri/src/commands/mission.rs`、`src-tauri/src/commands/media/ffmpeg_stitch.rs`、`src-tauri/src/commands/media/video_protocol.rs`、`src-tauri/src/commands/media/video.rs`、`src-tauri/src/commands/browser_cdp.rs`、`src-tauri/src/lib.rs`、`src-tauri/Cargo.toml`（按需引入轻量 `tokio-tungstenite` 做 CDP WebSocket）。
  - 门禁：`cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` + `cargo test --manifest-path src-tauri/Cargo.toml --lib`。
- **Wave 2 — 全链路长视频导演台（Frontend）**
  - 文件：`src/lib/video-frame.ts`、`src/stores/storyboards.ts`、`src/components/media/StoryboardDirectorView.tsx`、`src/components/media/MediaStudioView.tsx`、`src/components/media/MediaArtboardStage.tsx`、`src/components/media/composer/constants.ts`。
  - 门禁：新增 `video-frame.test.ts` 与 `StoryboardDirectorView.test.tsx`，`pnpm test:run` 全绿。
- **Wave 3 — AGI 任务台 × Swarm 编队 × Browser 工具 × 主动进化（Frontend）**
  - 文件：`src/lib/agi/{types,mission-runner,swarm-roles,director-pipeline,reflection,browser-tools}.ts`、`src/stores/missions.ts`、`src/components/missions/{MissionsView,MissionDagGraph,SwarmSwimlane,BrowserLivePane,EvolutionDrawer}.tsx`、`src/App.tsx`（`React.lazy` 接入）、左侧导航栏、Chat `/mission` 升级入口、`src/lib/i18n.ts`。
  - 门禁：新增 `mission-runner.test.ts`、`MissionsView.test.tsx`、`reflection.test.ts`，`pnpm test:run` 全绿。
- **Wave 4 — 全量质量门禁与实机视觉验收**
  - 全量命令：
    ```bash
    cd apps/claw-client
    pnpm typecheck && pnpm lint && pnpm test:run && pnpm build && pnpm check:bundle && pnpm test:e2e
    cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings && cargo test --manifest-path src-tauri/Cargo.toml --lib
    ```
  - 启动本地开发服并在真实浏览器验收：长视频导演台（拆镜/续写/连播/FFmpeg 状态提示）、AGI 任务台（DAG 视图/Swarm 泳道/熔断与审批/进化抽屉）、亮/暗双主题实机截图审阅，全部确认无误后再统一发版 `v3.0.0`。
