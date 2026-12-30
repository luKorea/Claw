import { useMemo, useState } from 'react';
import {
  CheckCircle2Icon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  KeyRoundIcon,
  LinkIcon,
  PlayIcon,
  RefreshCwIcon,
  Trash2Icon,
  XCircleIcon,
} from 'lucide-react';

import { useSettings } from '@/hooks/useSettings';
import { LISTABLE_PROVIDERS_FRONTEND, useModels } from '@/hooks/useModels';
import { openExternalUrl } from '@/lib/external-links';
import { useSettingsStore } from '@/stores/settings';
import { useModelsStore } from '@/stores/models';
import { testCustomProviderChat } from '@/lib/customProviders';
import {
  getApiKey,
  listCustomProviderModels,
  listProviderModels,
} from '@/lib/keyring';
import {
  MODEL_REGISTRY,
  PROVIDERS,
  type StaticProviderId,
} from '@/types/providers';
import { cn } from '@/lib/utils';
import {
  BUILTIN_PROVIDER_META,
  PROTOCOL_LABELS,
  buildEndpointPreview,
  groupModelsByFamily,
  inferModelEntry,
} from '@/components/settings/providerCatalog';
import { ManageModelsModal } from '@/components/settings/ManageModelsModal';
import {
  uniqIds,
  type ConnectivityStatus,
} from '@/components/settings/providers/shared';
import { ProviderModelsCard } from '@/components/settings/providers/ProviderModelsCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';

export interface BuiltinProviderDetailProps {
  providerId: StaticProviderId;
}

