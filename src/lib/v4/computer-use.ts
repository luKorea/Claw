/**
 * Pillar 1: OS Computer Use & Jarvis Dual-Mode Voice Engine
 *
 * - 与 Rust `src-tauri/src/commands/computer_use.rs` 9 个命令 1:1 对齐
 * - 提供纯浏览器预览降级模拟层（含 SVG 桌面截屏、模拟 AX UI 树、分应用沙箱策略、审计日志）
 * - 注册 6 个统一 `DESKTOP_TOOLS` 并内建全局急停开关 + 受保护安全应用硬拦截 + 策略守卫
 * - 提供 Jarvis 双模语音状态机（Realtime WebSocket 直连 + 自动降级本地 VAD/STT/LLM/TTS 管线）
 */

import { shouldUseBrowserFallback, tauriInvoke } from '@/lib/tauri-bridge';
import { now, uuid } from '@/lib/utils';
import type {
  DesktopActionInput,
  DesktopActionKind,
  DesktopActionLog,
  DesktopActionResult,
  DesktopAppPolicy,
  DesktopAppPolicyDecision,
  DesktopKillSwitchState,
  DesktopScreenCapture,
  DesktopUiNode,
  DesktopUiTree,
  DesktopWindowInfo,
  JarvisVoiceEvent,
  JarvisVoiceMode,
  JarvisVoiceSessionConfig,
  JarvisVoiceState,
} from '@/lib/v4/types';
import type { ToolDefinition } from '@/types/tool';

/** 永久禁止自动操控的系统安全与密码管理应用（与 Rust 端形成双保险） */
export const BLOCKED_SECURITY_APPS: ReadonlySet<string> = new Set([
  '1password',
  'com.1password.1password',
  'keychain access',
  'com.apple.keychainaccess',
  'bitwarden',
  'com.bitwarden.desktop',
  'keepassxc',
  'lastpass',
  'dashlane',
  'securityagent',
  'com.apple.securityagent',
  'system settings',
  'com.apple.systempreferences',
  'windows security',
]);

/** 判断应用是否属于永久禁止自动化操控的安全敏感应用 */
export function isBlockedSecurityApp(appIdOrName: string): boolean {
  const normalized = appIdOrName.trim().toLowerCase();
  if (!normalized) return false;
  if (BLOCKED_SECURITY_APPS.has(normalized)) return true;
  for (const blocked of BLOCKED_SECURITY_APPS) {
    if (normalized.includes(blocked)) return true;
  }
  return false;
}

// ── Browser Fallback State ──────────────────────────────────────────────────

interface ComputerUseFallbackState {
  killSwitch: DesktopKillSwitchState;
  policies: DesktopAppPolicy[];
  logs: DesktopActionLog[];
  lastActionLabel: string;
}

function createInitialFallbackState(): ComputerUseFallbackState {
  const ts = now();
  return {
    killSwitch: { active: false, reason: null, triggeredAt: null },
    policies: [
      {
        appId: 'com.microsoft.VSCode',
        appName: 'Visual Studio Code',
        policy: 'allow',
        updatedAt: ts,
      },
      {
        appId: 'com.apple.Safari',
        appName: 'Safari',
        policy: 'ask',
        updatedAt: ts,
      },
      {
        appId: 'com.apple.Terminal',
        appName: 'Terminal',
        policy: 'ask',
        updatedAt: ts,
      },
      {
        appId: 'com.1password.1password',
        appName: '1Password',
        policy: 'deny',
        locked: true,
        updatedAt: ts,
      },
      {
        appId: 'com.apple.keychainaccess',
        appName: 'Keychain Access',
        policy: 'deny',
        locked: true,
        updatedAt: ts,
      },
    ],
    logs: [
      {
        id: 'act_demo_1',
        action: 'focus_app',
        appId: 'com.microsoft.VSCode',
        appName: 'Visual Studio Code',
        payloadSummary: 'focus_app("Visual Studio Code")',
        status: 'executed',
        detail: 'Focused editor window via AX tree',
        createdAt: ts - 18_000,
      },
    ],
    lastActionLabel: 'Ready · macOS AX Hybrid Engine',
  };
}

let fallbackState: ComputerUseFallbackState = createInitialFallbackState();

/** 仅供单元测试重置 Pillar 1 浏览器降级状态。 */
export function resetComputerUseFallbackForTest(): void {
  fallbackState = createInitialFallbackState();
}

