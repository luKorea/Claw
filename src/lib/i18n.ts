import { useCallback } from 'react';

import { isTestRuntime } from '@/lib/tauri-bridge';
import { useSettingsStore } from '@/stores/settings';
import type { AppLocale } from '@/types/workstation';

export type ResolvedLocale = 'zh-CN' | 'en-US';
export type I18nVars = Record<string, string | number>;

/**
 * 将用户设置的语言偏好解析为实际生效语言。
 *
 * - 显式指定 `'zh-CN'` / `'en-US'` 时直接返回。
 * - `'system'` 在 Vitest 或 Playwright 自动化环境中固定返回 `'zh-CN'`，
 *   确保现有中文单测与 E2E 断言稳定通过；在真实桌面/浏览器环境中读取 `navigator.language`。
 */
export function resolveLocale(locale: AppLocale): ResolvedLocale {
  if (locale === 'zh-CN' || locale === 'en-US') {
    return locale;
  }
  if (
    isTestRuntime() ||
    (typeof navigator !== 'undefined' && navigator.webdriver === true)
  ) {
    return 'zh-CN';
  }
  const lang =
    typeof navigator !== 'undefined' && typeof navigator.language === 'string'
      ? navigator.language.toLowerCase()
      : '';
  if (lang.startsWith('zh')) return 'zh-CN';
  if (lang.startsWith('en')) return 'en-US';
  return 'zh-CN';
}

