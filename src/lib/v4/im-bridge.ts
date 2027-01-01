/**
 * Pillar 2: 7x24 Event Triggers & Zero-Server IM Remote Bridge Engine
 *
 * - 与 Rust `src-tauri/src/commands/im_bridge.rs` 13 个命令 1:1 契约对齐
 * - 支持飞书 WS、钉钉 Stream、Telegram Long-Polling、Discord Gateway、企业微信 Webhook 5 大平台配置助手
 * - 纯浏览器预览下使用 `localStorage` 持久化演示通道、事件触发器与手机端审批卡片
 */

import { shouldUseBrowserFallback, tauriInvoke } from '@/lib/tauri-bridge';
import { now, uuid } from '@/lib/utils';
import type {
  EventTrigger,
  EventTriggerRunResult,
  ImApprovalRequest,
  ImApprovalStatus,
  ImChannel,
  ImChannelTestResult,
  ImPlatform,
  SendImMessageInput,
  SendImMessageResult,
  UpsertEventTriggerInput,
  UpsertImChannelInput,
} from '@/lib/v4/types';

export const IM_BRIDGE_STORAGE_KEY = 'claw.v4.im-bridge.state.v1';

export interface ImPlatformFieldSpec {
  key: string;
  labelZh: string;
  labelEn: string;
  secret: boolean;
  required: boolean;
  placeholder: string;
}

export interface ImPlatformSpec {
  platform: ImPlatform;
  labelZh: string;
  labelEn: string;
  transportMode: string;
  zeroServer: boolean;
  fields: readonly ImPlatformFieldSpec[];
}

/** 5 大 IM 平台的配置字段规范与连接模式说明 */
export const IM_PLATFORM_SPECS: Readonly<Record<ImPlatform, ImPlatformSpec>> = {
  feishu: {
    platform: 'feishu',
    labelZh: '飞书 (长连接 WS)',
    labelEn: 'Feishu / Lark (Outbound WS)',
    transportMode: 'WebSocket Outbound',
    zeroServer: true,
    fields: [
      {
        key: 'appId',
        labelZh: 'App ID',
        labelEn: 'App ID',
        secret: false,
        required: true,
        placeholder: 'cli_a1b2c3d4e5f6',
      },
      {
        key: 'appSecret',
        labelZh: 'App Secret',
        labelEn: 'App Secret',
        secret: true,
        required: true,
        placeholder: 'AES-256-GCM encrypted at rest',
      },
      {
        key: 'encryptKey',
        labelZh: 'Encrypt Key (可选)',
        labelEn: 'Encrypt Key (Optional)',
        secret: true,
        required: false,
        placeholder: 'Optional event encryption key',
      },
    ],
  },
  dingtalk: {
    platform: 'dingtalk',
    labelZh: '钉钉 (Stream 模式)',
    labelEn: 'DingTalk (Stream Mode)',
    transportMode: 'Stream Outbound',
    zeroServer: true,
    fields: [
      {
        key: 'clientId',
        labelZh: 'Client ID (AppKey)',
        labelEn: 'Client ID (AppKey)',
        secret: false,
        required: true,
        placeholder: 'dingxxxxxxxxxxxx',
      },
      {
        key: 'clientSecret',
        labelZh: 'Client Secret',
        labelEn: 'Client Secret',
        secret: true,
        required: true,
        placeholder: 'AES-256-GCM encrypted at rest',
      },
    ],
  },
  telegram: {
    platform: 'telegram',
    labelZh: 'Telegram (长轮询)',
    labelEn: 'Telegram (Long-Polling)',
    transportMode: 'HTTPS Long-Polling',
    zeroServer: true,
    fields: [
      {
        key: 'botToken',
        labelZh: 'Bot Token',
        labelEn: 'Bot Token',
        secret: true,
        required: true,
        placeholder: '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11',
      },
      {
        key: 'apiBaseUrl',
        labelZh: 'API Base URL (可选)',
        labelEn: 'API Base URL (Optional)',
        secret: false,
        required: false,
        placeholder: 'https://api.telegram.org',
      },
    ],
  },
  discord: {
    platform: 'discord',
    labelZh: 'Discord (Gateway)',
    labelEn: 'Discord (Gateway WS)',
    transportMode: 'Discord Gateway v10',
    zeroServer: true,
    fields: [
      {
        key: 'botToken',
        labelZh: 'Bot Token',
        labelEn: 'Bot Token',
        secret: true,
        required: true,
        placeholder: 'MTIzNDU2Nzg5...',
      },
      {
        key: 'applicationId',
        labelZh: 'Application ID',
        labelEn: 'Application ID',
        secret: false,
        required: false,
        placeholder: '123456789012345678',
      },
    ],
  },
  wecom: {
    platform: 'wecom',
    labelZh: '企业微信 (Webhook 中转)',
    labelEn: 'WeCom (Webhook Relay)',
    transportMode: 'HTTPS Webhook Relay',
    zeroServer: false,
    fields: [
      {
        key: 'webhookUrl',
        labelZh: '机器人 Webhook URL',
        labelEn: 'Bot Webhook URL',
        secret: true,
        required: true,
        placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
      },
      {
        key: 'corpId',
        labelZh: 'Corp ID (可选)',
        labelEn: 'Corp ID (Optional)',
        secret: false,
        required: false,
        placeholder: 'wwxxxxxxxxxxxx',
      },
    ],
  },
};

