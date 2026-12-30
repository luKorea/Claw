import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useSettingsStore } from '@/stores/settings';
import {
  useCustomProvidersStore,
  validateCustomProviderInput,
  type CustomProvider,
  type CustomProviderInput,
} from '@/stores/customProviders';
import { testCustomProviderChat } from '@/lib/customProviders';
import {
  deleteApiKey,
  getApiKey,
  getApiKeyStatus,
  listCustomProviderModels,
  setApiKey,
  syncApiKeyStatus,
  type ApiKeyStatus,
} from '@/lib/keyring';
import { makeCustomModelId } from '@/types/providers';
import {
  buildEndpointPreview,
  getCustomProviderBadgeStyle,
  groupModelsByFamily,
  inferModelEntry,
  inferModelModality,
} from '@/components/settings/providerCatalog';
import {
  isDefaultPlaceholderModelList,
  pickBestProbeModels,
  selectAutoSyncModels,
} from '@/components/settings/providerProbe';
import {
  copyProviderShareTemplate,
  runCustomProviderConnectivityProbe,
} from '@/components/settings/providers/customProviderProbe';
import {
  isLocalLoopbackUrl,
  maybePromoteCustomProviderAsDefaultModel,
  uniqIds,
  type ConnectivityStatus,
  type ModelCheckState,
} from '@/components/settings/providers/shared';

export interface UseCustomProviderDetailParams {
  provider: CustomProvider;
  onDeleted: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onKeyConfiguredChange?: (providerId: string, configured: boolean) => void;
}

