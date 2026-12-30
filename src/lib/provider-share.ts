/**
 * 无密钥服务商分享码编解码器（Keyless Provider Share Code）
 *
 * 编码格式：`claw-provider://v1/` + Base64URL(UTF-8 JSON)。
 * 安全铁律：编码时严格按 8 个非敏感字段白名单构造纯对象，物理隔离任何 `apiKey` / `secret` / `token` /
 * `authorization` 等敏感凭据；解码时严格校验前缀、结构、安全 URL（仅允许 https:// 或本机 localhost http://，
 * 且禁止携带 URL userinfo 凭据）并剥离一切未知字段。
 */

import {
  normalizeBaseUrl,
  type CustomProvider,
  type CustomProviderProtocol,
  type CustomProviderStreamMode,
} from '@/stores/customProviders';

export const PROVIDER_SHARE_PREFIX = 'claw-provider://v1/';

const MAX_SHARE_CODE_LENGTH = 65_536;
const MAX_PROVIDER_NAME_LENGTH = 80;
const MAX_MODEL_COUNT = 200;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

const VALID_PROTOCOLS: ReadonlySet<CustomProviderProtocol> = new Set([
  'openai-compatible',
  'anthropic-compatible',
]);

const VALID_STREAM_MODES: ReadonlySet<CustomProviderStreamMode> = new Set([
  'auto',
  'stream',
  'non-stream',
]);

export interface SharedProviderTemplate {
  name: string;
  protocol: CustomProviderProtocol;
  baseUrl: string;
  streamMode: CustomProviderStreamMode;
  modelIds: string[];
  selectedModelId: string;
  supportsThinking: boolean;
  supportsTools: boolean;
}

function utf8ToBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToUtf8(encoded: string): string {
  const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padLength = (4 - (base64.length % 4)) % 4;
  const padded = base64 + '='.repeat(padLength);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new Error('分享码内容已损坏，无法完成 Base64 解码');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('分享码内容不是合法的 UTF-8 编码');
  }
}

function assertSafeShareBaseUrl(rawUrl: string): string {
  const normalized = normalizeBaseUrl(rawUrl);
  if (!normalized) {
    throw new Error('分享码缺少有效的 API Base URL');
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error('分享码中的 API Base URL 格式无效');
  }

  if (parsed.username || parsed.password) {
    throw new Error('分享码中的 API Base URL 不允许包含用户名或密码凭据');
  }

  const isLocalHttp =
    parsed.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase());

  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new Error(
      '分享码中的 API 地址不安全：仅允许 https:// 或本机 localhost / 127.0.0.1',
    );
  }

  return normalized;
}

function normalizeUniqueModels(rawModels: unknown): string[] {
  if (!Array.isArray(rawModels)) {
    throw new Error('分享码中的模型列表格式无效');
  }
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of rawModels) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    cleaned.push(trimmed);
    if (cleaned.length >= MAX_MODEL_COUNT) break;
  }
  if (cleaned.length === 0) {
    throw new Error('分享码至少需要包含一个有效的模型 ID');
  }
  return cleaned;
}

/** 判断一段文本是否为 Claw 服务商分享码格式。 */
export function isProviderShareCode(raw: string): boolean {
  return raw.trim().startsWith(PROVIDER_SHARE_PREFIX);
}

/**
 * 将自定义服务商或模板编码为不含任何密钥的 `claw-provider://v1/...` 分享码。
 * 显式白名单提取 8 个公开配置字段，确保物理上无法泄露 API Key 或其他敏感字段。
 */