/** 获取指定 IM 平台的字段与传输协议规范。 */
export function getImPlatformSpec(platform: ImPlatform): ImPlatformSpec {
  return IM_PLATFORM_SPECS[platform];
}

/** 校验通道配置是否补齐了该平台必填项。 */
export function validateImChannelConfig(
  platform: ImPlatform,
  config: Record<string, string>,
): { valid: boolean; missingFields: string[] } {
  const spec = IM_PLATFORM_SPECS[platform];
  const missingFields: string[] = [];
  for (const field of spec.fields) {
    if (field.required && !config[field.key]?.trim()) {
      missingFields.push(field.key);
    }
  }
  return { valid: missingFields.length === 0, missingFields };
}

/** 解析逗号/换行分隔的 `allowed_chat_ids` 白名单字符串为去重数组。 */
export function parseAllowedChatIds(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const cleaned = part.trim();
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

// ── Browser Fallback Storage ────────────────────────────────────────────────

interface ImBridgeFallbackStore {
  channels: ImChannel[];
  triggers: EventTrigger[];
  approvals: ImApprovalRequest[];
}

function createSeedFallbackStore(): ImBridgeFallbackStore {
  const ts = now();
  return {
    channels: [
      {
        id: 'im_feishu_demo',
        platform: 'feishu',
        name: '飞书研发指挥群',
        config: { appId: 'cli_claw_demo_01', appSecret: '••••••••' },
        hasSecrets: true,
        allowedChatIds: ['oc_prod_alert_01', 'oc_owner_dm'],
        enabled: true,
        status: 'connected',
        lastError: null,
        createdAt: ts - 86_400_000,
        updatedAt: ts - 120_000,
      },
      {
        id: 'im_telegram_demo',
        platform: 'telegram',
        name: 'Telegram Owner Bot',
        config: { botToken: '••••••••' },
        hasSecrets: true,
        allowedChatIds: ['82910421'],
        enabled: true,
        status: 'disconnected',
        lastError: null,
        createdAt: ts - 43_200_000,
        updatedAt: ts - 600_000,
      },
    ],
    triggers: [
      {
        id: 'trg_web_diff_1',
        name: '竞品定价页变更监测',
        kind: 'web_diff',
        config: { url: 'https://openai.com/api/pricing/', intervalMins: 60 },
        missionTemplateGoal: '检测到竞品定价页哈希变更，自动生成差异分析并推送到飞书群。',
        enabled: true,
        lastFiredAt: ts - 3_600_000,
        lastHash: 'sha256:9f82a10c4b',
        createdAt: ts - 86_400_000,
        updatedAt: ts - 3_600_000,
      },
      {
        id: 'trg_file_watch_1',
        name: '需求文档目录增量监听',
        kind: 'file_watch',
        config: { path: '~/Documents/PRD', glob: '*.md' },
        missionTemplateGoal: '新 PRD 落盘后自动提取接口契约与测试用例草案。',
        enabled: true,
        lastFiredAt: null,
        lastHash: null,
        createdAt: ts - 20_000_000,
        updatedAt: ts - 20_000_000,
      },
    ],
    approvals: [
      {
        id: 'appr_im_01',
        channelId: 'im_feishu_demo',
        chatId: 'oc_prod_alert_01',
        missionId: 'mission_demo_1',
        toolName: 'run_shell',
        title: '高危命令审批：执行数据库迁移 dry-run',
        summary: 'Swarm Coder 请求执行 `cargo test --lib && npm run build` 并推送报告。',
        risk: 'high',
        status: 'pending',
        idempotencyKey: 'idem_demo_001',
        resolvedBy: null,
        createdAt: ts - 90_000,
        resolvedAt: null,
      },
    ],
  };
}

let memoryStore: ImBridgeFallbackStore | null = null;

function loadFallbackStore(): ImBridgeFallbackStore {
  if (memoryStore) return memoryStore;
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(IM_BRIDGE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ImBridgeFallbackStore>;
        memoryStore = {
          channels: Array.isArray(parsed.channels) ? parsed.channels : [],
          triggers: Array.isArray(parsed.triggers) ? parsed.triggers : [],
          approvals: Array.isArray(parsed.approvals) ? parsed.approvals : [],
        };
        return memoryStore;
      }
    } catch {
      // ignore corrupted storage
    }
  }
  memoryStore = createSeedFallbackStore();
  saveFallbackStore(memoryStore);
  return memoryStore;
}

