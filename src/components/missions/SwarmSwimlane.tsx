import { useMemo, useState } from 'react';
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CheckIcon,
  ClapperboardIcon,
  ClockIcon,
  Code2Icon,
  CompassIcon,
  GlobeIcon,
  PauseCircleIcon,
  PencilIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  SkipForwardIcon,
  XIcon,
} from 'lucide-react';

import { useAvailableModels } from '@/hooks/useAvailableModels';
import { SWARM_ROLES, SWARM_ROLE_ORDER, getSwarmRoleLabel } from '@/lib/agi/swarm-roles';
import type {
  MissionLogEntry,
  MissionNode,
  MissionNodeStatus,
  SwarmRole,
} from '@/lib/agi/types';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';

const FOLLOW_DEFAULT_VALUE = '__follow_default__';

export interface SwarmSwimlaneProps {
  nodes: readonly MissionNode[];
  logs: readonly MissionLogEntry[];
  selectedNodeId: string | null;
  roleModelOverrides: Partial<Record<SwarmRole, string>>;
  onSelectNode: (nodeId: string) => void;
  onRoleModelOverride: (role: SwarmRole, modelId: string | null) => void;
  onEditNode: (
    nodeId: string,
    patch: { title: string; description: string },
  ) => Promise<void> | void;
  onRetryNode: (nodeId: string) => Promise<void> | void;
  onSkipNode: (nodeId: string) => Promise<void> | void;
  className?: string;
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

function getStatusBadge(status: MissionNodeStatus): {
  labelKey: I18nKey;
  className: string;
} {
  switch (status) {
    case 'running':
      return {
        labelKey: 'missions.nodeStatus.running',
        className: 'border-primary/35 bg-primary/12 text-primary',
      };
    case 'completed':
      return {
        labelKey: 'missions.nodeStatus.completed',
        className:
          'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
      };
    case 'failed':
      return {
        labelKey: 'missions.nodeStatus.failed',
        className:
          'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300',
      };
    case 'awaiting_approval':
      return {
        labelKey: 'missions.nodeStatus.awaiting_approval',
        className:
          'border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300',
      };
    case 'skipped':
      return {
        labelKey: 'missions.nodeStatus.skipped',
        className: 'border-border bg-muted text-muted-foreground',
      };
    case 'pending':
    default:
      return {
        labelKey: 'missions.nodeStatus.pending',
        className: 'border-border bg-surface-subtle text-muted-foreground',
      };
  }
}

function StatusGlyph({ status }: { status: MissionNodeStatus }) {
  switch (status) {
    case 'running':
      return <Spinner size="sm" className="size-3" />;
    case 'completed':
      return <CheckCircle2Icon className="size-3" />;
    case 'failed':
      return <AlertTriangleIcon className="size-3" />;
    case 'awaiting_approval':
      return <PauseCircleIcon className="size-3" />;
    case 'skipped':
      return <SkipForwardIcon className="size-3" />;
    case 'pending':
    default:
      return <ClockIcon className="size-3" />;
  }
}

/**
 * 5 角色 Swarm 协同泳道看板（Architect / Researcher / Coder / Reviewer / Director）
 *
 * 每条泳道支持独立覆写绑定模型、查看节点级实时流式日志，
 * 以及在线编辑节点指令、重试失败节点与跳过节点继续执行。
 */
export function SwarmSwimlane({
  nodes,
  logs,
  selectedNodeId,
  roleModelOverrides,
  onSelectNode,
  onRoleModelOverride,
  onEditNode,
  onRetryNode,
  onSkipNode,
  className,
}: SwarmSwimlaneProps) {
  const { t, resolvedLocale } = useI18n();
  const { flat: availableModels } = useAvailableModels();

  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const nodesByRole = useMemo(() => {
    const grouped: Record<SwarmRole, MissionNode[]> = {
      architect: [],
      researcher: [],
      coder: [],
      reviewer: [],
      director: [],
    };
    const sorted = [...nodes].sort((a, b) => a.seq - b.seq);
    for (const node of sorted) {
      grouped[node.role].push(node);
    }
    return grouped;
  }, [nodes]);

  const logsByNodeId = useMemo(() => {
    const map = new Map<string, MissionLogEntry[]>();
    for (const entry of logs) {
      if (!entry.nodeId) continue;
      const list = map.get(entry.nodeId) ?? [];
      list.push(entry);
      map.set(entry.nodeId, list);
    }
    return map;
  }, [logs]);

  const startEditing = (node: MissionNode) => {
    setEditingNodeId(node.id);
    setEditTitle(node.title);
    setEditDescription(node.description);
  };

  const cancelEditing = () => {
    setEditingNodeId(null);
    setEditTitle('');
    setEditDescription('');
  };

  const commitEditing = async (nodeId: string) => {
    const nextTitle = editTitle.trim();
    const nextDescription = editDescription.trim();
    if (!nextTitle) return;
    setSavingEdit(true);
    try {
      await onEditNode(nodeId, {
        title: nextTitle,
        description: nextDescription,
      });
      cancelEditing();
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div
      data-testid="swarm-swimlane-board"
      className={cn('flex gap-3 overflow-x-auto pb-2', className)}
    >
      {SWARM_ROLE_ORDER.map((role) => {
        const config = SWARM_ROLES[role];
        const RoleIcon = getRoleIcon(role);
        const laneNodes = nodesByRole[role];
        const currentOverride = roleModelOverrides[role] ?? '';
        const completedCount = laneNodes.filter(
          (n) => n.status === 'completed' || n.status === 'skipped',
        ).length;
        const hasRunning = laneNodes.some((n) => n.status === 'running');

        return (
          <section
            key={role}
            data-testid={`swarm-lane-${role}`}
            className="flex min-w-[236px] flex-1 shrink-0 flex-col rounded-xl border border-border bg-surface-subtle/50"
          >
            {/* 泳道头部：角色信息 + 独立模型覆写 */}
            <div className="space-y-2 border-b border-border/80 p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={cn(
                      'inline-flex size-6 shrink-0 items-center justify-center rounded-md border',
                      config.badgeClass,
                    )}
                  >
                    <RoleIcon className="size-3.5" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <h4 className="truncate whitespace-nowrap text-xs font-semibold text-foreground">
                        {getSwarmRoleLabel(role, resolvedLocale)}
                      </h4>
                      {hasRunning && (
                        <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary" />
                      )}
                    </div>
                  </div>
                </div>
                <Badge
                  variant="secondary"
                  className="shrink-0 whitespace-nowrap px-1.5 py-0 text-[10px] tabular-nums"
                >
                  {completedCount}/{laneNodes.length}
                </Badge>
              </div>

              <p className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                {resolvedLocale === 'en-US'
                  ? config.descriptionEn
                  : config.descriptionZh}
              </p>

              {/* 按角色覆写模型 */}
              <Select
                value={currentOverride || FOLLOW_DEFAULT_VALUE}
                onValueChange={(value) =>
                  onRoleModelOverride(
                    role,
                    value === FOLLOW_DEFAULT_VALUE ? null : value,
                  )
                }
              >
                <SelectTrigger
                  aria-label={`${getSwarmRoleLabel(role, resolvedLocale)} ${t('swarm.modelOverrideLabel')}`}
                  className="h-7 w-full bg-background px-2 text-[11px]"
                >
                  <SelectValue placeholder={t('swarm.modelFollowDefault')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={FOLLOW_DEFAULT_VALUE} className="text-xs">
                    {t('swarm.modelFollowDefault')}
                  </SelectItem>
                  {currentOverride &&
                    !availableModels.some((m) => m.id === currentOverride) && (
                      <SelectItem value={currentOverride} className="text-xs">
                        {currentOverride}
                      </SelectItem>
                    )}
                  {availableModels.map((model) => (
                    <SelectItem key={model.id} value={model.id} className="text-xs">
                      {model.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* 泳道节点卡片列表 */}
            <div className="flex flex-1 flex-col gap-2.5 p-2.5">
              {laneNodes.length === 0 ? (
                <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border/70 px-3 py-6 text-center text-[11px] text-muted-foreground">
                  {t('swarm.laneEmpty')}
                </div>
              ) : (
                laneNodes.map((node) => {
                  const statusBadge = getStatusBadge(node.status);
                  const selected = selectedNodeId === node.id;
                  const isEditing = editingNodeId === node.id;
                  const nodeLogs = (logsByNodeId.get(node.id) ?? []).slice(-4);

                  return (
                    <div
                      key={node.id}
                      data-testid={`swarm-node-${node.id}`}
                      onClick={() => {
                        if (!isEditing) onSelectNode(node.id);
                      }}
                      className={cn(
                        'flex flex-col gap-2 rounded-lg border bg-card p-2.5 transition-all',
                        !isEditing && 'cursor-pointer hover:border-primary/45',
                        selected
                          ? 'border-primary ring-2 ring-primary/20 shadow-xs'
                          : 'border-border',
                      )}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span
                          className={cn(
                            'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[10px] font-medium',
                            statusBadge.className,
                          )}
                        >
                          <StatusGlyph status={node.status} />
                          <span>{t(statusBadge.labelKey)}</span>
                        </span>
                        {node.attempts > 0 && (
                          <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground tabular-nums">
                            #{node.attempts}
                          </span>
                        )}
                      </div>

                      {isEditing ? (
                        <div
                          className="space-y-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Input
                            aria-label={t('swarm.editTitlePlaceholder')}
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            placeholder={t('swarm.editTitlePlaceholder')}
                            className="h-7 text-xs"
                          />
                          <Textarea
                            aria-label={t('swarm.editDescPlaceholder')}
                            value={editDescription}
                            onChange={(e) => setEditDescription(e.target.value)}
                            placeholder={t('swarm.editDescPlaceholder')}
                            rows={3}
                            className="min-h-16 text-xs"
                          />
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-6 px-2 text-[11px]"
                              onClick={cancelEditing}
                            >
                              <XIcon className="mr-1 size-3" />
                              {t('missions.cancel')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              className="h-6 px-2 text-[11px]"
                              disabled={!editTitle.trim() || savingEdit}
                              onClick={() => void commitEditing(node.id)}
                            >
                              <CheckIcon className="mr-1 size-3" />
                              {t('missions.action.saveNode')}
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="space-y-1">
                            <div className="text-xs font-semibold leading-snug text-foreground">
                              {node.title}
                            </div>
                            <p className="line-clamp-3 text-[11px] leading-relaxed text-muted-foreground">
                              {node.description}
                            </p>
                          </div>

                          {/* 节点实时流式日志片段 */}
                          {nodeLogs.length > 0 && (
                            <div className="rounded-md border border-border/70 bg-surface-subtle/80 p-1.5 font-mono text-[10px] leading-relaxed text-muted-foreground">
                              {nodeLogs.map((log) => (
                                <div
                                  key={log.id}
                                  className={cn(
                                    'truncate',
                                    log.level === 'error' &&
                                      'text-rose-600 dark:text-rose-400',
                                    log.level === 'warn' &&
                                      'text-amber-600 dark:text-amber-400',
                                    log.level === 'tool' && 'text-primary',
                                  )}
                                  title={log.message}
                                >
                                  {log.message}
                                </div>
                              ))}
                            </div>
                          )}

                          {/* 节点快捷接管动作：编辑 / 重试 / 跳过 */}
                          <div
                            className="flex flex-wrap items-center gap-1 border-t border-border/60 pt-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-label={`${t('missions.action.editNode')} ${node.title}`}
                              className="h-6 px-1.5 text-[10.5px] text-muted-foreground hover:text-foreground"
                              onClick={() => startEditing(node)}
                            >
                              <PencilIcon className="mr-1 size-3" />
                              {t('missions.action.editNode')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-label={`${t('missions.action.retryNode')} ${node.title}`}
                              disabled={node.status === 'running'}
                              className="h-6 px-1.5 text-[10.5px] text-muted-foreground hover:text-foreground"
                              onClick={() => void onRetryNode(node.id)}
                            >
                              <RotateCcwIcon className="mr-1 size-3" />
                              {t('missions.action.retryNode')}
                            </Button>
                            {node.status !== 'completed' &&
                              node.status !== 'skipped' && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  aria-label={`${t('missions.action.skipNode')} ${node.title}`}
                                  disabled={node.status === 'running'}
                                  className="h-6 px-1.5 text-[10.5px] text-muted-foreground hover:text-foreground"
                                  onClick={() => void onSkipNode(node.id)}
                                >
                                  <SkipForwardIcon className="mr-1 size-3" />
                                  {t('missions.action.skipNode')}
                                </Button>
                              )}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
