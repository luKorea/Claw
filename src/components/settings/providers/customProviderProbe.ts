import { encodeProviderShareCode } from '@/lib/provider-share';
import { testCustomProviderChat } from '@/lib/customProviders';
import { listCustomProviderModels } from '@/lib/keyring';
import type {
  CustomProvider,
  CustomProviderProtocol,
  CustomProviderStreamMode,
} from '@/stores/customProviders';
import {
  isModelUnavailableError,
  pickBestProbeModels,
} from '@/components/settings/providerProbe';
import {
  uniqIds,
  type ConnectivityStatus,
  type ModelCheckState,
} from '@/components/settings/providers/shared';

export interface ProbeConnectionParams {
  protocol: CustomProviderProtocol;
  streamMode: CustomProviderStreamMode;
  baseUrl: string;
  apiKey: string;
  initialModel: string;
  onModelCheckState: (modelId: string, state: ModelCheckState) => void;
  syncDiscovered: (
    fetched: string[],
    verifiedModel?: string,
  ) => Promise<{ syncedCount: number; replacedPlaceholder: boolean }>;
}

/** 复制无 Key 服务商模板分享码到剪贴板。 */
export async function copyProviderShareTemplate(
  provider: CustomProvider,
): Promise<void> {
  const code = encodeProviderShareCode(provider);
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(code);
    return;
  }
  if (typeof document !== 'undefined') {
    const textarea = document.createElement('textarea');
    textarea.value = code;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    textarea.remove();
  }
}

/** 执行自定义服务商连通性自愈探测：主模型无渠道时自动拉取 /v1/models 寻找可用对话模型。 */
export async function runCustomProviderConnectivityProbe({
  protocol,
  streamMode,
  baseUrl,
  apiKey,
  initialModel,
  onModelCheckState,
  syncDiscovered,
}: ProbeConnectionParams): Promise<ConnectivityStatus> {
  const startedAt = performance.now();
  let primaryError: unknown = null;

  if (initialModel) {
    try {
      await testCustomProviderChat({
        protocol,
        streamMode,
        baseUrl,
        apiKey,
        model: initialModel,
      });
      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      onModelCheckState(initialModel, { kind: 'ok', latencyMs });
      return {
        kind: 'ok',
        latencyMs,
        message: `模型 ${initialModel}`,
      };
    } catch (err) {
      primaryError = err;
      onModelCheckState(initialModel, {
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
      if (!isModelUnavailableError(err)) {
        throw err;
      }
    }
  }

  // 目标模型无可用渠道或为空时，自动拉取 /v1/models 寻找真实可用的对话模型完成自愈检测
  let discovered: string[] = [];
  try {
    discovered = uniqIds(
      await listCustomProviderModels({
        protocol,
        baseUrl,
        apiKey,
      }),
    );
  } catch (listErr) {
    if (primaryError) {
      const primaryMsg =
        primaryError instanceof Error
          ? primaryError.message
          : String(primaryError);
      throw new Error(
        `${primaryMsg}（尝试自动拉取模型目录也未成功，请在下方「管理 / 添加模型」填入该中转站真实存在的模型 ID 后重试）`,
      );
    }
    throw listErr;
  }

  if (discovered.length === 0) {
    if (primaryError) throw primaryError;
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    return { kind: 'ok', latencyMs };
  }

  const probeCandidates = pickBestProbeModels(discovered, protocol, 3).filter(
    (id) => id !== initialModel,
  );
  let lastProbeErr: unknown = primaryError;
  const attempted: string[] = [];

  for (const candidate of probeCandidates) {
    attempted.push(candidate);
    const probeStarted = performance.now();
    try {
      await testCustomProviderChat({
        protocol,
        streamMode,
        baseUrl,
        apiKey,
        model: candidate,
      });
      const latencyMs = Math.max(
        1,
        Math.round(performance.now() - probeStarted),
      );
      const syncRes = await syncDiscovered(discovered, candidate);
      onModelCheckState(candidate, { kind: 'ok', latencyMs });
      return {
        kind: 'ok',
        latencyMs,
        message: syncRes.replacedPlaceholder
          ? `已自动匹配 ${candidate} 并同步 ${syncRes.syncedCount} 个模型`
          : `已切换可用模型 ${candidate}`,
      };
    } catch (probeErr) {
      lastProbeErr = probeErr;
    }
  }

  // 至少 /v1/models 鉴权通过：同步替换掉失效占位模型，并给出明确可操作提示
  await syncDiscovered(discovered);
  const detailMsg =
    lastProbeErr instanceof Error
      ? lastProbeErr.message
      : String(lastProbeErr ?? '');
  return {
    kind: 'error',
    message: `API 密钥有效（已发现 ${discovered.length} 个远程模型），但对话探测失败${attempted.length > 0 ? `（已尝试 ${attempted.join(' / ')}）` : ''}：${detailMsg}。建议切换「接口协议」或在下方模型列表中点击单模型检测。`,
  };
}
