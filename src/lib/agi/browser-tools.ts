/**
 * 本机 Chrome / Edge CDP Browser Agent 工具层（Module D）
 *
 * 与 Rust `src-tauri/src/commands/browser_cdp.rs` 9 个命令保持严格 1:1 契约对齐，
 * 同时提供纯浏览器预览降级模拟层、前端词法级 SSRF 防护与 8 个统一 Agent 工具定义。
 */

import {
  emitBrowserEvent,
  shouldUseBrowserFallback,
  tauriInvoke,
  tauriListen,
} from '@/lib/tauri-bridge';
import { now } from '@/lib/utils';
import type {
  BrowserActionResult,
  BrowserClickInput,
  BrowserExtractInput,
  BrowserInteractiveElement,
  BrowserLiveFrame,
  BrowserNavigateInput,
  BrowserRuntimeStatus,
  BrowserScreenshotInput,
  BrowserScrollInput,
  BrowserSnapshot,
  BrowserTypeInput,
} from '@/lib/agi/types';
import type { ToolDefinition } from '@/types/tool';
import type { ToolApprovalRisk } from '@/types/workstation';

export const BROWSER_SCREENSHOT_EVENT = 'claw:browser-screenshot';
export const BROWSER_SETTINGS_STORAGE_KEY = 'claw.v3.browser-agent.settings.v1';

/** Browser Agent 本机运行时偏好（与设置页 ToolsSection 共享同一存储键）。 */
export interface BrowserAgentSettings {
  executablePath: string;
  allowLocalhost: boolean;
  defaultHeadless: boolean;
}

const DEFAULT_BROWSER_AGENT_SETTINGS: BrowserAgentSettings = {
  executablePath: '',
  allowLocalhost: false,
  defaultHeadless: true,
};

