import { useEffect, useState } from 'react';
import {
  ActivityIcon,
  CameraIcon,
  EyeIcon,
  LockIcon,
  MicIcon,
  MicOffIcon,
  MonitorIcon,
  PlusIcon,
  RadioIcon,
  RefreshCwIcon,
  SendIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
  SparklesIcon,
} from 'lucide-react';

import { isBlockedSecurityApp } from '@/lib/v4/computer-use';
import type {
  DesktopAppPolicyDecision,
  DesktopUiNode,
  JarvisVoiceMode,
} from '@/lib/v4/types';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useJarvisStore } from '@/stores/v4Workstation';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';

export interface JarvisOverlayProps {
  open: boolean;
  onClose: () => void;
}

function flattenUiNodes(
  nodes: readonly DesktopUiNode[],
  depth = 0,
): Array<{ node: DesktopUiNode; depth: number }> {
  const result: Array<{ node: DesktopUiNode; depth: number }> = [];
  for (const node of nodes) {
    result.push({ node, depth });
    if (node.children && node.children.length > 0) {
      result.push(...flattenUiNodes(node.children, depth + 1));
    }
  }
  return result;
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

const VOICE_STATE_TONE: Record<string, string> = {
  idle: 'border-border bg-muted text-muted-foreground',
  connecting: 'border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  listening:
    'border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  thinking:
    'border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300',
  speaking: 'border-primary/40 bg-primary/12 text-primary',
  error: 'border-rose-500/40 bg-rose-500/12 text-rose-700 dark:text-rose-300',
  stopped: 'border-border bg-muted text-muted-foreground',
};

/**
 * Pillar 1: Jarvis Live Screen & Dual-Mode Voice Overlay
 *
 * 懒加载挂载，零静态依赖进入主包：
 * - 双模全双工语音（Realtime WebSocket / Local VAD+STT+TTS 自动降级）
 * - 实时桌面截屏预览 + 原生无障碍 UI 树（AX/UIA/AT-SPI）元素检查器
 * - 分应用沙箱权限表（allow / ask / deny，硬拦截密码管理器与系统安全弹窗）
 * - OS 操控审计日志 + 醒目红色一键急停（Emergency Kill-Switch）
 */
export function JarvisOverlay({ open, onClose }: JarvisOverlayProps) {
  const { t } = useI18n();

  const loading = useJarvisStore((s) => s.loading);
  const error = useJarvisStore((s) => s.error);
  const voiceMode = useJarvisStore((s) => s.voiceMode);
  const voiceState = useJarvisStore((s) => s.voiceState);
  const audioLevel = useJarvisStore((s) => s.audioLevel);
  const lastTranscript = useJarvisStore((s) => s.lastTranscript);
  const lastAssistantReply = useJarvisStore((s) => s.lastAssistantReply);
  const killSwitch = useJarvisStore((s) => s.killSwitch);
  const windows = useJarvisStore((s) => s.windows);
  const screenCapture = useJarvisStore((s) => s.screenCapture);
  const uiTree = useJarvisStore((s) => s.uiTree);
  const policies = useJarvisStore((s) => s.policies);
  const actionLogs = useJarvisStore((s) => s.actionLogs);

  const hydrate = useJarvisStore((s) => s.hydrate);
  const refreshScreen = useJarvisStore((s) => s.refreshScreen);
  const refreshUiTree = useJarvisStore((s) => s.refreshUiTree);
  const performAction = useJarvisStore((s) => s.performAction);
  const triggerEmergencyStop = useJarvisStore((s) => s.triggerEmergencyStop);
  const setAppPolicy = useJarvisStore((s) => s.setAppPolicy);
  const setVoiceMode = useJarvisStore((s) => s.setVoiceMode);
  const startVoiceSession = useJarvisStore((s) => s.startVoiceSession);
  const stopVoiceSession = useJarvisStore((s) => s.stopVoiceSession);
  const submitVoiceTranscript = useJarvisStore((s) => s.submitVoiceTranscript);

  const [utteranceDraft, setUtteranceDraft] = useState('');
  const [newAppId, setNewAppId] = useState('');
  const [newAppName, setNewAppName] = useState('');
  const [newAppDecision, setNewAppDecision] =
    useState<DesktopAppPolicyDecision>('ask');
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);

  useEffect(() => {
    if (open) {
      void hydrate();
    }
  }, [open, hydrate]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleGlobalKillSwitch = () => {
      void triggerEmergencyStop(true, 'Global hotkey (Cmd/Ctrl+Shift+Esc)');
    };
    window.addEventListener('claw:jarvis-kill-switch', handleGlobalKillSwitch);
    return () => {
      window.removeEventListener(
        'claw:jarvis-kill-switch',
        handleGlobalKillSwitch,
      );
    };
  }, [triggerEmergencyStop]);

  const isVoiceActive =
    voiceState === 'connecting' ||
    voiceState === 'listening' ||
    voiceState === 'thinking' ||
    voiceState === 'speaking';

  const flatNodes = uiTree ? flattenUiNodes(uiTree.nodes) : [];

  const handleToggleVoice = async () => {
    if (isVoiceActive) {
      stopVoiceSession('User stopped voice session');
      return;
    }
    await startVoiceSession({ mode: voiceMode });
  };

  const handleSwitchMode = async (mode: JarvisVoiceMode) => {
    await setVoiceMode(mode);
  };

  const handleSendUtterance = async () => {
    const text = utteranceDraft.trim();
    if (!text) return;
    setUtteranceDraft('');
    await submitVoiceTranscript(text);
  };

  const handleCapture = async () => {
    setCapturing(true);
    try {
      await refreshScreen();
    } finally {
      setCapturing(false);
    }
  };

  const handleInspectNodeClick = async (node: DesktopUiNode) => {
    const centerX = Math.round(node.x + node.width / 2);
    const centerY = Math.round(node.y + node.height / 2);
    const result = await performAction({
      action: 'click',
      appId: uiTree?.appId,
      appName: uiTree?.appName,
      x: centerX,
      y: centerY,
      elementId: node.id,
    });
    setActionFeedback(result.message);
  };

  const handleAddPolicy = async () => {
    const appId = newAppId.trim();
    const appName = newAppName.trim() || appId;
    if (!appId) return;
    await setAppPolicy(appId, appName, newAppDecision);
    setNewAppId('');
    setNewAppName('');
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        data-testid="jarvis-overlay"
        className="!flex max-h-[88vh] w-[96vw] max-w-5xl flex-col gap-0 overflow-hidden !bg-background p-0 opacity-100 shadow-2xl ring-1 ring-border sm:max-w-5xl dark:!bg-card"
      >
        {/* Top Header + Emergency Kill-Switch */}
        <DialogHeader className="flex shrink-0 flex-row flex-wrap items-center justify-between gap-3 border-b border-border bg-surface-subtle py-3.5 pr-12 pl-5 text-left">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-primary/25 bg-primary/10 text-primary">
              <RadioIcon
                className={cn('size-4.5', isVoiceActive && 'animate-pulse')}
              />
            </div>
            <div className="min-w-0">
              <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
                <span>{t('jarvis.title')}</span>
                <Badge
                  variant="outline"
                  className={cn(
                    'text-[10px] uppercase',
                    VOICE_STATE_TONE[voiceState] ?? VOICE_STATE_TONE.idle,
                  )}
                >
                  {voiceState}
                </Badge>
              </DialogTitle>
              <DialogDescription className="truncate text-xs">
                {t('jarvis.subtitle')}
              </DialogDescription>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="destructive"
              data-testid="jarvis-kill-switch-btn"
              onClick={() =>
                void triggerEmergencyStop(
                  !killSwitch.active,
                  killSwitch.active
                    ? 'Manual operator resume'
                    : 'Manual Emergency Kill-Switch pressed',
                )
              }
              className={cn(
                'h-8 gap-1.5 px-3 text-xs font-semibold shadow-sm',
                killSwitch.active
                  ? 'bg-rose-700 text-white ring-2 ring-rose-500/50 hover:bg-rose-800'
                  : 'bg-rose-600 text-white hover:bg-rose-700',
              )}
            >
              <ShieldOffIcon className="size-3.5" />
              <span>
                {killSwitch.active
                  ? t('jarvis.killSwitchActive')
                  : t('jarvis.killSwitch')}
              </span>
            </Button>
          </div>
        </DialogHeader>

        {/* Kill-Switch Active Alert Banner */}
        {killSwitch.active && (
          <div
            role="alert"
            data-testid="jarvis-kill-switch-banner"
            className="flex shrink-0 items-center justify-between gap-2 border-b border-rose-500/40 bg-rose-500/12 px-5 py-2 text-xs text-rose-700 dark:text-rose-300"
          >
            <div className="flex items-center gap-2 font-medium">
              <ShieldAlertIcon className="size-4 shrink-0" />
              <span>
                紧急急停已生效：已拦截所有桌面点击/输入/快捷键操控与语音会话。
                {killSwitch.reason ? `（原因：${killSwitch.reason}）` : ''}
              </span>
            </div>
            <kbd className="rounded border border-rose-500/35 bg-background/80 px-1.5 py-0.5 font-mono text-[10px]">
              ⌘⇧⎋
            </kbd>
          </div>
        )}

        {error && (
          <div className="shrink-0 border-b border-amber-500/30 bg-amber-500/10 px-5 py-2 text-xs text-amber-800 dark:text-amber-300">
            {error}
          </div>
        )}

        {/* Dual-Mode Voice Control Bar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-background px-5 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="语音引擎模式"
              className="inline-flex shrink-0 rounded-lg border border-border bg-surface-subtle p-0.5"
            >
              <button
                type="button"
                data-testid="jarvis-mode-realtime"
                aria-pressed={voiceMode === 'realtime'}
                onClick={() => void handleSwitchMode('realtime')}
                className={cn(
                  'whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  voiceMode === 'realtime'
                    ? 'bg-primary text-primary-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {t('jarvis.voiceModeRealtime')}
              </button>
              <button
                type="button"
                data-testid="jarvis-mode-vad"
                aria-pressed={voiceMode === 'vad_pipeline'}
                onClick={() => void handleSwitchMode('vad_pipeline')}
                className={cn(
                  'whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  voiceMode === 'vad_pipeline'
                    ? 'bg-primary text-primary-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {t('jarvis.voiceModeVad')}
              </button>
            </div>

            <Button
              type="button"
              size="sm"
              variant={isVoiceActive ? 'destructive' : 'default'}
              data-testid="jarvis-voice-toggle-btn"
              disabled={killSwitch.active}
              onClick={() => void handleToggleVoice()}
              className="h-7.5 gap-1.5 px-3 text-xs"
            >
              {isVoiceActive ? (
                <MicOffIcon className="size-3.5" />
              ) : (
                <MicIcon className="size-3.5" />
              )}
              <span>
                {isVoiceActive ? t('jarvis.voiceStop') : t('jarvis.voiceStart')}
              </span>
            </Button>

            {/* Audio Level Meter */}
            <div className="flex items-center gap-1.5">
              <ActivityIcon className="size-3.5 text-muted-foreground" />
              <div className="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all duration-150"
                  style={{
                    width: `${Math.min(100, Math.round(audioLevel * 100))}%`,
                  }}
                />
              </div>
            </div>
          </div>

          <div className="flex min-w-[220px] flex-1 items-center gap-1.5 sm:max-w-xs">
            <Input
              aria-label="语音指令调试输入"
              value={utteranceDraft}
              onChange={(e) => setUtteranceDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSendUtterance();
                }
              }}
              placeholder="输入口令模拟语音交互…"
              className="h-7.5 text-xs"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label="发送语音指令"
              disabled={!utteranceDraft.trim() || killSwitch.active}
              onClick={() => void handleSendUtterance()}
              className="h-7.5 shrink-0 px-2.5"
            >
              <SendIcon className="size-3.5" />
            </Button>
          </div>
        </div>

        {(lastTranscript || lastAssistantReply) && (
          <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-border/70 bg-surface-subtle/40 px-5 py-1.5 text-[11px]">
            {lastTranscript && (
              <span className="text-muted-foreground">
                <strong className="text-foreground">You:</strong> {lastTranscript}
              </span>
            )}
            {lastAssistantReply && (
              <span className="text-primary">
                <strong>Jarvis:</strong> {lastAssistantReply}
              </span>
            )}
          </div>
        )}

        {/* Main 2-Column Workspace */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto bg-background p-5 lg:grid-cols-12 dark:bg-card">
          {/* Left Column: Live Screen Preview + AX UI Tree Inspector */}
          <div className="space-y-4 lg:col-span-7">
            {/* Live Desktop Screen Preview */}
            <section className="space-y-2 rounded-xl border border-border bg-card p-3.5 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <MonitorIcon className="size-4 text-primary" />
                  <h3 className="text-xs font-semibold">
                    {t('jarvis.screenPreview')}
                  </h3>
                  {screenCapture && (
                    <Badge
                      variant="secondary"
                      className="font-mono text-[10px] tabular-nums"
                    >
                      {screenCapture.width}×{screenCapture.height}
                    </Badge>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="jarvis-capture-btn"
                    disabled={capturing}
                    onClick={() => void handleCapture()}
                    className="h-7 gap-1 px-2 text-[11px]"
                  >
                    {capturing ? (
                      <Spinner size="sm" className="size-3" />
                    ) : (
                      <CameraIcon className="size-3" />
                    )}
                    {t('jarvis.captureScreen')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => void hydrate()}
                    className="h-7 gap-1 px-2 text-[11px]"
                  >
                    <RefreshCwIcon
                      className={cn('size-3', loading && 'animate-spin')}
                    />
                    {t('jarvis.refreshWindows')}
                  </Button>
                </div>
              </div>

              <div className="relative overflow-hidden rounded-lg border border-border bg-muted/40">
                {screenCapture?.imageDataUrl ? (
                  <img
                    data-testid="jarvis-screen-preview"
                    src={screenCapture.imageDataUrl}
                    alt={t('jarvis.screenPreview')}
                    className="max-h-52 w-full object-contain bg-background"
                  />
                ) : (
                  <div className="flex h-40 flex-col items-center justify-center gap-1.5 text-xs text-muted-foreground">
                    <EyeIcon className="size-5 opacity-50" />
                    <span>点击「实时截屏」捕获当前桌面画面</span>
                  </div>
                )}
              </div>

              {/* Active Desktop Windows Strip */}
              {windows.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {windows.map((win) => (
                    <button
                      key={win.id}
                      type="button"
                      onClick={() => void refreshUiTree(win.appName)}
                      className={cn(
                        'inline-flex max-w-[200px] items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] transition-colors',
                        win.blockedSecurityApp
                          ? 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                          : win.focused
                            ? 'border-primary/40 bg-primary/10 text-primary'
                            : 'border-border bg-surface-subtle text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {win.blockedSecurityApp && (
                        <LockIcon className="size-2.5 shrink-0" />
                      )}
                      <span className="truncate font-medium">{win.appName}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            {/* AX / UIA Accessibility Tree Inspector */}
            <section
              data-testid="jarvis-ui-tree"
              className="space-y-2 rounded-xl border border-border bg-card p-3.5 shadow-2xs"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <SparklesIcon className="size-4 text-primary" />
                  <h3 className="text-xs font-semibold">
                    {t('jarvis.uiTreeTitle')}
                  </h3>
                  {uiTree && (
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {uiTree.engine} · {uiTree.appName}
                    </Badge>
                  )}
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => void refreshUiTree(uiTree?.appName)}
                  className="h-7 gap-1 px-2 text-[11px]"
                >
                  <RefreshCwIcon className="size-3" />
                  {t('jarvis.refreshUiTree')}
                </Button>
              </div>

              {actionFeedback && (
                <div className="rounded-md border border-border bg-surface-subtle px-2.5 py-1.5 text-[11px] text-foreground">
                  {actionFeedback}
                </div>
              )}

              <div className="max-h-52 space-y-1 overflow-y-auto pr-1">
                {flatNodes.length === 0 ? (
                  <div className="py-5 text-center text-xs text-muted-foreground">
                    暂无无障碍树节点，点击窗口或刷新无障碍树。
                  </div>
                ) : (
                  flatNodes.map(({ node, depth }) => (
                    <div
                      key={node.id}
                      style={{ paddingLeft: `${8 + depth * 14}px` }}
                      className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-background px-2 py-1.5 text-[11px]"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Badge
                          variant="secondary"
                          className="shrink-0 font-mono text-[9.5px]"
                        >
                          {node.role}
                        </Badge>
                        <span className="truncate font-medium text-foreground">
                          {node.title || node.id}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                          ({node.x},{node.y} {node.width}×{node.height})
                        </span>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={killSwitch.active}
                        onClick={() => void handleInspectNodeClick(node)}
                        className="h-6 shrink-0 px-2 text-[10.5px]"
                      >
                        点击
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>

          {/* Right Column: Per-App Sandbox Policy Table + Audit Log */}
          <div className="space-y-4 lg:col-span-5">
            {/* Per-App Sandbox Policy Table */}
            <section
              data-testid="jarvis-policy-table"
              className="space-y-2.5 rounded-xl border border-border bg-card p-3.5 shadow-2xs"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <ShieldCheckIcon className="size-4 text-primary" />
                  <h3 className="text-xs font-semibold">
                    {t('jarvis.policiesTitle')}
                  </h3>
                </div>
                <Badge variant="secondary" className="text-[10px] tabular-nums">
                  {policies.length}
                </Badge>
              </div>

              <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                {policies.map((item) => {
                  const locked =
                    Boolean(item.locked) ||
                    isBlockedSecurityApp(item.appId) ||
                    isBlockedSecurityApp(item.appName);
                  return (
                    <div
                      key={item.appId}
                      data-testid={`jarvis-policy-row-${item.appId}`}
                      className={cn(
                        'flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs',
                        locked
                          ? 'border-rose-500/35 bg-rose-500/5'
                          : 'border-border/80 bg-background',
                      )}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          {locked && (
                            <LockIcon className="size-3 shrink-0 text-rose-600 dark:text-rose-400" />
                          )}
                          <span className="truncate font-medium text-foreground">
                            {item.appName}
                          </span>
                        </div>
                        <div className="truncate font-mono text-[10px] text-muted-foreground">
                          {item.appId}
                        </div>
                      </div>

                      <div className="inline-flex shrink-0 rounded-md border border-border bg-surface-subtle p-0.5">
                        {(['allow', 'ask', 'deny'] as const).map((decision) => {
                          const active = item.policy === decision;
                          return (
                            <button
                              key={decision}
                              type="button"
                              disabled={locked}
                              aria-pressed={active}
                              onClick={() =>
                                void setAppPolicy(
                                  item.appId,
                                  item.appName,
                                  decision,
                                )
                              }
                              className={cn(
                                'rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors disabled:opacity-50',
                                active &&
                                  decision === 'allow' &&
                                  'bg-emerald-600 text-white',
                                active &&
                                  decision === 'ask' &&
                                  'bg-amber-500 text-white',
                                active &&
                                  decision === 'deny' &&
                                  'bg-rose-600 text-white',
                                !active &&
                                  'text-muted-foreground hover:text-foreground',
                              )}
                            >
                              {t(`jarvis.policy.${decision}`)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Add new app rule */}
              <div className="flex flex-wrap items-center gap-1.5 border-t border-border/70 pt-2.5">
                <Input
                  aria-label="应用 Bundle ID"
                  value={newAppId}
                  onChange={(e) => setNewAppId(e.target.value)}
                  placeholder="com.example.App"
                  className="h-8 min-w-[110px] flex-1 font-mono text-xs"
                />
                <Input
                  aria-label="应用名称"
                  value={newAppName}
                  onChange={(e) => setNewAppName(e.target.value)}
                  placeholder="应用名"
                  className="h-8 w-24 text-xs"
                />
                <select
                  aria-label="策略决策"
                  value={newAppDecision}
                  onChange={(e) =>
                    setNewAppDecision(e.target.value as DesktopAppPolicyDecision)
                  }
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                >
                  <option value="allow">{t('jarvis.policy.allow')}</option>
                  <option value="ask">{t('jarvis.policy.ask')}</option>
                  <option value="deny">{t('jarvis.policy.deny')}</option>
                </select>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!newAppId.trim()}
                  onClick={() => void handleAddPolicy()}
                  className="h-8 shrink-0 gap-1 px-2.5 text-xs"
                >
                  <PlusIcon className="size-3.5" />
                  {t('jarvis.addPolicy')}
                </Button>
              </div>
            </section>

            {/* Recent OS Action Audit Log */}
            <section
              data-testid="jarvis-audit-log"
              className="space-y-2 rounded-xl border border-border bg-card p-3.5 shadow-2xs"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold">
                  {t('jarvis.auditLogTitle')}
                </h3>
                <Badge variant="secondary" className="text-[10px] tabular-nums">
                  {actionLogs.length}
                </Badge>
              </div>

              <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1">
                {actionLogs.length === 0 ? (
                  <div className="py-5 text-center text-xs text-muted-foreground">
                    暂无桌面操控审计记录。
                  </div>
                ) : (
                  actionLogs.map((log) => (
                    <div
                      key={log.id}
                      className="space-y-0.5 rounded-lg border border-border/70 bg-background px-2.5 py-2 text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-foreground">
                          {log.appName} ·{' '}
                          <code className="font-mono text-[10.5px]">
                            {log.action}
                          </code>
                        </span>
                        <Badge
                          variant={
                            log.status === 'executed'
                              ? 'secondary'
                              : 'destructive'
                          }
                          className="h-4 px-1.5 text-[9.5px] uppercase"
                        >
                          {log.status}
                        </Badge>
                      </div>
                      <div className="truncate font-mono text-[10px] text-muted-foreground">
                        {log.payloadSummary}
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                        <span className="truncate">{log.detail ?? ''}</span>
                        <span className="shrink-0 tabular-nums">
                          {formatTime(log.createdAt)}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