export function encodeProviderShareCode(
  provider: CustomProvider | SharedProviderTemplate,
): string {
  const name = typeof provider.name === 'string' ? provider.name.trim() : '';
  if (!name) {
    throw new Error('服务商名称不能为空，无法生成分享码');
  }
  if (name.length > MAX_PROVIDER_NAME_LENGTH) {
    throw new Error(`服务商名称过长（最多 ${MAX_PROVIDER_NAME_LENGTH} 个字符）`);
  }

  if (!VALID_PROTOCOLS.has(provider.protocol)) {
    throw new Error('接口协议不受支持，无法生成分享码');
  }

  const baseUrl = assertSafeShareBaseUrl(provider.baseUrl);
  const streamMode: CustomProviderStreamMode = VALID_STREAM_MODES.has(
    provider.streamMode,
  )
    ? provider.streamMode
    : 'auto';
  const modelIds = normalizeUniqueModels(provider.modelIds);
  const candidateSelected =
    typeof provider.selectedModelId === 'string'
      ? provider.selectedModelId.trim()
      : '';
  const selectedModelId =
    candidateSelected && modelIds.includes(candidateSelected)
      ? candidateSelected
      : modelIds[0]!;

  // 严格白名单构造新对象：物理杜绝 apiKey / secret / token / id 等字段进入载荷
  const safePayload: SharedProviderTemplate = {
    name,
    protocol: provider.protocol,
    baseUrl,
    streamMode,
    modelIds,
    selectedModelId,
    supportsThinking: Boolean(provider.supportsThinking),
    supportsTools: Boolean(provider.supportsTools),
  };

  return `${PROVIDER_SHARE_PREFIX}${utf8ToBase64Url(JSON.stringify(safePayload))}`;
}

/**
 * 解码并校验 `claw-provider://v1/...` 服务商分享码。
 * 仅返回受白名单约束的 8 个公开字段，并剥离一切未知或潜在恶意字段。
 */
export function decodeProviderShareCode(raw: string): SharedProviderTemplate {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('请先粘贴服务商分享码');
  }
  if (trimmed.length > MAX_SHARE_CODE_LENGTH) {
    throw new Error('分享码过长，请确认粘贴内容是否正确');
  }
  if (!trimmed.startsWith(PROVIDER_SHARE_PREFIX)) {
    throw new Error(`分享码格式无效：必须以 ${PROVIDER_SHARE_PREFIX} 开头`);
  }

  const payloadEncoded = trimmed.slice(PROVIDER_SHARE_PREFIX.length);
  if (!payloadEncoded || !BASE64URL_RE.test(payloadEncoded)) {
    throw new Error('分享码内容已损坏或包含非法字符');
  }

  const jsonText = base64UrlToUtf8(payloadEncoded);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('分享码 JSON 结构已损坏，无法解析');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('分享码数据结构无效');
  }

  const record = parsed as Record<string, unknown>;

  const name = typeof record.name === 'string' ? record.name.trim() : '';
  if (!name) {
    throw new Error('分享码缺少有效的服务商名称');
  }
  if (name.length > MAX_PROVIDER_NAME_LENGTH) {
    throw new Error(`分享码中的服务商名称过长（最多 ${MAX_PROVIDER_NAME_LENGTH} 个字符）`);
  }

  const protocolRaw = record.protocol;
  if (
    typeof protocolRaw !== 'string' ||
    !VALID_PROTOCOLS.has(protocolRaw as CustomProviderProtocol)
  ) {
    throw new Error('分享码中的接口协议不受支持');
  }
  const protocol = protocolRaw as CustomProviderProtocol;

  if (typeof record.baseUrl !== 'string') {
    throw new Error('分享码缺少有效的 API Base URL');
  }
  const baseUrl = assertSafeShareBaseUrl(record.baseUrl);

  let streamMode: CustomProviderStreamMode = 'auto';
  if (record.streamMode !== undefined) {
    if (
      typeof record.streamMode !== 'string' ||
      !VALID_STREAM_MODES.has(record.streamMode as CustomProviderStreamMode)
    ) {
      throw new Error('分享码中的流式模式无效');
    }
    streamMode = record.streamMode as CustomProviderStreamMode;
  }

  const modelIds = normalizeUniqueModels(record.modelIds);
  const rawSelected =
    typeof record.selectedModelId === 'string' ? record.selectedModelId.trim() : '';
  const selectedModelId =
    rawSelected && modelIds.includes(rawSelected) ? rawSelected : modelIds[0]!;

  const supportsThinking =
    typeof record.supportsThinking === 'boolean' ? record.supportsThinking : true;
  const supportsTools =
    typeof record.supportsTools === 'boolean' ? record.supportsTools : true;

  return {
    name,
    protocol,
    baseUrl,
    streamMode,
    modelIds,
    selectedModelId,
    supportsThinking,
    supportsTools,
  };
}