/** 读取 Browser Agent 运行时偏好（可执行文件路径覆写与 localhost 白名单）。 */
export function getBrowserAgentSettings(): BrowserAgentSettings {
  if (typeof localStorage === 'undefined') {
    return { ...DEFAULT_BROWSER_AGENT_SETTINGS };
  }
  try {
    const raw = localStorage.getItem(BROWSER_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_BROWSER_AGENT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<BrowserAgentSettings>;
    return {
      executablePath:
        typeof parsed.executablePath === 'string' ? parsed.executablePath.trim() : '',
      allowLocalhost: Boolean(parsed.allowLocalhost),
      defaultHeadless:
        typeof parsed.defaultHeadless === 'boolean' ? parsed.defaultHeadless : true,
    };
  } catch {
    return { ...DEFAULT_BROWSER_AGENT_SETTINGS };
  }
}

/** 保存 Browser Agent 运行时偏好。 */
export function saveBrowserAgentSettings(
  patch: Partial<BrowserAgentSettings>,
): BrowserAgentSettings {
  const prev = getBrowserAgentSettings();
  const next: BrowserAgentSettings = {
    ...prev,
    ...patch,
    executablePath:
      patch.executablePath !== undefined
        ? patch.executablePath.trim()
        : prev.executablePath,
  };
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(BROWSER_SETTINGS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  return next;
}

// ── Frontend Lexical SSRF & Protocol Guard ──────────────────────────────────

const PRIVATE_IPV4_PATTERNS: readonly RegExp[] = [
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^192\.168\./,
  /^0\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
  '100.100.100.200',
]);

const LOCALHOST_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export interface BrowserUrlCheckResult {
  allowed: boolean;
  normalizedUrl?: string;
  reason?: string;
}

/**
 * 浏览器导航 URL 词法级安全校验（与 Rust 端 SSRF 防护形成双保险）：
 * - 仅允许 `http:` / `https:`，严禁 `file:`、`javascript:`、`data:`、`chrome:` 等危险协议；
 * - 永久拦截云元数据地址与内网私有网段；
 * - 仅当 `allowLocalhost === true` 时放行 `localhost` / `127.0.0.1` / `[::1]`。
 */
export function validateBrowserNavigationUrl(
  rawUrl: string,
  options: { allowLocalhost?: boolean } = {},
): BrowserUrlCheckResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { allowed: false, reason: 'URL 不能为空' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { allowed: false, reason: `无效 URL 格式: ${trimmed}` };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') {
    return {
      allowed: false,
      reason: `禁止访问危险协议 "${protocol}"，仅允许 http/https`,
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) {
    return { allowed: false, reason: 'URL 缺少合法主机名' };
  }

  if (BLOCKED_METADATA_HOSTS.has(hostname)) {
    return {
      allowed: false,
      reason: `安全拦截：禁止访问云元数据端点 (${hostname})`,
    };
  }

  if (LOCALHOST_HOSTS.has(hostname)) {
    if (options.allowLocalhost) {
      return { allowed: true, normalizedUrl: parsed.toString() };
    }
    return {
      allowed: false,
      reason: '安全拦截：默认禁止访问 localhost/127.0.0.1（请在设置中开启本机开发白名单）',
    };
  }

  if (
    PRIVATE_IPV4_PATTERNS.some((re) => re.test(hostname)) ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.startsWith('[fc') ||
    hostname.startsWith('[fd') ||
    hostname.startsWith('[fe80:')
  ) {
    return {
      allowed: false,
      reason: `安全拦截：禁止访问内网或保留地址 (${hostname})`,
    };
  }

  return { allowed: true, normalizedUrl: parsed.toString() };
}

// ── Raw Rust Payload Normalizers ────────────────────────────────────────────

interface RustScreenshotPayload {
  sessionId?: string;
  url?: string;
  title?: string;
  headless?: boolean;
  dataUrl?: string;
  imageDataUrl?: string;
  base64Png?: string;
  timestampMs?: number;
  capturedAt?: number;
  width?: number;
  height?: number;
}

/** 归一化 Rust `claw:browser-screenshot` 事件与 `browser_screenshot` 返回值。 */
export function normalizeBrowserLiveFrame(raw: unknown): BrowserLiveFrame {
  const r = (raw && typeof raw === 'object' ? raw : {}) as RustScreenshotPayload;
  const imageDataUrl =
    r.imageDataUrl ??
    r.dataUrl ??
    (r.base64Png ? `data:image/png;base64,${r.base64Png}` : '');

  return {
    sessionId: String(r.sessionId ?? ''),
    url: String(r.url ?? ''),
    title: String(r.title ?? ''),
    imageDataUrl,
    width: typeof r.width === 'number' ? r.width : undefined,
    height: typeof r.height === 'number' ? r.height : undefined,
    headless: typeof r.headless === 'boolean' ? r.headless : true,
    capturedAt:
      typeof r.capturedAt === 'number'
        ? r.capturedAt
        : typeof r.timestampMs === 'number'
          ? r.timestampMs
          : now(),
  };
}

// ── Browser-Fallback Stateful Simulator (Vite Dev / Web Preview) ────────────

interface SimulatedBrowserSession {
  sessionId: string;
  url: string;
  title: string;
  headless: boolean;
  scrollY: number;
  lastAction: string;
  typedValues: Record<string, string>;
}

let fallbackSession: SimulatedBrowserSession | null = null;

function createFallbackSvgScreenshotDataUrl(session: SimulatedBrowserSession): string {
  const safeUrl = session.url.replace(/[<>&"]/g, '');
  const safeTitle = session.title.replace(/[<>&"]/g, '');
  const safeAction = session.lastAction.replace(/[<>&"]/g, '');
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">',
    '<rect width="960" height="540" fill="#0f172a"/>',
    '<rect x="0" y="0" width="960" height="44" fill="#1e293b"/>',
    '<circle cx="24" cy="22" r="6" fill="#ef4444"/>',
    '<circle cx="44" cy="22" r="6" fill="#f59e0b"/>',
    '<circle cx="64" cy="22" r="6" fill="#10b981"/>',
    '<rect x="92" y="10" width="760" height="24" rx="6" fill="#0f172a"/>',
    `<text x="108" y="27" fill="#cbd5e1" font-family="sans-serif" font-size="13">${safeUrl}</text>`,
    `<text x="48" y="112" fill="#f8fafc" font-family="sans-serif" font-size="26" font-weight="bold">${safeTitle}</text>`,
    `<text x="48" y="150" fill="#94a3b8" font-family="sans-serif" font-size="14">Browser Preview Fallback · ${session.headless ? 'Headless' : 'Visible'} · ScrollY=${session.scrollY}px</text>`,
    '<rect x="48" y="182" width="864" height="296" rx="12" fill="#1e293b" stroke="#334155"/>',
    `<text x="72" y="224" fill="#38bdf8" font-family="monospace" font-size="14">Last Action: ${safeAction}</text>`,
    '<text x="72" y="264" fill="#e2e8f0" font-family="sans-serif" font-size="15">[e1] input "Search or filter..."  |  [e2] button "Submit"  |  [e3] link "Documentation"</text>',
    '</svg>',
  ].join('');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function ensureFallbackSession(): SimulatedBrowserSession {
  if (!fallbackSession) {
    throw new Error('尚未启动浏览器会话，请先调用 browser_navigate 打开目标网页');
  }
  return fallbackSession;
}

/** 仅供单测重置浏览器降级模拟会话。 */
export function resetBrowserFallbackSessionForTest(): void {
  fallbackSession = null;
}

// ── 9 Rust CDP Command Wrappers ─────────────────────────────────────────────

/** 1. 探测本机 Chrome / Edge / Chromium 可执行文件路径与当前会话状态。 */
export async function browserDetectRuntime(
  customPath?: string,
): Promise<BrowserRuntimeStatus> {
  const resolvedPath =
    customPath?.trim() || getBrowserAgentSettings().executablePath || null;

  if (shouldUseBrowserFallback()) {
    return {
      available: true,
      executablePath:
        resolvedPath ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      browserName: 'Chrome (Browser Preview Simulator)',
      version: 'CDP-Preview',
      activeSessionId: fallbackSession?.sessionId ?? null,
      headless: fallbackSession?.headless ?? true,
      error: null,
    };
  }

  const raw = await tauriInvoke<{
    available: boolean;
    browserName?: string | null;
    executablePath?: string | null;
    source?: string;
    version?: string | null;
    activeSessionId?: string | null;
    headless?: boolean;
    error?: string | null;
  }>('browser_detect_runtime', {
    customPath: resolvedPath,
  });

  return {
    available: Boolean(raw.available),
    executablePath: raw.executablePath ?? null,
    browserName: raw.browserName ?? null,
    version: raw.version ?? (raw.source ? `source:${raw.source}` : null),
    activeSessionId: raw.activeSessionId ?? null,
    headless: typeof raw.headless === 'boolean' ? raw.headless : true,
    error: raw.error ?? null,
  };
}

/** 2. 导航至指定 URL（自动执行前端 SSRF 预检并透传至 Rust CDP 会话）。 */
export async function browserNavigate(
  input: BrowserNavigateInput,
): Promise<BrowserActionResult> {
  const settings = getBrowserAgentSettings();
  const allowLocalhost = input.allowLocalhost ?? settings.allowLocalhost;
  const check = validateBrowserNavigationUrl(input.url, { allowLocalhost });
  if (!check.allowed || !check.normalizedUrl) {
    throw new Error(check.reason ?? '不允许访问目标 URL');
  }

  const headless = input.headless ?? settings.defaultHeadless;
  const executablePath = input.executablePath?.trim() || settings.executablePath || null;

  if (shouldUseBrowserFallback()) {
    const parsed = new URL(check.normalizedUrl);
    fallbackSession = {
      sessionId: fallbackSession?.sessionId ?? `cdp_preview_${now()}`,
      url: check.normalizedUrl,
      title: `${parsed.hostname} — Live Preview`,
      headless,
      scrollY: 0,
      lastAction: `navigate(${check.normalizedUrl})`,
      typedValues: {},
    };
    const dataUrl = createFallbackSvgScreenshotDataUrl(fallbackSession);
    emitBrowserEvent<BrowserLiveFrame>(BROWSER_SCREENSHOT_EVENT, {
      sessionId: fallbackSession.sessionId,
      url: fallbackSession.url,
      title: fallbackSession.title,
      imageDataUrl: dataUrl,
      width: 960,
      height: 540,
      headless: fallbackSession.headless,
      capturedAt: now(),
    });
    return {
      ok: true,
      sessionId: fallbackSession.sessionId,
      url: fallbackSession.url,
      title: fallbackSession.title,
      message: `已打开 ${fallbackSession.url}`,
      screenshotDataUrl: dataUrl,
    };
  }

  const raw = await tauriInvoke<{
    sessionId: string;
    url: string;
    title: string;
    headless?: boolean;
    browserName?: string;
    ok?: boolean;
    message?: string;
  }>('browser_navigate', {
    input: {
      url: check.normalizedUrl,
      headless,
      allowLocalhost,
      executablePath,
      waitMs: input.timeoutMs ?? null,
    },
  });

  return {
    ok: raw.ok !== false,
    sessionId: raw.sessionId,
    url: raw.url,
    title: raw.title,
    message: raw.message ?? `已导航至 ${raw.url}`,
  };
}

/** 3. 获取当前页面精简可交互元素索引与正文摘要。 */
export async function browserSnapshot(): Promise<BrowserSnapshot> {
  if (shouldUseBrowserFallback()) {
    const session = ensureFallbackSession();
    return {
      sessionId: session.sessionId,
      url: session.url,
      title: session.title,
      elements: [
        {
          ref: 'e1',
          tag: 'input',
          role: 'searchbox',
          text: 'Search',
          selector: 'input[type="search"]',
        },
        {
          ref: 'e2',
          tag: 'button',
          role: 'button',
          text: 'Submit',
          selector: 'button[type="submit"]',
        },
        {
          ref: 'e3',
          tag: 'a',
          role: 'link',
          text: 'Documentation',
          href: `${session.url.replace(/\/$/, '')}/docs`,
        },
      ],
      textSummary: `当前页面 ${session.title} (${session.url})，上次操作：${session.lastAction}。`,
      truncated: false,
      capturedAt: now(),
    };
  }

  const raw = await tauriInvoke<{
    sessionId: string;
    url: string;
    title: string;
    elements?: Array<{
      refId?: string;
      ref?: string;
      tag: string;
      role?: string;
      text: string;
      selector?: string;
      inputType?: string;
      type?: string;
      href?: string;
      placeholder?: string;
      disabled?: boolean;
    }>;
    textSummary?: string;
    formattedIndex?: string;
    truncated?: boolean;
    capturedAt?: number;
  }>('browser_snapshot', { input: null });

  const elements: BrowserInteractiveElement[] = (raw.elements ?? []).map((el, index) => ({
    ref: el.ref ?? el.refId ?? `e${index + 1}`,
    tag: el.tag,
    role: el.role,
    text: el.text,
    selector: el.selector,
    type: el.type ?? el.inputType,
    href: el.href,
    placeholder: el.placeholder,
    disabled: el.disabled,
  }));

  return {
    sessionId: raw.sessionId,
    url: raw.url,
    title: raw.title,
    elements,
    textSummary: raw.textSummary ?? raw.formattedIndex ?? '',
    truncated: Boolean(raw.truncated),
    capturedAt: typeof raw.capturedAt === 'number' ? raw.capturedAt : now(),
  };
}

/** 4. 点击页面中的元素引用（如 `e2`）或 CSS 选择器。 */
export async function browserClick(input: BrowserClickInput): Promise<BrowserActionResult> {
  const target = input.refOrSelector.trim();
  if (!target) {
    throw new Error('browser_click 缺少 refOrSelector 参数');
  }

  if (shouldUseBrowserFallback()) {
    const session = ensureFallbackSession();
    session.lastAction = `click(${target})`;
    return {
      ok: true,
      sessionId: session.sessionId,
      url: session.url,
      title: session.title,
      message: `已点击元素 ${target}`,
    };
  }

  return tauriInvoke<BrowserActionResult>('browser_click', {
    input: { target },
  });
}

/** 5. 在指定输入框中输入文本（可选提交回车）。 */
export async function browserType(input: BrowserTypeInput): Promise<BrowserActionResult> {
  const target = input.refOrSelector.trim();
  if (!target) {
    throw new Error('browser_type 缺少 refOrSelector 参数');
  }

  if (shouldUseBrowserFallback()) {
    const session = ensureFallbackSession();
    session.typedValues[target] = input.text;
    session.lastAction = `type(${target}, ${input.text.slice(0, 32)})`;
    return {
      ok: true,
      sessionId: session.sessionId,
      url: session.url,
      title: session.title,
      message: `已在 ${target} 输入文本${input.submit ? '并提交' : ''}`,
    };
  }

  return tauriInvoke<BrowserActionResult>('browser_type', {
    input: {
      target,
      text: input.text,
      submit: Boolean(input.submit),
      clear: input.clear !== false,
    },
  });
}

/** 6. 滚动当前页面视口。 */
export async function browserScroll(input: BrowserScrollInput): Promise<BrowserActionResult> {
  const direction = input.direction;
  const amount = input.amount ?? 600;

  if (shouldUseBrowserFallback()) {
    const session = ensureFallbackSession();
    if (direction === 'down') session.scrollY += amount;
    else if (direction === 'up') session.scrollY = Math.max(0, session.scrollY - amount);
    else if (direction === 'top') session.scrollY = 0;
    else if (direction === 'bottom') session.scrollY += 2400;
    session.lastAction = `scroll(${direction}, ${amount})`;
    return {
      ok: true,
      sessionId: session.sessionId,
      url: session.url,
      title: session.title,
      message: `已向 ${direction} 滚动页面`,
    };
  }

  return tauriInvoke<BrowserActionResult>('browser_scroll', {
    input: { direction, amount },
  });
}

/** 7. 截取当前页面画面并推送实时截屏帧给任务台 `BrowserLivePane`。 */
export async function browserScreenshot(
  input: BrowserScreenshotInput = {},
): Promise<BrowserLiveFrame> {
  if (shouldUseBrowserFallback()) {
    const session = ensureFallbackSession();
    session.lastAction = `screenshot(fullPage=${Boolean(input.fullPage)})`;
    const frame: BrowserLiveFrame = {
      sessionId: session.sessionId,
      url: session.url,
      title: session.title,
      imageDataUrl: createFallbackSvgScreenshotDataUrl(session),
      width: 960,
      height: 540,
      headless: session.headless,
      capturedAt: now(),
    };
    emitBrowserEvent<BrowserLiveFrame>(BROWSER_SCREENSHOT_EVENT, frame);
    return frame;
  }

  const raw = await tauriInvoke<unknown>('browser_screenshot', {
    input: { fullPage: Boolean(input.fullPage) },
  });
  return normalizeBrowserLiveFrame(raw);
}

/** 8. 抽取当前页面正文或指定选择器文本内容。 */
export async function browserExtract(
  input: BrowserExtractInput = {},
): Promise<BrowserActionResult> {
  if (shouldUseBrowserFallback()) {
    const session = ensureFallbackSession();
    const selector = input.selector?.trim() || 'body';
    session.lastAction = `extract(${selector})`;
    return {
      ok: true,
      sessionId: session.sessionId,
      url: session.url,
      title: session.title,
      message: `已提取 ${selector} 文本`,
      extractedText: `# ${session.title}\n\nURL: ${session.url}\nSelector: ${selector}\n`,
    };
  }

  const raw = await tauriInvoke<{
    sessionId: string;
    url: string;
    title: string;
    text?: string;
    extractedText?: string;
    truncated?: boolean;
    ok?: boolean;
    message?: string;
  }>('browser_extract', {
    input: {
      selector: input.selector?.trim() || null,
      maxChars: input.maxChars ?? 16_000,
    },
  });

  const extractedText = raw.extractedText ?? raw.text ?? '';
  return {
    ok: raw.ok !== false,
    sessionId: raw.sessionId,
    url: raw.url,
    title: raw.title,
    message: raw.message ?? `已提取页面内容（${extractedText.length} 字符）`,
    extractedText,
  };
}

/** 9. 关闭并清理当前隔离的本机 CDP 浏览器子进程与临时 Profile。 */
export async function browserClose(): Promise<{ closed: boolean }> {
  if (shouldUseBrowserFallback()) {
    const hadSession = fallbackSession !== null;
    fallbackSession = null;
    return { closed: hadSession };
  }
  const raw = await tauriInvoke<boolean | { closed: boolean }>('browser_close', {
    input: null,
  });
  if (typeof raw === 'boolean') {
    return { closed: raw };
  }
  return { closed: Boolean(raw?.closed) };
}

/** 订阅 Rust 端或降级模拟层推送的 `claw:browser-screenshot` 实时帧事件。 */
export function onBrowserScreenshot(
  handler: (frame: BrowserLiveFrame) => void,
): Promise<() => void> {
  return tauriListen<unknown>(BROWSER_SCREENSHOT_EVENT, (payload) => {
    handler(normalizeBrowserLiveFrame(payload));
  });
}

// ── 8 Unified Agent Tool Definitions ────────────────────────────────────────

export const BROWSER_TOOL_NAMES = [
  'browser_navigate',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_scroll',
  'browser_screenshot',
  'browser_extract',
  'browser_close',
] as const;

export type BrowserToolName = (typeof BROWSER_TOOL_NAMES)[number];

const BROWSER_TOOL_NAME_SET: ReadonlySet<string> = new Set(BROWSER_TOOL_NAMES);

/** 只读型浏览器工具（无需写入/提交审批拦截） */
export const BROWSER_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'browser_navigate',
  'browser_snapshot',
  'browser_scroll',
  'browser_screenshot',
  'browser_extract',
  'browser_close',
]);

/** 存在页面表单/点击提交副作用的交互型浏览器工具 */
export const BROWSER_MUTATING_TOOLS: ReadonlySet<string> = new Set([
  'browser_click',
  'browser_type',
]);

/** 8 个统一注册到 Chat Agent 与 AGI Swarm 的本机 CDP 浏览器工具定义。 */
export const BROWSER_TOOLS: ToolDefinition[] = [
  {
    name: 'browser_navigate',
    description:
      '使用隔离的本机 Chrome/Edge CDP 浏览器打开指定 http/https 网页，受 SSRF 防护保护（默认拦截内网、云元数据与 file://）。',
    source: 'builtin',
    category: 'web',
    risk: 'network',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '要访问的目标 http/https URL' },
        headless: {
          type: 'boolean',
          description: '是否以无头模式启动（默认 true；设为 false 可视化窗口运行）',
        },
        allow_localhost: {
          type: 'boolean',
          description: '是否显式允许访问本机 localhost/127.0.0.1（仅用于本机开发验收）',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'browser_snapshot',
    description:
      '获取当前浏览器页面的精简可交互元素索引（如 [e1] button "搜索"）与页面正文摘要，严格控 token。',
    source: 'builtin',
    category: 'web',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'browser_click',
    description:
      '点击当前网页中由 browser_snapshot 返回的元素引用（如 e1）或 CSS 选择器。可能触发页面提交或状态变更。',
    source: 'builtin',
    category: 'web',
    risk: 'write',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        ref_or_selector: {
          type: 'string',
          description: '元素引用 ID（如 e1）或 CSS 选择器',
        },
      },
      required: ['ref_or_selector'],
    },
  },
  {
    name: 'browser_type',
    description:
      '在当前网页指定输入框中输入文本（可选自动按回车提交）。涉及表单提交时需遵循审批护栏。',
    source: 'builtin',
    category: 'web',
    risk: 'write',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        ref_or_selector: {
          type: 'string',
          description: '目标输入框引用 ID（如 e1）或 CSS 选择器',
        },
        text: { type: 'string', description: '要输入的文本内容' },
        submit: {
          type: 'boolean',
          description: '输入完成后是否自动触发回车提交（默认 false）',
        },
      },
      required: ['ref_or_selector', 'text'],
    },
  },
  {
    name: 'browser_scroll',
    description: '向上、向下或跳转至顶部/底部滚动当前浏览器视口。',
    source: 'builtin',
    category: 'web',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        direction: {
          type: 'string',
          enum: ['up', 'down', 'top', 'bottom'],
          description: '滚动方向',
        },
        amount: {
          type: 'integer',
          description: '可选滚动像素距离（默认 600）',
          minimum: 1,
        },
      },
      required: ['direction'],
    },
  },
  {
    name: 'browser_screenshot',
    description:
      '截取当前浏览器页面 PNG 画面并实时推送到任务台 Browser 视窗预览。',
    source: 'builtin',
    category: 'web',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        full_page: {
          type: 'boolean',
          description: '是否截取完整滚动长页面（默认 false，仅截取当前视口）',
        },
      },
      required: [],
    },
  },
  {
    name: 'browser_extract',
    description:
      '提取当前浏览器页面全文或指定 CSS 选择器内的结构化文本内容。',
    source: 'builtin',
    category: 'web',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        selector: {
          type: 'string',
          description: '可选 CSS 选择器（默认提取页面主体文本）',
        },
        max_chars: {
          type: 'integer',
          description: '最大返回字符数（默认 16000）',
          minimum: 100,
        },
      },
      required: [],
    },
  },
  {
    name: 'browser_close',
    description: '关闭并清理当前本机隔离 CDP 浏览器会话及临时 Profile。',
    source: 'builtin',
    category: 'web',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
];

