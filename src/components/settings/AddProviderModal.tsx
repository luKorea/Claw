import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  PlayIcon,
  PlusIcon,
  Share2Icon,
} from 'lucide-react';

import {
  normalizeBaseUrl,
  useCustomProvidersStore,
  validateCustomProviderInput,
  type CustomProviderInput,
  type CustomProviderProtocol,
  type CustomProviderStreamMode,
} from '@/stores/customProviders';
import { useProviderKeysStore } from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import { testCustomProviderChat } from '@/lib/customProviders';
import { listCustomProviderModels, setApiKey } from '@/lib/keyring';
import { isProviderDisabled } from '@/lib/model-routing';
import {
  decodeProviderShareCode,
  isProviderShareCode,
} from '@/lib/provider-share';
import {
  ALL_PROVIDER_IDS,
  getProviderOfModel,
  isCustomModelId,
  isCustomProviderId,
  makeCustomModelId,
  type CustomProviderId,
  type StaticProviderId,
} from '@/types/providers';
import { cn } from '@/lib/utils';
import {
  buildEndpointPreview,
  inferModelModality,
  PROTOCOL_LABELS,
  QUICK_PROVIDER_PRESETS,
  type QuickProviderPreset,
} from '@/components/settings/providerCatalog';
import {
  defaultFallbackModelForProtocol,
  isDefaultPlaceholderModelList,
  isModelUnavailableError,
  pickBestProbeModels,
  selectAutoSyncModels,
} from '@/components/settings/providerProbe';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';

interface TestConnectionFeedback {
  kind: 'idle' | 'ok' | 'warning' | 'error';
  message: string;
}

const LOCAL_LOOPBACK_RE = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/i;
const AUTH_ERROR_RE =
  /\b(401|402|403)\b|invalid_api_key|unauthorized|authentication_error|permission_error|insufficient/i;

function validateBaseUrlField(rawUrl: string): string | null {
  const normalized = normalizeBaseUrl(rawUrl);
  if (!normalized) {
    return '请填写 API 地址（例如：https://llm.quwork.cn 或 https://api.example.com/v1）';
  }
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return 'API 地址格式不正确，请输入包含 https:// 或 http://localhost 的完整地址';
  }
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    return 'API 地址必须使用 https://，或本机 http://localhost / 127.0.0.1';
  }
  return null;
}

/**
 * 当自定义服务商完成密钥配置或模型同步时，若当前默认对话模型仍指向未配置密钥或已停用的内置平台，
 * 自动将默认对话模型切换为该自定义服务商的首选对话模型，避免新配平台后仍误打旧内置平台。
 */
