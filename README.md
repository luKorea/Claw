# Claw

> Local-First、100% 开源的 BYOK（Bring Your Own Key）多 Provider AI 桌面工作台 · Tauri 2 + React 19 + Rust + SQLite

Claw 将多模型对话、自主 Agent 工具执行、AI 生图/生视频工坊、多模型并发竞技场、本地混合 RAG 知识库、长期记忆、定时自动化、用量成本分析与全局 Spotlight 快问统一到单个轻量原生桌面应用中。所有数据与密钥默认留存本机，无中心化账号绑定，无遥测上报。

---

## 核心工作台与能力矩阵

Claw 内置 **9 大核心工作台** 与完整的 BYOK 桌面基础设施：

| 工作台 / 能力模块 | 核心工程特性 |
| --- | --- |
| **1. Chat 主对话工作台** | 内置 Anthropic / OpenAI / DeepSeek / MiniMax + 自定义 OpenAI/Anthropic 兼容中转站 + 本机 Ollama / LM Studio；支持 Extended Thinking 深度思考与双端 `<think>` 流式拆分状态机；13 项内置 Agent 工具 + MCP 2025（Stdio & Streamable HTTP/SSE）+ 文件 `FileCheckpoint` 自动回滚与右侧实时画布（文件树 / Artifact / 终端 / Unified Diff）；原生剪贴板智能粘贴与多模态附件；会话标签分组筛选；Markdown / 独立 HTML / 2x Retina PNG 长图分享卡片导出；双引擎语音输入（STT）与消息朗读（TTS） |
| **2. 媒体工坊（Media Studio）** | 双栏 AI 生图、图生图（I2I）与 AI 生视频工作台；支持 `/v1/models` 多模态自动路由、参考图托盘、LLM 提示词润色对比卡片、作品历史持久化与 Lightbox 跨作品预览 |
| **3. 多模型竞技场（Arena）** | 四宫格无边距多模型并发流式对比，支持空闲列自动同步已配置模型与单栏独立重跑 |
| **4. 智能体与技能库（Agents & Skills）** | 4 个内置角色预设 + 自定义 Agent Profile（系统提示词与细粒度工具白名单）+ 本地 `SKILL.md` 技能管理 |
| **5. 本地知识库（Local RAG）** | 基于 SQLite FTS5 全文检索 + 128 维本地向量混合召回，支持自动切片分块与对话内 `@` / `kb_search` 上下文挂载 |
| **6. 长期记忆（Memories）** | 跨会话事实与偏好持久化，支持手动置顶管理与 Agent `memory_save` 工具自动沉淀 |
| **7. 定时自动化（Automations）** | 支持本地时区 Cron 表达式定时触发真实 Agent 后台执行，并推送系统桌面通知 |
| **8. 用量与成本分析（Analytics）** | 基于本机消息账本按模型与时间维度统计输入/输出 Token 消耗与估算费用 |
| **9. Spotlight 全局快问** | `⌥+Space`（Windows / Linux 为 `Alt+Space`）跨应用呼出独立透明悬浮快问窗口，支持一键将问答提升为主工作台正式会话 |

### BYOK 与桌面端基础设施

- **纯 BYOK 2 步首次引导**：首次启动 30 秒完成接入——支持中转站/分享码一键测试拉取模型并按模态自动分配默认模型、官方平台直连，或本机 Ollama / LM Studio 免 Key 探测；内置 6 套强调色预设（默认工程钴蓝 `cobalt-blue`）与明暗主题无闪烁切换。
- **无密钥服务商分享码（`claw-provider://v1/...`）**：严格按 8 个公开白名单字段（名称、协议、Base URL、流式模式、模型列表、默认模型、思考/工具开关）编解码，物理隔离任何 API Key、Token 或 URL 凭据。
- **全局网络代理**：Rust 后端统一管理 `reqwest` 代理，支持 **跟随系统**（自动探测 macOS `scutil` / Windows 注册表 / 环境变量）、**自定义 HTTP/HTTPS 代理** 与 **直连** 三种模式，内置 `NO_PROXY` 例外列表与实时连通性延迟探测。
- **端到端加密云同步（E2EE Cloud Sync）**：支持 WebDAV（坚果云 / Alist / Nextcloud / 群晖）与 S3 兼容存储（OSS / R2 / MinIO），客户端侧通过 PBKDF2-HMAC-SHA256 + AES-256-GCM 加密，采用确定性 `updated_at` LWW + Tombstone 双向增量合并。
- **一键脱敏诊断包**：在 `设置 → 关于与更新` 点击 **「导出脱敏诊断包」** 即可导出 `claw-diagnostics-v1` JSON（含版本、平台、代理状态、表计数、脱敏 Provider 主机名与最近 300 行脱敏日志），便于安全排障与提交 Issue。