function saveFallbackStore(store: ImBridgeFallbackStore): void {
  memoryStore = store;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(IM_BRIDGE_STORAGE_KEY, JSON.stringify(store));
    } catch {
      // ignore storage quota errors
    }
  }
}

/** 仅供单元测试重置 IM Bridge 浏览器降级持久化数据。 */
export function resetImBridgeFallbackForTest(): void {
  memoryStore = null;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(IM_BRIDGE_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}

// ── Raw Payload Normalizers (aligned with im_bridge.rs) ─────────────────────

function normalizeImChannel(raw: unknown): ImChannel {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawConfig =
    (r.configRedacted && typeof r.configRedacted === 'object'
      ? r.configRedacted
      : r.config && typeof r.config === 'object'
        ? r.config
        : {}) as Record<string, unknown>;
  const config: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawConfig)) {
    if (v !== undefined && v !== null) config[k] = String(v);
  }
  const configuredSecrets = Array.isArray(r.configuredSecretKeys)
    ? r.configuredSecretKeys
    : [];
  return {
    id: String(r.id ?? ''),
    platform: (String(r.platform ?? 'feishu') as ImPlatform),
    name: String(r.name ?? ''),
    config,
    hasSecrets: Boolean(r.hasSecrets ?? configuredSecrets.length > 0),
    allowedChatIds: Array.isArray(r.allowedChatIds)
      ? r.allowedChatIds.map((x) => String(x))
      : [],
    enabled: Boolean(r.enabled ?? true),
    status: (String(r.status ?? 'disconnected') as ImChannel['status']),
    lastError: typeof r.lastError === 'string' ? r.lastError : null,
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : now(),
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : now(),
  };
}

