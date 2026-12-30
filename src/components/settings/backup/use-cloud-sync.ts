import { useCallback, useEffect, useState } from 'react';

import {
  CLOUD_SYNC_DEFAULT_PATH,
  CLOUD_SYNC_DEFAULT_REGION,
  CLOUD_SYNC_MIN_PASSPHRASE_LENGTH,
  getCloudSyncSecretStatus,
  performBidirectionalCloudSync,
  saveCloudSyncSecrets,
  testCloudSyncConnection,
  type CloudSyncSecretStatus,
  type CloudSyncTestResult,
} from '@/lib/cloud-sync';
import { useSettingsStore } from '@/stores/settings';
import type { CloudSyncProvider } from '@/types/workstation';

export interface UseCloudSyncOptions {
  onAfterSync: () => Promise<void>;
}

/**
 * Manages Cloud Sync form drafts, Keyring secret status, encryption guards,
 * connection testing, and bidirectional sync execution.
 */
export function useCloudSync({ onAfterSync }: UseCloudSyncOptions) {
  const cloudSyncEnabled = useSettingsStore((s) => s.cloudSyncEnabled ?? false);
  const cloudSyncProvider = useSettingsStore(
    (s) => s.cloudSyncProvider ?? 'webdav',
  );
  const cloudSyncEndpoint = useSettingsStore((s) => s.cloudSyncEndpoint ?? '');
  const cloudSyncBucket = useSettingsStore((s) => s.cloudSyncBucket ?? '');
  const cloudSyncRegion = useSettingsStore(
    (s) => s.cloudSyncRegion ?? CLOUD_SYNC_DEFAULT_REGION,
  );
  const cloudSyncPath = useSettingsStore(
    (s) => s.cloudSyncPath ?? CLOUD_SYNC_DEFAULT_PATH,
  );
  const cloudSyncUsername = useSettingsStore((s) => s.cloudSyncUsername ?? '');
  const cloudSyncAutoIntervalMins = useSettingsStore(
    (s) => s.cloudSyncAutoIntervalMins ?? 15,
  );
  const cloudSyncEncryptEnabled = useSettingsStore(
    (s) => s.cloudSyncEncryptEnabled ?? true,
  );
  const cloudSyncIncludeApiKeys = useSettingsStore(
    (s) => s.cloudSyncIncludeApiKeys ?? false,
  );
  const cloudSyncLastSyncedAt = useSettingsStore(
    (s) => s.cloudSyncLastSyncedAt ?? null,
  );
  const cloudSyncLastStatus = useSettingsStore(
    (s) => s.cloudSyncLastStatus ?? null,
  );
  const updateCloudSyncSettings = useSettingsStore(
    (s) => s.updateCloudSyncSettings,
  );

  // Cloud Sync Form & Secret Local State (Secrets NEVER persisted to localStorage)
  const [syncEndpointDraft, setSyncEndpointDraft] = useState(cloudSyncEndpoint);
  const [syncBucketDraft, setSyncBucketDraft] = useState(cloudSyncBucket);
  const [syncRegionDraft, setSyncRegionDraft] = useState(cloudSyncRegion);
  const [syncPathDraft, setSyncPathDraft] = useState(cloudSyncPath);
  const [syncUsernameDraft, setSyncUsernameDraft] = useState(cloudSyncUsername);
  const [remoteSecretInput, setRemoteSecretInput] = useState('');
  const [passphraseInput, setPassphraseInput] = useState('');
  const [showRemoteSecret, setShowRemoteSecret] = useState(false);
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [secretStatus, setSecretStatus] = useState<CloudSyncSecretStatus>({
    hasRemoteSecret: false,
    hasPassphrase: false,
  });
  const [savingSyncConfig, setSavingSyncConfig] = useState(false);
  const [testingSync, setTestingSync] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [syncTestResult, setSyncTestResult] =
    useState<CloudSyncTestResult | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const refreshSecretStatus = useCallback(async () => {
    try {
      const next = await getCloudSyncSecretStatus();
      setSecretStatus(next);
    } catch {
      setSecretStatus({ hasRemoteSecret: false, hasPassphrase: false });
    }
  }, []);

  useEffect(() => {
    void refreshSecretStatus();
  }, [refreshSecretStatus]);

  useEffect(() => {
    setSyncEndpointDraft(cloudSyncEndpoint);
  }, [cloudSyncEndpoint]);

  useEffect(() => {
    setSyncBucketDraft(cloudSyncBucket);
  }, [cloudSyncBucket]);

  useEffect(() => {
    setSyncRegionDraft(cloudSyncRegion);
  }, [cloudSyncRegion]);

  useEffect(() => {
    setSyncPathDraft(cloudSyncPath);
  }, [cloudSyncPath]);

  useEffect(() => {
    setSyncUsernameDraft(cloudSyncUsername);
  }, [cloudSyncUsername]);

  const hasUsablePassphrase =
    secretStatus.hasPassphrase ||
    passphraseInput.trim().length >= CLOUD_SYNC_MIN_PASSPHRASE_LENGTH;
  const canEnableApiKeySync = cloudSyncEncryptEnabled && hasUsablePassphrase;
  const passphraseTooShort =
    cloudSyncEncryptEnabled &&
    passphraseInput.trim().length > 0 &&
    passphraseInput.trim().length < CLOUD_SYNC_MIN_PASSPHRASE_LENGTH;

  const handleSelectSyncProvider = (provider: CloudSyncProvider) => {
    setSyncTestResult(null);
    setSyncError(null);
    updateCloudSyncSettings?.({ cloudSyncProvider: provider });
  };

  const handleToggleEncrypt = (enabled: boolean) => {
    setSyncError(null);
    if (!enabled) {
      updateCloudSyncSettings?.({
        cloudSyncEncryptEnabled: false,
        cloudSyncIncludeApiKeys: false,
      });
    } else {
      updateCloudSyncSettings?.({ cloudSyncEncryptEnabled: true });
    }
  };

  const handleToggleIncludeApiKeys = (enabled: boolean) => {
    if (!canEnableApiKeySync) {
      updateCloudSyncSettings?.({ cloudSyncIncludeApiKeys: false });
      return;
    }
    setSyncError(null);
    updateCloudSyncSettings?.({ cloudSyncIncludeApiKeys: enabled });
  };

  const handlePassphraseChange = (nextVal: string) => {
    setPassphraseInput(nextVal);
    setSyncError(null);
    if (
      !secretStatus.hasPassphrase &&
      nextVal.trim().length < CLOUD_SYNC_MIN_PASSPHRASE_LENGTH &&
      cloudSyncIncludeApiKeys
    ) {
      updateCloudSyncSettings?.({
        cloudSyncIncludeApiKeys: false,
      });
    }
  };

  const handleToggleAutoSync = (checked: boolean) => {
    updateCloudSyncSettings?.({ cloudSyncEnabled: checked });
  };

  const handleSelectInterval = (mins: number) => {
    updateCloudSyncSettings?.({ cloudSyncAutoIntervalMins: mins });
  };

  const persistCloudSyncDraft = async (): Promise<void> => {
    const trimmedPassphrase = passphraseInput.trim();
    if (
      cloudSyncEncryptEnabled &&
      trimmedPassphrase.length > 0 &&
      trimmedPassphrase.length < CLOUD_SYNC_MIN_PASSPHRASE_LENGTH
    ) {
      throw new Error(
        `端到端加密口令至少需要 ${CLOUD_SYNC_MIN_PASSPHRASE_LENGTH} 位字符`,
      );
    }

    const willHavePassphrase =
      secretStatus.hasPassphrase ||
      trimmedPassphrase.length >= CLOUD_SYNC_MIN_PASSPHRASE_LENGTH;
    const effectiveIncludeApiKeys =
      cloudSyncEncryptEnabled && willHavePassphrase && cloudSyncIncludeApiKeys;

    updateCloudSyncSettings?.({
      cloudSyncProvider,
      cloudSyncEndpoint: syncEndpointDraft.trim(),
      cloudSyncBucket: syncBucketDraft.trim(),
      cloudSyncRegion: syncRegionDraft.trim() || CLOUD_SYNC_DEFAULT_REGION,
      cloudSyncPath: syncPathDraft.trim() || CLOUD_SYNC_DEFAULT_PATH,
      cloudSyncUsername: syncUsernameDraft.trim(),
      cloudSyncIncludeApiKeys: effectiveIncludeApiKeys,
    });

    const secretPayload: { remoteSecret?: string; passphrase?: string } = {};
    if (remoteSecretInput.trim()) {
      secretPayload.remoteSecret = remoteSecretInput.trim();
    }
    if (trimmedPassphrase) {
      secretPayload.passphrase = trimmedPassphrase;
    }

    if (
      secretPayload.remoteSecret !== undefined ||
      secretPayload.passphrase !== undefined
    ) {
      await saveCloudSyncSecrets(secretPayload);
      if (secretPayload.remoteSecret !== undefined) {
        setRemoteSecretInput('');
      }
      if (secretPayload.passphrase !== undefined) {
        setPassphraseInput('');
      }
      await refreshSecretStatus();
    }
  };

  const handleSaveCloudSync = async () => {
    setSavingSyncConfig(true);
    setSyncError(null);
    setSyncNotice(null);
    try {
      await persistCloudSyncDraft();
      setSyncNotice('云同步配置已保存，远端密码与加密口令已安全存入本机凭据库');
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSyncConfig(false);
    }
  };

  const handleClearStoredSecret = async (
    target: 'remoteSecret' | 'passphrase',
  ) => {
    setSavingSyncConfig(true);
    setSyncError(null);
    setSyncNotice(null);
    try {
      if (target === 'remoteSecret') {
        await saveCloudSyncSecrets({ remoteSecret: '' });
        setSyncNotice('已清除本机凭据库中的远端访问密码');
      } else {
        await saveCloudSyncSecrets({ passphrase: '' });
        updateCloudSyncSettings?.({ cloudSyncIncludeApiKeys: false });
        setSyncNotice('已清除加密口令，并自动关闭「同步 API Key」');
      }
      await refreshSecretStatus();
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSyncConfig(false);
    }
  };

  const handleTestCloudSync = async () => {
    setTestingSync(true);
    setSyncError(null);
    setSyncTestResult(null);
    try {
      const result = await testCloudSyncConnection({
        provider: cloudSyncProvider,
        endpoint: syncEndpointDraft.trim(),
        bucket: syncBucketDraft.trim(),
        region: syncRegionDraft.trim() || CLOUD_SYNC_DEFAULT_REGION,
        path: syncPathDraft.trim() || CLOUD_SYNC_DEFAULT_PATH,
        username: syncUsernameDraft.trim(),
        remoteSecret: remoteSecretInput.trim() || undefined,
      });
      setSyncTestResult(result);
      if (!result.ok) {
        setSyncError(result.message || '连接测试未通过');
      }
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingSync(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncingNow(true);
    setSyncError(null);
    setSyncNotice(null);
    try {
      await persistCloudSyncDraft();
      const summary = await performBidirectionalCloudSync();
      setSyncNotice(summary.statusMessage);
      await onAfterSync();
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingNow(false);
    }
  };

  return {
    cloudSyncEnabled,
    cloudSyncProvider,
    cloudSyncAutoIntervalMins,
    cloudSyncEncryptEnabled,
    cloudSyncIncludeApiKeys,
    cloudSyncLastSyncedAt,
    cloudSyncLastStatus,
    syncEndpointDraft,
    setSyncEndpointDraft,
    syncBucketDraft,
    setSyncBucketDraft,
    syncRegionDraft,
    setSyncRegionDraft,
    syncPathDraft,
    setSyncPathDraft,
    syncUsernameDraft,
    setSyncUsernameDraft,
    remoteSecretInput,
    setRemoteSecretInput,
    passphraseInput,
    showRemoteSecret,
    setShowRemoteSecret,
    showPassphrase,
    setShowPassphrase,
    secretStatus,
    savingSyncConfig,
    testingSync,
    syncingNow,
    syncTestResult,
    syncNotice,
    syncError,
    setSyncError,
    canEnableApiKeySync,
    passphraseTooShort,
    handleSelectSyncProvider,
    handleToggleEncrypt,
    handleToggleIncludeApiKeys,
    handlePassphraseChange,
    handleToggleAutoSync,
    handleSelectInterval,
    handleSaveCloudSync,
    handleClearStoredSecret,
    handleTestCloudSync,
    handleSyncNow,
  };
}
