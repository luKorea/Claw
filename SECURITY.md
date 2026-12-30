# 安全策略与架构说明 (Security Policy)

Claw 是一款 **Local-First、100% 开源的 BYOK（Bring Your Own Key）多 Provider AI 桌面工作台**。所有对话历史、记忆、知识库与密钥默认仅保存在用户本机，不依赖任何中心化账号或云端中转后端。

## 支持的安全更新版本

| 版本 | 安全维护状态 |
| --- | --- |
| `2.2.x`（当前 GA 1.0 分支） | 支持 |
| `2.1.x` | 仅接收高危安全修复 |
| `< 2.0.0` | 已停止维护（请升级至最新版本） |

## 威胁模型（Threat Model）

### 设计覆盖的防护边界

- **本地静态凭据泄露防护**：降低备份同步误拷贝、其他非特权进程或 WebView 漏洞直接读取明文 API Key 的风险。
- **WebView XSS / 协议越权隔离**：通过严格 CSP 与 Tauri `assetProtocol` 路径黑名单，阻断脚本注入与资产协议直接读取敏感数据文件。
- **SSRF 与内网探测防护**：防止 Agent 工具、网页抓取或代理连通性测试被诱导访问回环地址、内网段或云元数据端点。
- **不受信任外部云存储防护**：在 WebDAV / S3 同步场景下，即使云盘服务商或传输链路上游被攻破，密文快照仍无法在缺少口令的情况下被解密。
- **Agent 工具最小权限与可回滚**：限制文件系统访问范围，禁止触及敏感系统/凭据目录，写入前保留文件检查点（FileCheckpoint）并支持审批拦截。
- **误操作泄露防线**：通过无密钥服务商分享码与脱敏诊断包机制，减少用户在社区排障或团队共享中转配置时意外泄露明文密钥的概率。

### 明确不覆盖的场景（Out of Scope）

- **已失陷的宿主机操作系统 / Root 权限恶意软件**：攻击者若已获得当前操作系统用户权限或内存读取权限，可直接访问设备主密钥或进程内存中的运行时密钥。
- **用户主动连接的第三方 API 中转站或模型服务商本身的可信性**：Claw 仅按用户配置将请求发往目标 API Endpoint，无法约束第三方服务端对请求内容的留存策略。
- **用户主动开启 `full-auto` 审批模式后由模型执行的合法工作区命令**：请仅在受信任的工作目录中启用自动审批，并在高风险仓库保持 `ask` 或 `read-only` 模式。

## 核心安全机制

### 1. 本机 API Key 静态加密（`enc-v1`）

- **存储位置**：`<app_data_dir>/claw.db` 的 `api_keys` 表（`storage = 'enc-v1'`）。
- **加密算法**：由 Rust 后端通过 `ring` 执行 **AES-256-GCM** 认证加密，载荷格式为 `v1:` + Base64(`12 字节随机 Nonce || 密文 || 16 字节 GCM Tag`)。
- **上下文绑定（AAD）**：每条密钥加密时将 `claw-api-key:enc-v1:<provider>` 绑定为 AAD，防止跨 Provider 密文移植攻击。
- **设备主密钥**：首次启动时在 `<app_data_dir>/claw.master.key` 通过同目录临时文件 + `fsync` + `hard_link` 原子生成 32 字节 CSPRNG 随机密钥，Unix 平台自创建起即强制 `0600` 权限（无 TOCTOU 窗口）；`claw.db` 同步收紧至 `0600`。
- **Fail-Closed 解密与平滑升级**：密文损坏、AAD 不匹配或主密钥不一致时严格报错，绝不返回乱码或静默覆盖；历史 `storage = 'plain'` 记录读取时通过带 CAS 条件的 SQL 懒升级为 `enc-v1`。
- **前端零明文持久化**：前端状态与 `localStorage` 仅保留脱敏预览（如 `sk-…1234`），不写入明文密钥。

### 2. WebView CSP 与 `assetProtocol` 隔离

- **无 `script-src 'unsafe-inline'`**：`src-tauri/tauri.conf.json` 已移除 `script-src` 中的 `'unsafe-inline'`；首屏防闪烁主题初始化逻辑剥离至外部静态脚本 `public/boot-theme.js`。
- **最小化资产协议范围**：`assetProtocol.scope` 仅放行用户常见媒体与工作目录，同时通过 `deny` 规则显式封禁 `$APPDATA/claw.master.key`、`$APPDATA/.claw.master.key.*`、`$APPDATA/claw.db`、`$APPDATA/claw.db-wal`、`$APPDATA/claw.db-shm`、`$APPDATA/claw.db-journal`，并启用 `requireLiteralLeadingDot: true`。
- **外链协议校验**：打开系统浏览器仅放行 `http://`、`https://`、`mailto:`，拒绝 `javascript:`、`file:`、`data:` 与控制字符。

### 3. 端到端加密云同步（E2EE Cloud Sync）