function normalizeImApproval(raw: unknown): ImApprovalRequest {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const payload =
    r.payload && typeof r.payload === 'object'
      ? (r.payload as Record<string, unknown>)
      : {};
  const riskRaw = String(r.risk ?? r.riskLevel ?? 'high');
  const risk: ImApprovalRequest['risk'] =
    riskRaw === 'low' || riskRaw === 'medium' || riskRaw === 'high' ? riskRaw : 'high';
  return {
    id: String(r.id ?? ''),
    channelId: String(r.channelId ?? ''),
    chatId: String(r.chatId ?? ''),
    missionId: typeof r.missionId === 'string' ? r.missionId : null,
    toolName: String(r.toolName ?? payload.toolName ?? 'action'),
    title: String(r.title ?? ''),
    summary: String(r.summary ?? r.description ?? ''),
    risk,
    status: (String(r.status ?? 'pending') as ImApprovalStatus),
    idempotencyKey: String(r.idempotencyKey ?? r.id ?? ''),
    resolvedBy:
      typeof r.resolvedBy === 'string'
        ? r.resolvedBy
        : typeof r.decisionBy === 'string'
          ? r.decisionBy
          : typeof r.decidedBy === 'string'
            ? r.decidedBy
            : null,
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : now(),
    resolvedAt:
      typeof r.resolvedAt === 'number'
        ? r.resolvedAt
        : typeof r.decidedAt === 'number'
          ? r.decidedAt
          : null,
  };
}

// ── 13 Tauri IPC Command Wrappers ───────────────────────────────────────────

/** 1. 列出所有已配置的 IM 双向遥控通道。 */
export async function listImChannels(): Promise<ImChannel[]> {
  if (shouldUseBrowserFallback()) {
    return loadFallbackStore().channels.map((c) => ({ ...c }));
  }
  const raw = await tauriInvoke<unknown[]>('list_im_channels');
  return Array.isArray(raw) ? raw.map(normalizeImChannel) : [];
}

/** 2. 创建或更新 IM 遥控通道（敏感密钥在 Rust 端走 AES-256-GCM 加密）。 */
export async function upsertImChannel(input: UpsertImChannelInput): Promise<ImChannel> {
  if (shouldUseBrowserFallback()) {
    const store = loadFallbackStore();
    const ts = now();
    const id = input.id?.trim() || `im_${input.platform}_${uuid().slice(0, 8)}`;
    const idx = store.channels.findIndex((c) => c.id === id);
    const prev = idx >= 0 ? store.channels[idx] : undefined;
    const record: ImChannel = {
      id,
      platform: input.platform,
      name: input.name.trim() || IM_PLATFORM_SPECS[input.platform].labelZh,
      config: { ...input.config },
      hasSecrets: Object.keys(input.config).length > 0,
      allowedChatIds: [...input.allowedChatIds],
      enabled: input.enabled,
      status: prev?.status ?? 'disconnected',
      lastError: null,
      createdAt: prev?.createdAt ?? ts,
      updatedAt: ts,
    };
    if (idx >= 0) {
      store.channels[idx] = record;
    } else {
      store.channels.unshift(record);
    }
    saveFallbackStore(store);
    return { ...record };
  }
  const raw = await tauriInvoke<unknown>('upsert_im_channel', { input });
  return normalizeImChannel(raw);
}

/** 3. 删除指定 IM 通道。 */
export async function deleteImChannel(id: string): Promise<boolean> {
  if (shouldUseBrowserFallback()) {
    const store = loadFallbackStore();
    const before = store.channels.length;
    store.channels = store.channels.filter((c) => c.id !== id);
    saveFallbackStore(store);
    return store.channels.length < before;
  }
  await tauriInvoke<void>('delete_im_channel', { id });
  return true;
}

/** 4. 连通性自检指定 IM 通道凭据。 */
export async function testImChannel(id: string): Promise<ImChannelTestResult> {
  if (shouldUseBrowserFallback()) {
    const store = loadFallbackStore();
    const ch = store.channels.find((c) => c.id === id);
    if (!ch) {
      return {
        ok: false,
        platform: 'feishu',
        latencyMs: 0,
        message: `未找到通道 ${id}`,
      };
    }
    const check = validateImChannelConfig(ch.platform, ch.config);
    return {
      ok: check.valid,
      platform: ch.platform,
      latencyMs: 42,
      botIdentity: check.valid ? `claw-bot@${ch.platform}` : null,
      message: check.valid
        ? `${ch.name} 凭据校验通过（浏览器模拟握手）`
        : `缺少必填配置字段: ${check.missingFields.join(', ')}`,
    };
  }
  return tauriInvoke<ImChannelTestResult>('test_im_channel', { id });
}

