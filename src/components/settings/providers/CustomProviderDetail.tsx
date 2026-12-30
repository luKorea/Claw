import {
  CheckCircle2Icon,
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  KeyRoundIcon,
  LinkIcon,
  PlayIcon,
  RefreshCwIcon,
  Share2Icon,
  StarIcon,
  Trash2Icon,
  XCircleIcon,
} from 'lucide-react';

import type {
  CustomProvider,
  CustomProviderProtocol,
  CustomProviderStreamMode,
} from '@/stores/customProviders';
import { makeCustomModelId } from '@/types/providers';
import { cn } from '@/lib/utils';
import {
  PROTOCOL_LABELS,
  STREAM_MODE_LABELS,
  getProviderMonogram,
} from '@/components/settings/providerCatalog';
import { ManageModelsModal } from '@/components/settings/ManageModelsModal';
import { ProviderModelsCard } from '@/components/settings/providers/ProviderModelsCard';
import { useCustomProviderDetail } from '@/components/settings/providers/useCustomProviderDetail';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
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

export interface CustomProviderDetailProps {
  provider: CustomProvider;
  onDeleted: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onKeyConfiguredChange?: (providerId: string, configured: boolean) => void;
}

/** 自定义服务商详情面板（密钥、协议与地址、分享码、模型探测与管理）。 */
export function CustomProviderDetail({
  provider,
  onDeleted,
  onDirtyChange,
  onKeyConfiguredChange,
}: CustomProviderDetailProps) {
  const {
    draft,
    setDraft,
    keyStatus,
    keyLoading,
    keySaving,
    keyError,
    apiKeyInput,
    setApiKeyInput,
    showKey,
    setShowKey,
    probeSelectableModelIds,
    checking,
    checkStatus,
    probeModelId,
    setProbeModelId,
    modelCheckStates,
    savingMeta,
    metaError,
    setMetaError,
    modelSearch,
    setModelSearch,
    showInlineAdd,
    setShowInlineAdd,
    newModelInput,
    setNewModelInput,
    manageModalOpen,
    setManageModalOpen,
    fetchingRemote,
    modalFetchError,
    modalFetchNotice,
    collapsedFamilies,
    setCollapsedFamilies,
    confirmDeleteProvider,
    setConfirmDeleteProvider,
    confirmClearKey,
    setConfirmClearKey,
    shareFeedback,
    badgeStyle,
    endpointPreview,
    formValidationError,
    isMetaDirty,
    activeModelSet,
    allCandidateIds,
    groupedVisible,
    defaultModel,
    defaultImageModel,
    setDefaultImageModel,
    defaultVideoModel,
    setDefaultVideoModel,
    preferredDefaultChatModel,
    isEffectivelyEnabled,
    canActivateAsDefault,
    handleCopyShareTemplate,
    handleResetDraft,
    handleSaveKey,
    handleSyncLegacyKey,
    handleRemoveKey,
    handleCheckSingleModel,
    handleCheckConnection,
    handleSaveMeta,
    handleAddModelIds,
    handleRemoveModelId,
    handleRemoveModelIds,
    handleFetchRemoteModels,
    handleOpenManageModal,
    handleDeleteProvider,
    handleActivateAsDefault,
    handleToggleEnabled,
    handleSetDefaultChatModel,
  } = useCustomProviderDetail({
    provider,
    onDeleted,
    onDirtyChange,
    onKeyConfiguredChange,
  });

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div
            className={cn(
              'flex size-10 shrink-0 items-center justify-center rounded-xl border text-sm font-bold',
              badgeStyle.bg,
              badgeStyle.text,
              badgeStyle.border,
            )}
          >
            {getProviderMonogram(provider.name)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold tracking-tight">
                {provider.name}
              </h3>
              <Badge
                variant="secondary"
                className="shrink-0 whitespace-nowrap px-1.5 py-0 text-[10px]"
              >
                {PROTOCOL_LABELS[provider.protocol]}
              </Badge>
              <Badge
                variant="outline"
                className="shrink-0 whitespace-nowrap px-1.5 py-0 text-[10px]"
              >
                自定义
              </Badge>
            </div>
            <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
              {provider.baseUrl}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5 pt-0.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 shrink-0 gap-1.5 whitespace-nowrap px-2.5 text-xs"
            onClick={() => void handleCopyShareTemplate()}
          >
            {shareFeedback?.kind === 'ok' ? (
              <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Share2Icon className="size-3.5" />
            )}
            分享模板
          </Button>
          <span className="whitespace-nowrap text-xs font-medium text-muted-foreground">
            {isEffectivelyEnabled ? '已启用' : '已停用'}
          </span>
          <Switch
            aria-label={`启用服务商 ${provider.name}`}
            checked={isEffectivelyEnabled}
            onCheckedChange={handleToggleEnabled}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`删除服务商 ${provider.name}`}
            className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            onClick={() => setConfirmDeleteProvider(true)}
          >
            <Trash2Icon className="size-4" />
          </Button>
        </div>
      </div>

      {shareFeedback && (
        <div
          role={shareFeedback.kind === 'error' ? 'alert' : 'status'}
          data-testid="provider-share-toast"
          className={cn(
            'claw-panel-enter flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium',
            shareFeedback.kind === 'ok'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300',
          )}
        >
          {shareFeedback.kind === 'ok' ? (
            <CheckCircle2Icon className="size-3.5 shrink-0" />
          ) : (
            <XCircleIcon className="size-3.5 shrink-0" />
          )}
          <span>{shareFeedback.message}</span>
        </div>
      )}

      {isMetaDirty && (
        <div
          role="status"
          data-testid="unsaved-provider-meta-banner"
          className="claw-panel-enter flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300"
        >
          <span className="min-w-0 flex-1 font-medium">
            有未保存的连接配置修改（名称 / Base URL / 协议 / 流式模式 / 能力开关），请点击「保存配置」生效，避免切走后丢失。
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 shrink-0 whitespace-nowrap px-2 text-xs"
              onClick={handleResetDraft}
            >
              还原
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-7 shrink-0 whitespace-nowrap px-2.5 text-xs"
              disabled={savingMeta || Boolean(formValidationError)}
              onClick={() => void handleSaveMeta()}
            >
              {savingMeta && <Spinner size="sm" />}
              保存配置
            </Button>
          </div>
        </div>
      )}

      {canActivateAsDefault && (
        <div
          data-testid="activate-custom-default-bar"
          className="claw-panel-enter flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/6 px-3.5 py-2.5 text-xs"
        >
          <div className="min-w-0 flex-1 text-foreground/90">
            <span className="font-medium text-primary">平台已就绪</span>
            <span className="mx-1.5 text-muted-foreground">·</span>
            <span className="text-muted-foreground">
              当前默认对话尚未使用「{provider.name}」，首选模型{' '}
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">
                {preferredDefaultChatModel}
              </code>
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            className="h-7 shrink-0 gap-1.5 whitespace-nowrap px-2.5 text-xs"
            onClick={handleActivateAsDefault}
          >
            <StarIcon className="size-3" />
            设为当前默认对话平台
          </Button>
        </div>
      )}

      {/* Card 1: API 密钥 */}
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex shrink-0 items-center gap-2">
            <KeyRoundIcon className="size-4 shrink-0 text-primary" />
            <h4 className="shrink-0 whitespace-nowrap text-sm font-semibold">
              API 密钥
            </h4>
            {keyStatus.configured && (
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
              title={
                checkStatus.message
                  ? `连接正常 · ${checkStatus.latencyMs}ms（${checkStatus.message}）`
                  : undefined
              }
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
                keyStatus.configured && keyStatus.preview
                  ? `已保存 (${keyStatus.preview})，输入新密钥可覆盖`
                  : '输入 API 密钥（本地服务可留空）'
              }
              aria-label={`${provider.name} API 密钥`}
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
              disabled={keySaving || !apiKeyInput.trim()}
              onClick={() => void handleSaveKey()}
            >
              {keySaving && <Spinner size="sm" />}
              保存
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              disabled={checking || keySaving}
              onClick={() => void handleCheckConnection()}
            >
              {checking ? <Spinner size="sm" /> : <PlayIcon className="size-3.5" />}
              检测
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-2">
            {keyStatus.preview && (
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                {keyStatus.preview}
              </code>
            )}
            {probeSelectableModelIds.length > 0 && (
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="shrink-0 whitespace-nowrap text-[11px] text-muted-foreground">
                  检测模型
                </span>
                <Select
                  value={
                    probeModelId && probeSelectableModelIds.includes(probeModelId)
                      ? probeModelId
                      : probeSelectableModelIds[0] || ''
                  }
                  onValueChange={(value) => setProbeModelId(value)}
                >
                  <SelectTrigger
                    aria-label="选择检测模型"
                    className="h-6 max-w-48 gap-1 px-2 font-mono text-[11px]"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {probeSelectableModelIds.map((id) => (
                      <SelectItem key={id} value={id} className="font-mono text-xs">
                        {id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {!keyStatus.metadataKnown && !keyLoading && (
              <button
                type="button"
                onClick={() => void handleSyncLegacyKey()}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
              >
                <RefreshCwIcon className="size-3" />
                导入旧 Key
              </button>
            )}
          </div>

          {keyStatus.configured && (
            <button
              type="button"
              onClick={() => setConfirmClearKey(true)}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-muted-foreground hover:text-destructive"
            >
              <Trash2Icon className="size-3" />
              清除密钥
            </button>
          )}
        </div>

        {(checkStatus.kind === 'error' || keyError) && (
          <div
            role="alert"
            className="claw-panel-enter flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
          >
            <XCircleIcon className="mt-0.5 size-3.5 shrink-0" />
            <span className="break-all">
              {checkStatus.kind === 'error' ? checkStatus.message : keyError}
            </span>
          </div>
        )}
      </section>

      {/* Card 2: API 地址与协议 */}
      <section
        className={cn(
          'space-y-3 rounded-xl border bg-card p-4 shadow-2xs transition-colors',
          isMetaDirty && 'border-amber-500/45',
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex shrink-0 items-center gap-2">
            <LinkIcon className="size-4 shrink-0 text-primary" />
            <h4 className="shrink-0 whitespace-nowrap text-sm font-semibold">
              API 地址与协议
            </h4>
            {isMetaDirty && (
              <Badge
                variant="outline"
                className="border-amber-500/40 bg-amber-500/10 px-1.5 py-0 text-[10px] text-amber-700 dark:text-amber-300"
              >
                未保存
              </Badge>
            )}
          </div>
          {isMetaDirty && (
            <div className="claw-panel-enter flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 shrink-0 whitespace-nowrap px-2 text-xs"
                onClick={handleResetDraft}
              >
                还原
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-7 shrink-0 whitespace-nowrap px-2.5 text-xs"
                disabled={savingMeta || Boolean(formValidationError)}
                onClick={() => void handleSaveMeta()}
              >
                {savingMeta && <Spinner size="sm" />}
                保存配置
              </Button>
            </div>
          )}
        </div>

        <div className="grid gap-3 @[480px]:grid-cols-3">
          <div className="min-w-0 space-y-1">
            <Label
              htmlFor="custom-detail-name"
              className="text-xs text-muted-foreground"
            >
              服务商名称
            </Label>
            <Input
              id="custom-detail-name"
              value={draft.name}
              onChange={(e) => {
                setDraft((prev) => ({ ...prev, name: e.target.value }));
                setMetaError(null);
              }}
              className="h-8 text-xs"
            />
          </div>
          <div className="min-w-0 space-y-1 @[480px]:col-span-2">
            <Label
              htmlFor="custom-detail-url"
              className="text-xs text-muted-foreground"
            >
              API Base URL
            </Label>
            <Input
              id="custom-detail-url"
              value={draft.baseUrl}
              onChange={(e) => {
                setDraft((prev) => ({ ...prev, baseUrl: e.target.value }));
                setMetaError(null);
              }}
              className="h-8 font-mono text-xs"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>

        <p
          data-testid="endpoint-preview"
          className="truncate font-mono text-[11px] text-muted-foreground"
        >
          预览：{endpointPreview}
        </p>

        {/* Compact responsive protocol / stream / capabilities grid */}
        <div className="grid grid-cols-2 gap-2.5 border-t pt-3 @[560px]:grid-cols-4">
          <div className="min-w-0 space-y-1">
            <Label className="text-[11px] whitespace-nowrap text-muted-foreground">
              接口协议
            </Label>
            <Select
              value={draft.protocol}
              onValueChange={(v) =>
                setDraft((prev) => ({
                  ...prev,
                  protocol: v as CustomProviderProtocol,
                }))
              }
            >
              <SelectTrigger className="h-8 w-full min-w-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(PROTOCOL_LABELS) as CustomProviderProtocol[]).map(
                  (p) => (
                    <SelectItem key={p} value={p}>
                      {PROTOCOL_LABELS[p]}
                    </SelectItem>
                  ),
                )}
              </SelectContent>
            </Select>
          </div>

          <div className="min-w-0 space-y-1">
            <Label className="text-[11px] whitespace-nowrap text-muted-foreground">
              流式模式
            </Label>
            <Select
              value={draft.streamMode}
              onValueChange={(v) =>
                setDraft((prev) => ({
                  ...prev,
                  streamMode: v as CustomProviderStreamMode,
                }))
              }
            >
              <SelectTrigger className="h-8 w-full min-w-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(STREAM_MODE_LABELS) as CustomProviderStreamMode[]).map(
                  (mode) => (
                    <SelectItem key={mode} value={mode}>
                      {STREAM_MODE_LABELS[mode]}
                    </SelectItem>
                  ),
                )}
              </SelectContent>
            </Select>
          </div>

          <div className="flex h-8 min-w-0 items-center justify-between gap-2 self-end rounded-md border bg-surface-subtle/60 px-2.5 py-1.5">
            <Label className="shrink-0 whitespace-nowrap text-xs">支持思考</Label>
            <Switch
              checked={draft.supportsThinking}
              onCheckedChange={(checked) =>
                setDraft((prev) => ({ ...prev, supportsThinking: checked }))
              }
            />
          </div>

          <div className="flex h-8 min-w-0 items-center justify-between gap-2 self-end rounded-md border bg-surface-subtle/60 px-2.5 py-1.5">
            <Label className="shrink-0 whitespace-nowrap text-xs">支持工具</Label>
            <Switch
              checked={draft.supportsTools}
              onCheckedChange={(checked) =>
                setDraft((prev) => ({ ...prev, supportsTools: checked }))
              }
            />
          </div>
        </div>

        {(metaError || formValidationError) && (
          <p className="text-xs text-destructive">
            {metaError ?? formValidationError}
          </p>
        )}
      </section>

      {/* Card 3: 模型列表 */}
      <ProviderModelsCard
        totalCount={provider.modelIds.length}
        modelSearch={modelSearch}
        onModelSearchChange={setModelSearch}
        fetchingModels={fetchingRemote}
        onFetchModels={() => handleOpenManageModal(true)}
        onOpenManage={() => handleOpenManageModal(false)}
        showInlineAdd={showInlineAdd}
        onToggleInlineAdd={() => setShowInlineAdd((prev) => !prev)}
        newModelInput={newModelInput}
        onNewModelInputChange={setNewModelInput}
        inlineAddPlaceholder="输入 Model ID，例如 gpt-4o"
        onConfirmInlineAdd={() => {
          void handleAddModelIds([newModelInput.trim()]).then(() => {
            setNewModelInput('');
            setShowInlineAdd(false);
          });
        }}
        groupedVisible={groupedVisible}
        collapsedFamilies={collapsedFamilies}
        onToggleFamily={(family) =>
          setCollapsedFamilies((prev) => ({
            ...prev,
            [family]: !prev[family],
          }))
        }
        emptyText="暂无可用模型，点击右上角「获取模型」或「添加模型」配置。"
        showClearSearchOnEmpty
        withRowTestId
        modelCheckStates={modelCheckStates}
        onCheckSingleModel={(modelId) => {
          void handleCheckSingleModel(modelId);
        }}
        isDefaultChatModel={(modelId) =>
          defaultModel === makeCustomModelId(provider.id, modelId)
        }
        onSetDefaultChatModel={handleSetDefaultChatModel}
        defaultImageModel={defaultImageModel}
        onSetDefaultImageModel={setDefaultImageModel}
        defaultVideoModel={defaultVideoModel}
        onSetDefaultVideoModel={setDefaultVideoModel}
        removeDisabled={provider.modelIds.length <= 1}
        onRemoveModel={(modelId) => {
          void handleRemoveModelId(modelId).catch(() => undefined);
        }}
      />

      <ManageModelsModal
        open={manageModalOpen}
        onOpenChange={setManageModalOpen}
        providerName={provider.name}
        candidateIds={allCandidateIds}
        activeIds={activeModelSet}
        canFetchRemote
        fetchingRemote={fetchingRemote}
        fetchError={modalFetchError}
        fetchNotice={modalFetchNotice}
        onFetchRemote={handleFetchRemoteModels}
        onAddModel={(modelId) => handleAddModelIds([modelId])}
        onRemoveModel={(modelId) => handleRemoveModelId(modelId)}
        onAddMany={(modelIds) => handleAddModelIds(modelIds)}
        onRemoveMany={(modelIds) => handleRemoveModelIds(modelIds)}
        minActiveCount={1}
        defaultSupportsThinking={provider.supportsThinking}
        defaultSupportsTools={provider.supportsTools}
      />

      <ConfirmDialog
        open={confirmClearKey}
        onOpenChange={setConfirmClearKey}
        title={`清除「${provider.name}」API 密钥`}
        description="确认删除已保存的本机 API 密钥？"
        confirmText="删除"
        destructive
        onConfirm={handleRemoveKey}
      />

      <ConfirmDialog
        open={confirmDeleteProvider}
        onOpenChange={setConfirmDeleteProvider}
        title={`删除服务商「${provider.name}」`}
        description="将同时删除该服务商配置与已保存的本机 API 密钥，此操作不可撤销。"
        confirmText="删除"
        destructive
        onConfirm={handleDeleteProvider}
      />
    </div>
  );
}