---

## 下载、校验与首次运行指南

### 官方下载渠道

| 渠道 | 地址 | 说明 |
| --- | --- | --- |
| **GitHub Releases（全球）** | https://github.com/luKorea/Claw/releases/latest | 官方全平台构建产物（macOS Universal `.dmg` / Windows `.exe` & `.msi` / Linux `.AppImage` & `.deb`）与 `latest.json` |
| **国内免代理直连镜像** | https://korealu.top/claw-releases/ | 同步官方产物并保留原始 Tauri minisign 签名，附完整 `SHA256SUMS.txt` 与一键复制校验页 |

> 应用内置 Tauri 自动更新器（`设置 → 关于与更新 → 检查更新`），默认优先走国内直连镜像并在异常时自动回退至 GitHub Releases，安装前强制校验 minisign 公钥签名。

### SHA-256 完整性校验

从下载页获取对应版本的 `SHA256SUMS.txt` 后，在终端核对安装包哈希值：

```bash
# macOS
shasum -a 256 ~/Downloads/Claw_*.dmg

# Linux
sha256sum ~/Downloads/Claw_*.AppImage

# Windows (PowerShell)
Get-FileHash "$env:USERPROFILE\Downloads\Claw_*_x64-setup.exe" -Algorithm SHA256
```

### 未签名安装包首次运行说明

开源社区构建默认未内置商业代码签名证书，首次启动时系统安全机制会弹出拦截提示：

- **macOS（Gatekeeper 提示「已损坏」或「无法验证开发者」）**：先将 `Claw.app` 拖入 `/Applications`，再在终端执行一次隔离属性清除命令：

  ```bash
  xattr -cr /Applications/Claw.app
  ```

- **Windows（Microsoft Defender SmartScreen 蓝色弹窗）**：核对 SHA-256 一致后，点击弹窗中的 **「更多信息」** → **「仍要运行」** 即可完成安装。

---

## 安全与隐私架构

完整威胁模型、加密细节与漏洞报告流程请参阅 [SECURITY.md](./SECURITY.md)。

| 防护层面 | 实现机制与硬性约束 |
| --- | --- |
| **本机 API Key 静态加密** | SQLite `<app_data_dir>/claw.db` 的 `api_keys` 表采用 `storage = 'enc-v1'`；Rust 后端使用 `ring` AES-256-GCM（12 字节随机 Nonce + `claw-api-key:enc-v1:<provider>` AAD 绑定）加密；32 字节设备主密钥原子写入 `<app_data_dir>/claw.master.key`（Unix 严格 `0600` 权限，`claw.db` 同为 `0600`）；解密失败严格 fail-closed |
| **云同步端到端加密（E2EE）** | 信封格式 `claw-sync-enc-v1`，由 Rust 后端执行 PBKDF2-HMAC-SHA256（100,000 次迭代 + 16 字节随机 Salt）+ AES-256-GCM（12 字节随机 Nonce + AAD）；仅当启用加密、口令 `>= 6` 位且用户显式勾选时才允许包含 API Key，否则推送前物理剥离；远端密码与同步口令绝不落入 `localStorage` |
| **WebView CSP 与资产隔离** | 严格 CSP 已移除 `script-src 'unsafe-inline'`（首屏主题初始化外置至 `public/boot-theme.js`）；`assetProtocol` 仅放行显式用户目录白名单，强制 `deny` `claw.master.key`、`.claw.master.key.*` 与 `claw.db` / `-wal` / `-shm` / `-journal`，启用 `requireLiteralLeadingDot: true` |
| **SSRF 与网络边界防护** | `web_fetch`、远程图片抓取及网络代理连通性测试均执行词法校验 + DNS 解析 IP 拦截（封禁回环、RFC 1918 私网、CGNAT `100.64.0.0/10`、链路本地/云元数据 `169.254.169.254`、IPv6 ULA/Link-Local）+ 重定向逐跳复验（上限 5 跳） |
| **Agent 工具与路径防线** | 内置 13 项工具（`read_file` / `list_dir` / `write_file` / `edit_file` / `grep_search` / `find_files` / `run_shell` / `web_fetch` / `web_search` / `kb_search` / `memory_save` / `create_artifact` / `spawn_subagent`）；拦截系统与凭据目录（`/etc`、`/System`、`~/.ssh`、`~/.aws` 等）；支持 4 级审批模式（`read-only` / `ask` / `workspace-auto` / `full-auto`）与编辑前 `FileCheckpoint` 自动快照 |
| **零遥测与零硬编码密钥** | 仓库与发行包不含任何内置 API Key、第三方统计埋点或私密接口地址；外链打开仅放行 `http://`、`https://`、`mailto:` |