const MESSAGES = {
  // ActivityRail
  'rail.navLabel': ['工作台主导航', 'Workstation Navigation'],
  'rail.brandAria': ['Claw 对话工作台', 'Claw Chat Workstation'],
  'rail.brandTooltip': ['Claw 2.0 Workstation', 'Claw 2.0 Workstation'],
  'rail.chat': ['对话工作台', 'Chat'],
  'rail.media': ['视觉创作', 'Media Studio'],
  'rail.mediaTooltip': ['AI 生图与生视频', 'AI Image & Video Studio'],
  'rail.arena': ['多模型 Arena', 'Multi-Model Arena'],
  'rail.arenaTooltip': ['多模型 Arena 同屏对比', 'Multi-Model Arena Side-by-Side'],
  'rail.missions': ['AGI 任务台', 'AGI Missions'],
  'rail.missionsTooltip': [
    'AGI 自主长程任务台与多 Agent Swarm',
    'AGI Autonomous Missions & Multi-Agent Swarm',
  ],
  'rail.runningMissions': [
    '{count} 个自主任务运行中',
    '{count} autonomous missions running',
  ],
  'rail.agents': ['Agent 与 Skills', 'Agents & Skills'],
  'rail.knowledge': ['本地知识库', 'Knowledge Base'],
  'rail.memories': ['长期记忆', 'Memory'],
  'rail.automations': ['定时自动化', 'Automations'],
  'rail.imBridge': ['远程 IM 与触发器', 'Remote IM & Triggers'],
  'rail.imBridgeTooltip': [
    '7×24 事件触发器与手机 IM 双向遥控',
    '7×24 Event Triggers & Zero-Server IM Remote Bridge',
  ],
  'rail.ecosystem': ['MCP 与生态中心', 'MCP & Ecosystem Hub'],
  'rail.ecosystemTooltip': [
    '远程 MCP 2025、GitHub 开放市场与本机 Daemon/CLI',
    'Remote MCP 2025, GitHub Marketplace & Local Daemon/CLI',
  ],
  'rail.jarvis': ['Jarvis 实时看屏语音', 'Jarvis Live Screen & Voice'],
  'rail.jarvisTooltip': [
    'Jarvis 实时看屏与双模语音操控 (⌘⇧J)',
    'Jarvis Live Screen & Dual-Mode Voice (⌘⇧J)',
  ],
  'rail.analytics': ['用量与成本', 'Analytics'],
  'rail.pendingApprovals': ['{count} 项待审批', '{count} pending approvals'],
  'rail.expandSidebar': ['展开会话侧栏', 'Expand Conversation Sidebar'],
  'rail.expandSidebarTooltip': ['展开会话侧栏 (⌘B)', 'Expand Sidebar (⌘B)'],
  'rail.search': ['全局命令与搜索', 'Search'],
  'rail.searchTooltip': ['全局搜索与命令 (⌘K)', 'Search & Commands (⌘K)'],
  'rail.spotlight': ['快问浮窗', 'Spotlight'],
  'rail.spotlightTooltip': ['快问浮窗 Spotlight (⌘⇧P)', 'Spotlight Quick Ask (⌘⇧P)'],
  'rail.switchToLight': ['切换到浅色主题', 'Switch to Light Theme'],
  'rail.switchToDark': ['切换到深色主题', 'Switch to Dark Theme'],
  'rail.switchToLightTooltip': ['切换到浅色模式', 'Switch to Light Mode'],
  'rail.switchToDarkTooltip': ['切换到深色模式', 'Switch to Dark Mode'],
  'rail.settings': ['打开设置', 'Settings'],
  'rail.settingsTooltip': ['设置 (⌘,)', 'Settings (⌘,)'],

  // SettingsWorkspace
  'settings.title': ['设置', 'Settings'],
  'settings.back': ['返回', 'Back'],
  'settings.expandNav': ['展开设置导航', 'Expand settings navigation'],
  'settings.collapseNav': ['收起设置导航', 'Collapse settings navigation'],
  'settings.navAria': ['设置功能', 'Settings navigation'],
  'settings.group.models': ['模型配置', 'Models'],
  'settings.group.tools': ['工具与扩展', 'Tools & Extensions'],
  'settings.group.general': ['常规与数据', 'General & Data'],
  'settings.section.providers': ['模型服务', 'Model Providers'],
  'settings.section.providersDesc': [
    '管理内置、本地与自定义模型服务商及可用模型目录',
    'Manage built-in, local, and custom providers and model catalogs',
  ],
  'settings.section.defaultModel': ['默认模型', 'Default Models'],
  'settings.section.defaultModelDesc': [
    '配置主力助手、快问命名、翻译模型与默认思考预算',
    'Configure default chat, quick-ask, translation models, and thinking budget',
  ],
  'settings.section.webSearch': ['网络搜索', 'Web Search'],
  'settings.section.webSearchDesc': [
    '配置联网搜索引擎、检索条数与网页正文阅读器',
    'Configure search engines, result counts, and built-in web reader',
  ],
  'settings.section.mcp': ['MCP 服务器', 'MCP Servers'],
  'settings.section.mcpDesc': [
    '管理本地 Stdio 与远程 Streamable HTTP / SSE 扩展协议',
    'Manage local Stdio and remote Streamable HTTP / SSE MCP servers',
  ],
  'settings.section.tools': ['内置工具与安全', 'Built-in Tools & Safety'],
  'settings.section.toolsDesc': [
    '设置默认审批策略与 27 项内置自主工具开关',
    'Configure default approval policy and 27 built-in autonomous tools',
  ],
  'settings.section.display': ['常规与显示', 'General & Display'],
  'settings.section.displayDesc': [
    '调整界面主题、字体大小、消息密度与桌面端行为',
    'Customize appearance, language, typography, proxy, and desktop behavior',
  ],
  'settings.section.prompts': ['提示词预设', 'Prompt Presets'],
  'settings.section.promptsDesc': [
    '维护可复用的系统提示词模板',
    'Manage reusable system prompt templates',
  ],
  'settings.section.shortcuts': ['快捷键', 'Shortcuts'],
  'settings.section.shortcutsDesc': [
    '查看 Claw 桌面工作台全局快捷键一览',
    'View global keyboard shortcuts across Claw Workstation',
  ],
  'settings.section.data': ['数据与备份', 'Data & Backup'],
  'settings.section.dataDesc': [
    '查看本机 SQLite 统计并执行配置 JSON 导出与恢复',
    'Inspect local SQLite stats and export or restore JSON backups',
  ],
  'settings.section.about': ['关于与更新', 'About & Updates'],
  'settings.section.aboutDesc': [
    '查看客户端版本、检查更新与开源仓库',
    'View app version, check for updates, and open-source repository',
  ],

  // DisplayGeneralPanel
  'display.themeTitle': ['界面主题', 'Appearance'],
  'display.themeLight': ['浅色', 'Light'],
  'display.themeLightDesc': ['纯粹中性纸感日间阅读界面', 'Clean neutral daylight surface'],
  'display.themeDark': ['深色', 'Dark'],
  'display.themeDarkDesc': ['纯粹炭黑石墨低眩光暗色环境', 'Low-glare graphite dark mode'],
  'display.themeSystem': ['跟随系统', 'System'],
  'display.themeSystemDesc': ['自动同步操作系统明暗外观', 'Sync with OS appearance'],
  'display.accentTitle': ['主题配色', 'Accent Color'],
  'display.defaultBadge': ['默认', 'Default'],
  'display.preset.cobaltBlue': ['工程钴蓝', 'Cobalt Blue'],
  'display.preset.cobaltBlueDesc': ['沉稳钴蓝控制台', 'Composed engineering cobalt'],
  'display.preset.cherryGreen': ['Cherry 翡翠绿', 'Cherry Emerald'],
  'display.preset.cherryGreenDesc': ['Cherry 标品翡翠绿', 'Classic Cherry emerald'],
  'display.preset.cherryCrimson': ['樱桃绯红', 'Cherry Crimson'],
  'display.preset.cherryCrimsonDesc': ['高辨识樱桃强调色', 'High-contrast crimson'],
  'display.preset.graphite': ['极简石墨', 'Minimal Graphite'],
  'display.preset.graphiteDesc': ['黑白单色克制排版', 'Monochrome typography'],
  'display.preset.claudeAmber': ['暖陶橙', 'Warm Terracotta'],
  'display.preset.claudeAmberDesc': ['温润暖陶阅读氛围', 'Warm terracotta tone'],
  'display.preset.violet': ['静谧紫', 'Quiet Violet'],
  'display.preset.violetDesc': ['柔和暮紫高对比聚焦', 'Soft twilight violet'],
  'display.languageTitle': ['语言 / Language', '语言 / Language'],
  'display.languageSystem': ['跟随系统', 'Follow System'],
  'display.languageZhCN': ['简体中文', '简体中文'],
  'display.languageEnUS': ['English', 'English'],
  'display.languageHint': [
    '切换后立即生效，当前实际生效：{resolved}',
    'Applies immediately. Active locale: {resolved}',
  ],
  'display.fontSizeTitle': ['字体大小', 'Font Size'],
  'display.fontSm': ['小', 'Small'],
  'display.fontSmSample': ['15px 紧凑信息流', '15px compact stream'],
  'display.fontMd': ['标准', 'Medium'],
  'display.fontMdSample': ['16px 默认推荐', '16px balanced default'],
  'display.fontLg': ['大', 'Large'],
  'display.fontLgSample': ['18px 舒适长文阅读', '18px comfortable reading'],
  'display.densityTitle': ['消息密度', 'Message Density'],
  'display.densityCompact': ['紧凑', 'Compact'],
  'display.densityCompactDesc': [
    '缩小消息间距，同屏容纳更多上下文与代码块。',
    'Tighter spacing to fit more context and code blocks.',
  ],
  'display.densityComfortable': ['舒适', 'Comfortable'],
  'display.densityComfortableDesc': [
    '留白均衡舒展，适合深度对话与长文阅读。',
    'Balanced breathing room for deep conversations.',
  ],
  'display.sendShortcutTitle': ['发送消息快捷键', 'Send Message Shortcut'],
  'display.sendEnter': ['Enter 发送', 'Enter to Send'],
  'display.sendEnterHint': ['Shift + Enter 换行', 'Shift + Enter for newline'],
  'display.sendModEnter': ['⌘+Enter 发送', '⌘+Enter to Send'],
  'display.sendModEnterHint': [
    'Enter 直接换行，适合多段提示词编辑',
    'Enter inserts a newline for multi-paragraph prompts',
  ],
  'display.proxyTitle': ['网络与全局代理', 'Network & Global Proxy'],
  'display.proxyTest': ['测试连通性', 'Test Connection'],
  'display.proxySystem': ['跟随系统代理', 'System Proxy'],
  'display.proxyCustom': ['自定义代理', 'Custom Proxy'],
  'display.proxyDirect': ['直连不走代理', 'Direct'],
  'display.proxyDetecting': ['正在检测操作系统代理设置…', 'Detecting OS proxy settings…'],
  'display.proxyDetected': ['已检测到系统代理：', 'Detected system proxy: '],
  'display.proxyNone': ['当前未检测到系统代理', 'No system proxy detected'],
  'display.proxyRedetect': ['重新检测', 'Re-detect'],
  'display.proxyUrlLabel': ['代理地址 (HTTP / HTTPS)', 'Proxy URL (HTTP / HTTPS)'],
  'display.proxyUrlAria': ['自定义代理地址', 'Custom Proxy URL'],
  'display.proxyNoProxyLabel': ['不走代理域名 (NO_PROXY)', 'Bypass Domains (NO_PROXY)'],
  'display.proxyOk': ['✓ 连通正常 · {latencyMs}ms', '✓ Connected · {latencyMs}ms'],
  'display.proxyOkWithAddr': [
    '✓ 连通正常 · {latencyMs}ms（代理：{proxy}）',
    '✓ Connected · {latencyMs}ms (Proxy: {proxy})',
  ],
  'display.proxyFailFallback': ['代理连通性测试失败', 'Proxy connectivity test failed'],
  'display.proxyScopeNote': [
    '统一作用于对话、生图/生视频、模型拉取、联网搜索、远程 MCP、语音与云同步。',
    'Applies to chat, media, model listing, web search, remote MCP, voice, and cloud sync.',
  ],
  'display.desktopTitle': ['桌面端行为', 'Desktop Behavior'],
  'display.closeToTray': ['关闭主窗口最小化到托盘', 'Minimize to tray on close'],
  'display.closeToTrayDesc': [
    '保持后台定时自动化与全局快问浮窗随时待命，点击系统托盘图标即可秒速恢复。',
    'Keep automations and Spotlight ready in the background; click the tray icon to restore.',
  ],
  'display.spotlightTitle': ['全局快问浮窗 (Spotlight)', 'Global Spotlight'],
  'display.spotlightDesc': [
    '在任意桌面应用中随时呼出快问、翻译与划词改写窗口。',
    'Summon quick ask, translation, and rewrite from any desktop app.',
  ],
  'display.onboardingTitle': ['首次启动引导向导', 'Onboarding Setup Wizard'],
  'display.onboardingDesc': [
    '随时重新打开 2 步 BYOK 配置向导：扫描本地 Ollama、导入无 Key 分享码或快速接入官方服务商。',
    'Re-open the 2-step BYOK wizard to scan Ollama, import a share code, or connect a provider.',
  ],
  'display.reopenOnboarding': ['重新打开首次引导', 'Re-open Onboarding'],
  'display.customCssTitle': ['自定义 CSS', 'Custom CSS'],
  'display.customCssBadge': ['Cherry Studio 兼容', 'Cherry Studio Compatible'],
  'display.customCssUnsaved': ['有未应用的更改', 'Unsaved changes'],
  'display.customCssActive': ['已生效', 'Active'],
  'display.customCssInactive': ['未启用', 'Inactive'],
  'display.customCssHints': ['可用变量与选择器：', 'Available variables & selectors:'],
  'display.customCssSrLabel': [
    '自定义 CSS (Cherry Studio 兼容)',
    'Custom CSS (Cherry Studio Compatible)',
  ],
  'display.customCssPlaceholder': [
    '/* 支持直接粘贴 Cherry Studio 社区自定义 CSS 片段 */\n:root {\n  --color-primary: #044ae9;\n}\n\nbody[theme-mode="dark"] {\n  --color-background: #141414;\n}',
    '/* Paste Cherry Studio custom CSS snippets here */\n:root {\n  --color-primary: #044ae9;\n}\n\nbody[theme-mode="dark"] {\n  --color-background: #141414;\n}',
  ],
  'display.customCssDefaultNote': [
    '实时注入至页面头部，刷新或重启后自动保持。',
    'Injected live into document head and persisted across restarts.',
  ],
  'display.customCssApplied': ['已应用自定义样式', 'Custom CSS applied'],
  'display.customCssCleared': ['已清空自定义样式', 'Custom CSS cleared'],
  'display.customCssResetDone': ['已恢复默认样式', 'Reset to default styles'],
  'display.customCssReset': ['恢复默认', 'Reset'],
  'display.customCssApply': ['应用样式', 'Apply Styles'],

  // OnboardingWizard
  'onboarding.welcome': ['欢迎使用 Claw', 'Welcome to Claw'],
  'onboarding.step1Subtitle': [
    '第 1 步 / 共 2 步 · 连接你的第一个模型（30 秒开跑）',
    'Step 1 of 2 · Connect your first model (ready in 30s)',
  ],
  'onboarding.step2Subtitle': [
    '第 2 步 / 共 2 步 · 个性化工作台（可选，1 键完成）',
    'Step 2 of 2 · Personalize your workstation (optional)',
  ],
  'onboarding.stepsNavAria': ['引导步骤', 'Onboarding steps'],
  'onboarding.step1Label': ['连接模型', 'Connect Model'],
  'onboarding.step2Label': ['个性化工作台', 'Personalize'],
  'onboarding.modeListAria': ['模型接入方式', 'Model connection methods'],
  'onboarding.recommended': ['推荐', 'Recommended'],
  'onboarding.tabRelayTitle': ['中转站 / 分享码一键接入', 'Relay / Share Code Setup'],
  'onboarding.tabRelayDesc': [
    '粘贴分享码或选聚合平台，自动拉取并分配对话/生图/生视频模型',
    'Paste a share code or pick an aggregator to auto-fetch chat, image, and video models',
  ],
  'onboarding.tabOfficialTitle': ['官方平台直连', 'Official Direct API'],
  'onboarding.tabOfficialDesc': [
    'Anthropic / OpenAI / DeepSeek / MiniMax 原生直连',
    'Direct native API for Anthropic, OpenAI, DeepSeek, and MiniMax',
  ],
  'onboarding.tabLocalTitle': ['本机 Ollama / LM Studio', 'Local Ollama / LM Studio'],
  'onboarding.tabLocalDesc': [
    '免 API Key 自动探测本机离线模型，一键免费体验',
    'No API key required — auto-detect local offline models',
  ],
  'onboarding.shareCodeLabel': [
    '有好友发来的分享码？直接粘贴一键填充',
    'Have a share code? Paste to autofill',
  ],
  'onboarding.shareCodePlaceholder': [
    '粘贴 claw-provider://v1/... 分享码',
    'Paste claw-provider://v1/... share code',
  ],
  'onboarding.parseFill': ['解析填充', 'Parse & Fill'],
  'onboarding.shareCodeFilled': [
    '已一键填充「{name}」配置（{count} 个模型，无密钥），请输入你自己的 API 密钥',
    'Autofilled "{name}" ({count} models, keyless). Enter your own API key.',
  ],
  'onboarding.shareCodeInvalid': ['分享码无效', 'Invalid share code'],
  'onboarding.presetsLabel': ['常用聚合平台与中转站预设', 'Aggregator & Relay Presets'],
  'onboarding.preset.newapi': ['NewAPI / OneAPI 中转站', 'NewAPI / OneAPI Relay'],
  'onboarding.preset.openrouter': ['OpenRouter', 'OpenRouter'],
  'onboarding.preset.siliconflow': ['硅基流动 SiliconFlow', 'SiliconFlow'],
  'onboarding.preset.volcengine': ['火山方舟 Volcengine', 'Volcengine Ark'],
  'onboarding.preset.dashscope': ['阿里云百炼 DashScope', 'Alibaba DashScope'],
  'onboarding.preset.custom': ['自定义服务商', 'Custom Provider'],
  'onboarding.providerNameLabel': ['服务商名称', 'Provider Name'],
  'onboarding.providerNamePlaceholder': [
    '例如：公司中转站 / OpenRouter',
    'e.g. Team Relay / OpenRouter',
  ],
  'onboarding.protocolLabel': ['接口协议', 'API Protocol'],
  'onboarding.protocol.openai': ['OpenAI 兼容', 'OpenAI Compatible'],
  'onboarding.protocol.anthropic': ['Anthropic 兼容', 'Anthropic Compatible'],
  'onboarding.baseUrlLabel': ['API 地址 (Base URL)', 'API Base URL'],
  'onboarding.apiKeyLabel': [
    'API 密钥（仅保存在本机安全配置中，绝不上传）',
    'API Key (encrypted locally, never uploaded)',
  ],
  'onboarding.hideKey': ['隐藏密钥', 'Hide API key'],
  'onboarding.showKey': ['显示密钥', 'Show API key'],
  'onboarding.testAndFetch': ['测试连接并拉取模型', 'Test Connection & Fetch Models'],
  'onboarding.errBaseUrlEmpty': [
    '请填写 API Base URL（例如 https://api.example.com/v1）',
    'Enter an API Base URL (e.g. https://api.example.com/v1)',
  ],
  'onboarding.errBaseUrlInvalid': [
    'API 地址格式不正确，请输入包含 https:// 或 http://localhost 的完整地址',
    'Invalid API URL. Enter a full https:// or http://localhost address',
  ],
  'onboarding.errBaseUrlScheme': [
    'API 地址必须使用 https://，或本机 http://localhost / 127.0.0.1',
    'API URL must use https:// or local http://localhost / 127.0.0.1',
  ],
  'onboarding.errKeyRequired': [
    '请先填写你的 API 密钥（本机 localhost 服务可留空）',
    'Enter your API key (optional for local localhost services)',
  ],
  'onboarding.errConnectFailed': [
    '连接失败，请检查 API 地址与密钥',
    'Connection failed. Verify the API URL and key',
  ],
  'onboarding.customRelayFallbackName': ['自定义中转站', 'Custom Relay'],
  'onboarding.officialDirectTitle': ['{provider} 官方直连', '{provider} Official API'],
  'onboarding.getKeyConsole': ['前往官方控制台获取 Key', 'Get Key in Console'],
  'onboarding.officialKeyLabel': ['{provider} API 密钥', '{provider} API Key'],
  'onboarding.errOfficialKeyEmpty': [
    '请先粘贴官方平台 API 密钥',
    'Paste your official API key first',
  ],
  'onboarding.errOfficialKeySave': ['保存 API 密钥失败', 'Failed to save API key'],
  'onboarding.saveKeyContinue': ['保存密钥并继续', 'Save Key & Continue'],
  'onboarding.providerDesc.anthropic': [
    'Claude 4 系列旗舰模型，支持原生 Extended Thinking 与多模态视觉。',
    'Claude 4 flagship models with native Extended Thinking and vision.',
  ],
  'onboarding.providerDesc.openai': [
    'GPT-5 与 GPT-4o 系列原生接口，支持动态模型目录拉取与工具调用。',
    'Native GPT-5 & GPT-4o endpoints with model discovery and tools.',
  ],
  'onboarding.providerDesc.deepseek': [
    'DeepSeek-V3 与 R1 深度推理接口，极高性价比，支持思考链路流式输出。',
    'DeepSeek-V3 & R1 reasoning API with streaming thought chains.',
  ],
  'onboarding.providerDesc.minimaxi': [
    'MiniMax M2.7 / M3 Anthropic 兼容高速桥接，支持思考与高并发响应。',
    'MiniMax M2.7 / M3 Anthropic-compatible high-speed bridge.',
  ],
  'onboarding.localHint': [
    '自动扫描本机 11434 (Ollama) 与 1234 (LM Studio) 端口，零 API Key 离线隐私对话。',
    'Scans local ports 11434 (Ollama) and 1234 (LM Studio) for private offline chat.',
  ],
  'onboarding.rescan': ['重新扫描', 'Rescan'],
  'onboarding.scanning': ['扫描中…', 'Scanning…'],
  'onboarding.foundModels': ['已发现 {count} 个模型', '{count} models found'],
  'onboarding.notRunning': ['未运行', 'Not Running'],
  'onboarding.localDesc.ollama': [
    '本机 11434 端口运行开源模型，零 API Key 离线隐私推理。',
    'Runs open-source models on local port 11434 with zero API key.',
  ],
  'onboarding.localDesc.lmstudio': [
    '本机 1234 端口 OpenAI 兼容推理服务，支持 GGUF / MLX 量化模型。',
    'OpenAI-compatible runtime on port 1234 for GGUF / MLX models.',
  ],
  'onboarding.enableLocalChat': [
    '一键启用 {runtime} 本地对话',
    'Enable {runtime} Local Chat',
  ],
  'onboarding.downloadRuntime': ['下载 {runtime}', 'Download {runtime}'],
  'onboarding.localServiceName': ['{runtime} 本地服务', '{runtime} Local'],
  'onboarding.errScanLocal': ['扫描本机模型服务失败', 'Failed to scan local services'],
  'onboarding.errEnableLocal': [
    '启用本地模型服务失败',
    'Failed to enable local model service',
  ],
  'onboarding.restoreFromBackup': ['从备份 JSON 恢复配置', 'Restore from Backup JSON'],
  'onboarding.skipForNow': ['稍后再配，先逛工作台', 'Skip for Now, Explore First'],
  'onboarding.connectedPrefix': ['已接入 {provider}', 'Connected to {provider}'],
  'onboarding.summaryChat': ['对话：{model}', 'Chat: {model}'],
  'onboarding.summaryImage': ['生图：{model}', 'Image: {model}'],
  'onboarding.summaryVideo': ['生视频：{model}', 'Video: {model}'],
  'onboarding.workspaceTitle': [
    '绑定首个本地项目工作区（可选）',
    'Bind First Local Workspace (Optional)',
  ],
  'onboarding.workspaceDesc': [
    '绑定代码仓库或文档目录后，可直接在对话中 @ 引用文件、查看 Git Diff 与自动读取项目规则。',
    'Link a repo or docs folder to @mention files, view Git diffs, and load project rules.',
  ],
  'onboarding.pickDirectoryTitle': [
    '选择首个本地项目工作区',
    'Choose First Local Workspace',
  ],
  'onboarding.changeDir': ['更换目录', 'Change Folder'],
  'onboarding.pickDir': ['选择本地目录', 'Choose Local Folder'],
  'onboarding.errBindWorkspace': ['绑定工作区目录失败', 'Failed to bind workspace'],
  'onboarding.appearanceTitle': ['明暗外观', 'Appearance'],
  'onboarding.themeSystemSub': ['自动同步系统外观', 'Sync with OS appearance'],
  'onboarding.themeLightSub': ['柔和中性日间界面', 'Soft neutral daylight UI'],
  'onboarding.themeDarkSub': ['低眩光石墨暗色', 'Low-glare graphite dark'],
  'onboarding.accentTitle': ['强调色预设', 'Accent Preset'],
  'onboarding.accentGraphite': ['石墨', 'Graphite'],
  'onboarding.prevStep': ['上一步', 'Back'],
  'onboarding.startUsingClaw': ['开始使用 Claw', 'Start Using Claw'],

  // Chat -> Mission upgrade
  'chat.slashMissionDesc': [
    '创建并打开自主长程 AGI 任务（DAG 规划 + Swarm 协同）',
    'Create & open an autonomous AGI Mission (DAG + Swarm)',
  ],
  'chat.upgradeToMission': ['升级为自主任务', 'Upgrade to Mission'],
  'chat.upgradeToMissionTooltip': [
    '将此内容升级为自主长程 AGI 任务并在任务台展开',
    'Promote this message into an autonomous AGI Mission',
  ],
  'chat.missionCreatedToast': [
    '已创建自主任务并切换至 AGI 任务台',
    'Mission created — switched to AGI Missions',
  ],
  'chat.missionOpenedToast': [
    '已打开 AGI 任务台',
    'Opened AGI Missions',
  ],

  // AGI Missions Workstation
  'missions.title': ['AGI 任务台', 'AGI Missions'],
  'missions.subtitle': [
    '自主拆解目标、并行 Swarm 协同、Browser 实机操控与自我进化',
    'Autonomous goal decomposition, Swarm orchestration, CDP browser control & self-evolution',
  ],
  'missions.newButton': ['新建自主任务', 'New Mission'],
  'missions.templatesTitle': ['高价值任务模板', 'Built-in Templates'],
  'missions.listEmpty': [
    '还没有自主任务，可点击上方按钮或选择模板快速启动。',
    'No missions yet. Create one above or start from a template.',
  ],
  'missions.selectPrompt': [
    '选择左侧任务或新建一个自主任务以开始规划与执行',
    'Select a mission on the left or create a new one to begin',
  ],
  'missions.createDialogTitle': ['新建自主任务', 'Create Autonomous Mission'],
  'missions.createDialogDesc': [
    '输入高层目标并配置审批护栏与步数/成本熔断阈值，由 Architect 自动生成 DAG 执行计划。',
    'Define your high-level goal, approval guardrails, and circuit-breaker limits for DAG planning.',
  ],
  'missions.fieldTitle': ['任务标题', 'Mission Title'],
  'missions.fieldTitlePlaceholder': [
    '例如：实现用户权限管理并补齐单测',
    'e.g. Build RBAC permissions with unit tests',
  ],
  'missions.fieldGoal': ['任务目标与验收要求', 'Goal & Acceptance Criteria'],
  'missions.fieldGoalPlaceholder': [
    '清晰描述要交付的成果、约束条件与验收标准…',
    'Describe deliverables, constraints, and acceptance criteria…',
  ],
  'missions.fieldApprovalMode': ['自治审批模式', 'Approval Mode'],
  'missions.fieldMaxSteps': ['最大步数熔断', 'Max Steps Limit'],
  'missions.fieldMaxCost': ['最大费用熔断 ($)', 'Max Cost Limit ($)'],
  'missions.createAndPlan': ['创建并生成 DAG 计划', 'Create & Generate DAG Plan'],
  'missions.createOnly': ['仅创建任务', 'Create Only'],
  'missions.cancel': ['取消', 'Cancel'],
  'missions.delete': ['删除任务', 'Delete Mission'],
  'missions.deleteConfirmTitle': ['确认删除任务', 'Delete Mission'],
  'missions.deleteConfirmDesc': [
    '删除后将移除该任务及其 DAG 节点、日志与产物记录，操作不可撤销。',
    'This permanently removes the mission, DAG nodes, logs, and artifacts.',
  ],

  // Mission statuses
  'missions.status.planning': ['规划中', 'Planning'],
  'missions.status.awaiting_plan': ['待确认计划', 'Awaiting Plan'],
  'missions.status.running': ['运行中', 'Running'],
  'missions.status.paused': ['已暂停', 'Paused'],
  'missions.status.awaiting_approval': ['待审批', 'Awaiting Approval'],
  'missions.status.completed': ['已完成', 'Completed'],
  'missions.status.failed': ['执行失败', 'Failed'],
  'missions.status.cancelled': ['已终止', 'Cancelled'],

  // Node statuses
  'missions.nodeStatus.pending': ['待执行', 'Pending'],
  'missions.nodeStatus.running': ['执行中', 'Running'],
  'missions.nodeStatus.completed': ['已完成', 'Completed'],
  'missions.nodeStatus.failed': ['失败', 'Failed'],
  'missions.nodeStatus.skipped': ['已跳过', 'Skipped'],
  'missions.nodeStatus.awaiting_approval': ['待审批', 'Awaiting Approval'],

  // Approval modes
  'missions.approval.plan_first': ['规划确认', 'Plan First'],
  'missions.approval.plan_firstDesc': [
    '先审阅 DAG 计划，再拦截高危操作',
    'Approve DAG plan first, plus guard risky actions',
  ],
  'missions.approval.guard_risky': ['高危拦截', 'Guard Risky'],
  'missions.approval.guard_riskyDesc': [
    '自动开跑，仅在写文件/Shell/提交等高危操作时暂停确认',
    'Auto-run and pause only for risky file/shell/browser actions',
  ],
  'missions.approval.full_auto': ['全自主', 'Full Auto'],
  'missions.approval.full_autoDesc': [
    '全自动执行，仅在触及步数或费用熔断上限时暂停',
    'Autonomous execution until step or cost circuit breaker triggers',
  ],

  // Mission actions & metrics
  'missions.action.plan': ['生成计划', 'Generate Plan'],
  'missions.action.approveAndStart': ['批准并开始', 'Approve & Start'],
  'missions.action.start': ['开始执行', 'Start'],
  'missions.action.rerun': ['重新执行', 'Re-run'],
  'missions.action.pause': ['暂停', 'Pause'],
  'missions.action.resume': ['恢复执行', 'Resume'],
  'missions.action.stop': ['终止', 'Cancel'],
  'missions.action.retryNode': ['重试节点', 'Retry Node'],
  'missions.action.skipNode': ['跳过节点', 'Skip Node'],
  'missions.action.editNode': ['编辑指令', 'Edit Prompt'],
  'missions.action.saveNode': ['保存指令', 'Save Prompt'],
  'missions.action.reflect': ['提炼经验 / 自我进化', 'Reflect & Evolve'],
  'missions.action.toggleInspector': ['切换检查器', 'Toggle Inspector'],
  'missions.metrics.progress': ['进度', 'Progress'],
  'missions.metrics.steps': ['步数', 'Steps'],
  'missions.metrics.cost': ['费用', 'Cost'],
  'missions.metrics.circuitBreaker': ['熔断护栏', 'Circuit Breaker'],
  'missions.metrics.attempts': ['第 {count} 次尝试', 'Attempt {count}'],
  'missions.tab.dag': ['DAG 任务图', 'DAG Graph'],
  'missions.tab.swarm': ['Swarm 泳道', 'Swarm Lanes'],
  'missions.tab.worktree': ['Worktree 沙箱', 'Worktree Sandbox'],
  'missions.tab.eval': ['回放与评测', 'Replay & Eval'],
  'missions.logs.title': ['实时执行日志', 'Live Execution Logs'],
  'missions.logs.empty': ['暂无执行日志，启动任务后将实时流式输出。', 'No logs yet. Start the mission to stream logs.'],
  'missions.inspector.title': ['检查器', 'Inspector'],
  'missions.inspector.artifacts': ['产物与输出', 'Artifacts & Output'],
  'missions.inspector.browser': ['实时浏览器', 'Live Browser'],
  'missions.inspector.noNodeSelected': [
    '点击 DAG 或 Swarm 中的任意节点查看详情与产物。',
    'Select any node in the DAG or Swarm board to inspect output and artifacts.',
  ],
  'missions.inspector.noArtifacts': [
    '当前节点暂无产物输出。',
    'No artifacts produced by this node yet.',
  ],
  'missions.approvalCard.title': ['高危操作审批拦截', 'Risky Action Approval Required'],
  'missions.approvalCard.approve': ['批准继续', 'Approve & Continue'],
  'missions.approvalCard.reject': ['拒绝拦截', 'Reject'],
  'missions.dag.empty': [
    '尚未生成 DAG 执行计划，点击「生成计划」由 Architect 拆解任务节点。',
    'No DAG nodes yet. Click "Generate Plan" to decompose the mission.',
  ],
  'missions.dag.layer': ['阶段 {index}', 'Stage {index}'],
  'missions.dag.depsCount': ['{count} 项前置依赖', '{count} dependencies'],

  // Swarm
  'swarm.role.architect': ['主控架构师', 'Architect'],
  'swarm.role.researcher': ['情报研究员', 'Researcher'],
  'swarm.role.coder': ['全栈工程师', 'Coder'],
  'swarm.role.reviewer': ['红队审校官', 'Reviewer'],
  'swarm.role.director': ['视觉导演', 'Director'],
  'swarm.modelOverrideLabel': ['角色模型覆写', 'Role Model Override'],
  'swarm.modelFollowDefault': ['跟随全局默认模型', 'Follow Default Model'],
  'swarm.laneEmpty': ['暂无分配给该角色的节点', 'No nodes assigned to this role'],
  'swarm.editTitlePlaceholder': ['节点标题', 'Node title'],
  'swarm.editDescPlaceholder': ['编辑该节点的具体执行指令…', 'Edit instructions for this node…'],

  // Browser Agent Live Pane
  'browser.title': ['Browser Agent 实时视窗', 'Browser Agent Live Viewport'],
  'browser.modeHeadless': ['无头模式', 'Headless'],
  'browser.modeVisible': ['可视窗口', 'Visible'],
  'browser.idleTitle': ['浏览器当前空闲', 'Browser Idle'],
  'browser.idleDesc': [
    '当 Agent 或 Swarm 调用 browser_navigate / browser_screenshot 时，将在此实时回传页面截屏。',
    'Live page screenshots appear here when an agent invokes browser_navigate or browser_screenshot.',
  ],
  'browser.refreshScreenshot': ['刷新截屏', 'Refresh Screenshot'],
  'browser.closeSession': ['关闭浏览器', 'Close Browser'],
  'browser.noUrl': ['未打开页面', 'No active page'],
  'browser.updatedAt': ['更新于 {time}', 'Updated {time}'],

  // Settings -> Browser Agent
  'settings.browser.title': ['Browser Agent（本机 Chrome / Edge CDP）', 'Browser Agent (Local Chrome / Edge CDP)'],
  'settings.browser.desc': [
    '零重型依赖直连本机 Chrome / Edge 浏览器执行自主网页操作，使用独立隔离临时配置目录。',
    'Connects directly to local Chrome / Edge via CDP using an isolated temporary profile.',
  ],
  'settings.browser.pathLabel': ['浏览器可执行文件路径覆写（可选）', 'Browser Executable Path Override (Optional)'],
  'settings.browser.pathPlaceholder': [
    '留空则自动探测本机 Chrome / Edge / Chromium',
    'Leave blank to auto-detect Chrome / Edge / Chromium',
  ],
  'settings.browser.detectBtn': ['探测本机浏览器', 'Detect Runtime'],
  'settings.browser.clearBtn': ['恢复自动探测', 'Reset Auto'],
  'settings.browser.detected': ['已探测到：{path}', 'Detected: {path}'],
  'settings.browser.notFound': ['未探测到本机 Chrome / Edge，请手动指定路径', 'Chrome / Edge not found — specify path manually'],
  'settings.browser.localhostLabel': ['允许访问本机开发服务 (localhost / 127.0.0.1)', 'Allow Localhost Access (localhost / 127.0.0.1)'],
  'settings.browser.localhostDesc': [
    '开启后允许 Browser Agent 访问本机开发预览地址做实机验收；仍强制拦截云元数据与 file:// 协议。',
    'Allows Browser Agent to inspect local dev servers while still blocking cloud metadata and file:// URLs.',
  ],

  // Evolution Drawer
  'evolution.title': ['主动记忆与 SKILL.md 自我进化', 'Self-Evolution: Memory & SKILL.md'],
  'evolution.desc': [
    '基于任务执行轨迹自动提炼可复用的长期记忆与标准技能模板，勾选后一键写入本机知识资产。',
    'Review distilled long-term memories and SKILL.md templates from this mission and commit selected items.',
  ],
  'evolution.generate': ['立即提炼经验', 'Run Reflection'],
  'evolution.generating': ['正在复盘任务轨迹并提炼经验…', 'Reflecting on mission trajectory…'],
  'evolution.summaryTitle': ['结案复盘摘要', 'Reflection Summary'],
  'evolution.memoriesTab': ['候选长期记忆 ({count})', 'Candidate Memories ({count})'],
  'evolution.skillsTab': ['候选 SKILL.md ({count})', 'Candidate SKILL.md ({count})'],
  'evolution.noMemories': ['本次复盘未提取到新的长期记忆候选。', 'No new memory candidates extracted.'],
  'evolution.noSkills': ['本次复盘未生成新的技能模板候选。', 'No new skill candidates generated.'],
  'evolution.skillPreview': ['可编辑 SKILL.md 内容（含 YAML frontmatter）', 'Editable SKILL.md Content (YAML frontmatter)'],
  'evolution.commitBtn': ['一键写入已勾选 ({count})', 'Commit Selected ({count})'],
  'evolution.committing': ['写入中…', 'Committing…'],
  'evolution.committedToast': [
    '已写入 {memories} 条记忆与 {skills} 个本地 Skill',
    'Committed {memories} memories and {skills} local skills',
  ],
  'evolution.close': ['关闭', 'Close'],

  // Storyboard Director (Module A bilingual support)
  'director.title': ['长视频导演台', 'Storyboard Director'],
  'director.subtitle': [
    'AI 一键拆镜 · 定妆锚点 · 尾帧接力连拍 · 本地 FFmpeg 合成',
    'AI Script Breakdown · Style Anchor · Last-Frame Relay · Local FFmpeg Stitch',
  ],
  'director.tabImage': ['AI 生图', 'AI Image'],
  'director.tabVideo': ['AI 生视频', 'AI Video'],
  'director.tabDirector': ['长视频导演', 'Long-Video Director'],
  'director.continueNext': ['续写下一段', 'Continue Next Clip'],
  'director.newStoryboard': ['新建分镜项目', 'New Storyboard'],
  'director.autoBreakdown': ['AI 一键拆镜', 'AI Breakdown'],
  'director.styleAnchor': ['定妆参考图', 'Style Anchor Frame'],
  'director.renderQueue': ['尾帧接力渲染', 'Last-Frame Relay Render'],
  'director.stitchExport': ['合成完整 MP4', 'Stitch Final MP4'],
  'director.exportBundle': ['导出素材包', 'Export Asset Bundle'],
  'director.ffmpegReady': ['FFmpeg 已就绪', 'FFmpeg Ready'],
  'director.ffmpegMissing': ['未检测到 FFmpeg（已启用无缝连播降级）', 'FFmpeg Not Found (Seamless Playback Fallback)'],

  // Settings -> OS Computer Use Sandbox
  'settings.osControl.title': ['OS 桌面操控沙箱（Jarvis 模式）', 'OS Computer Use Sandbox (Jarvis Mode)'],
  'settings.osControl.desc': [
    '混合无障碍树与视觉坐标操控，强制保护密码管理器与系统安全弹窗，支持 ⌘⇧⎋ 一键急停。',
    'Hybrid AX/UIA tree + vision control with blocked security apps and ⌘⇧⎋ emergency kill-switch.',
  ],
  'settings.osControl.openJarvis': ['打开 Jarvis 控制台', 'Open Jarvis Console'],
  'settings.osControl.killSwitchHint': ['全局急停热键：⌘⇧⎋ / Ctrl+Shift+Esc', 'Global Kill-Switch: ⌘⇧⎋ / Ctrl+Shift+Esc'],
  'settings.osControl.blockedAppsNote': [
    '已内置强制黑名单：Keychain Access / 1Password / Bitwarden / 系统安全授权弹窗',
    'Hardcoded blocklist active: Keychain Access / 1Password / Bitwarden / OS Security Prompts',
  ],

  // Pillar 1: Jarvis Live Screen & Dual-Mode Voice Overlay
  'jarvis.title': ['Jarvis 实时看屏与语音操控', 'Jarvis Live Screen & Voice'],
  'jarvis.subtitle': [
    '原生无障碍树优先 · 盲区视觉坐标降级 · 双模全双工语音 · 分应用沙箱护栏',
    'Native AX/UIA Tree First · Vision Fallback · Dual-Mode Voice · Per-App Sandbox',
  ],
  'jarvis.killSwitch': ['紧急急停 (Kill-Switch)', 'Emergency Kill-Switch'],
  'jarvis.killSwitchActive': ['已触发急停（点击恢复）', 'Kill-Switch Armed (Click to Resume)'],
  'jarvis.voiceModeRealtime': ['Realtime 直连模式', 'Realtime WebSocket'],
  'jarvis.voiceModeVad': ['本地 VAD+STT+TTS 降级', 'Local VAD+STT+TTS'],
  'jarvis.voiceStart': ['开始语音会话', 'Start Voice Session'],
  'jarvis.voiceStop': ['停止语音', 'Stop Voice'],
  'jarvis.captureScreen': ['实时截屏', 'Capture Screen'],
  'jarvis.refreshUiTree': ['刷新无障碍树', 'Refresh AX Tree'],
  'jarvis.refreshWindows': ['刷新窗口列表', 'Refresh Windows'],
  'jarvis.screenPreview': ['实时桌面画面', 'Live Desktop Preview'],
  'jarvis.uiTreeTitle': ['无障碍 UI 树检查器 (AX / UIA)', 'Accessibility UI Tree Inspector'],
  'jarvis.policiesTitle': ['分应用操控权限策略', 'Per-App Sandbox Policy'],
  'jarvis.auditLogTitle': ['OS 操控审计日志', 'OS Action Audit Log'],
  'jarvis.policy.allow': ['允许', 'Allow'],
  'jarvis.policy.ask': ['需审批', 'Ask'],
  'jarvis.policy.deny': ['禁止', 'Deny'],
  'jarvis.addPolicy': ['添加应用规则', 'Add App Policy'],
  'jarvis.close': ['关闭面板', 'Close Overlay'],

  // Pillar 2: 7x24 Event Triggers & Zero-Server IM Remote Bridge
  'imBridge.title': ['7×24 事件代理与手机 IM 遥控', '7×24 Event Triggers & IM Bridge'],
  'imBridge.subtitle': [
    '零公网原生出站长连接（飞书 WS / 钉钉 Stream / Telegram / Discord / 企微）+ 全事件监控与手机卡片审批',
    'Zero-server outbound IM gateways (Feishu / DingTalk / Telegram / Discord / WeCom), event triggers & mobile approvals',
  ],
  'imBridge.tabChannels': ['IM 远程通道', 'IM Channels'],
  'imBridge.tabTriggers': ['事件触发器', 'Event Triggers'],
  'imBridge.tabApprovals': ['待审批队列', 'Pending Approvals'],
  'imBridge.addChannel': ['新增 IM 通道', 'Add IM Channel'],
  'imBridge.addTrigger': ['新增事件触发器', 'Add Event Trigger'],
  'imBridge.connect': ['启动连接', 'Connect'],
  'imBridge.stop': ['停止', 'Stop'],
  'imBridge.test': ['连通测试', 'Test'],
  'imBridge.runNow': ['立即检测执行', 'Run Now'],
  'imBridge.approve': ['批准放行', 'Approve'],
  'imBridge.reject': ['拒绝拦截', 'Reject'],
  'imBridge.allowedChats': ['已配对白名单会话 (allowed_chat_ids)', 'Paired Allowed Chat IDs'],

  // Pillar 3: Remote MCP 2025, Ecosystem Marketplace & Local Daemon/CLI
  'ecosystem.title': ['MCP 2025 与开放生态中心', 'MCP 2025 & Open Ecosystem Hub'],
  'ecosystem.subtitle': [
    'Streamable HTTP / OAuth 2.1 PKCE 远程扩展 · GitHub 去中心化技能市场 · 本机 Daemon/CLI 接口',
    'Streamable HTTP / OAuth 2.1 PKCE · GitHub Skill Marketplace · Local 127.0.0.1 Daemon & CLI',
  ],
  'ecosystem.tabMcp': ['远程 MCP 2025', 'Remote MCP 2025'],
  'ecosystem.tabMarket': ['GitHub 开放市场', 'GitHub Marketplace'],
  'ecosystem.tabDaemon': ['本机 Daemon 与 CLI', 'Local Daemon & CLI'],
  'ecosystem.oauthConnect': ['OAuth 2.1 PKCE 授权', 'OAuth 2.1 PKCE Connect'],
  'ecosystem.oauthRevoke': ['撤销授权', 'Revoke OAuth'],
  'ecosystem.connectTest': ['连接并探测工具', 'Test & List Tools'],
  'ecosystem.securityPreview': ['安装前安全 Diff 审查', 'Pre-Install Security Diff'],
  'ecosystem.installSkill': ['确认安全并安装', 'Confirm & Install'],
  'ecosystem.daemonStart': ['启动本机 Daemon', 'Start Local Daemon'],
  'ecosystem.daemonStop': ['停止 Daemon', 'Stop Daemon'],
  'ecosystem.createToken': ['生成分级 Token', 'Create Scoped Token'],
  'ecosystem.revokeToken': ['吊销', 'Revoke'],
  'ecosystem.copyCli': ['复制 CLI 命令', 'Copy CLI Snippet'],

  // Pillar 5: Worktree Sandbox & Eval Replay Lab
  'worktree.title': ['Swarm 独立 Git Worktree 沙箱', 'Swarm Isolated Git Worktree Sandbox'],
  'worktree.subtitle': [
    '每个编码节点在 .claw-worktrees/ 独立分支并行改动，支持统一 Diff 审阅、一键合入与自动回收。',
    'Each coder node edits in an isolated .claw-worktrees/ branch with unified diff review, 1-click merge & cleanup.',
  ],
  'worktree.create': ['创建节点沙箱', 'Create Node Worktree'],
  'worktree.inspectDiff': ['查看 Diff', 'Inspect Diff'],
  'worktree.merge': ['一键合入', 'Merge'],
  'worktree.cleanup': ['清理沙箱', 'Cleanup'],
  'worktree.mergeAndCleanup': ['合入并清理', 'Merge & Cleanup'],

  'evalLab.title': ['任务时间旅行回放与多模型评测矩阵', 'Time-Travel Replay & Multi-Model Eval Lab'],
  'evalLab.subtitle': [
    '从任意历史节点分叉重跑（修改模型或提示词），对比得分、延迟与费用 Pareto 曲线。',
    'Fork and replay from any historical node with alternate models/prompts and compare score, latency, and cost.',
  ],
  'evalLab.runEval': ['运行对比评测', 'Run Eval Matrix'],
  'evalLab.forkNode': ['选择分叉起点节点', 'Fork From Historical Node'],
  'evalLab.promptOverride': ['提示词覆写（可选）', 'Prompt Override (Optional)'],
  'evalLab.modelsLabel': ['对比模型列表（逗号分隔）', 'Comparison Models (comma-separated)'],
} as const satisfies Record<string, readonly [string, string]>;