/** 封装自定义服务商详情页的状态、密钥同步、连通性探测与模型增删逻辑。 */
export function useCustomProviderDetail({
  provider,
  onDeleted,
  onDirtyChange,
  onKeyConfiguredChange,
}: UseCustomProviderDetailParams) {
  const updateProvider = useCustomProvidersStore((s) => s.updateProvider);
  const removeProvider = useCustomProvidersStore((s) => s.removeProvider);
  const disabledProviders = useSettingsStore((s) => s.disabledProviders);
  const toggleProviderEnabled = useSettingsStore((s) => s.toggleProviderEnabled);
  const defaultModel = useSettingsStore((s) => s.defaultModel);
  const setDefaultModel = useSettingsStore((s) => s.setDefaultModel);
  const defaultImageModel = useSettingsStore((s) => s.defaultImageModel);
  const setDefaultImageModel = useSettingsStore((s) => s.setDefaultImageModel);
  const defaultVideoModel = useSettingsStore((s) => s.defaultVideoModel);
  const setDefaultVideoModel = useSettingsStore((s) => s.setDefaultVideoModel);

  const [draft, setDraft] = useState<CustomProviderInput>({
    name: provider.name,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    modelIds: provider.modelIds,
    selectedModelId: provider.selectedModelId,
    supportsThinking: provider.supportsThinking,
    supportsTools: provider.supportsTools,
    streamMode: provider.streamMode,
  });

  useEffect(() => {
    setDraft({
      name: provider.name,
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      modelIds: provider.modelIds,
      selectedModelId: provider.selectedModelId,
      supportsThinking: provider.supportsThinking,
      supportsTools: provider.supportsTools,
      streamMode: provider.streamMode,
    });
  }, [provider]);

  const [keyStatus, setKeyStatus] = useState<ApiKeyStatus>({
    configured: false,
    preview: null,
    metadataKnown: false,
  });
  const [keyLoading, setKeyLoading] = useState(true);
  const [keySaving, setKeySaving] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);

  const probeSelectableModelIds = useMemo(() => {
    const chatIds = provider.modelIds.filter(
      (id) => inferModelModality(id) === 'chat',
    );
    return chatIds.length > 0 ? chatIds : provider.modelIds;
  }, [provider.modelIds]);

  const defaultProbeModelId = useMemo(() => {
    if (
      provider.selectedModelId &&
      probeSelectableModelIds.includes(provider.selectedModelId)
    ) {
      return provider.selectedModelId;
    }
    return probeSelectableModelIds[0] || '';
  }, [probeSelectableModelIds, provider.selectedModelId]);

  const [checking, setChecking] = useState(false);
  const [checkStatus, setCheckStatus] = useState<ConnectivityStatus>({
    kind: 'idle',
  });
  const [probeModelId, setProbeModelId] = useState(defaultProbeModelId);
  const [modelCheckStates, setModelCheckStates] = useState<
    Record<string, ModelCheckState>
  >({});
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);

  useEffect(() => {
    setProbeModelId((prev) =>
      prev && probeSelectableModelIds.includes(prev) ? prev : defaultProbeModelId,
    );
  }, [defaultProbeModelId, probeSelectableModelIds, provider.id]);

  const [modelSearch, setModelSearch] = useState('');
  const [showInlineAdd, setShowInlineAdd] = useState(false);
  const [newModelInput, setNewModelInput] = useState('');
  const [manageModalOpen, setManageModalOpen] = useState(false);
  const [remoteModels, setRemoteModels] = useState<string[]>([]);
  const [fetchingRemote, setFetchingRemote] = useState(false);
  const [modalFetchError, setModalFetchError] = useState<string | null>(null);
  const [modalFetchNotice, setModalFetchNotice] = useState<string | null>(null);
  const [collapsedFamilies, setCollapsedFamilies] = useState<
    Record<string, boolean>
  >({});
  const [confirmDeleteProvider, setConfirmDeleteProvider] = useState(false);
  const [confirmClearKey, setConfirmClearKey] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<{
    kind: 'ok' | 'error';
    message: string;
  } | null>(null);

  useEffect(() => {
    setShareFeedback(null);
  }, [provider.id]);

  useEffect(() => {
    if (!shareFeedback) return undefined;
    const timer = window.setTimeout(() => setShareFeedback(null), 4500);
    return () => window.clearTimeout(timer);
  }, [shareFeedback]);

  const handleCopyShareTemplate = async () => {
    try {
      await copyProviderShareTemplate(provider);
      setShareFeedback({
        kind: 'ok',
        message: '已复制无 Key 分享码，好友粘贴后仅需填写自己的密钥',
      });
    } catch (err) {
      setShareFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : '复制分享码失败，请重试',
      });
    }
  };

  // 使用 ref 持有外部回调，彻底隔离父组件函数引用变化，杜绝 effect 无限重渲染循环
  const onKeyConfiguredChangeRef = useRef(onKeyConfiguredChange);
  const onDirtyChangeRef = useRef(onDirtyChange);
  const isMountedRef = useRef(true);

  useEffect(() => {
    onKeyConfiguredChangeRef.current = onKeyConfiguredChange;
  }, [onKeyConfiguredChange]);

  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange;
  }, [onDirtyChange]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const refreshKeyStatus = useCallback(async () => {
    setKeyLoading(true);
    setKeyError(null);
    try {
      const status = await getApiKeyStatus(provider.id);
      if (!isMountedRef.current) return;
      setKeyStatus(status);
      onKeyConfiguredChangeRef.current?.(
        provider.id,
        isLocalLoopbackUrl(provider.baseUrl) || Boolean(status.configured),
      );
    } catch (err) {
      if (!isMountedRef.current) return;
      setKeyError(err instanceof Error ? err.message : String(err));
    } finally {
      if (isMountedRef.current) {
        setKeyLoading(false);
      }
    }
  }, [provider.baseUrl, provider.id]);

  useEffect(() => {
    void refreshKeyStatus();
  }, [refreshKeyStatus]);

  const badgeStyle = getCustomProviderBadgeStyle(provider.name);
  const endpointPreview = useMemo(
    () => buildEndpointPreview(draft.baseUrl, draft.protocol),
    [draft.baseUrl, draft.protocol],
  );
  const formValidationError = useMemo(
    () => validateCustomProviderInput(draft),
    [draft],
  );
  const isMetaDirty =
    draft.name !== provider.name ||
    draft.baseUrl !== provider.baseUrl ||
    draft.protocol !== provider.protocol ||
    draft.streamMode !== provider.streamMode ||
    draft.supportsThinking !== provider.supportsThinking ||
    draft.supportsTools !== provider.supportsTools;

  useEffect(() => {
    onDirtyChangeRef.current?.(isMetaDirty);
    return () => {
      onDirtyChangeRef.current?.(false);
    };
  }, [isMetaDirty]);

  const handleResetDraft = () => {
    setDraft({
      name: provider.name,
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      modelIds: provider.modelIds,
      selectedModelId: provider.selectedModelId,
      supportsThinking: provider.supportsThinking,
      supportsTools: provider.supportsTools,
      streamMode: provider.streamMode,
    });
    setMetaError(null);
  };

  const activeModelSet = useMemo(
    () => new Set(provider.modelIds),
    [provider.modelIds],
  );
  const allCandidateIds = useMemo(
    () => uniqIds([...remoteModels, ...provider.modelIds]),
    [provider.modelIds, remoteModels],
  );

  const visibleEntries = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    return provider.modelIds
      .map((id) =>
        inferModelEntry(id, {
          supportsThinking: provider.supportsThinking,
          supportsTools: provider.supportsTools,
        }),
      )
      .filter((entry) => {
        if (!q) return true;
        return (
          entry.id.toLowerCase().includes(q) ||
          entry.label.toLowerCase().includes(q) ||
          entry.family.toLowerCase().includes(q)
        );
      });
  }, [
    modelSearch,
    provider.modelIds,
    provider.supportsThinking,
    provider.supportsTools,
  ]);

  const groupedVisible = useMemo(
    () => groupModelsByFamily(visibleEntries),
    [visibleEntries],
  );

  const syncPlaceholderWithDiscovered = useCallback(
    async (
      fetched: string[],
      verifiedModel?: string,
    ): Promise<{ syncedCount: number; replacedPlaceholder: boolean }> => {
      const uniqueFetched = uniqIds(fetched);
      if (uniqueFetched.length === 0) {
        return { syncedCount: 0, replacedPlaceholder: false };
      }
      setRemoteModels(uniqueFetched);

      const isPlaceholder = isDefaultPlaceholderModelList(provider.modelIds);
      const placeholderStillValid = provider.modelIds.some((id) =>
        uniqueFetched.includes(id),
      );

      if (isPlaceholder && !placeholderStillValid) {
        const autoSynced = selectAutoSyncModels(uniqueFetched, draft.protocol);
        const nextIds = verifiedModel
          ? uniqIds([verifiedModel, ...autoSynced])
          : autoSynced;
        const nextSelected =
          verifiedModel ??
          pickBestProbeModels(nextIds, draft.protocol, 1)[0] ??
          nextIds[0]!;
        await updateProvider(provider.id, {
          modelIds: nextIds,
          selectedModelId: nextSelected,
        });
        setProbeModelId(nextSelected);
        if (keyStatus.configured) {
          maybePromoteCustomProviderAsDefaultModel({
            ...provider,
            modelIds: nextIds,
            selectedModelId: nextSelected,
          });
        }
        return { syncedCount: nextIds.length, replacedPlaceholder: true };
      }

      if (verifiedModel) {
        const nextIds = uniqIds([...provider.modelIds, verifiedModel]);
        if (
          nextIds.length !== provider.modelIds.length ||
          provider.selectedModelId !== verifiedModel
        ) {
          await updateProvider(provider.id, {
            modelIds: nextIds,
            selectedModelId: verifiedModel,
          });
        }
        setProbeModelId(verifiedModel);
        if (keyStatus.configured) {
          maybePromoteCustomProviderAsDefaultModel({
            ...provider,
            modelIds: nextIds,
            selectedModelId: verifiedModel,
          });
        }
      }

      return { syncedCount: 0, replacedPlaceholder: false };
    },
    [draft.protocol, keyStatus.configured, provider, updateProvider],
  );

  const handleSaveKey = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) return;
    setKeySaving(true);
    setKeyError(null);
    try {
      await setApiKey(provider.id, trimmed);
      setApiKeyInput('');
      await refreshKeyStatus();
      if (isDefaultPlaceholderModelList(provider.modelIds)) {
        try {
          const fetched = await listCustomProviderModels({
            protocol: draft.protocol,
            baseUrl: draft.baseUrl,
            apiKey: trimmed,
          });
          if (fetched.length > 0) {
            await syncPlaceholderWithDiscovered(fetched);
          }
        } catch {
          // 静默回退，不干扰密钥保存成功体验
        }
      }
      const latestProvider =
        useCustomProvidersStore
          .getState()
          .providers.find((item) => item.id === provider.id) ?? provider;
      maybePromoteCustomProviderAsDefaultModel(latestProvider);
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : String(err));
    } finally {
      setKeySaving(false);
    }
  };

  const handleSyncLegacyKey = async () => {
    setKeyLoading(true);
    setKeyError(null);
    try {
      const status = await syncApiKeyStatus(provider.id);
      if (!isMountedRef.current) return;
      setKeyStatus(status);
      onKeyConfiguredChangeRef.current?.(
        provider.id,
        isLocalLoopbackUrl(provider.baseUrl) || Boolean(status.configured),
      );
    } catch (err) {
      if (!isMountedRef.current) return;
      setKeyError(err instanceof Error ? err.message : String(err));
    } finally {
      if (isMountedRef.current) {
        setKeyLoading(false);
      }
    }
  };

  const handleRemoveKey = async () => {
    setKeySaving(true);
    setKeyError(null);
    try {
      await deleteApiKey(provider.id);
      await refreshKeyStatus();
      setCheckStatus({ kind: 'idle' });
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : String(err));
    } finally {
      setKeySaving(false);
    }
  };

  const resolveActiveKey = useCallback(async (): Promise<string | null> => {
    const typedKey = apiKeyInput.trim();
    const isLocal = isLocalLoopbackUrl(draft.baseUrl);
    if (!typedKey && !keyStatus.configured && !isLocal) {
      return null;
    }
    return (
      typedKey ||
      (keyStatus.configured ? await getApiKey(provider.id) : 'local')
    );
  }, [apiKeyInput, draft.baseUrl, keyStatus.configured, provider.id]);

  const handleCheckSingleModel = async (modelId: string) => {
    setModelCheckStates((prev) => ({
      ...prev,
      [modelId]: { kind: 'checking' },
    }));
    const startedAt = performance.now();
    try {
      const key = await resolveActiveKey();
      if (!key) {
        setModelCheckStates((prev) => ({
          ...prev,
          [modelId]: { kind: 'error', message: '请先配置 API 密钥' },
        }));
        return;
      }
      await testCustomProviderChat({
        protocol: draft.protocol,
        streamMode: draft.streamMode,
        baseUrl: draft.baseUrl,
        apiKey: key,
        model: modelId,
      });
      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      setModelCheckStates((prev) => ({
        ...prev,
        [modelId]: { kind: 'ok', latencyMs },
      }));
      setProbeModelId(modelId);
      setCheckStatus({
        kind: 'ok',
        latencyMs,
        message: `模型 ${modelId}`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setModelCheckStates((prev) => ({
        ...prev,
        [modelId]: { kind: 'error', message },
      }));
    }
  };

  const handleCheckConnection = async () => {
    setChecking(true);
    setCheckStatus({ kind: 'idle' });
    try {
      const key = await resolveActiveKey();
      if (!key) {
        setCheckStatus({
          kind: 'error',
          message: '请先输入或保存 API 密钥后再检测连接',
        });
        return;
      }
      const initialModel = (
        probeModelId ||
        draft.selectedModelId ||
        provider.modelIds[0] ||
        ''
      ).trim();

      const status = await runCustomProviderConnectivityProbe({
        protocol: draft.protocol,
        streamMode: draft.streamMode,
        baseUrl: draft.baseUrl,
        apiKey: key,
        initialModel,
        onModelCheckState: (modelId, state) =>
          setModelCheckStates((prev) => ({ ...prev, [modelId]: state })),
        syncDiscovered: syncPlaceholderWithDiscovered,
      });
      setCheckStatus(status);
    } catch (err) {
      setCheckStatus({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setChecking(false);
    }
  };

  const handleSaveMeta = async () => {
    if (formValidationError) {
      setMetaError(formValidationError);
      return;
    }
    setSavingMeta(true);
    setMetaError(null);
    try {
      await updateProvider(provider.id, {
        name: draft.name,
        baseUrl: draft.baseUrl,
        protocol: draft.protocol,
        streamMode: draft.streamMode,
        supportsThinking: draft.supportsThinking,
        supportsTools: draft.supportsTools,
      });
    } catch (err) {
      setMetaError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingMeta(false);
    }
  };

  const handleAddModelIds = async (idsToAdd: string[]) => {
    const shouldDropStalePlaceholder =
      isDefaultPlaceholderModelList(provider.modelIds) &&
      remoteModels.length > 0 &&
      !provider.modelIds.some((id) => remoteModels.includes(id));
    const baseIds = shouldDropStalePlaceholder ? [] : provider.modelIds;
    const nextIds = uniqIds([...baseIds, ...idsToAdd]);
    const nextSelected =
      provider.selectedModelId && nextIds.includes(provider.selectedModelId)
        ? provider.selectedModelId
        : pickBestProbeModels(nextIds, draft.protocol, 1)[0] ?? nextIds[0] ?? '';
    await updateProvider(provider.id, {
      modelIds: nextIds,
      selectedModelId: nextSelected,
    });
  };

  const handleRemoveModelId = async (modelId: string) => {
    if (provider.modelIds.length <= 1) {
      const msg = '至少保留一个模型，无法移除最后一个模型';
      setMetaError(msg);
      throw new Error(msg);
    }
    const nextIds = provider.modelIds.filter((id) => id !== modelId);
    const nextSelected =
      provider.selectedModelId === modelId
        ? nextIds[0] ?? ''
        : provider.selectedModelId;
    await updateProvider(provider.id, {
      modelIds: nextIds,
      selectedModelId: nextSelected,
    });
  };

  const handleRemoveModelIds = async (idsToRemove: string[]) => {
    const removeSet = new Set(idsToRemove);
    const nextIds = provider.modelIds.filter((id) => !removeSet.has(id));
    if (nextIds.length === 0) {
      const msg = '至少保留一个模型，无法移除最后一个模型';
      setMetaError(msg);
      throw new Error(msg);
    }
    const nextSelected = nextIds.includes(provider.selectedModelId)
      ? provider.selectedModelId
      : nextIds[0]!;
    await updateProvider(provider.id, {
      modelIds: nextIds,
      selectedModelId: nextSelected,
    });
  };

  const handleFetchRemoteModels = async () => {
    setFetchingRemote(true);
    setModalFetchError(null);
    setModalFetchNotice(null);
    try {
      const key = await resolveActiveKey();
      if (!key) {
        setModalFetchError('请先输入或保存 API 密钥后再拉取远程模型');
        return;
      }
      const fetched = await listCustomProviderModels({
        protocol: draft.protocol,
        baseUrl: draft.baseUrl,
        apiKey: key,
      });
      const unique = uniqIds(fetched);
      setRemoteModels(unique);
      setModalFetchNotice(`已从接口拉取 ${unique.length} 个模型`);
    } catch (err) {
      setModalFetchError(err instanceof Error ? err.message : String(err));
    } finally {
      setFetchingRemote(false);
    }
  };

  const handleOpenManageModal = (forceFetch = false) => {
    setModalFetchError(null);
    setModalFetchNotice(null);
    setManageModalOpen(true);
    const hasKeyOrLocal =
      Boolean(apiKeyInput.trim()) ||
      keyStatus.configured ||
      isLocalLoopbackUrl(draft.baseUrl);
    if (hasKeyOrLocal && (forceFetch || remoteModels.length === 0)) {
      void handleFetchRemoteModels();
    }
  };

  const handleDeleteProvider = async () => {
    await removeProvider(provider.id);
    onDeleted();
  };

  const customModelPrefix = `custom-model:${provider.id.slice('custom:'.length)}:`;
  const preferredDefaultChatModel =
    probeSelectableModelIds[0] || provider.selectedModelId;
  const isEffectivelyEnabled =
    provider.enabled && !disabledProviders.includes(provider.id);
  const canActivateAsDefault =
    isEffectivelyEnabled &&
    keyStatus.configured &&
    !defaultModel.startsWith(customModelPrefix) &&
    Boolean(preferredDefaultChatModel);

  const handleActivateAsDefault = () => {
    if (!preferredDefaultChatModel) return;
    setDefaultModel(makeCustomModelId(provider.id, preferredDefaultChatModel));
    if (provider.selectedModelId !== preferredDefaultChatModel) {
      void updateProvider(provider.id, {
        selectedModelId: preferredDefaultChatModel,
      }).catch(() => undefined);
    }
  };

  const handleToggleEnabled = (enabled: boolean) => {
    toggleProviderEnabled(provider.id, enabled);
    void updateProvider(provider.id, { enabled }).catch((err: unknown) => {
      setMetaError(err instanceof Error ? err.message : String(err));
    });
  };

  const handleSetDefaultChatModel = (modelId: string) => {
    setDefaultModel(makeCustomModelId(provider.id, modelId));
    void updateProvider(provider.id, {
      selectedModelId: modelId,
    }).catch(() => undefined);
  };

  return {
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
  };
}
