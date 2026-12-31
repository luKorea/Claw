import { useMemo } from 'react';
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ClapperboardIcon,
  ClockIcon,
  Code2Icon,
  CompassIcon,
  FileTextIcon,
  GlobeIcon,
  PauseCircleIcon,
  ShieldCheckIcon,
  SkipForwardIcon,
  WrenchIcon,
} from 'lucide-react';

import { SWARM_ROLES, getSwarmRoleLabel } from '@/lib/agi/swarm-roles';
import type {
  MissionNode,
  MissionNodeStatus,
  SwarmRole,
} from '@/lib/agi/types';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';

import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';

export interface MissionDagGraphProps {
  nodes: readonly MissionNode[];
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  className?: string;
}

const NODE_WIDTH = 228;
const NODE_HEIGHT = 122;
const COL_GAP = 64;
const ROW_GAP = 20;
const CANVAS_PAD_X = 24;
const CANVAS_PAD_Y = 36;

interface PositionedNode {
  node: MissionNode;
  layer: number;
  row: number;
  x: number;
  y: number;
}

interface DagEdge {
  id: string;
  fromId: string;
  toId: string;
  path: string;
  highlighted: boolean;
  completed: boolean;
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

function getNodeStatusMeta(status: MissionNodeStatus): {
  labelKey: I18nKey;
  pillClass: string;
  borderClass: string;
} {
  switch (status) {
    case 'running':
      return {
        labelKey: 'missions.nodeStatus.running',
        pillClass:
          'border-primary/35 bg-primary/12 text-primary dark:bg-primary/20',
        borderClass: 'border-primary/60 shadow-sm ring-1 ring-primary/20',
      };
    case 'completed':
      return {
        labelKey: 'missions.nodeStatus.completed',
        pillClass:
          'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
        borderClass: 'border-emerald-500/40',
      };
    case 'failed':
      return {
        labelKey: 'missions.nodeStatus.failed',
        pillClass:
          'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300',
        borderClass: 'border-rose-500/45',
      };
    case 'awaiting_approval':
      return {
        labelKey: 'missions.nodeStatus.awaiting_approval',
        pillClass:
          'border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300',
        borderClass: 'border-amber-500/50',
      };
    case 'skipped':
      return {
        labelKey: 'missions.nodeStatus.skipped',
        pillClass: 'border-border bg-muted text-muted-foreground',
        borderClass: 'border-border/70 opacity-75',
      };
    case 'pending':
    default:
      return {
        labelKey: 'missions.nodeStatus.pending',
        pillClass: 'border-border bg-surface-subtle text-muted-foreground',
        borderClass: 'border-border',
      };
  }
}

function NodeStatusIcon({ status }: { status: MissionNodeStatus }) {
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
 * 将无环（或含异常环时安全降级）DAG 节点按拓扑层级分列并计算精确坐标与贝塞尔连线。
 */
function computeDagLayout(
  nodes: readonly MissionNode[],
  selectedNodeId: string | null,
): {
  positioned: PositionedNode[];
  edges: DagEdge[];
  layerCount: number;
  canvasWidth: number;
  canvasHeight: number;
} {
  if (nodes.length === 0) {
    return {
      positioned: [],
      edges: [],
      layerCount: 0,
      canvasWidth: 0,
      canvasHeight: 0,
    };
  }

  const byId = new Map<string, MissionNode>();
  for (const node of nodes) {
    byId.set(node.id, node);
  }

  const layerMemo = new Map<string, number>();
  const visiting = new Set<string>();

  const resolveLayer = (id: string): number => {
    const cached = layerMemo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;

    visiting.add(id);
    const node = byId.get(id);
    let maxParentLayer = -1;
    if (node) {
      for (const depId of node.deps) {
        if (depId !== id && byId.has(depId)) {
          maxParentLayer = Math.max(maxParentLayer, resolveLayer(depId));
        }
      }
    }
    visiting.delete(id);

    const layer = maxParentLayer + 1;
    layerMemo.set(id, layer);
    return layer;
  };

  const columns = new Map<number, MissionNode[]>();
  let maxLayer = 0;

  const sortedNodes = [...nodes].sort((a, b) => a.seq - b.seq);
  for (const node of sortedNodes) {
    const layer = resolveLayer(node.id);
    maxLayer = Math.max(maxLayer, layer);
    const col = columns.get(layer) ?? [];
    col.push(node);
    columns.set(layer, col);
  }

  const positioned: PositionedNode[] = [];
  const positionById = new Map<string, PositionedNode>();
  let maxRows = 1;

  for (let layer = 0; layer <= maxLayer; layer++) {
    const colNodes = columns.get(layer) ?? [];
    maxRows = Math.max(maxRows, colNodes.length);
    colNodes.forEach((node, row) => {
      const x = CANVAS_PAD_X + layer * (NODE_WIDTH + COL_GAP);
      const y = CANVAS_PAD_Y + row * (NODE_HEIGHT + ROW_GAP);
      const item: PositionedNode = { node, layer, row, x, y };
      positioned.push(item);
      positionById.set(node.id, item);
    });
  }

  const edges: DagEdge[] = [];
  for (const target of positioned) {
    for (const depId of target.node.deps) {
      const source = positionById.get(depId);
      if (!source) continue;

      const x1 = source.x + NODE_WIDTH;
      const y1 = source.y + NODE_HEIGHT / 2;
      const x2 = target.x;
      const y2 = target.y + NODE_HEIGHT / 2;
      const deltaX = Math.max(28, (x2 - x1) * 0.45);
      const path = `M ${x1} ${y1} C ${x1 + deltaX} ${y1}, ${x2 - deltaX} ${y2}, ${x2} ${y2}`;

      edges.push({
        id: `${source.node.id}->${target.node.id}`,
        fromId: source.node.id,
        toId: target.node.id,
        path,
        highlighted:
          selectedNodeId === source.node.id || selectedNodeId === target.node.id,
        completed:
          source.node.status === 'completed' &&
          (target.node.status === 'completed' || target.node.status === 'running'),
      });
    }
  }

  const layerCount = maxLayer + 1;
  const canvasWidth =
    CANVAS_PAD_X * 2 + layerCount * NODE_WIDTH + Math.max(0, layerCount - 1) * COL_GAP;
  const canvasHeight =
    CANVAS_PAD_Y +
    24 +
    maxRows * NODE_HEIGHT +
    Math.max(0, maxRows - 1) * ROW_GAP;

  return {
    positioned,
    edges,
    layerCount,
    canvasWidth,
    canvasHeight,
  };
}

/**
 * 交互式自主任务 DAG 拓扑流程图组件
 *
 * 按拓扑层级分列展示任务节点，使用 SVG 贝塞尔曲线绘制依赖边，
 * 展示角色徽章、执行状态胶囊、重试次数与产物计数，支持点击选中联动右侧检查器。
 */
export function MissionDagGraph({
  nodes,
  selectedNodeId,
  onSelectNode,
  className,
}: MissionDagGraphProps) {
  const { t, resolvedLocale } = useI18n();

  const layout = useMemo(
    () => computeDagLayout(nodes, selectedNodeId),
    [nodes, selectedNodeId],
  );

  if (nodes.length === 0) {
    return (
      <div
        data-testid="mission-dag-empty"
        className={cn(
          'flex min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-border bg-surface-subtle/50 px-6 py-10 text-center',
          className,
        )}
      >
        <CompassIcon className="mb-2.5 size-8 text-muted-foreground/50" />
        <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
          {t('missions.dag.empty')}
        </p>
      </div>
    );
  }

  return (
    <div
      data-testid="mission-dag-graph"
      className={cn(
        'relative overflow-auto rounded-xl border border-border bg-surface-subtle/40',
        className,
      )}
    >
      <div
        className="relative"
        style={{
          width: `${layout.canvasWidth}px`,
          height: `${layout.canvasHeight}px`,
          minWidth: '100%',
        }}
      >
        {/* 阶段列标题 */}
        {Array.from({ length: layout.layerCount }, (_, layer) => (
          <div
            key={`stage-${layer}`}
            style={{
              left: `${CANVAS_PAD_X + layer * (NODE_WIDTH + COL_GAP)}px`,
              width: `${NODE_WIDTH}px`,
            }}
            className="pointer-events-none absolute top-2.5 flex items-center justify-between text-[11px] font-medium text-muted-foreground"
          >
            <span>{t('missions.dag.layer', { index: layer + 1 })}</span>
            <span className="h-px flex-1 bg-border/70 ml-2" />
          </div>
        ))}

        {/* SVG 依赖连线层 */}
        <svg
          aria-hidden="true"
          width={layout.canvasWidth}
          height={layout.canvasHeight}
          className="pointer-events-none absolute inset-0"
        >
          <defs>
            <marker
              id="mission-dag-arrow"
              markerWidth="8"
              markerHeight="8"
              refX="6"
              refY="3"
              orient="auto"
            >
              <path
                d="M0,0 L0,6 L6,3 z"
                className="fill-muted-foreground/55"
              />
            </marker>
            <marker
              id="mission-dag-arrow-active"
              markerWidth="8"
              markerHeight="8"
              refX="6"
              refY="3"
              orient="auto"
            >
              <path d="M0,0 L0,6 L6,3 z" className="fill-primary" />
            </marker>
          </defs>

          {layout.edges.map((edge) => (
            <path
              key={edge.id}
              data-testid={`dag-edge-${edge.id}`}
              d={edge.path}
              fill="none"
              strokeWidth={edge.highlighted ? 2.25 : 1.6}
              markerEnd={
                edge.highlighted
                  ? 'url(#mission-dag-arrow-active)'
                  : 'url(#mission-dag-arrow)'
              }
              className={cn(
                'transition-colors duration-200',
                edge.highlighted
                  ? 'stroke-primary'
                  : edge.completed
                    ? 'stroke-emerald-500/70'
                    : 'stroke-muted-foreground/40',
              )}
            />
          ))}
        </svg>

        {/* HTML 交互节点层 */}
        {layout.positioned.map(({ node, x, y }) => {
          const roleConfig = SWARM_ROLES[node.role];
          const RoleIcon = getRoleIcon(node.role);
          const statusMeta = getNodeStatusMeta(node.status);
          const selected = selectedNodeId === node.id;

          return (
            <button
              key={node.id}
              type="button"
              data-testid={`dag-node-${node.id}`}
              aria-pressed={selected}
              onClick={() => onSelectNode(node.id)}
              style={{
                left: `${x}px`,
                top: `${y}px`,
                width: `${NODE_WIDTH}px`,
                height: `${NODE_HEIGHT}px`,
              }}
              className={cn(
                'claw-press absolute flex flex-col justify-between rounded-xl border bg-card p-3 text-left shadow-2xs transition-all hover:border-primary/50 hover:shadow-xs',
                statusMeta.borderClass,
                selected && 'border-primary ring-2 ring-primary/25 shadow-sm',
              )}
            >
              {/* 顶部：角色徽章 + 状态胶囊 */}
              <div className="flex w-full items-center justify-between gap-1.5">
                <span
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium',
                    roleConfig.badgeClass,
                  )}
                >
                  <RoleIcon className="size-3 shrink-0" />
                  <span className="truncate">
                    {getSwarmRoleLabel(node.role, resolvedLocale)}
                  </span>
                </span>

                <span
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium',
                    statusMeta.pillClass,
                  )}
                >
                  <NodeStatusIcon status={node.status} />
                  <span>{t(statusMeta.labelKey)}</span>
                </span>
              </div>

              {/* 中部：标题与简介 */}
              <div className="min-w-0 space-y-0.5">
                <div className="truncate text-xs font-semibold text-foreground">
                  {node.title}
                </div>
                <p className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                  {node.description}
                </p>
              </div>

              {/* 底部：重试计数 / 依赖数 / 产物与工具调用计数 */}
              <div className="flex items-center justify-between gap-1.5 text-[10px] text-muted-foreground">
                <div className="flex items-center gap-1.5">
                  {node.attempts > 0 && (
                    <Badge
                      variant="secondary"
                      className="h-4 px-1.5 text-[10px] font-normal tabular-nums"
                    >
                      {t('missions.metrics.attempts', { count: node.attempts })}
                    </Badge>
                  )}
                  {node.deps.length > 0 && (
                    <span className="tabular-nums">
                      {t('missions.dag.depsCount', { count: node.deps.length })}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 tabular-nums">
                  {node.toolLogs.length > 0 && (
                    <span className="inline-flex items-center gap-0.5">
                      <WrenchIcon className="size-2.5" />
                      {node.toolLogs.length}
                    </span>
                  )}
                  {node.artifacts.length > 0 && (
                    <span className="inline-flex items-center gap-0.5 text-primary">
                      <FileTextIcon className="size-2.5" />
                      {node.artifacts.length}
                    </span>
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