/** 内置模型平台详情面板（API Key、镜像 Base URL 覆盖与模型管理）。 */
export function BuiltinProviderDetail({
  providerId,
}: BuiltinProviderDetailProps) {
  const meta = BUILTIN_PROVIDER_META[providerId];
  const providerMeta = PROVIDERS[providerId];
  const { keys, saveKey, removeKey, syncOne } = useSettings();
  const keyState = keys[providerId];
  const { mergedByProvider, fetchProvider, resetProvider, loading: modelsLoading } =
    useModels();
  const setModelsIds = useModelsStore((s) => s.setIds);

  const disabledProviders = useSettingsStore((s) => s.disabledProviders);
  const toggleProviderEnabled = useSettingsStore((s) => s.toggleProviderEnabled);
  const providerHiddenModels = useSettingsStore((s) => s.providerHiddenModels);
  const toggleProviderModel = useSettingsStore((s) => s.toggleProviderModel);
  const providerCustomModels = useSettingsStore((s) => s.providerCustomModels);
  const addProviderCustomModel = useSettingsStore((s) => s.addProviderCustomModel);
  const removeProviderCustomModel = useSettingsStore(
    (s) => s.removeProviderCustomModel,
  );
  const providerBaseUrlOverrides = useSettingsStore(
    (s) => s.providerBaseUrlOverrides,
  );
  const setProviderBaseUrlOverride = useSettingsStore(
    (s) => s.setProviderBaseUrlOverride,
  );
  const defaultModel = useSettingsStore((s) => s.defaultModel);
  const setDefaultModel = useSettingsStore((s) => s.setDefaultModel);
  const defaultImageModel = useSettingsStore((s) => s.defaultImageModel);
  const setDefaultImageModel = useSettingsStore((s) => s.setDefaultImageModel);
  const defaultVideoModel = useSettingsStore((s) => s.defaultVideoModel);
  const setDefaultVideoModel = useSettingsStore((s) => s.setDefaultVideoModel);

  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [confirmClearKey, setConfirmClearKey] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkStatus, setCheckStatus] = useState<ConnectivityStatus>({
    kind: 'idle',
  });

  const [modelSearch, setModelSearch] = useState('');
  const [showInlineAdd, setShowInlineAdd] = useState(false);
  const [newModelInput, setNewModelInput] = useState('');
  const [manageModalOpen, setManageModalOpen] = useState(false);
  const [modalFetchError, setModalFetchError] = useState<string | null>(null);
  const [modalFetchNotice, setModalFetchNotice] = useState<string | null>(null);
  const [collapsedFamilies, setCollapsedFamilies] = useState<
    Record<string, boolean>
  >({});

  const isEnabled = !disabledProviders.includes(providerId);
  const baseUrlOverride = providerBaseUrlOverrides[providerId] ?? '';
  const effectiveBaseUrl = baseUrlOverride.trim() || meta.defaultBaseUrl;
  const endpointPreview = useMemo(
    () => buildEndpointPreview(effectiveBaseUrl, meta.protocol, providerId),
    [effectiveBaseUrl, meta.protocol, providerId],
  );

  const hiddenSet = useMemo(
    () => new Set(providerHiddenModels[providerId] ?? []),
    [providerHiddenModels, providerId],
  );
  const customAddedList = useMemo(
    () => providerCustomModels[providerId] ?? [],
    [providerCustomModels, providerId],
  );
  const customAddedSet = useMemo(() => new Set(customAddedList), [customAddedList]);

  const allCandidateIds = useMemo(
    () => uniqIds([...mergedByProvider[providerId], ...customAddedList]),
    [customAddedList, mergedByProvider, providerId],
  );

  const activeModelIds = useMemo(
    () => allCandidateIds.filter((id) => !hiddenSet.has(id)),
    [allCandidateIds, hiddenSet],
  );
  const activeModelSet = useMemo(() => new Set(activeModelIds), [activeModelIds]);

  const visibleEntries = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    return activeModelIds
      .map((id) =>
        inferModelEntry(id, { isCustomAdded: customAddedSet.has(id) }),
      )
      .filter((entry) => {
        if (!q) return true;
        return (
          entry.id.toLowerCase().includes(q) ||
          entry.label.toLowerCase().includes(q) ||
          entry.family.toLowerCase().includes(q)
        );
      });
  }, [activeModelIds, customAddedSet, modelSearch]);

  const groupedVisible = useMemo(
    () => groupModelsByFamily(visibleEntries),
    [visibleEntries],
  );

  const handleSaveKey = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) return;
    setCheckStatus({ kind: 'idle' });
    try {
      await saveKey(providerId, trimmed);
      setApiKeyInput('');
      if (LISTABLE_PROVIDERS_FRONTEND.includes(providerId)) {
        await fetchProvider(providerId, { force: true });
      }
    } catch {
      // 错误已在 keyState.error 中显示
    }
  };

  const handleCheckConnection = async () => {
    setChecking(true);
    setCheckStatus({ kind: 'idle' });
    const startedAt = performance.now();
    try {
      const typedKey = apiKeyInput.trim();
      if (!typedKey && !keyState.configured) {
        setCheckStatus({
          kind: 'error',
          message: '请先输入或保存 API 密钥后再检测连接',
        });
        return;
      }
      const key = typedKey || (await getApiKey(providerId));
      const hasBaseUrlOverride = Boolean(baseUrlOverride.trim());
      const probeModel =
        activeModelIds[0] ?? MODEL_REGISTRY[providerId][0]?.id ?? 'claude-sonnet-4-6';

      if (hasBaseUrlOverride) {
        try {
          const fetched = await listCustomProviderModels({
            protocol: meta.protocol,
            baseUrl: effectiveBaseUrl,
            apiKey: key,
          });
          setModelsIds(providerId, fetched);
          const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
          setCheckStatus({
            kind: 'ok',
            latencyMs,
            message: `已获取 ${fetched.length} 个模型`,
          });
        } catch (listErr) {
          const listMsg =
            listErr instanceof Error ? listErr.message : String(listErr);
          if (
            /\b(401|402|403)\b|invalid_api_key|unauthorized|insufficient/i.test(
              listMsg,
            )
          ) {
            throw listErr;
          }
          await testCustomProviderChat({
            protocol: meta.protocol,
            streamMode: 'auto',
            baseUrl: effectiveBaseUrl,
            apiKey: key,
            model: probeModel,
          });
          const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
          setCheckStatus({ kind: 'ok', latencyMs });
        }
      } else if (LISTABLE_PROVIDERS_FRONTEND.includes(providerId)) {
        const fetched = await listProviderModels(providerId, key);
        setModelsIds(providerId, fetched);
        const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
        setCheckStatus({
          kind: 'ok',
          latencyMs,
          message: `已获取 ${fetched.length} 个模型`,
        });
      } else {
        await testCustomProviderChat({
          protocol: meta.protocol,
          streamMode: 'auto',
          baseUrl: effectiveBaseUrl,
          apiKey: key,
          model: probeModel,
        });
        const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
        setCheckStatus({ kind: 'ok', latencyMs });
      }
    } catch (err) {
      setCheckStatus({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setChecking(false);
    }
  };

  const handleRemoveKey = async () => {
    await removeKey(providerId);
    resetProvider(providerId);
    setCheckStatus({ kind: 'idle' });
  };

  const handleFetchModelsInModal = async () => {
    setModalFetchError(null);
    setModalFetchNotice(null);
    const typedKey = apiKeyInput.trim();
    if (!typedKey && !keyState.configured) {
      setModalFetchError('请先输入或保存 API 密钥后再拉取远程模型');
      return;
    }
    try {
      const key = typedKey || (await getApiKey(providerId));
      const hasBaseUrlOverride = Boolean(baseUrlOverride.trim());
      const fetched =
        hasBaseUrlOverride || !LISTABLE_PROVIDERS_FRONTEND.includes(providerId)
          ? await listCustomProviderModels({
              protocol: meta.protocol,
              baseUrl: effectiveBaseUrl,
              apiKey: key,
            })
          : await listProviderModels(providerId, key);
      setModelsIds(providerId, fetched);
      setModalFetchNotice(`成功同步 ${fetched.length} 个远程模型`);
    } catch (err) {
      setModalFetchError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddCustomModel = () => {
    const trimmed = newModelInput.trim();
    if (!trimmed) return;
    addProviderCustomModel(providerId, trimmed);
    if (hiddenSet.has(trimmed)) {
      toggleProviderModel(providerId, trimmed, true);
    }
    setNewModelInput('');
    setShowInlineAdd(false);
  };

  const handleHideOrRemoveModel = (modelId: string) => {
    if (customAddedSet.has(modelId)) {
      removeProviderCustomModel(providerId, modelId);
    } else {
      toggleProviderModel(providerId, modelId, false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      {/* Provider Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div
            className={cn(
              'flex size-10 shrink-0 items-center justify-center rounded-xl border text-base font-bold',
              meta.accentBg,
              meta.accentText,
              meta.accentBorder,
            )}
          >
            {meta.monogram}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold tracking-tight">{meta.label}</h3>
              <Badge
                variant="secondary"
                className="shrink-0 whitespace-nowrap px-1.5 py-0 text-[10px]"
              >
                {PROTOCOL_LABELS[meta.protocol]}
              </Badge>
              <a
                href={meta.docsUrl}
                onClick={(e) => {
                  e.preventDefault();
                  void openExternalUrl(meta.docsUrl);
                }}
                className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-xs text-muted-foreground transition-colors hover:text-primary"
              >
                官方文档
                <ExternalLinkIcon className="size-3" />
              </a>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">{meta.description}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5 pt-0.5">
          <span className="whitespace-nowrap text-xs font-medium text-muted-foreground">
            {isEnabled ? '已启用' : '已停用'}
          </span>
          <Switch
            aria-label={`启用服务商 ${meta.label}`}
            checked={isEnabled}
            onCheckedChange={(checked) => toggleProviderEnabled(providerId, checked)}
          />
        </div>
      </div>

      {/* Card 1: API 密钥 */}
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex shrink-0 items-center gap-2">
            <KeyRoundIcon className="size-4 shrink-0 text-primary" />
            <h4 className="shrink-0 whitespace-nowrap text-sm font-semibold">
              API 密钥
            </h4>
            {keyState.configured && (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                <CheckCircle2Icon className="size-3 shrink-0" />
                已配置
              </span>
            )}
          </div>

          {checkStatus.kind === 'ok' && (
            <span
              data-testid="connectivity-ok-badge"
              className="claw-panel-enter inline-flex max-w-full items-center gap-1 truncate rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-0.5 text-xs font-medium text-emerald-700 tabular-nums dark:text-emerald-400"
            >
              ✓ 连接正常 · {checkStatus.latencyMs}ms
              {checkStatus.message ? `（${checkStatus.message}）` : ''}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1">
            <Input
              type={showKey ? 'text' : 'password'}
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={
                keyState.configured && keyState.preview
                  ? `已保存 (${keyState.preview})，输入新密钥可覆盖`
                  : providerMeta.keyPlaceholder
              }
              aria-label={`${meta.label} API 密钥`}
              className="pr-9 font-mono text-xs"
              autoComplete="off"
              spellCheck={false}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && apiKeyInput.trim()) {
                  e.preventDefault();
                  void handleSaveKey();
                }
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={showKey ? '隐藏密钥' : '显示密钥'}
              className="absolute top-1/2 right-1 size-7 -translate-y-1/2"
              onClick={() => setShowKey((prev) => !prev)}
            >
              {showKey ? (
                <EyeOffIcon className="size-3.5" />
              ) : (
                <EyeIcon className="size-3.5" />
              )}
            </Button>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              disabled={keyState.saving || !apiKeyInput.trim()}
              onClick={() => void handleSaveKey()}
            >
              {keyState.saving && <Spinner size="sm" />}
              保存
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              disabled={checking || keyState.saving}
              onClick={() => void handleCheckConnection()}
            >
              {checking ? <Spinner size="sm" /> : <PlayIcon className="size-3.5" />}
              检测
            </Button>
          </div>
        </div>

        {/* Footer line */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-2">
            {keyState.preview && (
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                {keyState.preview}
              </code>
            )}
            <a
              href={providerMeta.keyHelpUrl}
              onClick={(e) => {
                e.preventDefault();
                void openExternalUrl(providerMeta.keyHelpUrl);
              }}
              className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-primary hover:underline"
            >
              获取密钥
              <ExternalLinkIcon className="size-3" />
            </a>
            {!keyState.metadataKnown && !keyState.loading && (
              <button
                type="button"
                onClick={() => void syncOne(providerId)}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
              >
                <RefreshCwIcon className="size-3" />
                导入旧 Key
              </button>
            )}
          </div>

          {keyState.configured && (
            <button
              type="button"
              onClick={() => setConfirmClearKey(true)}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-muted-foreground transition-colors hover:text-destructive"
            >
              <Trash2Icon className="size-3" />
              清除密钥
            </button>
          )}
        </div>

        {(checkStatus.kind === 'error' || keyState.error) && (
          <div
            role="alert"
            className="claw-panel-enter flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
          >
            <XCircleIcon className="mt-0.5 size-3.5 shrink-0" />
            <span className="break-all">
              {checkStatus.kind === 'error' ? checkStatus.message : keyState.error}
            </span>
          </div>
        )}
      </section>

      {/* Card 2: API 地址与协议 */}
      <section className="space-y-2.5 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <LinkIcon className="size-4 shrink-0 text-primary" />
            <h4 className="shrink-0 whitespace-nowrap text-sm font-semibold">
              API 地址
            </h4>
          </div>
          {baseUrlOverride.trim() && (
            <button
              type="button"
              onClick={() => setProviderBaseUrlOverride(providerId, '')}
              className="shrink-0 whitespace-nowrap text-xs text-muted-foreground hover:text-primary"
            >
              恢复官方默认
            </button>
          )}
        </div>

        <Input
          value={baseUrlOverride}
          placeholder={meta.defaultBaseUrl}
          aria-label={`${meta.label} API 地址`}
          autoComplete="off"
          spellCheck={false}
          className="font-mono text-xs"
          onChange={(e) => setProviderBaseUrlOverride(providerId, e.target.value)}
        />
        <p
          data-testid="endpoint-preview"
          className="truncate font-mono text-[11px] text-muted-foreground"
        >
          预览：{endpointPreview}
        </p>
      </section>

      {/* Card 3: 模型列表 */}
      <ProviderModelsCard
        totalCount={activeModelIds.length}
        modelSearch={modelSearch}
        onModelSearchChange={setModelSearch}
        fetchingModels={modelsLoading(providerId)}
        onFetchModels={() => {
          setModalFetchError(null);
          setModalFetchNotice(null);
          setManageModalOpen(true);
          void handleFetchModelsInModal();
        }}
        onOpenManage={() => {
          setModalFetchError(null);
          setModalFetchNotice(null);
          setManageModalOpen(true);
        }}
        showInlineAdd={showInlineAdd}
        onToggleInlineAdd={() => setShowInlineAdd((prev) => !prev)}
        newModelInput={newModelInput}
        onNewModelInputChange={setNewModelInput}
        inlineAddPlaceholder="输入 Model ID，例如 claude-opus-4-6"
        onConfirmInlineAdd={handleAddCustomModel}
        groupedVisible={groupedVisible}
        collapsedFamilies={collapsedFamilies}
        onToggleFamily={(family) =>
          setCollapsedFamilies((prev) => ({
            ...prev,
            [family]: !prev[family],
          }))
        }
        emptyText="暂无可见模型，点击右上角「管理」开启或拉取更多模型。"
        isDefaultChatModel={(modelId) => defaultModel === modelId}
        onSetDefaultChatModel={(modelId) => setDefaultModel(modelId)}
        defaultImageModel={defaultImageModel}
        onSetDefaultImageModel={setDefaultImageModel}
        defaultVideoModel={defaultVideoModel}
        onSetDefaultVideoModel={setDefaultVideoModel}
        onRemoveModel={handleHideOrRemoveModel}
      />

      <ManageModelsModal
        open={manageModalOpen}
        onOpenChange={setManageModalOpen}
        providerName={meta.label}
        candidateIds={allCandidateIds}
        activeIds={activeModelSet}
        canFetchRemote
        fetchingRemote={modelsLoading(providerId)}
        fetchError={modalFetchError}
        fetchNotice={modalFetchNotice}
        onFetchRemote={handleFetchModelsInModal}
        onAddModel={(modelId) => {
          toggleProviderModel(providerId, modelId, true);
        }}
        onRemoveModel={(modelId) => handleHideOrRemoveModel(modelId)}
        onAddMany={(modelIds) => {
          for (const id of modelIds) {
            toggleProviderModel(providerId, id, true);
          }
        }}
        onRemoveMany={(modelIds) => {
          for (const id of modelIds) {
            handleHideOrRemoveModel(id);
          }
        }}
      />

      <ConfirmDialog
        open={confirmClearKey}
        onOpenChange={setConfirmClearKey}
        title={`清除 ${meta.label} API 密钥`}
        description="确认删除已保存的 API 密钥？删除后该平台将无法发起新请求。"
        confirmText="删除"
        destructive
        onConfirm={handleRemoveKey}
      />
    </div>
  );
}