function createFallbackDesktopSvgDataUrl(label: string, killActive: boolean): string {
  const safeLabel = label.replace(/[<>&"]/g, '');
  const badgeColor = killActive ? '#ef4444' : '#10b981';
  const badgeText = killActive ? 'EMERGENCY STOP ACTIVE' : 'JARVIS LIVE VISION · AX READY';
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">',
    '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">',
    '<stop offset="0%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e293b"/>',
    '</linearGradient></defs>',
    '<rect width="960" height="540" fill="url(#bg)"/>',
    '<rect x="0" y="0" width="960" height="32" fill="#020617"/>',
    `<circle cx="20" cy="16" r="5" fill="${badgeColor}"/>`,
    `<text x="34" y="21" fill="#e2e8f0" font-family="sans-serif" font-size="12" font-weight="600">${badgeText}</text>`,
    '<rect x="32" y="56" width="560" height="440" rx="12" fill="#111827" stroke="#334155"/>',
    '<text x="52" y="88" fill="#f8fafc" font-family="sans-serif" font-size="16" font-weight="700">Visual Studio Code — claw-client</text>',
    '<rect x="52" y="108" width="520" height="36" rx="8" fill="#1e293b"/>',
    '<text x="68" y="131" fill="#38bdf8" font-family="monospace" font-size="13">[ax_btn_run] Run Tests (96, 124)</text>',
    '<rect x="52" y="158" width="520" height="316" rx="8" fill="#0b1120" stroke="#1e293b"/>',
    `<text x="68" y="192" fill="#94a3b8" font-family="monospace" font-size="13">Last OS Event: ${safeLabel}</text>`,
    '<rect x="616" y="56" width="312" height="440" rx="12" fill="#111827" stroke="#334155"/>',
    '<text x="636" y="88" fill="#f8fafc" font-family="sans-serif" font-size="15" font-weight="700">Safari — Claw Docs</text>',
    '<rect x="636" y="108" width="272" height="32" rx="6" fill="#1e293b"/>',
    '<text x="648" y="129" fill="#cbd5e1" font-family="monospace" font-size="12">[ax_input_url] https://korealu.top</text>',
    '</svg>',
  ].join('');
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function getFallbackWindows(): DesktopWindowInfo[] {
  return [
    {
      id: 'win_vscode',
      appId: 'com.microsoft.VSCode',
      appName: 'Visual Studio Code',
      title: 'claw-client — src/lib/v4/computer-use.ts',
      pid: 4120,
      x: 32,
      y: 56,
      width: 1120,
      height: 760,
      focused: true,
      blockedSecurityApp: false,
    },
    {
      id: 'win_safari',
      appId: 'com.apple.Safari',
      appName: 'Safari',
      title: 'Claw v4.0 AGI OS Blueprint',
      pid: 3890,
      x: 616,
      y: 56,
      width: 820,
      height: 720,
      focused: false,
      blockedSecurityApp: false,
    },
    {
      id: 'win_1password',
      appId: 'com.1password.1password',
      appName: '1Password',
      title: '1Password Vault',
      pid: 2104,
      x: 120,
      y: 120,
      width: 640,
      height: 520,
      focused: false,
      blockedSecurityApp: true,
    },
  ];
}

function getFallbackUiNodes(appName: string): DesktopUiNode[] {
  return [
    {
      id: 'ax_root_window',
      role: 'AXWindow',
      title: appName,
      x: 32,
      y: 56,
      width: 1120,
      height: 760,
      enabled: true,
      focused: true,
      children: [
        {
          id: 'ax_btn_run',
          role: 'AXButton',
          title: 'Run Tests',
          x: 96,
          y: 124,
          width: 120,
          height: 32,
          enabled: true,
        },
        {
          id: 'ax_input_search',
          role: 'AXTextField',
          title: 'Quick Open / Command Palette',
          value: '',
          x: 240,
          y: 124,
          width: 360,
          height: 32,
          enabled: true,
        },
        {
          id: 'ax_btn_terminal',
          role: 'AXButton',
          title: 'Toggle Terminal',
          x: 620,
          y: 124,
          width: 136,
          height: 32,
          enabled: true,
        },
      ],
    },
  ];
}

// ── Raw Payload Normalizers ─────────────────────────────────────────────────

function normalizeKillSwitchState(raw: unknown): DesktopKillSwitchState {
  if (typeof raw === 'boolean') {
    return { active: raw, reason: null, triggeredAt: null };
  }
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const active = Boolean(r.active ?? r.stopped ?? r.emergencyStopped ?? false);
  return {
    active,
    reason: typeof r.reason === 'string' ? r.reason : null,
    triggeredAt:
      typeof r.triggeredAt === 'number'
        ? r.triggeredAt
        : typeof r.updatedAt === 'number'
          ? r.updatedAt
          : null,
  };
}

function normalizeScreenCapture(raw: unknown): DesktopScreenCapture {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const imageDataUrl =
    typeof r.imageDataUrl === 'string'
      ? r.imageDataUrl
      : typeof r.dataUrl === 'string'
        ? r.dataUrl
        : typeof r.base64Png === 'string'
          ? `data:image/png;base64,${r.base64Png}`
          : '';
  return {
    imageDataUrl,
    width: typeof r.width === 'number' ? r.width : 1280,
    height: typeof r.height === 'number' ? r.height : 720,
    displayId: typeof r.displayId === 'string' ? r.displayId : undefined,
    capturedAt: typeof r.capturedAt === 'number' ? r.capturedAt : now(),
  };
}

function normalizeWindowInfo(raw: unknown): DesktopWindowInfo {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    id: String(r.id ?? r.windowId ?? ''),
    appId: String(r.appId ?? ''),
    appName: String(r.appName ?? ''),
    title: String(r.title ?? ''),
    pid: typeof r.pid === 'number' ? r.pid : 0,
    x: typeof r.x === 'number' ? r.x : 0,
    y: typeof r.y === 'number' ? r.y : 0,
    width: typeof r.width === 'number' ? r.width : 0,
    height: typeof r.height === 'number' ? r.height : 0,
    focused: Boolean(r.focused),
    blockedSecurityApp: Boolean(r.blockedSecurityApp ?? r.isSecurityBlocked),
  };
}

function normalizeUiTree(raw: unknown, fallbackAppName: string): DesktopUiTree {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const engineRaw = String(r.engine ?? 'ax');
  const engine =
    engineRaw === 'ax' ||
    engineRaw === 'uia' ||
    engineRaw === 'at-spi' ||
    engineRaw === 'vision-fallback'
      ? engineRaw
      : r.fallbackToVision
        ? 'vision-fallback'
        : 'ax';
  return {
    appId: typeof r.appId === 'string' ? r.appId : undefined,
    appName: typeof r.appName === 'string' ? r.appName : fallbackAppName,
    windowTitle:
      typeof r.windowTitle === 'string'
        ? r.windowTitle
        : typeof r.appName === 'string'
          ? r.appName
          : fallbackAppName,
    engine,
    nodes: Array.isArray(r.nodes) ? (r.nodes as DesktopUiNode[]) : [],
    capturedAt: typeof r.capturedAt === 'number' ? r.capturedAt : now(),
  };
}

function normalizeAppPolicy(raw: unknown): DesktopAppPolicy {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const policyRaw = String(r.policy ?? 'ask');
  const policy: DesktopAppPolicyDecision =
    policyRaw === 'allow' || policyRaw === 'deny' || policyRaw === 'ask' ? policyRaw : 'ask';
  return {
    appId: String(r.appId ?? ''),
    appName: String(r.appName ?? ''),
    policy,
    locked: Boolean(r.locked ?? r.isSecurityBlocked),
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : now(),
  };
}

function normalizeActionLog(raw: unknown): DesktopActionLog {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const statusRaw = typeof r.status === 'string' ? r.status : null;
  const status: DesktopActionLog['status'] =
    statusRaw === 'executed' ||
    statusRaw === 'blocked' ||
    statusRaw === 'denied' ||
    statusRaw === 'error'
      ? statusRaw
      : r.ok
        ? 'executed'
        : r.policyDecision === 'deny'
          ? 'denied'
          : 'blocked';
  const payloadSummary =
    typeof r.payloadSummary === 'string'
      ? r.payloadSummary
      : r.target !== undefined && r.target !== null
        ? typeof r.target === 'string'
          ? r.target
          : JSON.stringify(r.target)
        : String(r.action ?? 'click');
  return {
    id: String(r.id ?? ''),
    action: (String(r.action ?? 'click') as DesktopActionKind),
    appId: String(r.appId ?? ''),
    appName: String(r.appName ?? ''),
    payloadSummary,
    status,
    detail:
      typeof r.detail === 'string'
        ? r.detail
        : typeof r.message === 'string'
          ? r.message
          : null,
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : now(),
  };
}

function normalizeActionResult(
  raw: unknown,
  fallbackAction: DesktopActionKind,
  fallbackApp: string,
): DesktopActionResult {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const blocked = Boolean(r.blocked);
  const message = typeof r.message === 'string' ? r.message : '';
  return {
    ok: Boolean(r.ok),
    action: (typeof r.action === 'string' ? r.action : fallbackAction) as DesktopActionKind,
    targetApp: String(r.targetApp ?? r.appName ?? fallbackApp),
    message,
    blockedReason:
      typeof r.blockedReason === 'string'
        ? r.blockedReason
        : blocked
          ? message || 'Blocked by desktop sandbox'
          : null,
    requiresApproval: Boolean(r.requiresApproval),
    logId: typeof r.logId === 'string' ? r.logId : null,
    timestamp:
      typeof r.timestamp === 'number'
        ? r.timestamp
        : typeof r.executedAt === 'number'
          ? r.executedAt
          : now(),
  };
}

// ── 9 Tauri IPC Command Wrappers ────────────────────────────────────────────

/** 1. 列出当前桌面可见窗口及焦点/安全隔离标记。 */
export async function desktopListWindows(): Promise<DesktopWindowInfo[]> {
  if (shouldUseBrowserFallback()) {
    return getFallbackWindows();
  }
  const raw = await tauriInvoke<unknown[]>('desktop_list_windows');
  return Array.isArray(raw) ? raw.map(normalizeWindowInfo) : [];
}

/** 2. 截取当前桌面屏幕画面（PNG dataUrl），供视觉坐标兜底与 Jarvis 画中画预览。 */
export async function desktopCaptureScreen(
  displayId?: string,
): Promise<DesktopScreenCapture> {
  if (shouldUseBrowserFallback()) {
    return {
      imageDataUrl: createFallbackDesktopSvgDataUrl(
        fallbackState.lastActionLabel,
        fallbackState.killSwitch.active,
      ),
      width: 960,
      height: 540,
      displayId: displayId ?? 'primary',
      capturedAt: now(),
    };
  }
  const parsedIdx = displayId !== undefined && /^\d+$/.test(displayId) ? Number(displayId) : undefined;
  const raw = await tauriInvoke<unknown>('desktop_capture_screen', {
    input: parsedIdx !== undefined ? { displayIndex: parsedIdx } : null,
  });
  return normalizeScreenCapture(raw);
}

/** 3. 获取指定应用或前台窗口的原生无障碍 UI 树（macOS AX / Windows UIA / Linux AT-SPI）。 */
export async function desktopUiTree(appName?: string): Promise<DesktopUiTree> {
  const trimmed = appName?.trim() || undefined;
  if (shouldUseBrowserFallback()) {
    const resolvedApp = trimmed || 'Visual Studio Code';
    return {
      appId: resolvedApp === 'Safari' ? 'com.apple.Safari' : 'com.microsoft.VSCode',
      appName: resolvedApp,
      windowTitle: `${resolvedApp} — Active Window`,
      engine: 'ax',
      nodes: getFallbackUiNodes(resolvedApp),
      capturedAt: now(),
    };
  }
  const raw = await tauriInvoke<unknown>('desktop_ui_tree', {
    input: trimmed ? { appName: trimmed } : null,
  });
  return normalizeUiTree(raw, trimmed || 'Frontmost App');
}

/** 4. 执行原子桌面动作（click / double_click / type / hotkey / scroll / focus_app），受急停与分应用策略护栏保护。 */
export async function desktopPerformAction(
  input: DesktopActionInput,
): Promise<DesktopActionResult> {
  const targetApp = input.appName?.trim() || input.appId?.trim() || 'Frontmost App';

  // Frontend pre-flight safety guard for hardcoded security apps
  if (isBlockedSecurityApp(targetApp) || (input.appId && isBlockedSecurityApp(input.appId))) {
    const blockedReason = `安全红线拦截：永久禁止自动操控安全/密码管理应用 (${targetApp})`;
    if (shouldUseBrowserFallback()) {
      const logId = `act_${uuid().slice(0, 8)}`;
      fallbackState.logs.unshift({
        id: logId,
        action: input.action,
        appId: input.appId ?? targetApp,
        appName: targetApp,
        payloadSummary: JSON.stringify(input).slice(0, 140),
        status: 'blocked',
        detail: blockedReason,
        createdAt: now(),
      });
      return {
        ok: false,
        action: input.action,
        targetApp,
        message: blockedReason,
        blockedReason,
        logId,
        timestamp: now(),
      };
    }
    return {
      ok: false,
      action: input.action,
      targetApp,
      message: blockedReason,
      blockedReason,
      timestamp: now(),
    };
  }

  if (shouldUseBrowserFallback()) {
    const ts = now();
    if (fallbackState.killSwitch.active) {
      const reason =
        fallbackState.killSwitch.reason || '全局急停开关已激活，所有桌面自动化动作已锁定';
      const logId = `act_${uuid().slice(0, 8)}`;
      fallbackState.logs.unshift({
        id: logId,
        action: input.action,
        appId: input.appId ?? targetApp,
        appName: targetApp,
        payloadSummary: JSON.stringify(input).slice(0, 140),
        status: 'blocked',
        detail: reason,
        createdAt: ts,
      });
      return {
        ok: false,
        action: input.action,
        targetApp,
        message: reason,
        blockedReason: reason,
        logId,
        timestamp: ts,
      };
    }

    const matchedPolicy = fallbackState.policies.find(
      (p) =>
        (input.appId && p.appId.toLowerCase() === input.appId.toLowerCase()) ||
        p.appName.toLowerCase() === targetApp.toLowerCase(),
    );
    if (matchedPolicy?.policy === 'deny') {
      const reason = `分应用沙箱拦截：${matchedPolicy.appName} 策略为 deny`;
      const logId = `act_${uuid().slice(0, 8)}`;
      fallbackState.logs.unshift({
        id: logId,
        action: input.action,
        appId: matchedPolicy.appId,
        appName: matchedPolicy.appName,
        payloadSummary: JSON.stringify(input).slice(0, 140),
        status: 'denied',
        detail: reason,
        createdAt: ts,
      });
      return {
        ok: false,
        action: input.action,
        targetApp: matchedPolicy.appName,
        message: reason,
        blockedReason: reason,
        logId,
        timestamp: ts,
      };
    }

    const summary = buildDesktopActionSummary(input);
    fallbackState.lastActionLabel = summary;
    const logId = `act_${uuid().slice(0, 8)}`;
    fallbackState.logs.unshift({
      id: logId,
      action: input.action,
      appId: matchedPolicy?.appId ?? input.appId ?? targetApp,
      appName: matchedPolicy?.appName ?? targetApp,
      payloadSummary: summary,
      status: 'executed',
      detail: 'Browser preview simulated execution',
      createdAt: ts,
    });
    return {
      ok: true,
      action: input.action,
      targetApp: matchedPolicy?.appName ?? targetApp,
      message: `已执行 ${summary}`,
      blockedReason: null,
      requiresApproval: matchedPolicy?.policy === 'ask',
      logId,
      timestamp: ts,
    };
  }

  const raw = await tauriInvoke<unknown>('desktop_perform_action', {
    request: input,
  });
  return normalizeActionResult(raw, input.action, targetApp);
}

/** 5. 触发或解除全局 OS 操控急停开关（Emergency Kill-Switch）。 */
export async function desktopEmergencyStop(
  active = true,
  reason?: string,
): Promise<DesktopKillSwitchState> {
  if (shouldUseBrowserFallback()) {
    fallbackState.killSwitch = {
      active,
      reason: active ? reason?.trim() || 'User triggered Emergency Kill-Switch' : null,
      triggeredAt: active ? now() : null,
    };
    return { ...fallbackState.killSwitch };
  }
  const raw = await tauriInvoke<unknown>('desktop_emergency_stop', {
    active,
    reason: reason ?? null,
  });
  return normalizeKillSwitchState(raw);
}

/** 6. 查询当前全局急停开关状态。 */
export async function desktopGetKillSwitchState(): Promise<DesktopKillSwitchState> {
  if (shouldUseBrowserFallback()) {
    return { ...fallbackState.killSwitch };
  }
  const raw = await tauriInvoke<unknown>('desktop_get_kill_switch_state');
  return normalizeKillSwitchState(raw);
}

/** 7. 读取全部分应用沙箱策略表（allow / ask / deny）。 */
export async function desktopListAppPolicies(): Promise<DesktopAppPolicy[]> {
  if (shouldUseBrowserFallback()) {
    return fallbackState.policies.map((p) => ({ ...p }));
  }
  const raw = await tauriInvoke<unknown[]>('desktop_list_app_policies');
  return Array.isArray(raw) ? raw.map(normalizeAppPolicy) : [];
}

/** 8. 创建或更新指定应用的沙箱访问策略（受保护安全应用不允许设为 allow）。 */
export async function desktopSetAppPolicy(
  appId: string,
  appName: string,
  policy: DesktopAppPolicyDecision,
): Promise<DesktopAppPolicy> {
  const effectivePolicy: DesktopAppPolicyDecision =
    isBlockedSecurityApp(appId) || isBlockedSecurityApp(appName) ? 'deny' : policy;

  if (shouldUseBrowserFallback()) {
    const ts = now();
    const existingIdx = fallbackState.policies.findIndex((p) => p.appId === appId);
    const record: DesktopAppPolicy = {
      appId,
      appName,
      policy: effectivePolicy,
      locked: isBlockedSecurityApp(appId) || isBlockedSecurityApp(appName),
      updatedAt: ts,
    };
    if (existingIdx >= 0) {
      fallbackState.policies[existingIdx] = record;
    } else {
      fallbackState.policies.push(record);
    }
    return { ...record };
  }

  const raw = await tauriInvoke<unknown>('desktop_set_app_policy', {
    input: {
      appId,
      appName,
      policy: effectivePolicy,
    },
  });
  return normalizeAppPolicy(raw);
}

/** 9. 查询最近的 OS 桌面自动化审计日志。 */
export async function desktopListActionLogs(limit = 50): Promise<DesktopActionLog[]> {
  if (shouldUseBrowserFallback()) {
    return fallbackState.logs.slice(0, Math.max(1, limit)).map((l) => ({ ...l }));
  }
  const raw = await tauriInvoke<unknown[]>('desktop_list_action_logs', {
    limit,
  });
  return Array.isArray(raw) ? raw.map(normalizeActionLog) : [];
}

function buildDesktopActionSummary(input: DesktopActionInput): string {
  switch (input.action) {
    case 'click':
    case 'double_click':
      return `${input.action}(${input.elementId ? `el=${input.elementId}` : `${input.x ?? 0},${input.y ?? 0}`})`;
    case 'type':
      return `type("${(input.text ?? '').slice(0, 28)}")`;
    case 'hotkey':
      return `hotkey(${(input.keys ?? []).join('+')})`;
    case 'scroll':
      return `scroll(deltaY=${input.deltaY ?? 0})`;
    case 'focus_app':
      return `focus_app("${input.appName ?? input.appId ?? ''}")`;
    default:
      return `${input.action}()`;
  }
}

// ── 6 Unified Desktop Agent Tools ───────────────────────────────────────────

export const DESKTOP_TOOL_NAMES = [
  'desktop_list_windows',
  'desktop_capture_screen',
  'desktop_ui_tree',
  'desktop_click',
  'desktop_type',
  'desktop_hotkey',
] as const;

export type DesktopToolName = (typeof DESKTOP_TOOL_NAMES)[number];

const DESKTOP_TOOL_NAME_SET: ReadonlySet<string> = new Set(DESKTOP_TOOL_NAMES);

/** 只读桌面观察类工具（不产生输入副作用） */
export const DESKTOP_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'desktop_list_windows',
  'desktop_capture_screen',
  'desktop_ui_tree',
]);

