import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClapperboardIcon,
  Code2Icon,
  CompassIcon,
  FileCode2Icon,
  FileDiffIcon,
  FileTextIcon,
  FilmIcon,
  FlaskConicalIcon,
  GitBranchIcon,
  GlobeIcon,
  ImageIcon,
  LayersIcon,
  OrbitIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SkipForwardIcon,
  SparklesIcon,
  SquareIcon,
  TerminalIcon,
  Trash2Icon,
  WorkflowIcon,
  XIcon,
} from 'lucide-react';

import { Markdown } from '@/components/chat/Markdown';
import { SWARM_ROLES, getSwarmRoleLabel } from '@/lib/agi/swarm-roles';
import type {
  Mission,
  MissionApprovalMode,
  MissionArtifact,
  MissionNode,
  MissionStatus,
  PendingMissionApproval,
  SwarmRole,
} from '@/lib/agi/types';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { MISSION_TEMPLATES, useMissionsStore } from '@/stores/missions';
import { useWorkspacesStore } from '@/stores/workspaces';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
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
import { Textarea } from '@/components/ui/textarea';

import { BrowserLivePane } from './BrowserLivePane';
import { EvalReplayLab } from './EvalReplayLab';
import { EvolutionDrawer } from './EvolutionDrawer';
import { MissionDagGraph } from './MissionDagGraph';
import { SwarmSwimlane } from './SwarmSwimlane';
import { WorktreeDiffPanel } from './WorktreeDiffPanel';

type CenterTab = 'dag' | 'swarm' | 'worktree' | 'eval';

function getMissionStatusMeta(status: MissionStatus): {
  labelKey: I18nKey;
  dotClass: string;
  badgeClass: string;
} {
  switch (status) {
    case 'running':
      return {
        labelKey: 'missions.status.running',
        dotClass: 'bg-primary animate-pulse',
        badgeClass: 'border-primary/35 bg-primary/12 text-primary',
      };
    case 'planning':
      return {
        labelKey: 'missions.status.planning',
        dotClass: 'bg-sky-500 animate-pulse',
        badgeClass:
          'border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300',
      };
    case 'awaiting_plan':
      return {
        labelKey: 'missions.status.awaiting_plan',
        dotClass: 'bg-amber-500',
        badgeClass:
          'border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300',
      };
    case 'awaiting_approval':
      return {
        labelKey: 'missions.status.awaiting_approval',
        dotClass: 'bg-amber-500 animate-pulse',
        badgeClass:
          'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300',
      };
    case 'paused':
      return {
        labelKey: 'missions.status.paused',
        dotClass: 'bg-muted-foreground',
        badgeClass: 'border-border bg-muted text-muted-foreground',
      };
    case 'completed':
      return {
        labelKey: 'missions.status.completed',
        dotClass: 'bg-emerald-500',
        badgeClass:
          'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
      };
    case 'failed':
      return {
        labelKey: 'missions.status.failed',
        dotClass: 'bg-rose-500',
        badgeClass:
          'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300',
      };
    case 'cancelled':
    default:
      return {
        labelKey: 'missions.status.cancelled',
        dotClass: 'bg-muted-foreground/50',
        badgeClass: 'border-border bg-muted/60 text-muted-foreground',
      };
  }
}

function getRoleIcon(role: SwarmRole) {
  switch (role) {
    case 'architect':
      return CompassIcon;
    case 'researcher':
      return GlobeIcon;
    case 'coder':
      return Code2Icon;
    case 'reviewer':
      return ShieldCheckIcon;
    case 'director':
      return ClapperboardIcon;
  }
}

function getArtifactIcon(kind: MissionArtifact['kind']) {
  switch (kind) {
    case 'diff':
      return FileDiffIcon;
    case 'video':
      return FilmIcon;
    case 'image':
    case 'browser_screenshot':
      return ImageIcon;
    case 'code':
    case 'json':
      return FileCode2Icon;
    case 'markdown':
    default:
      return FileTextIcon;
  }
}