export type I18nKey = keyof typeof MESSAGES;

function buildLocaleDict(index: 0 | 1): Record<I18nKey, string> {
  const dict = {} as Record<I18nKey, string>;
  for (const key of Object.keys(MESSAGES) as I18nKey[]) {
    dict[key] = MESSAGES[key][index];
  }
  return dict;
}

export const ZH_CN: Record<I18nKey, string> = buildLocaleDict(0);
export const EN_US: Record<I18nKey, string> = buildLocaleDict(1);

/** 按解析后的语言查找字典并执行 `{var}` 占位符插值。 */
export function translate(
  locale: ResolvedLocale,
  key: I18nKey,
  vars?: I18nVars,
): string {
  const template = (locale === 'en-US' ? EN_US : ZH_CN)[key];
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name)
      ? String(vars[name])
      : match,
  );
}

/** 响应式双语 Hook：订阅 settings.locale 并返回当前生效语言与类型安全翻译函数。 */
export function useI18n() {
  const locale = useSettingsStore((s) => s.locale);
  const setLocale = useSettingsStore((s) => s.setLocale);
  const resolvedLocale = resolveLocale(locale);
  const t = useCallback(
    (key: I18nKey, vars?: I18nVars): string =>
      translate(resolvedLocale, key, vars),
    [resolvedLocale],
  );
  return {
    locale,
    resolvedLocale,
    t,
    setLocale,
  };
}