/** 5. 启动出站长连接会话（飞书 WS / 钉钉 Stream / Telegram / Discord）。 */
export async function startImChannel(id: string): Promise<ImChannel> {
  if (shouldUseBrowserFallback()) {
    const store = loadFallbackStore();
    const ch = store.channels.find((c) => c.id === id);
    if (!ch) throw new Error(`未找到 IM 通道: ${id}`);
    ch.status = 'connected';
    ch.lastError = null;
    ch.updatedAt = now();
    saveFallbackStore(store);
    return { ...ch };
  }
  const raw = await tauriInvoke<unknown>('start_im_channel', { id });
  return normalizeImChannel(raw);
}

/** 6. 停止指定 IM 通道的出站长连接。 */
export async function stopImChannel(id: string): Promise<ImChannel> {
  if (shouldUseBrowserFallback()) {
    const store = loadFallbackStore();
    const ch = store.channels.find((c) => c.id === id);
    if (!ch) throw new Error(`未找到 IM 通道: ${id}`);
    ch.status = 'stopped';
    ch.updatedAt = now();
    saveFallbackStore(store);
    return { ...ch };
  }
  const raw = await tauriInvoke<unknown>('stop_im_channel', { id });
  return normalizeImChannel(raw);
}

/** 7. 主动向白名单内的 `chatId` 推送消息或审批卡片。 */
export async function sendImMessage(
  input: SendImMessageInput,
): Promise<SendImMessageResult> {
  if (shouldUseBrowserFallback()) {
    const store = loadFallbackStore();
    const ch = store.channels.find((c) => c.id === input.channelId);
    if (!ch) {
      return {
        ok: false,
        channelId: input.channelId,
        chatId: input.chatId,
        message: `未找到通道 ${input.channelId}`,
      };
    }
    if (ch.allowedChatIds.length > 0 && !ch.allowedChatIds.includes(input.chatId)) {
      return {
        ok: false,
        channelId: input.channelId,
        chatId: input.chatId,
        message: `安全拦截：chatId "${input.chatId}" 不在 allowed_chat_ids 白名单中`,
      };
    }
    return {
      ok: true,
      channelId: input.channelId,
      chatId: input.chatId,
      messageId: `msg_${uuid().slice(0, 8)}`,
      message: `已向 ${ch.name} (${input.chatId}) 发送消息`,
    };
  }
  const raw = await tauriInvoke<Record<string, unknown>>('send_im_message', { input });
  return {
    ok: Boolean(raw.ok),
    channelId: String(raw.channelId ?? input.channelId),
    chatId: String(raw.chatId ?? input.chatId),
    messageId: typeof raw.messageId === 'string' ? raw.messageId : null,
    message: String(raw.message ?? ''),
  };
}

/** 8. 列出所有 7×24 事件触发器。 */
export async function listEventTriggers(): Promise<EventTrigger[]> {
  if (shouldUseBrowserFallback()) {
    return loadFallbackStore().triggers.map((t) => ({ ...t }));
  }
  const raw = await tauriInvoke<EventTrigger[]>('list_event_triggers');
  return Array.isArray(raw) ? raw : [];
}

/** 9. 创建或更新事件触发器（file_watch / web_diff / webhook / cron）。 */
export async function upsertEventTrigger(
  input: UpsertEventTriggerInput,
): Promise<EventTrigger> {
  if (shouldUseBrowserFallback()) {
    const store = loadFallbackStore();
    const ts = now();
    const id = input.id?.trim() || `trg_${input.kind}_${uuid().slice(0, 8)}`;
    const idx = store.triggers.findIndex((t) => t.id === id);
    const prev = idx >= 0 ? store.triggers[idx] : undefined;
    const record: EventTrigger = {
      id,
      name: input.name.trim() || `Trigger (${input.kind})`,
      kind: input.kind,
      config: { ...input.config },
      missionTemplateGoal: input.missionTemplateGoal.trim(),
      enabled: input.enabled,
      lastFiredAt: prev?.lastFiredAt ?? null,
      lastHash: prev?.lastHash ?? null,
      createdAt: prev?.createdAt ?? ts,
      updatedAt: ts,
    };
    if (idx >= 0) {
      store.triggers[idx] = record;
    } else {
      store.triggers.unshift(record);
    }
    saveFallbackStore(store);
    return { ...record };
  }
  return tauriInvoke<EventTrigger>('upsert_event_trigger', { input });
}