/** 判断工具名是否为 Browser Agent 内置工具。 */
export function isBrowserToolName(name: string): name is BrowserToolName {
  return BROWSER_TOOL_NAME_SET.has(name);
}

/** 获取 Browser 工具的审批风险等级（click/type 为 medium，其余只读/关闭为 low）。 */
export function getBrowserToolRisk(name: string): ToolApprovalRisk {
  if (BROWSER_MUTATING_TOOLS.has(name)) return 'medium';
  return 'low';
}

function asInputRecord(input: unknown): Record<string, unknown> {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  return {};
}

export interface BrowserToolExecResult {
  ok: boolean;
  content: string;
}

/** 统一分发执行 8 个 Browser Agent 工具，返回序列化 JSON 结果供模型消费。 */
export async function executeBrowserTool(
  name: string,
  input: unknown,
): Promise<BrowserToolExecResult> {
  const raw = asInputRecord(input);
  try {
    switch (name) {
      case 'browser_navigate': {
        const url = String(raw.url ?? '').trim();
        const headless =
          typeof raw.headless === 'boolean' ? raw.headless : undefined;
        const allowLocalhost =
          raw.allow_localhost === true || raw.allowLocalhost === true
            ? true
            : undefined;
        const result = await browserNavigate({ url, headless, allowLocalhost });
        return {
          ok: result.ok,
          content: JSON.stringify(
            {
              sessionId: result.sessionId,
              url: result.url,
              title: result.title,
              message: result.message,
            },
            null,
            2,
          ),
        };
      }
      case 'browser_snapshot': {
        const snapshot = await browserSnapshot();
        return { ok: true, content: JSON.stringify(snapshot, null, 2) };
      }
      case 'browser_click': {
        const refOrSelector = String(
          raw.ref_or_selector ?? raw.refOrSelector ?? raw.target ?? raw.selector ?? '',
        ).trim();
        const result = await browserClick({ refOrSelector });
        return { ok: result.ok, content: JSON.stringify(result, null, 2) };
      }
      case 'browser_type': {
        const refOrSelector = String(
          raw.ref_or_selector ?? raw.refOrSelector ?? raw.target ?? raw.selector ?? '',
        ).trim();
        const text = String(raw.text ?? '');
        const submit = raw.submit === true;
        const result = await browserType({ refOrSelector, text, submit });
        return { ok: result.ok, content: JSON.stringify(result, null, 2) };
      }
      case 'browser_scroll': {
        const dirRaw = String(raw.direction ?? 'down').toLowerCase();
        const direction: BrowserScrollInput['direction'] =
          dirRaw === 'up' || dirRaw === 'down' || dirRaw === 'top' || dirRaw === 'bottom'
            ? dirRaw
            : 'down';
        const amount =
          typeof raw.amount === 'number' && Number.isFinite(raw.amount)
            ? raw.amount
            : undefined;
        const result = await browserScroll({ direction, amount });
        return { ok: result.ok, content: JSON.stringify(result, null, 2) };
      }
      case 'browser_screenshot': {
        const fullPage = raw.full_page === true || raw.fullPage === true;
        const frame = await browserScreenshot({ fullPage });
        return {
          ok: true,
          content: JSON.stringify(
            {
              sessionId: frame.sessionId,
              url: frame.url,
              title: frame.title,
              width: frame.width,
              height: frame.height,
              headless: frame.headless,
              capturedAt: frame.capturedAt,
              hasImageDataUrl: Boolean(frame.imageDataUrl),
            },
            null,
            2,
          ),
        };
      }
      case 'browser_extract': {
        const selector =
          typeof raw.selector === 'string' && raw.selector.trim()
            ? raw.selector.trim()
            : undefined;
        const maxChars =
          typeof raw.max_chars === 'number' && Number.isFinite(raw.max_chars)
            ? raw.max_chars
            : typeof raw.maxChars === 'number' && Number.isFinite(raw.maxChars)
              ? raw.maxChars
              : undefined;
        const result = await browserExtract({ selector, maxChars });
        return { ok: result.ok, content: JSON.stringify(result, null, 2) };
      }
      case 'browser_close': {
        const result = await browserClose();
        return { ok: true, content: JSON.stringify(result, null, 2) };
      }
      default:
        return { ok: false, content: `未知浏览器工具: ${name}` };
    }
  } catch (err) {
    return {
      ok: false,
      content: `浏览器工具 ${name} 执行失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
