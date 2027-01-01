import { useEffect, useMemo, useState } from 'react';
import {
  BellRingIcon,
  CheckCircle2Icon,
  ClockIcon,
  FileSearchIcon,
  GlobeIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  SmartphoneIcon,
  SquareIcon,
  Trash2Icon,
  WebhookIcon,
  XCircleIcon,
} from 'lucide-react';

import {
  IM_PLATFORM_SPECS,
  parseAllowedChatIds,
} from '@/lib/v4/im-bridge';
import type {
  EventTriggerKind,
  ImChannel,
  ImConnectionStatus,
  ImPlatform,
} from '@/lib/v4/types';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useImBridgeStore } from '@/stores/v4Workstation';

import { Badge } from '@/components/ui/badge';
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
import { Textarea } from '@/components/ui/textarea';

type ImBridgeTab = 'channels' | 'triggers' | 'approvals';

const ALL_IM_PLATFORMS: readonly ImPlatform[] = [
  'feishu',
  'dingtalk',
  'telegram',
  'discord',
  'wecom',
];

function getStatusBadgeClass(status: ImConnectionStatus): string {
  switch (status) {
    case 'connected':
      return 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';
    case 'connecting':
    case 'backoff_retry':
      return 'border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300';
    case 'error':
      return 'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300';
    default:
      return 'border-border bg-muted text-muted-foreground';
  }
}

function getTriggerKindIcon(kind: EventTriggerKind) {
  switch (kind) {
    case 'file_watch':
      return FileSearchIcon;
    case 'web_diff':
      return GlobeIcon;
    case 'webhook':
      return WebhookIcon;
    case 'cron':
    default:
      return ClockIcon;
  }
}