function formatLogTime(ts: number): string {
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

function DiffPreview({ content }: { content: string }) {
  const lines = content.split('\n');
  return (
    <pre className="max-h-64 overflow-auto rounded-lg border border-border bg-background p-2.5 font-mono text-[11px] leading-relaxed">
      {lines.map((line, idx) => (
        <div
          key={`${idx}-${line.slice(0, 12)}`}
          className={cn(
            'whitespace-pre-wrap break-all px-1',
            line.startsWith('+') &&
              !line.startsWith('+++') &&
              'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
            line.startsWith('-') &&
              !line.startsWith('---') &&
              'bg-rose-500/12 text-rose-700 dark:text-rose-300',
            line.startsWith('@@') && 'text-sky-600 dark:text-sky-400',
          )}
        >
          {line || ' '}
        </div>
      ))}
    </pre>
  );
}

function ArtifactPreviewCard({ artifact }: { artifact: MissionArtifact }) {
  const Icon = getArtifactIcon(artifact.kind);

  return (
    <div
      data-testid={`mission-artifact-${artifact.id}`}
      className="space-y-2 rounded-xl border border-border bg-card p-3 shadow-2xs"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon className="size-3.5 shrink-0 text-primary" />
          <span className="truncate text-xs font-semibold text-foreground">
            {artifact.title}
          </span>
        </div>
        <Badge variant="secondary" className="shrink-0 text-[10px] uppercase">
          {artifact.kind}
        </Badge>
      </div>

      {artifact.kind === 'markdown' && artifact.content && (
        <div className="max-h-64 overflow-auto rounded-lg border border-border/70 bg-background p-2.5 text-xs">
          <Markdown>{artifact.content}</Markdown>
        </div>
      )}

      {artifact.kind === 'diff' && artifact.content && (
        <DiffPreview content={artifact.content} />
      )}

      {artifact.kind === 'video' && (artifact.url || artifact.path) && (
        <div className="overflow-hidden rounded-lg border border-border bg-black">
          <video
            data-testid={`artifact-video-${artifact.id}`}
            controls
            playsInline
            src={artifact.url ?? artifact.path}
            className="max-h-56 w-full object-contain"
          />
        </div>
      )}

      {(artifact.kind === 'image' || artifact.kind === 'browser_screenshot') &&
        (artifact.url || artifact.content) && (
          <img
            src={artifact.url ?? artifact.content}
            alt={artifact.title}
            className="max-h-56 w-full rounded-lg border border-border object-contain bg-background"
          />
        )}

      {(artifact.kind === 'code' || artifact.kind === 'json') &&
        artifact.content && (
          <pre className="max-h-60 overflow-auto rounded-lg border border-border bg-background p-2.5 font-mono text-[11px] leading-relaxed text-foreground">
            {artifact.content}
          </pre>
        )}

      {artifact.path && (
        <div className="truncate font-mono text-[10px] text-muted-foreground">
          {artifact.path}
        </div>
      )}
    </div>
  );
}

function ApprovalRequestCard({
  approval,
  onResolve,
}: {
  approval: PendingMissionApproval;
  onResolve: (id: string, decision: 'approve' | 'approve_session' | 'reject') => void;
}) {
  const { t } = useI18n();

  return (
    <div
      data-testid="mission-approval-card"
      className="space-y-2.5 rounded-xl border border-amber-500/45 bg-amber-500/10 p-3.5 shadow-2xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-800 dark:text-amber-200">
          <ShieldAlertIcon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>{t('missions.approvalCard.title')}</span>
        </div>
        <Badge
          variant="outline"
          className="border-amber-500/40 bg-background/70 text-[10px] uppercase text-amber-700 dark:text-amber-300"
        >
          {approval.risk}
        </Badge>
      </div>

      <div className="space-y-1 text-xs">
        <div className="font-semibold text-foreground">{approval.title}</div>
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          {approval.reason}
        </p>
        {approval.toolName && (
          <div className="font-mono text-[10.5px] text-amber-700 dark:text-amber-300">
            tool: {approval.toolName}
          </div>
        )}
        {approval.preview && (
          <pre className="max-h-28 overflow-auto rounded-lg border border-amber-500/25 bg-background/90 p-2 font-mono text-[10.5px] text-foreground">
            {approval.preview}
          </pre>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 border-rose-500/35 px-2.5 text-xs text-rose-700 hover:bg-rose-500/10 dark:text-rose-300"
          onClick={() => onResolve(approval.id, 'reject')}
        >
          {t('missions.approvalCard.reject')}
        </Button>
        <Button
          type="button"
          size="sm"
          className="h-7 px-2.5 text-xs"
          onClick={() => onResolve(approval.id, 'approve')}
        >
          {t('missions.approvalCard.approve')}
        </Button>
      </div>
    </div>
  );
}

/**
 * Claw v3.0 AGI 自主工作站主视图（三栏布局）
 *
 * - 左栏（248px）：任务列表 + `+ 新建自主任务` + 3 个内置高价值模板
 * - 中栏：进度 / 步数 / 成本 / 审批模式 / 熔断护栏控制条 + DAG / Swarm 切换视图 + 实时日志流
 * - 右栏（可折叠检查器）：审批确认卡 + 节点 Markdown/Diff/Video 产物预览 + Browser 实时视窗 + 自我进化抽屉入口
 */
export function MissionsView() {
  const { t, resolvedLocale } = useI18n();
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);

  const missions = useMissionsStore((s) => s.missions);
  const nodesByMissionId = useMissionsStore((s) => s.nodesByMissionId);
  const activeMissionId = useMissionsStore((s) => s.activeMissionId);
  const selectedNodeId = useMissionsStore((s) => s.selectedNodeId);
  const roleModelOverrides = useMissionsStore((s) => s.roleModelOverrides);
  const logsByMissionId = useMissionsStore((s) => s.logsByMissionId);
  const browserLiveFrame = useMissionsStore((s) => s.browserLiveFrame);
  const browserRuntime = useMissionsStore((s) => s.browserRuntime);
  const pendingApprovals = useMissionsStore((s) => s.pendingApprovals);
  const reflectionDrawerOpen = useMissionsStore((s) => s.reflectionDrawerOpen);
  const activeReflection = useMissionsStore((s) => s.activeReflection);
  const reflectionLoading = useMissionsStore((s) => s.reflectionLoading);
  const hydrated = useMissionsStore((s) => s.hydrated);
  const planningMissionId = useMissionsStore((s) => s.planningMissionId);
  const runningMissionIds = useMissionsStore((s) => s.runningMissionIds);
  const error = useMissionsStore((s) => s.error);

  const hydrate = useMissionsStore((s) => s.hydrate);
  const selectMission = useMissionsStore((s) => s.selectMission);
  const setSelectedNodeId = useMissionsStore((s) => s.setSelectedNodeId);
  const setRoleModelOverride = useMissionsStore((s) => s.setRoleModelOverride);
  const createMissionFromGoal = useMissionsStore((s) => s.createMissionFromGoal);
  const createMissionFromTemplate = useMissionsStore(
    (s) => s.createMissionFromTemplate,
  );
  const updateMissionConfig = useMissionsStore((s) => s.updateMissionConfig);
  const deleteMission = useMissionsStore((s) => s.deleteMission);
  const approvePlanAndStart = useMissionsStore((s) => s.approvePlanAndStart);
  const startMission = useMissionsStore((s) => s.startMission);
  const pauseMission = useMissionsStore((s) => s.pauseMission);
  const resumeMission = useMissionsStore((s) => s.resumeMission);
  const cancelMission = useMissionsStore((s) => s.cancelMission);
  const editMissionNode = useMissionsStore((s) => s.editMissionNode);
  const retryMissionNode = useMissionsStore((s) => s.retryMissionNode);
  const skipMissionNode = useMissionsStore((s) => s.skipMissionNode);
  const resolveMissionApproval = useMissionsStore((s) => s.resolveMissionApproval);
  const initBrowserFrameListener = useMissionsStore(
    (s) => s.initBrowserFrameListener,
  );
  const refreshBrowserRuntime = useMissionsStore((s) => s.refreshBrowserRuntime);
  const captureBrowserFrame = useMissionsStore((s) => s.captureBrowserFrame);
  const closeBrowserSession = useMissionsStore((s) => s.closeBrowserSession);
  const openReflectionForMission = useMissionsStore(
    (s) => s.openReflectionForMission,
  );
  const closeReflectionDrawer = useMissionsStore((s) => s.closeReflectionDrawer);
  const toggleMemoryCandidate = useMissionsStore((s) => s.toggleMemoryCandidate);
  const updateMemoryCandidate = useMissionsStore((s) => s.updateMemoryCandidate);
  const toggleSkillCandidate = useMissionsStore((s) => s.toggleSkillCandidate);
  const updateSkillCandidate = useMissionsStore((s) => s.updateSkillCandidate);
  const commitActiveReflection = useMissionsStore((s) => s.commitActiveReflection);
  const clearError = useMissionsStore((s) => s.clearError);

  const [centerTab, setCenterTab] = useState<CenterTab>('dag');
  const [inspectorOpen, setInspectorOpen] = useState(() => {
    if (typeof window === 'undefined') return true;
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.userAgent === 'string' &&
      navigator.userAgent.toLowerCase().includes('jsdom')
    ) {
      return true;
    }
    return window.innerWidth >= 1120;
  });
  const [logsExpanded, setLogsExpanded] = useState(true);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Mission | null>(null);
  const [creating, setCreating] = useState(false);

  // 新建任务表单草稿
  const [draftTitle, setDraftTitle] = useState('');
  const [draftGoal, setDraftGoal] = useState('');
  const [draftApprovalMode, setDraftApprovalMode] =
    useState<MissionApprovalMode>('guard_risky');
  const [draftMaxSteps, setDraftMaxSteps] = useState('40');
  const [draftMaxCost, setDraftMaxCost] = useState('3.0');

  useEffect(() => {
    if (!hydrated) {
      void hydrate();
    }
  }, [hydrated, hydrate]);

  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let active = true;
    void initBrowserFrameListener().then((unlisten) => {
      if (active) {
        cleanup = unlisten;
      } else {
        unlisten();
      }
    });
    void refreshBrowserRuntime().catch(() => {});
    return () => {
      active = false;
      cleanup?.();
    };
  }, [initBrowserFrameListener, refreshBrowserRuntime]);

  // 同步运行中任务数到左侧 ActivityRail 脉冲圆点（保持主入口零静态依赖）
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const runningCount = Math.max(
      runningMissionIds.length,
      missions.filter(
        (m) =>
          m.status === 'running' ||
          m.status === 'planning' ||
          m.status === 'awaiting_approval',
      ).length,
    );
    (window as unknown as { __CLAW_RUNNING_MISSIONS__?: number }).__CLAW_RUNNING_MISSIONS__ =
      runningCount;
    window.dispatchEvent(
      new CustomEvent('claw:missions-running-count', {
        detail: { count: runningCount },
      }),
    );
  }, [missions, runningMissionIds]);

  const activeMission = useMemo<Mission | null>(() => {
    if (!activeMissionId) return missions[0] ?? null;
    return missions.find((m) => m.id === activeMissionId) ?? missions[0] ?? null;
  }, [activeMissionId, missions]);

  const activeNodes = useMemo<MissionNode[]>(
    () => (activeMission ? nodesByMissionId[activeMission.id] ?? [] : []),
    [activeMission, nodesByMissionId],
  );

  const activeLogs = useMemo(
    () => (activeMission ? logsByMissionId[activeMission.id] ?? [] : []),
    [activeMission, logsByMissionId],
  );

  const activeApprovals = useMemo(
    () =>
      activeMission
        ? pendingApprovals.filter((item) => item.missionId === activeMission.id)
        : [],
    [activeMission, pendingApprovals],
  );

  const selectedNode = useMemo<MissionNode | null>(() => {
    if (activeNodes.length === 0) return null;
    if (selectedNodeId) {
      const found = activeNodes.find((n) => n.id === selectedNodeId);
      if (found) return found;
    }
    return activeNodes[0] ?? null;
  }, [activeNodes, selectedNodeId]);

  const completedNodesCount = useMemo(
    () =>
      activeNodes.filter(
        (n) => n.status === 'completed' || n.status === 'skipped',
      ).length,
    [activeNodes],
  );
  const progressPercent =
    activeNodes.length > 0
      ? Math.round((completedNodesCount / activeNodes.length) * 100)
      : 0;

  const isActiveRunning = Boolean(
    activeMission &&
      (activeMission.status === 'running' ||
        runningMissionIds.includes(activeMission.id)),
  );
  const isActivePlanning = Boolean(
    activeMission &&
      (activeMission.status === 'planning' ||
        planningMissionId === activeMission.id),
  );

  const stepsRatio =
    activeMission && activeMission.maxSteps > 0
      ? activeMission.stepsUsed / activeMission.maxSteps
      : 0;
  const costRatio =
    activeMission && activeMission.maxCostUsd > 0
      ? activeMission.costUsd / activeMission.maxCostUsd
      : 0;

  const handleCreateMission = async () => {
    const goal = draftGoal.trim();
    if (!goal || creating) return;
    const maxSteps = Math.max(4, Math.min(200, Number(draftMaxSteps) || 40));
    const maxCostUsd = Math.max(0.2, Math.min(100, Number(draftMaxCost) || 3.0));
    setCreating(true);
    try {
      await createMissionFromGoal({
        title: draftTitle.trim() || undefined,
        goal,
        approvalMode: draftApprovalMode,
        maxSteps,
        maxCostUsd,
        workspaceId: activeWorkspaceId,
      });
      setCreateDialogOpen(false);
      setDraftTitle('');
      setDraftGoal('');
    } finally {
      setCreating(false);
    }
  };

  const handleCreateFromTemplate = async (templateId: string) => {
    await createMissionFromTemplate(templateId, {
      workspaceId: activeWorkspaceId,
    });
  };

  return (
    <div
      data-testid="missions-view"
      className="flex h-full w-full min-h-0 min-w-0 overflow-hidden bg-background text-foreground"
    >
      {/* 左栏（248px）：任务列表 + 新建自主任务 + 3 个内置模板 */}
      <aside
        data-testid="missions-sidebar"
        className="flex h-full w-[248px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground"
      >
        <div className="space-y-2.5 border-b border-sidebar-border px-3 py-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <OrbitIcon className="size-4 text-primary" />
              <h1 className="text-sm font-semibold">{t('missions.title')}</h1>
            </div>
            <Badge variant="secondary" className="px-1.5 py-0 text-[10px] tabular-nums">
              {missions.length}
            </Badge>
          </div>

          <Button
            type="button"
            size="sm"
            data-testid="new-mission-button"
            onClick={() => setCreateDialogOpen(true)}
            className="h-8 w-full justify-center gap-1.5 text-xs"
          >
            <PlusIcon className="size-3.5" />
            <span>{t('missions.newButton')}</span>
          </Button>
        </div>

        {/* 3 个内置高价值模板 */}
        <div className="space-y-1.5 border-b border-sidebar-border px-3 py-2.5">
          <div className="text-[10.5px] font-medium tracking-wide text-muted-foreground uppercase">
            {t('missions.templatesTitle')}
          </div>
          <div className="space-y-1.5">
            {MISSION_TEMPLATES.map((tpl) => {
              const title =
                resolvedLocale === 'en-US' ? tpl.titleEn : tpl.titleZh;
              const desc =
                resolvedLocale === 'en-US' ? tpl.descriptionEn : tpl.descriptionZh;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  data-testid={`mission-template-${tpl.id}`}
                  onClick={() => void handleCreateFromTemplate(tpl.id)}
                  className="claw-press group flex w-full flex-col gap-0.5 rounded-lg border border-border/80 bg-card/85 px-2.5 py-2 text-left transition-all hover:border-primary/45 hover:bg-card"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate text-xs font-medium text-foreground group-hover:text-primary">
                      {title}
                    </span>
                    <SparklesIcon className="size-3 shrink-0 text-primary/70" />
                  </div>
                  <p className="line-clamp-2 text-[10.5px] leading-snug text-muted-foreground">
                    {desc}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* 任务列表 */}
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {missions.length === 0 ? (
            <div className="px-2 py-6 text-center text-[11px] leading-relaxed text-muted-foreground">
              {t('missions.listEmpty')}
            </div>
          ) : (
            <div className="space-y-1">
              {missions.map((mission) => {
                const selected = activeMission?.id === mission.id;
                const statusMeta = getMissionStatusMeta(mission.status);
                const mNodes = nodesByMissionId[mission.id] ?? [];
                const doneCount = mNodes.filter(
                  (n) => n.status === 'completed' || n.status === 'skipped',
                ).length;

                return (
                  <div
                    key={mission.id}
                    data-testid={`mission-item-${mission.id}`}
                    className={cn(
                      'group/mitem flex items-start gap-1.5 rounded-lg border px-2.5 py-2 transition-colors',
                      selected
                        ? 'border-primary/35 bg-background shadow-2xs dark:bg-surface-elevated'
                        : 'border-transparent hover:bg-foreground/[0.04] dark:hover:bg-white/[0.05]',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => void selectMission(mission.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className={cn(
                            'size-1.5 shrink-0 rounded-full',
                            statusMeta.dotClass,
                          )}
                        />
                        <span className="truncate text-xs font-medium text-foreground">
                          {mission.title}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-[10px] text-muted-foreground tabular-nums">
                        <span>{t(statusMeta.labelKey)}</span>
                        {mNodes.length > 0 && (
                          <span>
                            {doneCount}/{mNodes.length}
                          </span>
                        )}
                        <span>${mission.costUsd.toFixed(2)}</span>
                      </div>
                    </button>

                    <button
                      type="button"
                      aria-label={`${t('missions.delete')} ${mission.title}`}
                      onClick={() => setDeleteTarget(mission)}
                      className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover/mitem:opacity-100 focus-visible:opacity-100"
                    >
                      <Trash2Icon className="size-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>

      {/* 中栏：控制栏 + DAG / Swarm 画布 + 实时流式日志 */}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        {!activeMission ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <div className="flex size-12 items-center justify-center rounded-2xl border border-border bg-surface-subtle text-primary">
              <OrbitIcon className="size-6" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-foreground">
                {t('missions.title')}
              </h2>
              <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
                {t('missions.selectPrompt')}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() => setCreateDialogOpen(true)}
            >
              <PlusIcon className="mr-1.5 size-3.5" />
              {t('missions.newButton')}
            </Button>
          </div>
        ) : (
          <>
            {/* 顶部进度 / 步数 / 成本 / 审批模式 / 熔断控制条 */}
            <header className="shrink-0 space-y-2.5 border-b border-border bg-background px-4 py-3">
              <div className="flex flex-wrap items-start justify-between gap-2.5">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="truncate text-sm font-semibold text-foreground">
                      {activeMission.title}
                    </h2>
                    <span
                      data-testid="active-mission-status"
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium',
                        getMissionStatusMeta(activeMission.status).badgeClass,
                      )}
                    >
                      <span
                        className={cn(
                          'size-1.5 rounded-full',
                          getMissionStatusMeta(activeMission.status).dotClass,
                        )}
                      />
                      {t(getMissionStatusMeta(activeMission.status).labelKey)}
                    </span>
                  </div>
                  <p className="line-clamp-1 text-xs text-muted-foreground">
                    {activeMission.goal}
                  </p>
                </div>

                {/* 生命周期控制按钮 */}
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {activeMission.status === 'awaiting_plan' && (
                    <Button
                      type="button"
                      size="sm"
                      data-testid="mission-approve-start-btn"
                      onClick={() => void approvePlanAndStart(activeMission.id)}
                      className="h-7.5 gap-1.5 px-3 text-xs"
                    >
                      <PlayIcon className="size-3.5" />
                      {t('missions.action.approveAndStart')}
                    </Button>
                  )}

                  {isActivePlanning && (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled
                      className="h-7.5 gap-1.5 px-3 text-xs"
                    >
                      <Spinner size="sm" className="size-3" />
                      {t('missions.status.planning')}
                    </Button>
                  )}

                  {isActiveRunning && (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="mission-pause-btn"
                        onClick={() => pauseMission(activeMission.id)}
                        className="h-7.5 gap-1.5 px-2.5 text-xs"
                      >
                        <PauseIcon className="size-3.5" />
                        {t('missions.action.pause')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="mission-cancel-btn"
                        onClick={() => void cancelMission(activeMission.id)}
                        className="h-7.5 gap-1.5 border-rose-500/35 px-2.5 text-xs text-rose-700 hover:bg-rose-500/10 dark:text-rose-300"
                      >
                        <SquareIcon className="size-3" />
                        {t('missions.action.stop')}
                      </Button>
                    </>
                  )}

                  {activeMission.status === 'paused' && (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        data-testid="mission-resume-btn"
                        onClick={() => void resumeMission(activeMission.id)}
                        className="h-7.5 gap-1.5 px-3 text-xs"
                      >
                        <PlayIcon className="size-3.5" />
                        {t('missions.action.resume')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void cancelMission(activeMission.id)}
                        className="h-7.5 gap-1.5 px-2.5 text-xs"
                      >
                        <SquareIcon className="size-3" />
                        {t('missions.action.stop')}
                      </Button>
                    </>
                  )}

                  {(activeMission.status === 'completed' ||
                    activeMission.status === 'failed' ||
                    activeMission.status === 'cancelled') && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="mission-start-btn"
                      onClick={() => void startMission(activeMission.id)}
                      className="h-7.5 gap-1.5 whitespace-nowrap px-2.5 text-xs"
                    >
                      {activeMission.status === 'completed' ? (
                        <RotateCcwIcon className="size-3.5" />
                      ) : (
                        <PlayIcon className="size-3.5" />
                      )}
                      {activeMission.status === 'completed'
                        ? t('missions.action.rerun')
                        : t('missions.action.start')}
                    </Button>
                  )}

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="mission-reflect-btn"
                    onClick={() => void openReflectionForMission(activeMission.id)}
                    className="h-7.5 gap-1.5 px-2.5 text-xs"
                  >
                    <SparklesIcon className="size-3.5 text-primary" />
                    {t('missions.action.reflect')}
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={t('missions.action.toggleInspector')}
                    onClick={() => setInspectorOpen((v) => !v)}
                    className="h-7.5 px-2 text-muted-foreground hover:text-foreground"
                  >
                    {inspectorOpen ? (
                      <PanelRightCloseIcon className="size-4" />
                    ) : (
                      <PanelRightOpenIcon className="size-4" />
                    )}
                  </Button>
                </div>
              </div>

              {/* 进度条 + 熔断指标 + 审批模式选择器 */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
                {/* 进度 */}
                <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                  <span className="text-[11px] text-muted-foreground">
                    {t('missions.metrics.progress')}
                  </span>
                  <div className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary transition-all duration-300"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                  <span className="font-mono text-[11px] font-medium tabular-nums">
                    {completedNodesCount}/{activeNodes.length}
                  </span>
                </div>

                {/* 步数熔断 */}
                <div
                  data-testid="circuit-breaker-steps"
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] tabular-nums',
                    stepsRatio >= 1
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                      : stepsRatio >= 0.8
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        : 'border-border bg-surface-subtle text-muted-foreground',
                  )}
                >
                  <span>{t('missions.metrics.steps')}:</span>
                  <span className="font-mono font-semibold text-foreground">
                    {activeMission.stepsUsed}/{activeMission.maxSteps}
                  </span>
                </div>

                {/* 费用熔断 */}
                <div
                  data-testid="circuit-breaker-cost"
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] tabular-nums',
                    costRatio >= 1
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                      : costRatio >= 0.8
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        : 'border-border bg-surface-subtle text-muted-foreground',
                  )}
                >
                  <span>{t('missions.metrics.cost')}:</span>
                  <span className="font-mono font-semibold text-foreground">
                    ${activeMission.costUsd.toFixed(2)}/$
                    {activeMission.maxCostUsd.toFixed(2)}
                  </span>
                </div>

                {/* 审批模式切换 */}
                <div className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap">
                  <span className="text-[11px] text-muted-foreground">
                    {t('missions.fieldApprovalMode')}
                  </span>
                  <Select
                    value={activeMission.approvalMode}
                    onValueChange={(val) =>
                      void updateMissionConfig(activeMission.id, {
                        approvalMode: val as MissionApprovalMode,
                      })
                    }
                  >
                    <SelectTrigger
                      aria-label={t('missions.fieldApprovalMode')}
                      className="h-7 w-[124px] bg-background px-2 text-[11px]"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="plan_first" className="text-xs">
                        {t('missions.approval.plan_first')}
                      </SelectItem>
                      <SelectItem value="guard_risky" className="text-xs">
                        {t('missions.approval.guard_risky')}
                      </SelectItem>
                      <SelectItem value="full_auto" className="text-xs">
                        {t('missions.approval.full_auto')}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </header>

            {error && (
              <div className="flex items-center justify-between gap-2 border-b border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-700 dark:text-rose-300">
                <div className="flex items-center gap-1.5">
                  <AlertCircleIcon className="size-3.5 shrink-0" />
                  <span>{error}</span>
                </div>
                <button
                  type="button"
                  aria-label="关闭错误提示"
                  onClick={clearError}
                  className="rounded p-0.5 hover:bg-rose-500/15"
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
            )}

            {/* DAG / Swarm / Worktree / Eval 分段切换栏（独立满宽行，避免与摘要条争抢宽度） */}
            <div className="flex min-w-0 shrink-0 flex-col gap-1.5 border-b border-border/80 bg-surface-subtle/40 px-4 py-2">
              <div className="w-full min-w-0 overflow-x-auto">
                <div
                  role="tablist"
                  aria-label="任务视图模式"
                  className="inline-flex shrink-0 rounded-lg border border-border bg-background p-0.5"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={centerTab === 'dag'}
                    data-testid="tab-dag"
                    onClick={() => setCenterTab('dag')}
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                      centerTab === 'dag'
                        ? 'bg-primary text-primary-foreground shadow-2xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <WorkflowIcon className="size-3.5 shrink-0" />
                    {t('missions.tab.dag')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={centerTab === 'swarm'}
                    data-testid="tab-swarm"
                    onClick={() => setCenterTab('swarm')}
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                      centerTab === 'swarm'
                        ? 'bg-primary text-primary-foreground shadow-2xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <LayersIcon className="size-3.5 shrink-0" />
                    {t('missions.tab.swarm')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={centerTab === 'worktree'}
                    data-testid="tab-worktree"
                    onClick={() => setCenterTab('worktree')}
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                      centerTab === 'worktree'
                        ? 'bg-primary text-primary-foreground shadow-2xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <GitBranchIcon className="size-3.5 shrink-0" />
                    {t('missions.tab.worktree')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={centerTab === 'eval'}
                    data-testid="tab-eval"
                    onClick={() => setCenterTab('eval')}
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                      centerTab === 'eval'
                        ? 'bg-primary text-primary-foreground shadow-2xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <FlaskConicalIcon className="size-3.5 shrink-0" />
                    {t('missions.tab.eval')}
                  </button>
                </div>
              </div>

              {activeMission.summary && (
                <div
                  title={activeMission.summary}
                  className="flex w-full min-w-0 items-center gap-1.5 text-[11px] text-emerald-700 dark:text-emerald-300"
                >
                  <CheckCircle2Icon className="size-3 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">
                    {activeMission.summary}
                  </span>
                </div>
              )}
            </div>

            {/* 主工作画布（DAG 流程图 / Swarm 5 角色泳道 / Worktree 沙箱 / 回放与评测） */}
            <div className="min-h-0 flex-1 overflow-auto p-4">
              {centerTab === 'dag' ? (
                <MissionDagGraph
                  nodes={activeNodes}
                  selectedNodeId={selectedNode?.id ?? null}
                  onSelectNode={setSelectedNodeId}
                />
              ) : centerTab === 'swarm' ? (
                <SwarmSwimlane
                  nodes={activeNodes}
                  logs={activeLogs}
                  selectedNodeId={selectedNode?.id ?? null}
                  roleModelOverrides={roleModelOverrides}
                  onSelectNode={setSelectedNodeId}
                  onRoleModelOverride={setRoleModelOverride}
                  onEditNode={async (nodeId, patch) => {
                    await editMissionNode(activeMission.id, nodeId, patch);
                  }}
                  onRetryNode={async (nodeId) => {
                    await retryMissionNode(activeMission.id, nodeId);
                  }}
                  onSkipNode={async (nodeId) => {
                    await skipMissionNode(activeMission.id, nodeId);
                  }}
                />
              ) : centerTab === 'worktree' ? (
                <WorktreeDiffPanel
                  missionId={activeMission.id}
                  nodes={activeNodes}
                />
              ) : (
                <EvalReplayLab
                  missionId={activeMission.id}
                  nodes={activeNodes}
                />
              )}
            </div>

            {/* 底部实时流式日志抽屉 */}
            <section
              data-testid="mission-live-logs"
              className="shrink-0 border-t border-border bg-surface-subtle/50"
            >
              <button
                type="button"
                onClick={() => setLogsExpanded((prev) => !prev)}
                className="flex w-full items-center justify-between px-4 py-1.5 text-xs font-medium text-foreground hover:bg-muted/40"
              >
                <span className="inline-flex items-center gap-1.5">
                  <TerminalIcon className="size-3.5 text-primary" />
                  <span>{t('missions.logs.title')}</span>
                  <Badge variant="secondary" className="h-4 px-1.5 text-[10px] tabular-nums">
                    {activeLogs.length}
                  </Badge>
                </span>
                {logsExpanded ? (
                  <ChevronDownIcon className="size-3.5 text-muted-foreground" />
                ) : (
                  <ChevronUpIcon className="size-3.5 text-muted-foreground" />
                )}
              </button>

              {logsExpanded && (
                <div className="max-h-36 overflow-y-auto border-t border-border/70 bg-background/80 px-4 py-2 font-mono text-[11px] leading-relaxed">
                  {activeLogs.length === 0 ? (
                    <div className="py-2 text-muted-foreground">
                      {t('missions.logs.empty')}
                    </div>
                  ) : (
                    activeLogs.slice(-50).map((entry) => (
                      <div
                        key={entry.id}
                        className="flex items-start gap-2 py-0.5"
                      >
                        <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
                          {formatLogTime(entry.timestamp)}
                        </span>
                        <span className="shrink-0 rounded bg-muted px-1 text-[10px] font-medium text-foreground/80">
                          {entry.role === 'system'
                            ? 'SYS'
                            : getSwarmRoleLabel(entry.role, resolvedLocale)}
                        </span>
                        <span
                          className={cn(
                            'min-w-0 flex-1 break-words',
                            entry.level === 'error' &&
                              'text-rose-600 dark:text-rose-400',
                            entry.level === 'warn' &&
                              'text-amber-600 dark:text-amber-400',
                            entry.level === 'tool' && 'text-primary',
                          )}
                        >
                          {entry.message}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </section>
          </>
        )}
      </main>

      {/* 右栏（可折叠检查器）：审批确认 + 节点产物预览 + Browser 实时视窗 + 自我进化 */}
      {inspectorOpen && (
        <aside
          data-testid="missions-inspector"
          className="flex h-full w-[300px] shrink-0 flex-col border-l border-border bg-surface-subtle/40 xl:w-[340px]"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-border px-3.5 py-2.5">
            <span className="text-xs font-semibold text-foreground">
              {t('missions.inspector.title')}
            </span>
            {activeMission && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => void openReflectionForMission(activeMission.id)}
                className="h-6 gap-1 px-2 text-[11px] text-primary"
              >
                <SparklesIcon className="size-3" />
                {t('missions.action.reflect')}
              </Button>
            )}
          </div>

          <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-3.5">
            {/* 高危审批卡片 */}
            {activeApprovals.map((approval) => (
              <ApprovalRequestCard
                key={approval.id}
                approval={approval}
                onResolve={resolveMissionApproval}
              />
            ))}

            {/* 选中节点详情与产物预览 */}
            <section className="space-y-2.5">
              <div className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                {t('missions.inspector.artifacts')}
              </div>

              {!selectedNode || !activeMission ? (
                <div className="rounded-xl border border-dashed border-border bg-card/60 px-4 py-6 text-center text-xs text-muted-foreground">
                  {t('missions.inspector.noNodeSelected')}
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="space-y-2 rounded-xl border border-border bg-card p-3 shadow-2xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5">
                          {(() => {
                            const RoleIcon = getRoleIcon(selectedNode.role);
                            return (
                              <span
                                className={cn(
                                  'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium',
                                  SWARM_ROLES[selectedNode.role].badgeClass,
                                )}
                              >
                                <RoleIcon className="size-3" />
                                {getSwarmRoleLabel(
                                  selectedNode.role,
                                  resolvedLocale,
                                )}
                              </span>
                            );
                          })()}
                          {selectedNode.attempts > 0 && (
                            <span className="text-[10px] text-muted-foreground tabular-nums">
                              {t('missions.metrics.attempts', {
                                count: selectedNode.attempts,
                              })}
                            </span>
                          )}
                        </div>
                        <h3 className="text-xs font-semibold text-foreground">
                          {selectedNode.title}
                        </h3>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-label={t('missions.action.retryNode')}
                          disabled={selectedNode.status === 'running'}
                          onClick={() =>
                            void retryMissionNode(
                              activeMission.id,
                              selectedNode.id,
                            )
                          }
                          className="h-6 px-1.5 text-[11px]"
                        >
                          <RotateCcwIcon className="size-3" />
                        </Button>
                        {selectedNode.status !== 'completed' &&
                          selectedNode.status !== 'skipped' && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-label={t('missions.action.skipNode')}
                              disabled={selectedNode.status === 'running'}
                              onClick={() =>
                                void skipMissionNode(
                                  activeMission.id,
                                  selectedNode.id,
                                )
                              }
                              className="h-6 px-1.5 text-[11px]"
                            >
                              <SkipForwardIcon className="size-3" />
                            </Button>
                          )}
                      </div>
                    </div>

                    <p className="text-[11px] leading-relaxed text-muted-foreground">
                      {selectedNode.description}
                    </p>

                    {selectedNode.outputMarkdown && (
                      <div className="max-h-56 overflow-auto rounded-lg border border-border/70 bg-background p-2.5 text-xs">
                        <Markdown>{selectedNode.outputMarkdown}</Markdown>
                      </div>
                    )}
                  </div>

                  {/* 节点结构化产物 */}
                  {selectedNode.artifacts.length > 0 ? (
                    <div className="space-y-2">
                      {selectedNode.artifacts.map((artifact) => (
                        <ArtifactPreviewCard
                          key={artifact.id}
                          artifact={artifact}
                        />
                      ))}
                    </div>
                  ) : !selectedNode.outputMarkdown ? (
                    <div className="rounded-xl border border-dashed border-border px-3 py-4 text-center text-[11px] text-muted-foreground">
                      {t('missions.inspector.noArtifacts')}
                    </div>
                  ) : null}

                  {/* 节点工具调用日志 */}
                  {selectedNode.toolLogs.length > 0 && (
                    <div className="space-y-1.5 rounded-xl border border-border bg-card p-3">
                      <div className="text-[11px] font-semibold text-foreground">
                        工具调用记录 ({selectedNode.toolLogs.length})
                      </div>
                      <div className="space-y-1">
                        {selectedNode.toolLogs.map((tl) => (
                          <div
                            key={tl.id}
                            className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-surface-subtle/60 px-2 py-1 text-[10.5px]"
                          >
                            <span className="truncate font-mono font-medium text-foreground">
                              {tl.toolName}
                            </span>
                            <Badge
                              variant={tl.ok ? 'secondary' : 'destructive'}
                              className="h-4 px-1 text-[9.5px]"
                            >
                              {tl.ok ? 'OK' : 'ERR'}
                            </Badge>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Browser Agent 实时视窗 */}
            <BrowserLivePane
              frame={browserLiveFrame}
              runtime={browserRuntime}
              onRefreshScreenshot={captureBrowserFrame}
              onCloseBrowser={closeBrowserSession}
            />
          </div>
        </aside>
      )}

      {/* 新建自主任务弹窗 */}
      <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('missions.createDialogTitle')}</DialogTitle>
            <DialogDescription className="text-xs">
              {t('missions.createDialogDesc')}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3.5 py-1">
            <div className="space-y-1.5">
              <Label htmlFor="mission-title-input" className="text-xs">
                {t('missions.fieldTitle')}
              </Label>
              <Input
                id="mission-title-input"
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                placeholder={t('missions.fieldTitlePlaceholder')}
                className="text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="mission-goal-input" className="text-xs">
                {t('missions.fieldGoal')}
              </Label>
              <Textarea
                id="mission-goal-input"
                value={draftGoal}
                onChange={(e) => setDraftGoal(e.target.value)}
                placeholder={t('missions.fieldGoalPlaceholder')}
                rows={4}
                className="text-xs"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label className="text-xs">
                  {t('missions.fieldApprovalMode')}
                </Label>
                <Select
                  value={draftApprovalMode}
                  onValueChange={(val) =>
                    setDraftApprovalMode(val as MissionApprovalMode)
                  }
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="plan_first" className="text-xs">
                      {t('missions.approval.plan_first')}
                    </SelectItem>
                    <SelectItem value="guard_risky" className="text-xs">
                      {t('missions.approval.guard_risky')}
                    </SelectItem>
                    <SelectItem value="full_auto" className="text-xs">
                      {t('missions.approval.full_auto')}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="mission-max-steps" className="text-xs">
                  {t('missions.fieldMaxSteps')}
                </Label>
                <Input
                  id="mission-max-steps"
                  type="number"
                  min={4}
                  max={200}
                  value={draftMaxSteps}
                  onChange={(e) => setDraftMaxSteps(e.target.value)}
                  className="h-8 text-xs tabular-nums"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="mission-max-cost" className="text-xs">
                  {t('missions.fieldMaxCost')}
                </Label>
                <Input
                  id="mission-max-cost"
                  type="number"
                  step="0.5"
                  min={0.2}
                  max={100}
                  value={draftMaxCost}
                  onChange={(e) => setDraftMaxCost(e.target.value)}
                  className="h-8 text-xs tabular-nums"
                />
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setCreateDialogOpen(false)}
            >
              {t('missions.cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              data-testid="confirm-create-mission-btn"
              disabled={!draftGoal.trim() || creating}
              onClick={() => void handleCreateMission()}
            >
              {creating && <Spinner size="sm" className="mr-1.5 size-3" />}
              {t('missions.createAndPlan')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除任务二次确认 */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={t('missions.deleteConfirmTitle')}
        description={t('missions.deleteConfirmDesc')}
        confirmText={t('missions.delete')}
        cancelText={t('missions.cancel')}
        destructive={true}
        onConfirm={async () => {
          if (!deleteTarget) return;
          const id = deleteTarget.id;
          setDeleteTarget(null);
          await deleteMission(id);
        }}
      />

      {/* 主动记忆与 SKILL.md 自我进化审阅抽屉 */}
      <EvolutionDrawer
        open={reflectionDrawerOpen}
        loading={reflectionLoading}
        reflection={activeReflection}
        onClose={closeReflectionDrawer}
        onRegenerate={
          activeMission
            ? () =>
                openReflectionForMission(activeMission.id, {
                  forceRegenerate: true,
                })
            : undefined
        }
        onToggleMemory={toggleMemoryCandidate}
        onUpdateMemory={updateMemoryCandidate}
        onToggleSkill={toggleSkillCandidate}
        onUpdateSkill={updateSkillCandidate}
        onCommit={commitActiveReflection}
      />
    </div>
  );
}