function maybePromoteCustomProviderAsDefaultModel(provider: {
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

interface AddProviderModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (providerId: CustomProviderId) => void;
}

export function AddProviderModal({
  open,
  onOpenChange,
  onCreated,
}: AddProviderModalProps) {
  const createProvider = useCustomProvidersStore((s) => s.createProvider);

  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const baseUrlInputRef = useRef<HTMLInputElement | null>(null);
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedPresetId, setSelectedPresetId] = useState<string>('openrouter');
  const [name, setName] = useState('OpenRouter');
  const [protocol, setProtocol] = useState<CustomProviderProtocol>('openai-compatible');
  const [streamMode, setStreamMode] = useState<CustomProviderStreamMode>('auto');
  const [baseUrl, setBaseUrl] = useState('https://openrouter.ai/api/v1');
  const [apiKey, setApiKeyInput] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [modelsText, setModelsText] = useState(
    'anthropic/claude-sonnet-4, openai/gpt-4o, deepseek/deepseek-r1',
  );
  const [supportsThinking, setSupportsThinking] = useState(true);
  const [supportsTools, setSupportsTools] = useState(true);
  const [verifiedModelId, setVerifiedModelId] = useState<string | null>(null);
  const [shareCodeInput, setShareCodeInput] = useState('');
  const [shareFeedback, setShareFeedback] = useState<{
    kind: 'idle' | 'ok' | 'error';
    message: string;
  }>({ kind: 'idle', message: '' });
  const [touchedName, setTouchedName] = useState(false);
  const [touchedBaseUrl, setTouchedBaseUrl] = useState(false);
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testFeedback, setTestFeedback] = useState<TestConnectionFeedback>({
    kind: 'idle',
    message: '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyShareCode = (rawInput?: string) => {
    const candidate = (rawInput ?? shareCodeInput).trim();
    try {
      const template = decodeProviderShareCode(candidate);
      setSelectedPresetId('share-code');
      setName(template.name);
      setProtocol(template.protocol);
      setStreamMode(template.streamMode);
      setBaseUrl(template.baseUrl);
      setModelsText(template.modelIds.join(', '));
      setSupportsThinking(template.supportsThinking);
      setSupportsTools(template.supportsTools);
      setVerifiedModelId(template.selectedModelId);
      setTouchedName(false);
      setTouchedBaseUrl(false);
      setAttemptedSubmit(false);
      setTestFeedback({ kind: 'idle', message: '' });
      setError(null);
      setShareFeedback({
        kind: 'ok',
        message: `已一键填充「${template.name}」（${template.modelIds.length} 个模型，不含密钥），请粘贴你自己的 API 密钥`,
      });
      window.setTimeout(() => apiKeyInputRef.current?.focus(), 0);
    } catch (err) {
      setShareFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : '分享码解析失败',
      });
    }
  };

  const applyPreset = (preset: QuickProviderPreset) => {
    setSelectedPresetId(preset.id);
    setName(preset.id === 'custom' ? '' : preset.name);
    setProtocol(preset.protocol);
    setStreamMode('auto');
    setBaseUrl(preset.baseUrl);
    setModelsText(preset.defaultModels.join(', '));
    // 通用自定义服务商默认同样开启深度思考与工具调用，用户可随时手动关闭
    setSupportsThinking(preset.id === 'custom' ? true : preset.supportsThinking);
    setSupportsTools(preset.supportsTools ?? true);
    setVerifiedModelId(null);
    setShareFeedback({ kind: 'idle', message: '' });
    setTouchedName(false);
    setTouchedBaseUrl(false);
    setAttemptedSubmit(false);
    setTestFeedback({ kind: 'idle', message: '' });
    setError(null);
  };

  useEffect(() => {
    if (!open) return;
    const firstPreset = QUICK_PROVIDER_PRESETS[0]!;
    setSelectedPresetId(firstPreset.id);
    setName(firstPreset.name);
    setProtocol(firstPreset.protocol);
    setStreamMode('auto');
    setBaseUrl(firstPreset.baseUrl);
    setApiKeyInput('');
    setShowApiKey(false);
    setModelsText(firstPreset.defaultModels.join(', '));
    setSupportsThinking(firstPreset.supportsThinking);
    setSupportsTools(firstPreset.supportsTools);
    setVerifiedModelId(null);
    setShareCodeInput('');
    setShareFeedback({ kind: 'idle', message: '' });
    setTouchedName(false);
    setTouchedBaseUrl(false);
    setAttemptedSubmit(false);
    setTesting(false);
    setTestFeedback({ kind: 'idle', message: '' });
    setError(null);
  }, [open]);

  const parsedModels = useMemo(
    () =>
      Array.from(
        new Set(
          modelsText
            .split(/[\n,]/)
            .map((item) => item.trim())
            .filter(Boolean),
        ),
      ),
    [modelsText],
  );

  const nameError = useMemo(
    () => (!name.trim() ? '请填写服务商名称（例如：公司中转站 / OpenRouter）' : null),
    [name],
  );
  const baseUrlError = useMemo(() => validateBaseUrlField(baseUrl), [baseUrl]);

  const showNameError = Boolean(
    nameError && (touchedName || attemptedSubmit || selectedPresetId === 'custom'),
  );
  const showBaseUrlError = Boolean(
    baseUrlError && (touchedBaseUrl || attemptedSubmit || selectedPresetId === 'custom'),
  );

  const draftInput: CustomProviderInput = useMemo(() => {
    const fallbackModels =
      parsedModels.length > 0
        ? parsedModels
        : [defaultFallbackModelForProtocol(protocol)];
    const preferredSelected =
      verifiedModelId && fallbackModels.includes(verifiedModelId)
        ? verifiedModelId
        : fallbackModels[0]!;
    return {
      name,
      protocol,
      baseUrl,
      modelIds: fallbackModels,
      selectedModelId: preferredSelected,
      supportsThinking,
      supportsTools,
      streamMode,
    };
  }, [
    baseUrl,
    name,
    parsedModels,
    protocol,
    streamMode,
    supportsThinking,
    supportsTools,
    verifiedModelId,
  ]);

  const validationError = useMemo(
    () => validateCustomProviderInput(draftInput),
    [draftInput],
  );

  const endpointPreview = useMemo(
    () => buildEndpointPreview(baseUrl, protocol),
    [baseUrl, protocol],
  );

  const handleTestAndFetch = async () => {
    setTouchedBaseUrl(true);
    setError(null);
    if (baseUrlError) {
      setTestFeedback({ kind: 'error', message: baseUrlError });
      baseUrlInputRef.current?.focus();
      return;
    }

    const normalizedUrl = normalizeBaseUrl(baseUrl);
    const isLocal = LOCAL_LOOPBACK_RE.test(normalizedUrl);
    const effectiveKey = apiKey.trim() || (isLocal ? 'local' : '');
    if (!effectiveKey) {
      setTestFeedback({
        kind: 'error',
        message: '请先输入 API 密钥后再测试连接（本机 localhost 服务可留空）',
      });
      return;
    }

    setTesting(true);
    setTestFeedback({ kind: 'idle', message: '' });
    const startedAt = performance.now();

    try {
      let fetchedModels: string[] = [];
      let listErrMsg: string | null = null;

      try {
        const fetched = await listCustomProviderModels({
          protocol,
          baseUrl: normalizedUrl,
          apiKey: effectiveKey,
        });
        fetchedModels = Array.from(
          new Set(fetched.map((id) => id.trim()).filter(Boolean)),
        );
      } catch (listErr) {
        listErrMsg = listErr instanceof Error ? listErr.message : String(listErr);
        if (AUTH_ERROR_RE.test(listErrMsg)) {
          throw listErr;
        }
      }

      if (fetchedModels.length > 0) {
        const synced = selectAutoSyncModels(fetchedModels, protocol);
        const candidates = pickBestProbeModels(fetchedModels, protocol, 3);
        const nextList =
          parsedModels.length === 0 || isDefaultPlaceholderModelList(parsedModels)
            ? synced
            : Array.from(new Set([...parsedModels, ...synced]));

        let probeSuccessModel: string | null = null;
        let lastProbeErr: string | null = null;

        for (const candidate of candidates) {
          try {
            await testCustomProviderChat({
              protocol,
              streamMode: 'auto',
              baseUrl: normalizedUrl,
              apiKey: effectiveKey,
              model: candidate,
            });
            probeSuccessModel = candidate;
            break;
          } catch (probeErr) {
            lastProbeErr =
              probeErr instanceof Error ? probeErr.message : String(probeErr);
            if (!isModelUnavailableError(probeErr)) {
              break;
            }
          }
        }

        const orderedModels = probeSuccessModel
          ? Array.from(new Set([probeSuccessModel, ...nextList]))
          : nextList;
        setModelsText(orderedModels.join(', '));

        const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
        if (probeSuccessModel) {
          setVerifiedModelId(probeSuccessModel);
          setTestFeedback({
            kind: 'ok',
            message: `✓ 连接正常 · ${latencyMs}ms · 已拉取 ${fetchedModels.length} 个模型（验证模型：${probeSuccessModel}）`,
          });
        } else {
          setVerifiedModelId(null);
          setTestFeedback({
            kind: 'warning',
            message: `已拉取 ${fetchedModels.length} 个模型并自动填入，但对话探测失败：${lastProbeErr ?? '未找到可用对话模型'}。可切换「接口协议」后重试。`,
          });
        }
        return;
      }

      // 网关未暴露 /v1/models 时，直接用已填或默认对话模型做端到端探测
      const fallbackProbe =
        parsedModels[0] ?? defaultFallbackModelForProtocol(protocol);
      await testCustomProviderChat({
        protocol,
        streamMode: 'auto',
        baseUrl: normalizedUrl,
        apiKey: effectiveKey,
        model: fallbackProbe,
      });
      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      setVerifiedModelId(fallbackProbe);
      setTestFeedback({
        kind: 'ok',
        message: listErrMsg
          ? `✓ 对话连接正常 · ${latencyMs}ms（验证模型：${fallbackProbe}；该接口不支持 /v1/models 自动拉取）`
          : `✓ 对话连接正常 · ${latencyMs}ms（验证模型：${fallbackProbe}）`,
      });
    } catch (err) {
      setVerifiedModelId(null);
      setTestFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async () => {
    setAttemptedSubmit(true);
    setTouchedName(true);
    setTouchedBaseUrl(true);

    if (nameError) {
      setError(nameError);
      nameInputRef.current?.focus();
      return;
    }
    if (baseUrlError) {
      setError(baseUrlError);
      baseUrlInputRef.current?.focus();
      return;
    }
    if (validationError) {
      setError(validationError);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      let inputToCreate = draftInput;
      const trimmedKey = apiKey.trim();
      // 若用户留空初始模型且填写了密钥，优先尝试拉取真实模型目录，避免落入不存在的占位模型
      if (parsedModels.length === 0 && trimmedKey) {
        try {
          const fetched = await listCustomProviderModels({
            protocol: draftInput.protocol,
            baseUrl: draftInput.baseUrl,
            apiKey: trimmedKey,
          });
          if (fetched.length > 0) {
            const synced = selectAutoSyncModels(fetched, draftInput.protocol);
            const preferred =
              pickBestProbeModels(synced, draftInput.protocol, 1)[0] ?? synced[0]!;
            inputToCreate = {
              ...draftInput,
              modelIds: synced,
              selectedModelId: preferred,
            };
          }
        } catch {
          // 远程目录拉取失败不阻塞创建，后续可在详情页手动或自动检测
        }
      }
      const created = await createProvider(inputToCreate);
      if (trimmedKey) {
        await setApiKey(created.id, trimmedKey);
        maybePromoteCustomProviderAsDefaultModel(created);
      }
      onCreated(created.id);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] flex-col gap-4 overflow-hidden sm:max-w-2xl">
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2 text-base">
            <PlusIcon className="size-4 text-primary" />
            添加模型服务商
          </DialogTitle>
          <DialogDescription>
            选择预设平台快速填入配置，或添加任意 OpenAI / Anthropic 兼容网关。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-1 pt-1 pr-1.5 pb-1">
          {/* Keyless Share Code Quick Fill */}
          <div className="space-y-2 rounded-lg border border-primary/20 bg-primary/4 p-3">
            <div className="flex items-center justify-between gap-2">
              <Label
                htmlFor="add-provider-share-code"
                className="flex items-center gap-1.5 text-xs font-semibold text-foreground"
              >
                <Share2Icon className="size-3.5 text-primary" />
                粘贴中转站分享码一键填充
              </Label>
              <span className="text-[10px] text-muted-foreground">
                不含任何密钥，安全复用模板
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Input
                id="add-provider-share-code"
                value={shareCodeInput}
                placeholder="粘贴 claw-provider://v1/... 分享码"
                autoComplete="off"
                spellCheck={false}
                className="h-8 bg-background font-mono text-xs"
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setShareCodeInput(nextVal);
                  if (shareFeedback.kind !== 'idle') {
                    setShareFeedback({ kind: 'idle', message: '' });
                  }
                  if (isProviderShareCode(nextVal) && nextVal.trim().length > 24) {
                    applyShareCode(nextVal);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    applyShareCode();
                  }
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 shrink-0 whitespace-nowrap text-xs"
                disabled={!shareCodeInput.trim()}
                onClick={() => applyShareCode()}
              >
                一键填充
              </Button>
            </div>
            {shareFeedback.kind !== 'idle' && (
              <p
                role={shareFeedback.kind === 'error' ? 'alert' : 'status'}
                className={cn(
                  'text-[11px]',
                  shareFeedback.kind === 'ok'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-destructive',
                )}
              >
                {shareFeedback.message}
              </p>
            )}
          </div>

          {/* Quick Presets */}
          <div className="space-y-2">
            <Label className="text-xs font-medium text-muted-foreground">
              快捷服务商预设
            </Label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {QUICK_PROVIDER_PRESETS.map((preset) => {
                const selected = selectedPresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    className={cn(
                      'relative flex items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors',
                      selected
                        ? 'border-primary bg-primary/5 ring-1 ring-primary/20'
                        : 'border-border bg-card hover:border-primary/40 hover:bg-muted/30',
                    )}
                  >
                    <span
                      className={cn(
                        'flex size-7 shrink-0 items-center justify-center rounded-md text-xs font-semibold',
                        preset.accentBg,
                        preset.accentText,
                      )}
                    >
                      {preset.monogram}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold text-foreground">
                        {preset.name}
                      </span>
                      <span className="mt-0.5 line-clamp-1 block text-[10px] text-muted-foreground">
                        {preset.subtitle}
                      </span>
                    </span>
                    {selected && (
                      <CheckIcon className="size-3.5 shrink-0 text-primary" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Form Fields */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="add-provider-name">服务商名称</Label>
              <Input
                ref={nameInputRef}
                id="add-provider-name"
                value={name}
                placeholder="例如：OpenRouter / 公司中转站"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={showNameError}
                className={cn(showNameError && 'border-destructive focus-visible:ring-destructive/30')}
                onBlur={() => setTouchedName(true)}
                onChange={(e) => {
                  setName(e.target.value);
                  setTouchedName(true);
                  setError(null);
                }}
              />
              {showNameError && (
                <p className="text-[11px] text-destructive" role="alert">
                  {nameError}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label>接口协议</Label>
              <Select
                value={protocol}
                onValueChange={(v) => {
                  setProtocol(v as CustomProviderProtocol);
                  setVerifiedModelId(null);
                  setTestFeedback({ kind: 'idle', message: '' });
                }}
              >
                <SelectTrigger aria-label="接口协议">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(PROTOCOL_LABELS) as CustomProviderProtocol[]).map(
                    (key) => (
                      <SelectItem key={key} value={key}>
                        {PROTOCOL_LABELS[key]}
                      </SelectItem>
                    ),
                  )}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="add-provider-base-url">API 地址 (Base URL)</Label>
              <Input
                ref={baseUrlInputRef}
                id="add-provider-base-url"
                value={baseUrl}
                placeholder={
                  protocol === 'openai-compatible'
                    ? 'https://api.example.com/v1'
                    : 'https://api.example.com/anthropic'
                }
                aria-invalid={showBaseUrlError}
                className={cn(
                  'font-mono text-xs',
                  showBaseUrlError && 'border-destructive focus-visible:ring-destructive/30',
                )}
                autoComplete="off"
                spellCheck={false}
                onBlur={() => setTouchedBaseUrl(true)}
                onChange={(e) => {
                  setBaseUrl(e.target.value);
                  setTouchedBaseUrl(true);
                  setVerifiedModelId(null);
                  setTestFeedback({ kind: 'idle', message: '' });
                  setError(null);
                }}
              />
              {showBaseUrlError ? (
                <p className="text-[11px] text-destructive" role="alert">
                  {baseUrlError}
                </p>
              ) : (
                <p className="truncate font-mono text-[11px] text-muted-foreground">
                  预览：{endpointPreview}
                </p>
              )}
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="add-provider-api-key">API 密钥（可选，创建后可补充）</Label>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-48 flex-1">
                  <Input
                    ref={apiKeyInputRef}
                    id="add-provider-api-key"
                    type={showApiKey ? 'text' : 'password'}
                    value={apiKey}
                    placeholder="sk-..."
                    autoComplete="off"
                    spellCheck={false}
                    className="pr-9 font-mono text-xs"
                    onChange={(e) => {
                      setApiKeyInput(e.target.value);
                      setTestFeedback({ kind: 'idle', message: '' });
                    }}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={showApiKey ? '隐藏密钥' : '显示密钥'}
                    className="absolute top-1/2 right-1 size-7 -translate-y-1/2"
                    onClick={() => setShowApiKey((prev) => !prev)}
                  >
                    {showApiKey ? (
                      <EyeOffIcon className="size-3.5" />
                    ) : (
                      <EyeIcon className="size-3.5" />
                    )}
                  </Button>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="shrink-0 whitespace-nowrap"
                  disabled={testing || saving}
                  onClick={() => void handleTestAndFetch()}
                >
                  {testing ? <Spinner size="sm" /> : <PlayIcon className="size-3.5" />}
                  测试连接并拉取模型
                </Button>
              </div>
              {testFeedback.kind !== 'idle' && (
                <div
                  role={testFeedback.kind === 'error' ? 'alert' : 'status'}
                  className={cn(
                    'flex items-start gap-2 rounded-md border px-3 py-2 text-xs',
                    testFeedback.kind === 'ok' &&
                      'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
                    testFeedback.kind === 'warning' &&
                      'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300',
                    testFeedback.kind === 'error' &&
                      'border-destructive/40 bg-destructive/10 text-destructive',
                  )}
                >
                  {testFeedback.kind === 'ok' ? (
                    <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0" />
                  ) : (
                    <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
                  )}
                  <span className="break-all">{testFeedback.message}</span>
                </div>
              )}
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="add-provider-models" className="block leading-normal">
                初始模型列表（选填，留空且填写密钥时将自动从{' '}
                <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">
                  /v1/models
                </code>{' '}
                拉取）
              </Label>
              <Input
                id="add-provider-models"
                value={modelsText}
                placeholder={
                  protocol === 'anthropic-compatible'
                    ? '留空自动拉取，或手动填写如 claude-sonnet-4-6'
                    : '留空自动拉取，或手动填写如 gpt-4o, qwen3.8-flash'
                }
                className="font-mono text-xs"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setModelsText(e.target.value)}
              />
            </div>

            {/* Capability Switches */}
            <div className="flex items-center justify-between gap-3 rounded-lg border bg-surface-subtle/60 px-3 py-2.5">
              <div className="min-w-0">
                <Label
                  htmlFor="add-provider-thinking"
                  className="text-xs font-medium text-foreground"
                >
                  支持深度思考
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  允许推理模型流式输出思维链
                </p>
              </div>
              <Switch
                id="add-provider-thinking"
                aria-label="支持深度思考"
                checked={supportsThinking}
                onCheckedChange={setSupportsThinking}
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border bg-surface-subtle/60 px-3 py-2.5">
              <div className="min-w-0">
                <Label
                  htmlFor="add-provider-tools"
                  className="text-xs font-medium text-foreground"
                >
                  支持工具调用
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  允许调用内置自主工具与 MCP
                </p>
              </div>
              <Switch
                id="add-provider-tools"
                aria-label="支持工具调用"
                checked={supportsTools}
                onCheckedChange={setSupportsTools}
              />
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {error}
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 flex-wrap items-center justify-between gap-2 border-t pt-3 sm:justify-between">
          <div className="min-w-0 flex-1 text-left">
            {validationError && !error && (
              <p className="truncate text-xs text-destructive" data-testid="add-provider-validation-hint">
                {showNameError || showBaseUrlError
                  ? '请先补全上方标红的必填项'
                  : (nameError ?? baseUrlError ?? validationError)}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button
              type="button"
              disabled={saving || testing}
              onClick={() => void handleSubmit()}
            >
              {saving && <Spinner size="sm" />}
              创建并配置
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
