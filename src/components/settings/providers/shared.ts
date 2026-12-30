import { isProviderDisabled } from '@/lib/model-routing';
import { useProviderKeysStore } from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import type { CustomProviderProtocol } from '@/stores/customProviders';
import {
  ALL_PROVIDER_IDS,
  getProviderOfModel,
  isCustomModelId,
  isCustomProviderId,
  makeCustomModelId,
  type CustomProviderId,
  type StaticProviderId,
} from '@/types/providers';
import type { LocalModelRuntime } from '@/types/workstation';
import { inferModelModality } from '@/components/settings/providerCatalog';
import { pickBestProbeModels } from '@/components/settings/providerProbe';

export type SelectionId =
  | StaticProviderId
  | CustomProviderId
  | `local:${LocalModelRuntime}`;

export interface ConnectivityStatus {
  kind: 'idle' | 'ok' | 'error';
  latencyMs?: number;
  message?: string;
}

export interface ModelCheckState {
  kind: 'checking' | 'ok' | 'error';
  latencyMs?: number;
  message?: string;
}

export const LOCAL_RUNTIMES: readonly LocalModelRuntime[] = ['ollama', 'lmstudio'];
const LOCAL_LOOPBACK_URL_RE = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/i;

/** 判断 URL 是否指向本机回环地址（免密钥本地运行时）。 */
export function isLocalLoopbackUrl(url: string): boolean {
  return LOCAL_LOOPBACK_URL_RE.test(url.trim());
}

/** 判断选中项是否为本地运行时条目。 */
export function isLocalSelection(
  id: SelectionId,
): id is `local:${LocalModelRuntime}` {
  return id.startsWith('local:');
}

/** 去除空白并去重字符串 ID 列表。 */
export function uniqIds(ids: readonly string[]): string[] {
  return Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));
}

/** 若当前默认模型不可用，自动提升已就绪的自定义服务商为默认对话模型。 */
export function maybePromoteCustomProviderAsDefaultModel(provider: {
  id: CustomProviderId;
  protocol: CustomProviderProtocol;
  modelIds: readonly string[];
  selectedModelId: string;
  enabled: boolean;
}): boolean {
  if (!provider.enabled || isProviderDisabled(provider.id)) {
    return false;
  }

  const settings = useSettingsStore.getState();
  const currentDefault = settings.defaultModel.trim();
  const keys = useProviderKeysStore.getState().keys;

  let shouldPromote = !currentDefault;
  if (
    currentDefault &&
    !isCustomModelId(currentDefault) &&
    !isCustomProviderId(currentDefault)
  ) {
    let staticProvider: StaticProviderId | null =
      getProviderOfModel(currentDefault);
    if (!staticProvider) {
      for (const pid of ALL_PROVIDER_IDS) {
        if ((settings.providerCustomModels[pid] ?? []).includes(currentDefault)) {
          staticProvider = pid;
          break;
        }
      }
    }
    if (staticProvider) {
      const configured = Boolean(keys[staticProvider]?.configured);
      const disabled = isProviderDisabled(staticProvider);
      if (!configured || disabled) {
        shouldPromote = true;
      }
    }
  }

  if (!shouldPromote) return false;

  const chatModels = provider.modelIds.filter(
    (id) => inferModelModality(id) === 'chat',
  );
  const preferredChatModel =
    (provider.selectedModelId && chatModels.includes(provider.selectedModelId)
      ? provider.selectedModelId
      : pickBestProbeModels(chatModels, provider.protocol, 1)[0]) ||
    chatModels[0] ||
    provider.selectedModelId ||
    provider.modelIds[0] ||
    '';

  if (!preferredChatModel) return false;

  settings.setDefaultModel(makeCustomModelId(provider.id, preferredChatModel));
  return true;
}