/** 会向桌面应用注入键鼠输入的高危操控工具 */
export const DESKTOP_MUTATING_TOOLS: ReadonlySet<string> = new Set([
  'desktop_click',
  'desktop_type',
  'desktop_hotkey',
]);

/** 判断工具名是否属于 OS Computer Use 工具 */
export function isDesktopToolName(name: string): name is DesktopToolName {
  return DESKTOP_TOOL_NAME_SET.has(name);
}

/** 6 个统一注册到 BUILTIN_TOOLS 的 OS 桌面操控与感知工具定义。 */
export const DESKTOP_TOOLS: ToolDefinition[] = [
  {
    name: 'desktop_list_windows',
    description:
      '列出当前操作系统桌面的可见应用窗口列表（含 appId、窗口标题、坐标与安全隔离标记）。只读观察工具。',
    source: 'builtin',
    category: 'agent',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'desktop_capture_screen',
    description:
      '截取当前桌面屏幕画面并返回尺寸与 PNG 数据，供视觉定位与 Jarvis 看屏推理。只读观察工具。',
    source: 'builtin',
    category: 'agent',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        display_id: {
          type: 'string',
          description: '可选：指定显示器 ID（默认主显示器）',
        },
      },
      required: [],
    },
  },
  {
    name: 'desktop_ui_tree',
    description:
      '读取指定应用或当前前台窗口的原生无障碍控件树（macOS AX / Windows UIA / Linux AT-SPI），优先用于精准元素定位。只读观察工具。',
    source: 'builtin',
    category: 'agent',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        app_name: {
          type: 'string',
          description: '可选：目标应用名称（省略则读取当前前台应用）',
        },
      },
      required: [],
    },
  },
  {
    name: 'desktop_click',
    description:
      '点击桌面指定坐标或无障碍控件 ID。高危 OS 操控工具，受全局急停开关、分应用策略（allow/ask/deny）与密码管理器黑名单保护。',
    source: 'builtin',
    category: 'shell',
    risk: 'shell',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '屏幕横坐标（像素）' },
        y: { type: 'number', description: '屏幕纵坐标（像素）' },
        element_id: { type: 'string', description: '可选：无障碍控件节点 ID' },
        double_click: { type: 'boolean', description: '是否双击（默认 false）' },
        app_name: { type: 'string', description: '目标应用名称（用于沙箱策略校验）' },
        app_id: { type: 'string', description: '可选：目标应用 Bundle/App ID' },
      },
      required: [],
    },
  },
  {
    name: 'desktop_type',
    description:
      '向当前焦点或目标桌面应用输入文本。高危 OS 操控工具，禁止向密码管理器与系统安全弹窗输入。',
    source: 'builtin',
    category: 'shell',
    risk: 'shell',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要输入的文本内容' },
        app_name: { type: 'string', description: '目标应用名称（用于沙箱策略校验）' },
        app_id: { type: 'string', description: '可选：目标应用 Bundle/App ID' },
      },
      required: ['text'],
    },
  },
  {
    name: 'desktop_hotkey',
    description:
      '向目标桌面应用发送组合快捷键（如 ["Command", "S"] 或 ["Control", "C"]）。高危 OS 操控工具，受急停与沙箱策略保护。',
    source: 'builtin',
    category: 'shell',
    risk: 'shell',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        keys: {
          type: 'array',
          items: { type: 'string' },
          description: '按顺序触发的按键数组，例如 ["Command", "K"]',
        },
        app_name: { type: 'string', description: '目标应用名称（用于沙箱策略校验）' },
        app_id: { type: 'string', description: '可选：目标应用 Bundle/App ID' },
      },
      required: ['keys'],
    },
  },
];

