import {
  EyeIcon,
  EyeOffIcon,
  KeyRoundIcon,
  LockIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  Trash2Icon,
} from 'lucide-react';

import { CLOUD_SYNC_MIN_PASSPHRASE_LENGTH } from '@/lib/cloud-sync';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

export interface CloudSyncEncryptionPanelProps {
  encryptEnabled: boolean;
  includeApiKeys: boolean;
  canEnableApiKeySync: boolean;
  hasPassphrase: boolean;
  passphraseInput: string;
  passphraseTooShort: boolean;
  showPassphrase: boolean;
  busy: boolean;
  onToggleEncrypt: (enabled: boolean) => void;
  onToggleIncludeApiKeys: (enabled: boolean) => void;
  onPassphraseChange: (value: string) => void;
  onToggleShowPassphrase: () => void;
  onClearPassphrase: () => void;
}

/**
 * Renders the AES-256-GCM end-to-end encryption toggle, passphrase input, and
 * encrypted-only API key sync guard within CloudSyncCard.
 */
export function CloudSyncEncryptionPanel({
  encryptEnabled,
  includeApiKeys,
  canEnableApiKeySync,
  hasPassphrase,
  passphraseInput,
  passphraseTooShort,
  showPassphrase,
  busy,
  onToggleEncrypt,
  onToggleIncludeApiKeys,
  onPassphraseChange,
  onToggleShowPassphrase,
  onClearPassphrase,
}: CloudSyncEncryptionPanelProps) {
  return (
    <div className="space-y-3.5 rounded-xl border bg-surface-subtle/60 p-4">
      <div className="flex items-center gap-2">
        <LockIcon className="size-3.5 text-primary" />
        <span className="text-xs font-semibold text-foreground">
          端到端安全与加密策略
        </span>
      </div>

      <div className="flex items-start justify-between gap-4">
        <div className="space-y-0.5">
          <Label
            htmlFor="cloud-sync-encrypt-switch"
            className="text-xs font-medium"
          >
            端到端客户端加密（AES-256-GCM）
          </Label>
          <p className="text-[11px] text-muted-foreground">
            上传前由本机 Rust 引擎以 PBKDF2-SHA256 + AES-256-GCM 加密，云端服务商无法读取任何对话或记忆内容。
          </p>
        </div>
        <Switch
          id="cloud-sync-encrypt-switch"
          aria-label="端到端客户端加密（AES-256-GCM）"
          checked={encryptEnabled}
          onCheckedChange={onToggleEncrypt}
        />
      </div>

      {encryptEnabled && (
        <div className="space-y-1.5 border-t border-border/60 pt-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Label htmlFor="cloud-sync-passphrase" className="text-xs">
                加密口令
              </Label>
              {hasPassphrase && (
                <span
                  data-testid="cloud-sync-passphrase-badge"
                  className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400"
                >
                  <ShieldCheckIcon className="size-3" />
                  已配置
                </span>
              )}
            </div>
            {hasPassphrase && (
              <button
                type="button"
                disabled={busy}
                onClick={onClearPassphrase}
                className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-destructive"
              >
                <Trash2Icon className="size-3" />
                清除口令
              </button>
            )}
          </div>
          <div className="relative">
            <Input
              id="cloud-sync-passphrase"
              type={showPassphrase ? 'text' : 'password'}
              value={passphraseInput}
              placeholder={
                hasPassphrase
                  ? '已安全配置加密口令（留空保持不变，输入新口令可更换）'
                  : '输入至少 6 位自定义加密口令'
              }
              autoComplete="new-password"
              spellCheck={false}
              className="pr-10 font-mono text-xs"
              onChange={(e) => onPassphraseChange(e.target.value)}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={showPassphrase ? '隐藏加密口令' : '显示加密口令'}
              className="absolute top-1/2 right-1 size-7 -translate-y-1/2"
              onClick={onToggleShowPassphrase}
            >
              {showPassphrase ? (
                <EyeOffIcon className="size-3.5" />
              ) : (
                <EyeIcon className="size-3.5" />
              )}
            </Button>
          </div>
          {passphraseTooShort ? (
            <p className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
              加密口令至少需要 {CLOUD_SYNC_MIN_PASSPHRASE_LENGTH} 位字符。
            </p>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              至少 6 位字符；换设备时输入同一口令即可解密（口令不会上传云端，请妥善牢记）。
            </p>
          )}
        </div>
      )}

      <div className="space-y-2 border-t border-border/60 pt-3">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-2">
            <KeyRoundIcon className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="space-y-0.5">
              <Label
                htmlFor="cloud-sync-include-keys-switch"
                className="text-xs font-medium"
              >
                同步 API Key（仅加密态允许）
              </Label>
              <p className="text-[11px] text-muted-foreground">
                默认关闭；启用后会在 AES-256-GCM 加密封装内同步各模型与搜索服务的 API Key（绝不同步云同步自身密码与口令）。
              </p>
            </div>
          </div>
          <Switch
            id="cloud-sync-include-keys-switch"
            aria-label="同步 API Key（仅加密态允许）"
            disabled={!canEnableApiKeySync}
            checked={canEnableApiKeySync && includeApiKeys}
            onCheckedChange={onToggleIncludeApiKeys}
          />
        </div>

        {!canEnableApiKeySync && (
          <div
            data-testid="cloud-sync-apikeys-guard-hint"
            className="flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300"
          >
            <ShieldAlertIcon className="size-3.5 shrink-0" />
            <span>
              安全提示：必须先开启「端到端客户端加密（AES-256-GCM）」并设置至少 6 位加密口令，才能启用 API Key 同步。
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