function formatDateTime(ts: number | null | undefined): string {
  if (!ts) return '尚未触发';
  try {
    return new Date(ts).toLocaleString([], {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

/**
 * Pillar 2: 7×24 Event Triggers & Zero-Server IM Remote Bridge View
 *
 * - 零公网原生出站长连接通道（飞书 WS / 钉钉 Stream / Telegram / Discord / 企微）
 * - 事件触发器管理（文件监控 / 网页 DOM Diff / Webhook / Cron + Run Now）
 * - 手机端高危操作幂等审批队列（Approve / Reject）
 */
export function ImBridgeView() {
  const { t, resolvedLocale } = useI18n();

  const loading = useImBridgeStore((s) => s.loading);
  const error = useImBridgeStore((s) => s.error);
  const channels = useImBridgeStore((s) => s.channels);
  const triggers = useImBridgeStore((s) => s.triggers);
  const approvals = useImBridgeStore((s) => s.approvals);
  const lastTestResult = useImBridgeStore((s) => s.lastTestResult);
  const lastTriggerRun = useImBridgeStore((s) => s.lastTriggerRun);

  const hydrate = useImBridgeStore((s) => s.hydrate);
  const upsertChannel = useImBridgeStore((s) => s.upsertChannel);
  const removeChannel = useImBridgeStore((s) => s.removeChannel);
  const testChannel = useImBridgeStore((s) => s.testChannel);
  const startChannel = useImBridgeStore((s) => s.startChannel);
  const stopChannel = useImBridgeStore((s) => s.stopChannel);
  const upsertTrigger = useImBridgeStore((s) => s.upsertTrigger);
  const removeTrigger = useImBridgeStore((s) => s.removeTrigger);
  const runTriggerNow = useImBridgeStore((s) => s.runTriggerNow);
  const resolveApproval = useImBridgeStore((s) => s.resolveApproval);

  const [activeTab, setActiveTab] = useState<ImBridgeTab>('channels');
  const [channelDialogOpen, setChannelDialogOpen] = useState(false);
  const [triggerDialogOpen, setTriggerDialogOpen] = useState(false);

  // Channel modal state
  const [editingChannelId, setEditingChannelId] = useState<string | undefined>(
    undefined,
  );
  const [chPlatform, setChPlatform] = useState<ImPlatform>('feishu');
  const [chName, setChName] = useState('');
  const [chConfig, setChConfig] = useState<Record<string, string>>({});
  const [chAllowedChats, setChAllowedChats] = useState('');

  // Trigger modal state
  const [trName, setTrName] = useState('');
  const [trKind, setTrKind] = useState<EventTriggerKind>('web_diff');
  const [trTarget, setTrTarget] = useState('');
  const [trGoal, setTrGoal] = useState('');

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  const pendingApprovals = useMemo(
    () => approvals.filter((a) => a.status === 'pending'),
    [approvals],
  );
  const connectedCount = useMemo(
    () => channels.filter((c) => c.status === 'connected').length,
    [channels],
  );

  const openNewChannelModal = (platform: ImPlatform = 'feishu') => {
    const spec = IM_PLATFORM_SPECS[platform];
    setEditingChannelId(undefined);
    setChPlatform(platform);
    setChName(resolvedLocale === 'en-US' ? spec.labelEn : spec.labelZh);
    setChConfig({});
    setChAllowedChats('');
    setChannelDialogOpen(true);
  };

  const openEditChannelModal = (ch: ImChannel) => {
    setEditingChannelId(ch.id);
    setChPlatform(ch.platform);
    setChName(ch.name);
    setChConfig({ ...ch.config });
    setChAllowedChats(ch.allowedChatIds.join(', '));
    setChannelDialogOpen(true);
  };

  const handleSaveChannel = async () => {
    const name = chName.trim();
    if (!name) return;
    await upsertChannel({
      id: editingChannelId,
      platform: chPlatform,
      name,
      config: chConfig,
      allowedChatIds: parseAllowedChatIds(chAllowedChats),
      enabled: true,
    });
    setChannelDialogOpen(false);
  };

  const handleSaveTrigger = async () => {
    const name = trName.trim();
    const goal = trGoal.trim();
    if (!name || !goal) return;
    const config: Record<string, unknown> =
      trKind === 'file_watch'
        ? { path: trTarget.trim() || './src' }
        : trKind === 'web_diff'
          ? { url: trTarget.trim() || 'https://example.com/pricing' }
          : trKind === 'webhook'
            ? { path: trTarget.trim() || '/hooks/claw-event' }
            : { cronExpr: trTarget.trim() || '0 9 * * *' };

    await upsertTrigger({
      name,
      kind: trKind,
      config,
      missionTemplateGoal: goal,
      enabled: true,
    });
    setTriggerDialogOpen(false);
    setTrName('');
    setTrTarget('');
    setTrGoal('');
  };

  const currentSpec = IM_PLATFORM_SPECS[chPlatform];

  return (
    <div
      data-testid="im-bridge-view"
      className="flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground"
    >
      {/* Header */}
      <header className="shrink-0 space-y-3 border-b border-border bg-background px-6 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <SmartphoneIcon className="size-4.5 text-primary" />
              <h1 className="text-base font-semibold">{t('imBridge.title')}</h1>
              <Badge variant="secondary" className="text-[11px] tabular-nums">
                {connectedCount}/{channels.length} 在线
              </Badge>
              {pendingApprovals.length > 0 && (
                <Badge
                  variant="outline"
                  className="border-amber-500/40 bg-amber-500/12 text-[11px] text-amber-700 dark:text-amber-300"
                >
                  {pendingApprovals.length} 待审批
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {t('imBridge.subtitle')}
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void hydrate()}
              className="h-8 gap-1.5 text-xs"
            >
              <RefreshCwIcon
                className={cn('size-3.5', loading && 'animate-spin')}
              />
              刷新
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="im-add-trigger-btn"
              onClick={() => setTriggerDialogOpen(true)}
              className="h-8 gap-1.5 text-xs"
            >
              <PlusIcon className="size-3.5" />
              {t('imBridge.addTrigger')}
            </Button>
            <Button
              type="button"
              size="sm"
              data-testid="im-add-channel-btn"
              onClick={() => openNewChannelModal('feishu')}
              className="h-8 gap-1.5 text-xs"
            >
              <PlusIcon className="size-3.5" />
              {t('imBridge.addChannel')}
            </Button>
          </div>
        </div>

        {/* Tab Bar */}
        <div
          role="tablist"
          aria-label="IM 遥控与事件触发视图"
          className="inline-flex shrink-0 rounded-lg border border-border bg-surface-subtle p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'channels'}
            data-testid="tab-im-channels"
            onClick={() => setActiveTab('channels')}
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              activeTab === 'channels'
                ? 'bg-primary text-primary-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <SmartphoneIcon className="size-3.5" />
            {t('imBridge.tabChannels')} ({channels.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'triggers'}
            data-testid="tab-im-triggers"
            onClick={() => setActiveTab('triggers')}
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              activeTab === 'triggers'
                ? 'bg-primary text-primary-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <BellRingIcon className="size-3.5" />
            {t('imBridge.tabTriggers')} ({triggers.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'approvals'}
            data-testid="tab-im-approvals"
            onClick={() => setActiveTab('approvals')}
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              activeTab === 'approvals'
                ? 'bg-primary text-primary-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <ShieldAlertIcon className="size-3.5" />
            {t('imBridge.tabApprovals')} ({pendingApprovals.length})
          </button>
        </div>
      </header>

      {error && (
        <div className="shrink-0 border-b border-rose-500/30 bg-rose-500/10 px-6 py-2 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        {activeTab === 'channels' && (
          <div className="mx-auto max-w-6xl space-y-5">
            {/* Quick-Add 5 Platform Presets Strip */}
            <div className="flex flex-wrap items-center gap-2">
              {ALL_IM_PLATFORMS.map((platform) => {
                const spec = IM_PLATFORM_SPECS[platform];
                return (
                  <button
                    key={platform}
                    type="button"
                    onClick={() => openNewChannelModal(platform)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-primary/45 hover:bg-surface-subtle"
                  >
                    <span>
                      {resolvedLocale === 'en-US' ? spec.labelEn : spec.labelZh}
                    </span>
                    <Badge variant="secondary" className="text-[10px]">
                      {spec.zeroServer ? 'Zero-Server' : 'Webhook'}
                    </Badge>
                  </button>
                );
              })}
            </div>

            {lastTestResult && (
              <div
                data-testid="im-test-result"
                className={cn(
                  'flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs',
                  lastTestResult.ok
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300',
                )}
              >
                <span>
                  [{lastTestResult.platform}] {lastTestResult.message}
                  {lastTestResult.botIdentity
                    ? ` · ${lastTestResult.botIdentity}`
                    : ''}
                </span>
                <span className="font-mono tabular-nums">
                  {lastTestResult.latencyMs}ms
                </span>
              </div>
            )}

            {/* Channel Cards */}
            <div className="grid gap-4 md:grid-cols-2">
              {channels.map((ch) => {
                const spec = IM_PLATFORM_SPECS[ch.platform];
                const isConnected = ch.status === 'connected';
                return (
                  <div
                    key={ch.id}
                    data-testid={`im-channel-card-${ch.id}`}
                    className="flex min-w-0 flex-col justify-between gap-3 overflow-hidden rounded-xl border border-border bg-card p-4 shadow-2xs"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <h3 className="truncate text-sm font-semibold">
                              {ch.name}
                            </h3>
                            <Badge
                              variant="outline"
                              className={cn(
                                'shrink-0 text-[10px] uppercase',
                                getStatusBadgeClass(ch.status),
                              )}
                            >
                              {ch.status}
                            </Badge>
                          </div>
                          <p className="mt-0.5 text-[11px] text-muted-foreground">
                            {spec.transportMode} ·{' '}
                            {spec.zeroServer ? '零公网出站长连接' : 'Webhook 中转'}
                          </p>
                        </div>

                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-label={`删除通道 ${ch.name}`}
                          onClick={() => void removeChannel(ch.id)}
                          className="size-7 shrink-0 p-0 text-muted-foreground hover:text-destructive"
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      </div>

                      {/* allowed_chat_ids */}
                      <div className="space-y-1 rounded-lg border border-border/70 bg-surface-subtle/50 p-2.5">
                        <div className="text-[10.5px] font-medium text-muted-foreground">
                          {t('imBridge.allowedChats')}
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {ch.allowedChatIds.length === 0 ? (
                            <span className="text-[11px] text-amber-600 dark:text-amber-400">
                              未配置白名单会话（将拒绝所有入站指令）
                            </span>
                          ) : (
                            ch.allowedChatIds.map((chatId) => (
                              <Badge
                                key={chatId}
                                variant="secondary"
                                className="font-mono text-[10px]"
                              >
                                {chatId}
                              </Badge>
                            ))
                          )}
                        </div>
                      </div>

                      {ch.lastError && (
                        <div className="text-[11px] text-rose-600 dark:text-rose-400">
                          {ch.lastError}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => openEditChannelModal(ch)}
                        className="h-7 px-2 text-xs"
                      >
                        编辑配置
                      </Button>

                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void testChannel(ch.id)}
                          className="h-7 px-2.5 text-xs"
                        >
                          {t('imBridge.test')}
                        </Button>
                        {isConnected ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => void stopChannel(ch.id)}
                            className="h-7 gap-1 border-rose-500/35 px-2.5 text-xs text-rose-700 hover:bg-rose-500/10 dark:text-rose-300"
                          >
                            <SquareIcon className="size-3" />
                            {t('imBridge.stop')}
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => void startChannel(ch.id)}
                            className="h-7 gap-1 px-2.5 text-xs"
                          >
                            <PlayIcon className="size-3" />
                            {t('imBridge.connect')}
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'triggers' && (
          <div className="mx-auto max-w-6xl space-y-4">
            {lastTriggerRun && (
              <div
                data-testid="im-trigger-run-result"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/35 bg-primary/10 px-4 py-2.5 text-xs text-foreground"
              >
                <span className="font-medium">{lastTriggerRun.summary}</span>
                <Badge variant="secondary" className="font-mono text-[10px]">
                  {lastTriggerRun.changed ? 'CHANGED · FIRED' : 'NO CHANGE'}
                </Badge>
              </div>
            )}

            <div className="grid gap-3.5 md:grid-cols-2">
              {triggers.map((trigger) => {
                const KindIcon = getTriggerKindIcon(trigger.kind);
                return (
                  <div
                    key={trigger.id}
                    data-testid={`event-trigger-card-${trigger.id}`}
                    className="flex min-w-0 flex-col justify-between gap-3 overflow-hidden rounded-xl border border-border bg-card p-4 shadow-2xs"
                  >
                    <div className="min-w-0 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <KindIcon className="size-4 shrink-0 text-primary" />
                          <h3 className="truncate text-sm font-semibold">
                            {trigger.name}
                          </h3>
                        </div>
                        <Badge
                          variant="outline"
                          className="shrink-0 font-mono text-[10px]"
                        >
                          {trigger.kind}
                        </Badge>
                      </div>

                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {trigger.missionTemplateGoal}
                      </p>

                      <div className="min-w-0 max-w-full overflow-x-auto rounded-lg border border-border/70 bg-surface-subtle/50 px-2.5 py-1.5 font-mono text-[10.5px] break-all whitespace-pre-wrap text-muted-foreground">
                        {JSON.stringify(trigger.config)}
                      </div>

                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                        <span>
                          上次触发：{formatDateTime(trigger.lastFiredAt)}
                        </span>
                        {trigger.lastHash && (
                          <span className="font-mono">
                            hash: {trigger.lastHash.slice(0, 12)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-3">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={`删除触发器 ${trigger.name}`}
                        onClick={() => void removeTrigger(trigger.id)}
                        className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid={`trigger-run-now-${trigger.id}`}
                        onClick={() => void runTriggerNow(trigger.id)}
                        className="h-7 gap-1.5 px-3 text-xs"
                      >
                        <PlayIcon className="size-3" />
                        {t('imBridge.runNow')}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'approvals' && (
          <div className="mx-auto max-w-4xl space-y-3">
            {approvals.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border bg-card/50 py-12 text-center text-xs text-muted-foreground">
                当前暂无手机 IM 远程审批请求。
              </div>
            ) : (
              approvals.map((appr) => {
                const isPending = appr.status === 'pending';
                return (
                  <div
                    key={appr.id}
                    data-testid={`im-approval-card-${appr.id}`}
                    className={cn(
                      'space-y-3 rounded-xl border p-4 shadow-2xs',
                      isPending
                        ? 'border-amber-500/45 bg-amber-500/8'
                        : 'border-border bg-card',
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <ShieldAlertIcon
                            className={cn(
                              'size-4',
                              isPending
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-muted-foreground',
                            )}
                          />
                          <h3 className="text-sm font-semibold">{appr.title}</h3>
                          <Badge
                            variant="outline"
                            className="font-mono text-[10px] uppercase"
                          >
                            {appr.risk}
                          </Badge>
                          <Badge
                            variant={
                              appr.status === 'approved'
                                ? 'secondary'
                                : appr.status === 'rejected'
                                  ? 'destructive'
                                  : 'outline'
                            }
                            className="text-[10px] uppercase"
                          >
                            {appr.status}
                          </Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {appr.summary}
                        </p>
                      </div>

                      <div className="text-right font-mono text-[10px] text-muted-foreground">
                        <div>tool: {appr.toolName}</div>
                        <div>chat: {appr.chatId}</div>
                        <div>key: {appr.idempotencyKey}</div>
                      </div>
                    </div>

                    {isPending && (
                      <div className="flex items-center justify-end gap-2 border-t border-border/60 pt-2.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-testid={`im-approval-reject-${appr.id}`}
                          onClick={() =>
                            void resolveApproval(appr.id, 'rejected', 'desktop-ui')
                          }
                          className="h-7.5 gap-1.5 border-rose-500/35 px-3 text-xs text-rose-700 hover:bg-rose-500/10 dark:text-rose-300"
                        >
                          <XCircleIcon className="size-3.5" />
                          {t('imBridge.reject')}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          data-testid={`im-approval-approve-${appr.id}`}
                          onClick={() =>
                            void resolveApproval(appr.id, 'approved', 'desktop-ui')
                          }
                          className="h-7.5 gap-1.5 px-3 text-xs"
                        >
                          <CheckCircle2Icon className="size-3.5" />
                          {t('imBridge.approve')}
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Add / Edit IM Channel Dialog */}
      <Dialog open={channelDialogOpen} onOpenChange={setChannelDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('imBridge.addChannel')}</DialogTitle>
            <DialogDescription className="text-xs">
              密钥字段将在 Tauri Rust 端经 AES-256-GCM 静态加密存储，仅放行配对的
              allowed_chat_ids。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-1">
            <div className="space-y-1">
              <Label htmlFor="im-platform-select" className="text-xs">
                IM 平台
              </Label>
              <select
                id="im-platform-select"
                value={chPlatform}
                onChange={(e) => {
                  const next = e.target.value as ImPlatform;
                  setChPlatform(next);
                  setChConfig({});
                }}
                className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs"
              >
                {ALL_IM_PLATFORMS.map((p) => (
                  <option key={p} value={p}>
                    {IM_PLATFORM_SPECS[p].labelZh}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="im-channel-name" className="text-xs">
                通道名称
              </Label>
              <Input
                id="im-channel-name"
                value={chName}
                onChange={(e) => setChName(e.target.value)}
                placeholder="例如：研发值守飞书机器人"
                className="h-8 text-xs"
              />
            </div>

            {currentSpec.fields.map((field) => (
              <div key={field.key} className="space-y-1">
                <Label htmlFor={`im-field-${field.key}`} className="text-xs">
                  {field.labelZh}
                </Label>
                <Input
                  id={`im-field-${field.key}`}
                  type={field.secret ? 'password' : 'text'}
                  value={chConfig[field.key] ?? ''}
                  onChange={(e) =>
                    setChConfig((prev) => ({
                      ...prev,
                      [field.key]: e.target.value,
                    }))
                  }
                  placeholder={field.placeholder}
                  className="h-8 font-mono text-xs"
                />
              </div>
            ))}

            <div className="space-y-1">
              <Label htmlFor="im-allowed-chats" className="text-xs">
                {t('imBridge.allowedChats')}
              </Label>
              <Input
                id="im-allowed-chats"
                value={chAllowedChats}
                onChange={(e) => setChAllowedChats(e.target.value)}
                placeholder="oc_xxx, ou_yyy（逗号分隔）"
                className="h-8 font-mono text-xs"
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setChannelDialogOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!chName.trim()}
              onClick={() => void handleSaveChannel()}
            >
              保存通道
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Event Trigger Dialog */}
      <Dialog open={triggerDialogOpen} onOpenChange={setTriggerDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('imBridge.addTrigger')}</DialogTitle>
            <DialogDescription className="text-xs">
              支持文件变更监控、网页 DOM Diff、Webhook 入站与 Cron 周期触发 AGI
              任务。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-1">
            <div className="space-y-1">
              <Label htmlFor="tr-name" className="text-xs">
                触发器名称
              </Label>
              <Input
                id="tr-name"
                value={trName}
                onChange={(e) => setTrName(e.target.value)}
                placeholder="例如：竞品定价页监控"
                className="h-8 text-xs"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="tr-kind" className="text-xs">
                触发类型
              </Label>
              <select
                id="tr-kind"
                value={trKind}
                onChange={(e) => setTrKind(e.target.value as EventTriggerKind)}
                className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs"
              >
                <option value="web_diff">Web Diff（网页变更哈希监控）</option>
                <option value="file_watch">File Watch（本地文件监听）</option>
                <option value="webhook">Webhook（本机回调触发）</option>
                <option value="cron">Cron（定时周期任务）</option>
              </select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="tr-target" className="text-xs">
                {trKind === 'file_watch'
                  ? '监听路径'
                  : trKind === 'web_diff'
                    ? '目标 URL'
                    : trKind === 'webhook'
                      ? 'Webhook 路径'
                      : 'Cron 表达式'}
              </Label>
              <Input
                id="tr-target"
                value={trTarget}
                onChange={(e) => setTrTarget(e.target.value)}
                placeholder={
                  trKind === 'file_watch'
                    ? './src/api'
                    : trKind === 'web_diff'
                      ? 'https://example.com/pricing'
                      : trKind === 'webhook'
                        ? '/hooks/deploy-alert'
                        : '0 9 * * 1-5'
                }
                className="h-8 font-mono text-xs"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="tr-goal" className="text-xs">
                触发后执行的 AGI 任务目标
              </Label>
              <Textarea
                id="tr-goal"
                rows={3}
                value={trGoal}
                onChange={(e) => setTrGoal(e.target.value)}
                placeholder="例如：对比最新变更并生成摘要卡片推送至飞书群"
                className="text-xs"
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setTriggerDialogOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!trName.trim() || !trGoal.trim()}
              onClick={() => void handleSaveTrigger()}
            >
              保存触发器
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