function asRecord(input: unknown): Record<string, unknown> {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  return {};
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

/**
 * 统一执行 6 个 OS Computer Use 工具调用。
 * 执行 mutating 动作前强制核验急停状态与分应用策略，杜绝绕过。
 */
export async function executeDesktopTool(
  name: string,
  input: unknown,
): Promise<{ ok: boolean; content: string }> {
  const raw = asRecord(input);

  try {
    if (name === 'desktop_list_windows') {
      const windows = await desktopListWindows();
      return { ok: true, content: JSON.stringify({ windows }, null, 2) };
    }

    if (name === 'desktop_capture_screen') {
      const displayId = asOptionalString(raw.display_id) ?? asOptionalString(raw.displayId);
      const capture = await desktopCaptureScreen(displayId);
      return { ok: true, content: JSON.stringify(capture, null, 2) };
    }

    if (name === 'desktop_ui_tree') {
      const appName = asOptionalString(raw.app_name) ?? asOptionalString(raw.appName);
      const tree = await desktopUiTree(appName);
      return { ok: true, content: JSON.stringify(tree, null, 2) };
    }

    // Mutating tools: enforce kill-switch + app policy check before dispatch
    const killState = await desktopGetKillSwitchState();
    if (killState.active) {
      return {
        ok: false,
        content: `急停拦截：${killState.reason || '全局急停开关已激活，禁止执行桌面操作'}`,
      };
    }

    const appName = asOptionalString(raw.app_name) ?? asOptionalString(raw.appName);
    const appId = asOptionalString(raw.app_id) ?? asOptionalString(raw.appId);
    if (
      (appName && isBlockedSecurityApp(appName)) ||
      (appId && isBlockedSecurityApp(appId))
    ) {
      return {
        ok: false,
        content: `安全红线拦截：禁止自动操控受保护应用 (${appName ?? appId})`,
      };
    }

    if (appName || appId) {
      const policies = await desktopListAppPolicies();
      const policy = policies.find(
        (p) =>
          (appId && p.appId.toLowerCase() === appId.toLowerCase()) ||
          (appName && p.appName.toLowerCase() === appName.toLowerCase()),
      );
      if (policy?.policy === 'deny') {
        return {
          ok: false,
          content: `分应用沙箱策略拒绝：${policy.appName} 已被设为 deny`,
        };
      }
    }

    let actionInput: DesktopActionInput;
    if (name === 'desktop_click') {
      const doubleClick = raw.double_click === true || raw.doubleClick === true;
      const action: DesktopActionKind = doubleClick ? 'double_click' : 'click';
      const x = asOptionalNumber(raw.x);
      const y = asOptionalNumber(raw.y);
      const elementId = asOptionalString(raw.element_id) ?? asOptionalString(raw.elementId);
      if (elementId === undefined && (x === undefined || y === undefined)) {
        return { ok: false, content: 'desktop_click 必须提供 (x, y) 坐标或 element_id' };
      }
      actionInput = { action, x, y, elementId, appName, appId };
    } else if (name === 'desktop_type') {
      const text = typeof raw.text === 'string' ? raw.text : '';
      if (!text) {
        return { ok: false, content: 'desktop_type 缺少非空 text 参数' };
      }
      actionInput = { action: 'type', text, appName, appId };
    } else if (name === 'desktop_hotkey') {
      const keys = asStringArray(raw.keys);
      if (keys.length === 0) {
        return { ok: false, content: 'desktop_hotkey 缺少 keys 数组参数' };
      }
      actionInput = { action: 'hotkey', keys, appName, appId };
    } else {
      return { ok: false, content: `未知桌面工具: ${name}` };
    }

    const res = await desktopPerformAction(actionInput);
    return {
      ok: res.ok,
      content: JSON.stringify(res, null, 2),
    };
  } catch (err) {
    return {
      ok: false,
      content: `桌面工具执行失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

// ── Jarvis Dual-Mode Voice State Machine ────────────────────────────────────

export interface JarvisVoicePipelineHandlers {
  /** 可选自定义 WebSocket 构造器（方便单测注入或自定义中转协议） */
  createWebSocket?: (url: string) => WebSocket;
  /** 本地 VAD 降级链路回调：收到转写文本后返回助手回复 */
  onUtterance?: (transcript: string, mode: JarvisVoiceMode) => Promise<string>;
}

/**
 * Jarvis 双模全双工语音状态机：
 * - `realtime`：直连 OpenAI Realtime / Gemini Live WebSocket；连接异常或无有效端点时自动无感降级到 `vad_pipeline`
 * - `vad_pipeline`：本地能量阈值 VAD 端点检测 + 流式 STT/LLM/TTS 降级链路，兼容任意 BYOK 中转站
 */
export class JarvisVoiceController {
  #mode: JarvisVoiceMode = 'vad_pipeline';
  #state: JarvisVoiceState = 'idle';
  #config: JarvisVoiceSessionConfig = {
    mode: 'vad_pipeline',
    vadThreshold: 0.08,
    silenceTimeoutMs: 900,
    language: 'zh-CN',
  };
  #ws: WebSocket | null = null;
  #listeners = new Set<(event: JarvisVoiceEvent) => void>();
  #handlers: JarvisVoicePipelineHandlers;
  #speechActive = false;

  constructor(handlers: JarvisVoicePipelineHandlers = {}) {
    this.#handlers = handlers;
  }

  getState(): JarvisVoiceState {
    return this.#state;
  }

  getMode(): JarvisVoiceMode {
    return this.#mode;
  }

  getConfig(): JarvisVoiceSessionConfig {
    return { ...this.#config };
  }

  subscribe(listener: (event: JarvisVoiceEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #emit(event: Omit<JarvisVoiceEvent, 'timestamp'>): void {
    const full: JarvisVoiceEvent = { ...event, timestamp: now() };
    for (const listener of this.#listeners) {
      try {
        listener(full);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  #setState(next: JarvisVoiceState, reason?: string): void {
    this.#state = next;
    this.#emit({ type: 'state_change', state: next, mode: this.#mode, reason });
  }

  /** 启动双模语音会话；Realtime 不可用时自动平滑降级为本地 VAD 管线。 */
  async start(config: JarvisVoiceSessionConfig): Promise<JarvisVoiceMode> {
    this.#config = {
      vadThreshold: 0.08,
      silenceTimeoutMs: 900,
      language: 'zh-CN',
      ...config,
    };
    this.#mode = config.mode;
    this.#setState('connecting');

    if (config.mode === 'realtime') {
      const endpoint = config.realtimeEndpoint?.trim() ?? '';
      const validWs = endpoint.startsWith('wss://') || endpoint.startsWith('ws://127.0.0.1');
      if (!validWs || (typeof WebSocket === 'undefined' && !this.#handlers.createWebSocket)) {
        this.#fallbackToVad('未配置合法的 Realtime WebSocket 端点，已自动降级到本地 VAD 语音管线');
        return this.#mode;
      }

      try {
        const ws = this.#handlers.createWebSocket
          ? this.#handlers.createWebSocket(endpoint)
          : new WebSocket(endpoint);
        this.#ws = ws;
        ws.onopen = () => {
          this.#setState('listening');
        };
        ws.onerror = () => {
          this.#closeSocket();
          this.#fallbackToVad('Realtime WebSocket 握手失败，已自动降级到本地 VAD 管线');
        };
        ws.onclose = () => {
          if (this.#state !== 'stopped' && this.#mode === 'realtime') {
            this.#setState('idle');
          }
        };
        ws.onmessage = (ev: MessageEvent) => {
          const text = typeof ev.data === 'string' ? ev.data : '';
          if (text) {
            this.#emit({ type: 'assistant_text', mode: 'realtime', text });
          }
        };
        // If custom mock socket is already OPEN synchronously, transition immediately
        if (ws.readyState === 1) {
          this.#setState('listening');
        }
        return this.#mode;
      } catch (err) {
        this.#fallbackToVad(
          `Realtime 初始化异常（${err instanceof Error ? err.message : String(err)}），已降级本地 VAD`,
        );
        return this.#mode;
      }
    }

    this.#setState('listening');
    return this.#mode;
  }

  /** 动态切换语音模式。 */
  async setMode(mode: JarvisVoiceMode): Promise<JarvisVoiceMode> {
    if (this.#state === 'idle' || this.#state === 'stopped') {
      this.#mode = mode;
      this.#config = { ...this.#config, mode };
      return this.#mode;
    }
    this.#closeSocket();
    return this.start({ ...this.#config, mode });
  }

  /** 输入一帧麦克风 RMS 音量（0..1），驱动本地 VAD 语音活动检测。 */
  pushAudioFrame(rmsLevel: number): { speechDetected: boolean } {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(rmsLevel) ? rmsLevel : 0));
    this.#emit({ type: 'audio_level', level: clamped, mode: this.#mode });
    const threshold = this.#config.vadThreshold ?? 0.08;
    const detected = clamped >= threshold;
    if (detected && !this.#speechActive && this.#state === 'listening') {
      this.#speechActive = true;
    } else if (!detected && this.#speechActive) {
      this.#speechActive = false;
    }
    return { speechDetected: detected };
  }

  /** 提交一次转写结果（来自本地 STT 或文本测试输入），执行 LLM 推理并播报。 */
  async submitUtterance(transcript: string): Promise<string> {
    const cleaned = transcript.trim();
    if (!cleaned) return '';
    if (this.#state === 'stopped') {
      return '';
    }
    this.#emit({ type: 'transcript', text: cleaned, mode: this.#mode });
    this.#setState('thinking');

    let reply: string;
    if (this.#handlers.onUtterance) {
      reply = await this.#handlers.onUtterance(cleaned, this.#mode);
    } else {
      reply = `[Jarvis ${this.#mode}] 已收到指令：${cleaned}`;
    }

    if (this.getState() === 'stopped') {
      return '';
    }
    this.#setState('speaking');
    this.#emit({ type: 'assistant_text', text: reply, mode: this.#mode });
    this.#setState('listening');
    return reply;
  }

  /** 立即停止会话（同时支持被全局急停开关调用）。 */
  stop(reason?: string): void {
    this.#closeSocket();
    this.#speechActive = false;
    this.#setState('stopped', reason);
  }

  #fallbackToVad(reason: string): void {
    this.#mode = 'vad_pipeline';
    this.#config = { ...this.#config, mode: 'vad_pipeline' };
    this.#emit({ type: 'fallback', mode: 'vad_pipeline', reason });
    this.#setState('listening', reason);
  }

  #closeSocket(): void {
    if (this.#ws) {
      try {
        this.#ws.close();
      } catch {
        // ignore close error
      }
      this.#ws = null;
    }
  }
}