- **信封格式**：`claw-sync-enc-v1`，由 Rust 后端在上传前完成加密、下载后完成解密（WebDAV 与 S3 兼容存储均适用）。
- **密钥派生与认证加密**：使用 **PBKDF2-HMAC-SHA256**（100,000 次迭代，每次加密生成 16 字节随机 Salt，校验合法范围 `10,000..=2,000,000`）派生 256 位密钥，配合 **AES-256-GCM**（12 字节随机 Nonce，AAD 绑定 `claw-sync-enc-v1`）。
- **API Key 同步铁律**：仅当同时满足 `encryptEnabled === true`、`includeApiKeys === true` 且同步口令长度 `>= 6` 位时，快照才允许携带 API Key；否则在推送前物理剥离 `apiKeys` 字段。
- **同步凭据隔离**：WebDAV/S3 密码（`sync:remote-secret`）与同步加密口令（`sync:passphrase`）均加密存入本机 `api_keys` 表，严禁写入 `localStorage`，且 `sync:*` 凭据本身永不纳入云同步快照。

### 4. SSRF、代理与分享码防护

- **SSRF 三层校验**：`web_fetch`、远程图片拉取及网络代理连通性测试在请求前校验协议与主机名（拦截 `localhost`、`*.local`、`*.internal`、`metadata.google.internal` 等）、解析 DNS 校验目标 IP（拦截回环、RFC 1918 私网、CGNAT `100.64.0.0/10`、链路本地及云元数据 `169.254.169.254`、IPv6 ULA / Link-Local / IPv4-mapped）、并在每次 HTTP 重定向（上限 5 跳）重新校验。直连模式下额外核验最终连接对端 IP。
- **无密钥服务商分享码（`claw-provider://v1/...`）**：编码端仅按 8 个公开字段白名单（`name`、`protocol`、`baseUrl`、`streamMode`、`modelIds`、`selectedModelId`、`supportsThinking`、`supportsTools`）构造载荷，物理隔离任何密钥字段；解码端强制校验 `https://` 或本机回环 `http://`，拒绝带 `user:pass@` URL 凭据的端点。
- **文件系统与 Shell 工具防线**：内置文件读写工具拦截高危系统目录及用户凭据目录（如 `/etc`、`/System`、`~/.ssh`、`~/.aws` 等），支持 `read-only` / `ask` / `workspace-auto` / `full-auto` 四级审批模式，并在修改文件前记录可回滚的 `FileCheckpoint`。

### 5. 一键脱敏诊断包（`claw-diagnostics-v1`）

通过应用内 **`设置 → 关于与更新 → 导出脱敏诊断包`** 导出的 JSON 文件专门用于安全排障：

- **包含内容**：应用版本号、操作系统与 CPU 架构、全局代理模式与已脱敏代理 URL、`NO_PROXY` 配置、SQLite 核心表记录计数、自定义服务商脱敏摘要（仅含 `host[:port]` 与模型数量，不含路径参数或凭据）、以及最近 300 行脱敏应用日志。
- **自动脱敏范围**：在日志逐行阶段与 JSON 序列化后执行双轮正则扫描，自动替换为 `[REDACTED]` / `[REDACTED_KEY]`：
  - URL Basic Auth 凭据（`scheme://user:pass@host`）
  - HTTP `Bearer <token>` 认证头
  - `sk-*` 格式 API Key
  - AWS Access Key ID（`AKIA*` / `ASIA*`）
  - 常见键值敏感字段（`x-api-key`、`api_key`、`password`、`secret`、`access_token`、`refresh_token`、`auth_token`、`token`、`passphrase` 等）
- **不包含内容**：绝不导出 `api_keys` 表内容、设备主密钥 `claw.master.key`、会话正文消息、记忆正文或知识库文档内容。
- **提交前建议**：自动化脱敏覆盖主流凭据模式，但仍建议在公开上传前快速浏览导出的 JSON 文件，确认无自定义私密域名或非标准格式令牌残留。

## 漏洞报告流程

如果你在 Claw 中发现安全漏洞，请遵循负责任披露原则，**切勿**在公开 Issue 中直接披露可复现的漏洞利用细节或粘贴任何真实 API Key / 口令。

### 推荐方式：GitHub Security Advisories（私密通道）

请直接通过 GitHub 仓库的私密安全公告入口提交报告：

- https://github.com/luKorea/Claw/security/advisories/new

### 非敏感安全改进建议

若问题不涉及可被利用的凭据泄露、RCE 或越权漏洞（例如安全文档补充、依赖升级建议），可通过以下入口提交 Issue：

- https://github.com/luKorea/Claw/issues/new/choose

### 报告建议包含的信息

1. 受影响的 Claw 版本、操作系统与架构（如 `v2.2.0 / macOS arm64`）。
2. 漏洞类别、触发前提与影响范围评估。
3. 最小复现步骤或 PoC（请全部使用占位符替换真实密钥与路径）。
4. 如有修复思路或补丁建议，欢迎一并附上。

### 响应与披露约定

- **初步确认**：维护者将在 72 小时内确认收到报告并评估严重级别。
- **修复与发布**：确认有效的高危漏洞将优先修复，并在发布新版本及更新 [CHANGELOG.md](./CHANGELOG.md) 后再公开安全细节。
- **致谢**：在征得报告者同意的前提下，我们将在对应发布说明与安全公告中致谢贡献者。