---

## 技术栈

- **桌面运行时**：Tauri 2 + Rust（`tokio`、`sqlx`、`reqwest`、`ring`、`cron`）
- **前端界面**：React 19 + TypeScript 5（strict）+ Vite 6 + Tailwind CSS 4 + Radix UI / shadcn
- **状态与渲染**：Zustand 5 + `react-markdown` + `remark-gfm` + KaTeX + Shiki + Mermaid 13
- **本机持久化**：SQLite（WAL 模式 + FTS5 全文索引）

---

## 项目目录结构

```text
.
├── .github/
│   ├── ISSUE_TEMPLATE/          # Bug 报告（含脱敏诊断包指引）与功能建议表单
│   └── workflows/               # ci.yml（PR 质量门禁）与 publish-release.yml（三端发版）
├── e2e/                         # Playwright 端到端冒烟测试套件
├── public/
│   ├── boot-theme.js            # 独立外置首屏防闪烁主题脚本（零 inline script）
│   └── brand/                   # Claw 品牌图标资产
├── scripts/
│   ├── check-bundle-budget.mjs  # 零依赖前端产物体积与 CSP 回归门禁
│   ├── sync-release-mirror.sh   # 国内镜像同步、SHA-256 校验与引导页生成
│   └── sync-release-version.mjs # 版本号同步脚本
├── src/
│   ├── components/
│   │   ├── arena/               # 多模型并发对比工作台
│   │   ├── canvas/              # 右侧实时工作画布（文件树 / Artifact / 终端 / Diff / Checkpoint）
│   │   ├── chat/
│   │   │   └── composer/        # 聊天输入器子模块（附件 / 剪贴板 / 语音 / @ 与 / 弹层）
│   │   ├── command/             # 全局命令面板（⌘+K）
│   │   ├── media/
│   │   │   └── composer/        # 媒体工坊胶囊输入器子模块（参考图 / 润色 Diff / 剪贴板）
│   │   ├── onboarding/          # 2 步纯 BYOK 首次启动引导向导
│   │   ├── prompts/             # 系统提示词预设管理
│   │   ├── settings/
│   │   │   ├── backup/          # E2EE 云同步、JSON 两阶段备份恢复与存储统计
│   │   │   ├── mcp/             # MCP 2025 服务器目录、编辑器与能力详情
│   │   │   └── providers/       # 内置、本地与自定义服务商配置与模型探测
│   │   ├── sidebar/             # 活动栏、工作区切换与会话列表
│   │   ├── spotlight/           # 全局透明 Spotlight 快问浮窗
│   │   ├── studios/             # Agents & Skills / Knowledge / Memory / Automations / Analytics
│   │   ├── tools/               # 工具开关与审批卡片
│   │   ├── ui/                  # Radix + Tailwind 原子组件
│   │   └── updater/             # 应用内更新提示与手动兜底
│   ├── hooks/                   # useChat / useConversations / useModels / useSettings 等
│   ├── lib/
│   │   ├── providers/           # Anthropic / OpenAI / DeepSeek / MiniMax / Custom 协议适配器
│   │   ├── tools/               # 13 项内置工具 Schema 与执行调度器
│   │   ├── chat-engine.ts       # 对话流式状态机与多轮工具循环引擎
│   │   ├── cloud-sync.ts        # E2EE 双向增量合并与墓碑引擎
│   │   ├── conversation-export.ts # Markdown / HTML / 2x Retina PNG 渲染导出
│   │   ├── provider-share.ts    # 无密钥服务商分享码编解码器
│   │   ├── voice.ts             # 双引擎语音 STT / TTS 核心层
│   │   └── diagnostics.ts       # 脱敏诊断包与日志目录桥接
│   ├── stores/                  # Zustand 领域状态仓库
│   └── types/                   # 共享 TypeScript 契约类型
└── src-tauri/
    ├── src/
    │   ├── commands/
    │   │   ├── custom_provider/ # 自定义服务商流式桥接、模型发现、SSE 解析与探测
    │   │   ├── media/           # AI 生图/生视频协议适配、轮询与本地存储
    │   │   ├── desktop.rs       # 托盘、Spotlight、代理探测、智能剪贴板与脱敏诊断包
    │   │   ├── mcp.rs           # MCP 2025 客户端运行时
    │   │   ├── settings.rs      # AES-256-GCM API Key 加密存储与设备主密钥管理
    │   │   ├── sync.rs          # WebDAV / AWS SigV4 S3 客户端与 E2EE 信封加解密
    │   │   ├── web.rs           # SSRF 防护网页抓取、多引擎联网搜索与本地运行时探测
    │   │   ├── voice.rs         # Rust 音频转写与语音合成桥接
    │   │   └── workstation.rs   # 工作区、知识库 FTS5+向量、记忆、技能与 Cron 调度
    │   ├── db/                  # SQLite 连接池、Schema 迁移与 0600 权限收紧
    │   └── util.rs              # UTF-8 流式解码、全局代理应用、敏感路径与多轮凭据脱敏
    ├── capabilities/            # Tauri 2 最小权限能力声明
    └── tauri.conf.json          # 窗口、严格 CSP、assetProtocol 隔离与双源更新配置
```