/** 10. 删除事件触发器。 */
export async function deleteEventTrigger(id: string): Promise<boolean> {
  if (shouldUseBrowserFallback()) {
    const store = loadFallbackStore();
    const before = store.triggers.length;
    store.triggers = store.triggers.filter((t) => t.id !== id);
    saveFallbackStore(store);
    return store.triggers.length < before;
  }
  await tauriInvoke<void>('delete_event_trigger', { id });
  return true;
}

/** 11. 立即执行一次事件触发器检测（内容哈希比对 / 触发任务草案）。 */
export async function runEventTriggerNow(id: string): Promise<EventTriggerRunResult> {
  if (shouldUseBrowserFallback()) {
    const store = loadFallbackStore();
    const trg = store.triggers.find((t) => t.id === id);
    if (!trg) throw new Error(`未找到事件触发器: ${id}`);
    const ts = now();
    const newHash = `sha256:${ts.toString(16)}`;
    const changed = trg.lastHash !== newHash;
    trg.lastHash = newHash;
    trg.lastFiredAt = ts;
    trg.updatedAt = ts;
    saveFallbackStore(store);
    return {
      triggerId: trg.id,
      changed,
      fired: changed,
      newHash,
      summary: `触发器「${trg.name}」执行完成：检测到内容更新 (${newHash})，已就绪触发自主任务。`,
      timestamp: ts,
    };
  }
  const raw = await tauriInvoke<Record<string, unknown>>('run_event_trigger_now', { id });
  return {
    triggerId: String(raw.triggerId ?? id),
    changed: Boolean(raw.changed),
    fired: Boolean(raw.fired),
    newHash:
      typeof raw.newHash === 'string'
        ? raw.newHash
        : typeof raw.currentHash === 'string'
          ? raw.currentHash
          : null,
    summary: String(raw.summary ?? ''),
    timestamp:
      typeof raw.timestamp === 'number'
        ? raw.timestamp
        : typeof raw.firedAt === 'number'
          ? raw.firedAt
          : now(),
  };
}

/** 12. 查询远程手机端审批卡片列表（可按状态筛选）。 */
export async function listImApprovals(
  status?: ImApprovalStatus,
): Promise<ImApprovalRequest[]> {
  if (shouldUseBrowserFallback()) {
    const all = loadFallbackStore().approvals;
    const filtered = status ? all.filter((a) => a.status === status) : all;
    return filtered.map((a) => ({ ...a }));
  }
  const raw = await tauriInvoke<unknown[]>('list_im_approvals', {
    status: status ?? null,
  });
  return Array.isArray(raw) ? raw.map(normalizeImApproval) : [];
}

/** 13. 幂等处理手机端审批请求（approved / rejected）。 */
export async function resolveImApproval(
  id: string,
  decision: 'approved' | 'rejected',
  resolvedBy = 'desktop-owner',
): Promise<ImApprovalRequest> {
  if (shouldUseBrowserFallback()) {
    const store = loadFallbackStore();
    const req = store.approvals.find((a) => a.id === id);
    if (!req) throw new Error(`未找到审批单: ${id}`);
    // 幂等保护：已终态的审批单直接返回原状态
    if (req.status === 'pending') {
      req.status = decision;
      req.resolvedBy = resolvedBy;
      req.resolvedAt = now();
      saveFallbackStore(store);
    }
    return { ...req };
  }
  const raw = await tauriInvoke<unknown>('resolve_im_approval', {
    input: { id, decision, decidedBy: resolvedBy },
  });
  return normalizeImApproval(raw);
}
