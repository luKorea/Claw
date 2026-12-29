import { useEffect, useMemo, useState } from 'react';
import { CheckIcon, PlusIcon } from 'lucide-react';

import {
  useCustomProvidersStore,
  validateCustomProviderInput,
  type CustomProviderInput,
  type CustomProviderProtocol,
} from '@/stores/customProviders';
import { useProviderKeysStore } from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import { listCustomProviderModels, setApiKey } from '@/lib/keyring';
import { isProviderDisabled } from '@/lib/model-routing';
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

  const [selectedPresetId, setSelectedPresetId] = useState<string>('openrouter');
  const [name, setName] = useState('OpenRouter');
  const [protocol, setProtocol] = useState<CustomProviderProtocol>('openai-compatible');
  const [baseUrl, setBaseUrl] = useState('https://openrouter.ai/api/v1');
  const [apiKey, setApiKeyInput] = useState('');
  const [modelsText, setModelsText] = useState(
    'anthropic/claude-sonnet-4, openai/gpt-4o, deepseek/deepseek-r1',
  );
  const [supportsThinking, setSupportsThinking] = useState(true);
  const [supportsTools, setSupportsTools] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyPreset = (preset: QuickProviderPreset) => {
    setSelectedPresetId(preset.id);
    setName(preset.id === 'custom' ? '' : preset.name);
    setProtocol(preset.protocol);
    setBaseUrl(preset.baseUrl);
    setModelsText(preset.defaultModels.join(', '));
    setSupportsThinking(preset.supportsThinking);
    setSupportsTools(preset.supportsTools);
    setError(null);
  };

  useEffect(() => {
    if (!open) return;
    const firstPreset = QUICK_PROVIDER_PRESETS[0]!;
    setSelectedPresetId(firstPreset.id);
    setName(firstPreset.name);
    setProtocol(firstPreset.protocol);
    setBaseUrl(firstPreset.baseUrl);
    setApiKeyInput('');
    setModelsText(firstPreset.defaultModels.join(', '));
    setSupportsThinking(firstPreset.supportsThinking);
    setSupportsTools(firstPreset.supportsTools);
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

  const draftInput: CustomProviderInput = useMemo(() => {
    const fallbackModels =
      parsedModels.length > 0
        ? parsedModels
        : [defaultFallbackModelForProtocol(protocol)];
    return {
      name,
      protocol,
      baseUrl,
      modelIds: fallbackModels,
      selectedModelId: fallbackModels[0]!,
      supportsThinking,
      supportsTools,
      streamMode: 'auto',
    };
  }, [baseUrl, name, parsedModels, protocol, supportsThinking, supportsTools]);

  const validationError = useMemo(
    () => validateCustomProviderInput(draftInput),
    [draftInput],
  );

  const endpointPreview = useMemo(
    () => buildEndpointPreview(baseUrl, protocol),
    [baseUrl, protocol],
  );

  const handleSubmit = async () => {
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

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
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
                id="add-provider-name"
                value={name}
                placeholder="例如：OpenRouter / 公司中转站"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => {
                  setName(e.target.value);
                  setError(null);
                }}
              />
            </div>

            <div className="space-y-1.5">
              <Label>接口协议</Label>
              <Select
                value={protocol}
                onValueChange={(v) => setProtocol(v as CustomProviderProtocol)}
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
                id="add-provider-base-url"
                value={baseUrl}
                placeholder={
                  protocol === 'openai-compatible'
                    ? 'https://api.example.com/v1'
                    : 'https://api.example.com/anthropic'
                }
                className="font-mono text-xs"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => {
                  setBaseUrl(e.target.value);
                  setError(null);
                }}
              />
              <p className="truncate font-mono text-[11px] text-muted-foreground">
                预览：{endpointPreview}
              </p>
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="add-provider-api-key">API 密钥（可选，创建后可补充）</Label>
              <Input
                id="add-provider-api-key"
                type="password"
                value={apiKey}
                placeholder="sk-..."
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setApiKeyInput(e.target.value)}
              />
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
          </div>

          {error && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 border-t pt-3">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            disabled={saving || Boolean(validationError)}
            onClick={() => void handleSubmit()}
          >
            {saving && <Spinner size="sm" />}
            创建并配置
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