---

## 本地开发、验证与发布

### 环境要求

- **Node.js** >= 20 与 **pnpm**（推荐 v8+）
- **Rust** stable 工具链（开发桌面端及运行 Cargo 测试必需）
- Linux 平台构建需安装 `libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`libfuse2`、`patchelf`

### 开发启动

```bash
# 1. 安装前端依赖
pnpm install

# 2. 启动 Tauri 桌面端开发模式（前端 HMR + Rust 自动编译）
pnpm dev:tauri

# 仅启动 Web 前端预览（浏览器回退模式，用于纯 UI 调试）
pnpm dev
```

### 质量门禁与测试验证

```bash
# 前端类型检查、零警告 Lint、Vitest 单元测试、生产构建与产物预算校验
pnpm typecheck
pnpm lint
pnpm test:run
pnpm build
pnpm check:bundle

# Rust 后端单元测试与零警告 Clippy
(cd src-tauri && cargo test --lib && cargo clippy --all-targets -- -D warnings)

# Playwright 端到端冒烟测试（针对 dist/ 产物）
pnpm test:e2e
```

如需针对本机已配置密钥的真实服务商执行端到端联网冒烟测试（不打印明文密钥与认证头）：

```bash
pnpm test:real-providers
```

支持通过 `CLAW_DB_PATH`、`CLAW_SMOKE_PROVIDERS=deepseek,openai`、`CLAW_SMOKE_ALLOW_EMPTY=1` 或临时环境变量控制测试范围。

### 构建与多平台发布

```bash
# 当前操作系统原生打包
pnpm build:tauri

# macOS Universal（Apple Silicon + Intel）打包
pnpm build:tauri -- --target universal-apple-darwin

# macOS / Linux 交叉编译 Windows NSIS 安装包（需安装 cargo-xwin 与 x86_64-pc-windows-msvc）
pnpm build:tauri:windows:cross
```

**自动化发布流水线**：

1. 推送 `v*` 标签（如 `git tag v2.2.0 && git push origin v2.2.0`），触发 `.github/workflows/publish-release.yml` 在 Windows / macOS Universal / Linux 三端并行构建并发布至 GitHub Releases（自动附带 `latest.json` 与 minisign 签名）。
2. 发布完成后，可执行 `bash scripts/sync-release-mirror.sh v2.2.0` 将产物、校验码 `SHA256SUMS.txt` 与国内直连 `latest.json` 同步至镜像站。

---

## 常用快捷键

> Windows / Linux 平台请将 `⌘` 替换为 `Ctrl`，将 `⌥` 替换为 `Alt`。

| 快捷键 | 功能 |
| --- | --- |
| `⌥+Space` | 跨应用呼出 / 隐藏 Spotlight 全局快问浮窗 |
| `⌘+K` | 打开全局命令面板（检索会话、切换视图、执行快捷操作） |
| `⌘+N` | 新建会话 |
| `⌘+,` | 打开设置工作区 |
| `⌘+B` | 展开 / 收起左侧会话栏 |
| `⌘+⇧+L` | 展开 / 收起右侧实时工作画布 |
| `⌘+⇧+T` | 切换当前会话深度思考模式 |
| `@` / `/` | 输入框引用文件、Git Diff、知识库或执行 `/compact` 等斜杠指令 |

---

## 变更日志、安全与许可

- 完整版本变更记录：[CHANGELOG.md](./CHANGELOG.md)
- 安全架构与漏洞披露：[SECURITY.md](./SECURITY.md)
- 开源协议：[MIT License](./LICENSE)
