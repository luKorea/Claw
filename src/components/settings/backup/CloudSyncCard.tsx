import {
  AlertCircleIcon,
  CheckCircle2Icon,
  CloudIcon,
  EyeIcon,
  EyeOffIcon,
  PlayIcon,
  RefreshCwIcon,
  SaveIcon,
  Trash2Icon,
} from 'lucide-react';

import { CLOUD_SYNC_DEFAULT_PATH } from '@/lib/cloud-sync';
import { cn } from '@/lib/utils';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';

import {
  CLOUD_SYNC_INTERVAL_OPTIONS,
  formatSyncTimestamp,
} from './backup-schema';
import { CloudSyncEncryptionPanel } from './CloudSyncEncryptionPanel';
import { useCloudSync } from './use-cloud-sync';

export interface CloudSyncCardProps {
  onAfterSync: () => Promise<void>;
}

/**
 * Configures and runs end-to-end encrypted multi-device cloud sync over WebDAV
 * or S3-compatible object storage.
 */
export function CloudSyncCard({ onAfterSync }: CloudSyncCardProps) {
  const {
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
  } = useCloudSync({ onAfterSync });

  const actionBusy = savingSyncConfig || testingSync || syncingNow;

  return (
    <section
      data-testid="cloud-sync-card"
      className="space-y-5 rounded-xl border bg-card p-5 shadow-2xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <CloudIcon className="size-4" />
          </div>
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-sm font-semibold">多设备端到端加密云同步</h4>
              <Badge
                variant={cloudSyncEncryptEnabled ? 'default' : 'secondary'}
                className="px-1.5 py-0 text-[10px]"
              >
                {cloudSyncEncryptEnabled ? 'AES-256-GCM 端到端加密' : '未启用客户端加密'}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              通过 WebDAV 或 S3 兼容对象存储实现多端双向增量合并（会话、消息、记忆、Agent、提示词与自定义服务商）。
            </p>
          </div>
        </div>
        <div
          data-testid="cloud-sync-last-synced"
          className="shrink-0 rounded-md border bg-surface-subtle/70 px-2.5 py-1 font-mono text-[11px] text-muted-foreground tabular-nums"
        >
          上次同步：{formatSyncTimestamp(cloudSyncLastSyncedAt)}
        </div>
      </div>

      {/* Protocol Tabs */}
      <div
        role="tablist"
        aria-label="云同步存储协议"
        className="grid gap-2.5 sm:grid-cols-2"
      >
        <button
          type="button"
          role="tab"
          aria-selected={cloudSyncProvider === 'webdav'}
          onClick={() => handleSelectSyncProvider('webdav')}
          className={cn(
            'flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left transition-all',
            cloudSyncProvider === 'webdav'
              ? 'border-primary bg-primary/5 shadow-2xs ring-1 ring-primary/20'
              : 'border-border bg-background hover:border-primary/40 hover:bg-muted/25',
          )}
        >
          <div className="min-w-0">
            <div className="text-xs font-semibold text-foreground">WebDAV</div>
            <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
              坚果云 / Alist / Nextcloud / 群晖
            </div>
          </div>
          {cloudSyncProvider === 'webdav' && (
            <CheckCircle2Icon className="size-4 shrink-0 text-primary" />
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={cloudSyncProvider === 's3'}
          onClick={() => handleSelectSyncProvider('s3')}
          className={cn(
            'flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left transition-all',
            cloudSyncProvider === 's3'
              ? 'border-primary bg-primary/5 shadow-2xs ring-1 ring-primary/20'
              : 'border-border bg-background hover:border-primary/40 hover:bg-muted/25',
          )}
        >
          <div className="min-w-0">
            <div className="text-xs font-semibold text-foreground">S3 兼容</div>
            <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
              阿里云 OSS / Cloudflare R2 / MinIO
            </div>
          </div>
          {cloudSyncProvider === 's3' && (
            <CheckCircle2Icon className="size-4 shrink-0 text-primary" />
          )}
        </button>
      </div>

      {/* Protocol Connection Fields */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="cloud-sync-endpoint" className="text-xs">
            {cloudSyncProvider === 'webdav' ? '服务地址' : 'Endpoint URL'}
          </Label>
          <Input
            id="cloud-sync-endpoint"
            value={syncEndpointDraft}
            placeholder={
              cloudSyncProvider === 'webdav'
                ? 'https://dav.jianguoyun.com/dav/'
                : 'https://<account-id>.r2.cloudflarestorage.com'
            }
            autoComplete="off"
            spellCheck={false}
            className="font-mono text-xs"
            onChange={(e) => {
              setSyncEndpointDraft(e.target.value);
              setSyncError(null);
            }}
          />
        </div>

        {cloudSyncProvider === 's3' && (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="cloud-sync-bucket" className="text-xs">
                Bucket
              </Label>
              <Input
                id="cloud-sync-bucket"
                value={syncBucketDraft}
                placeholder="claw-sync-bucket"
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-xs"
                onChange={(e) => {
                  setSyncBucketDraft(e.target.value);
                  setSyncError(null);
                }}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="cloud-sync-region" className="text-xs">
                Region
              </Label>
              <Input
                id="cloud-sync-region"
                value={syncRegionDraft}
                placeholder="auto"
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-xs"
                onChange={(e) => {
                  setSyncRegionDraft(e.target.value);
                  setSyncError(null);
                }}
              />
            </div>
          </>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="cloud-sync-username" className="text-xs">
            {cloudSyncProvider === 'webdav' ? '用户名' : 'Access Key ID'}
          </Label>
          <Input
            id="cloud-sync-username"
            value={syncUsernameDraft}
            placeholder={
              cloudSyncProvider === 'webdav'
                ? 'name@example.com'
                : 'Access Key ID'
            }
            autoComplete="off"
            spellCheck={false}
            className={cloudSyncProvider === 's3' ? 'font-mono text-xs' : 'text-xs'}
            onChange={(e) => {
              setSyncUsernameDraft(e.target.value);
              setSyncError(null);
            }}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="cloud-sync-path" className="text-xs">
            {cloudSyncProvider === 'webdav' ? '同步路径' : '对象路径'}
          </Label>
          <Input
            id="cloud-sync-path"
            value={syncPathDraft}
            placeholder={CLOUD_SYNC_DEFAULT_PATH}
            autoComplete="off"
            spellCheck={false}
            className="font-mono text-xs"
            onChange={(e) => {
              setSyncPathDraft(e.target.value);
              setSyncError(null);
            }}
          />
        </div>

        <div className="space-y-1.5 sm:col-span-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Label htmlFor="cloud-sync-remote-secret" className="text-xs">
                {cloudSyncProvider === 'webdav' ? '应用密码' : 'Secret Access Key'}
              </Label>
              {secretStatus.hasRemoteSecret && (
                <span
                  data-testid="cloud-sync-secret-badge"
                  className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400"
                >
                  <CheckCircle2Icon className="size-3" />
                  已配置
                </span>
              )}
            </div>
            {secretStatus.hasRemoteSecret && (
              <button
                type="button"
                disabled={savingSyncConfig || syncingNow}
                onClick={() => void handleClearStoredSecret('remoteSecret')}
                className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-destructive"
              >
                <Trash2Icon className="size-3" />
                清除已存凭据
              </button>
            )}
          </div>
          <div className="relative">
            <Input
              id="cloud-sync-remote-secret"
              type={showRemoteSecret ? 'text' : 'password'}
              value={remoteSecretInput}
              placeholder={
                secretStatus.hasRemoteSecret
                  ? '已安全存入本机凭据库（留空保持不变，输入新值可覆盖）'
                  : cloudSyncProvider === 'webdav'
                    ? '输入 WebDAV 应用专用密码'
                    : '输入 S3 Secret Access Key'
              }
              autoComplete="new-password"
              spellCheck={false}
              className="pr-10 font-mono text-xs"
              onChange={(e) => {
                setRemoteSecretInput(e.target.value);
                setSyncError(null);
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={showRemoteSecret ? '隐藏访问密码' : '显示访问密码'}
              className="absolute top-1/2 right-1 size-7 -translate-y-1/2"
              onClick={() => setShowRemoteSecret((prev) => !prev)}
            >
              {showRemoteSecret ? (
                <EyeOffIcon className="size-3.5" />
              ) : (
                <EyeIcon className="size-3.5" />
              )}
            </Button>
          </div>
          <p className="text-[11px] text-muted-foreground">
            凭据仅通过本机安全存储（Keyring）保存，绝不写入浏览器 localStorage。
          </p>
        </div>
      </div>

      <CloudSyncEncryptionPanel
        encryptEnabled={cloudSyncEncryptEnabled}
        includeApiKeys={cloudSyncIncludeApiKeys}
        canEnableApiKeySync={canEnableApiKeySync}
        hasPassphrase={secretStatus.hasPassphrase}
        passphraseInput={passphraseInput}
        passphraseTooShort={passphraseTooShort}
        showPassphrase={showPassphrase}
        busy={savingSyncConfig || syncingNow}
        onToggleEncrypt={handleToggleEncrypt}
        onToggleIncludeApiKeys={handleToggleIncludeApiKeys}
        onPassphraseChange={handlePassphraseChange}
        onToggleShowPassphrase={() => setShowPassphrase((prev) => !prev)}
        onClearPassphrase={() => void handleClearStoredSecret('passphrase')}
      />

      {/* Auto-Sync Schedule */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-background/70 px-3.5 py-3">
        <div className="flex items-center gap-3">
          <Switch
            id="cloud-sync-enabled-switch"
            aria-label="启用自动同步"
            checked={cloudSyncEnabled}
            onCheckedChange={handleToggleAutoSync}
          />
          <div className="space-y-0.5">
            <Label
              htmlFor="cloud-sync-enabled-switch"
              className="text-xs font-medium"
            >
              启用自动同步
            </Label>
            <p className="text-[11px] text-muted-foreground">
              启动应用后静默拉取合并，并按以下周期自动后台增量同步
            </p>
          </div>
        </div>

        <div
          role="group"
          aria-label="自动同步间隔"
          className="flex items-center gap-1.5"
        >
          {CLOUD_SYNC_INTERVAL_OPTIONS.map((mins) => {
            const active = cloudSyncAutoIntervalMins === mins;
            return (
              <button
                key={mins}
                type="button"
                aria-pressed={active}
                onClick={() => handleSelectInterval(mins)}
                className={cn(
                  'rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors tabular-nums',
                  active
                    ? 'border-primary bg-primary/10 text-primary ring-1 ring-primary/20'
                    : 'border-border bg-card text-foreground hover:bg-muted/60',
                )}
              >
                {mins} 分钟
              </button>
            );
          })}
        </div>
      </div>

      {/* Action Buttons */}
      <div className="flex flex-wrap items-center gap-2.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={actionBusy}
          onClick={() => void handleSaveCloudSync()}
        >
          {savingSyncConfig ? <Spinner size="sm" /> : <SaveIcon className="size-3.5" />}
          保存配置
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={actionBusy}
          onClick={() => void handleTestCloudSync()}
        >
          {testingSync ? <Spinner size="sm" /> : <PlayIcon className="size-3.5" />}
          测试连接
        </Button>

        <Button
          type="button"
          size="sm"
          disabled={actionBusy}
          onClick={() => void handleSyncNow()}
        >
          {syncingNow ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3.5" />}
          立即同步
        </Button>
      </div>

      {/* Connection Test Result */}
      {syncTestResult && syncTestResult.ok && (
        <div
          role="status"
          data-testid="cloud-sync-test-result"
          className="flex items-center gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300 tabular-nums"
        >
          <CheckCircle2Icon className="size-4 shrink-0" />
          <span>
            连接正常 · {syncTestResult.latencyMs}ms ·{' '}
            {syncTestResult.remoteExists
              ? '云端已有同步快照'
              : '云端尚无快照（首次同步将自动创建）'}
            {syncTestResult.message ? `（${syncTestResult.message}）` : ''}
          </span>
        </div>
      )}

      {/* Sync Result / Last Status */}
      {(syncNotice || cloudSyncLastStatus) && !syncError && (
        <div
          role="status"
          data-testid="cloud-sync-status"
          className={cn(
            'flex items-center gap-2 rounded-lg border px-3 py-2 text-xs',
            !syncNotice && cloudSyncLastStatus?.includes('失败')
              ? 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
              : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
          )}
        >
          {!syncNotice && cloudSyncLastStatus?.includes('失败') ? (
            <AlertCircleIcon className="size-4 shrink-0" />
          ) : (
            <CheckCircle2Icon className="size-4 shrink-0" />
          )}
          <span>{syncNotice ?? cloudSyncLastStatus}</span>
        </div>
      )}

      {syncError && (
        <div
          role="alert"
          data-testid="cloud-sync-error"
          className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
          <span className="break-all">{syncError}</span>
        </div>
      )}
    </section>
  );
}
