import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircleIcon,
  CpuIcon,
  FileTextIcon,
  GitForkIcon,
  NetworkIcon,
  RotateCcwIcon,
  SearchIcon,
  SparklesIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from 'lucide-react';

import { cn } from '@/lib/utils';
import type { KbEntity, KbEntityType, KbRelation } from '@/lib/v4/types';
import { useSuperbrainStore } from '@/stores/v4Workstation';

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

export interface KnowledgeGraphPaneProps {
  kbId: string;
  kbName: string;
}

const ENTITY_TYPE_META: Record<
  KbEntityType,
  {
    label: string;
    fill: string;
    stroke: string;
    badgeClass: string;
  }
> = {
  tech: {
    label: '技术 / 组件',
    fill: '#0284c7',
    stroke: '#38bdf8',
    badgeClass: 'border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300',
  },
  concept: {
    label: '核心概念',
    fill: '#7c3aed',
    stroke: '#a78bfa',
    badgeClass: 'border-violet-500/35 bg-violet-500/12 text-violet-700 dark:text-violet-300',
  },
  api: {
    label: '接口 / 协议',
    fill: '#059669',
    stroke: '#34d399',
    badgeClass: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  },
  person: {
    label: '人物 / 角色',
    fill: '#d97706',
    stroke: '#fbbf24',
    badgeClass: 'border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300',
  },
  org: {
    label: '组织 / 团队',
    fill: '#e11d48',
    stroke: '#fb7185',
    badgeClass: 'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300',
  },
  file: {
    label: '文件 / 模块',
    fill: '#4f46e5',
    stroke: '#818cf8',
    badgeClass: 'border-indigo-500/35 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300',
  },
  other: {
    label: '其他实体',
    fill: '#64748b',
    stroke: '#94a3b8',
    badgeClass: 'border-border bg-muted text-muted-foreground',
  },
};

const EMBEDDING_MODELS = [
  { value: 'text-embedding-3-small', label: 'text-embedding-3-small (Cloud)' },
  { value: 'nomic-embed-text', label: 'nomic-embed-text (Ollama Local)' },
  { value: 'local-hash', label: 'local-hash (零外网离线向量)' },
] as const;

interface NodePosition {
  id: string;
  x: number;
  y: number;
  radius: number;
}

const SVG_WIDTH = 760;
const SVG_HEIGHT = 420;
const ELLIPSE_CX = 380;
const ELLIPSE_CY = 210;
const ELLIPSE_RX = 260;
const ELLIPSE_RY = 142;

/**
 * 均匀径向椭圆布局（零外部图计算库依赖）：
 * 将 n 个实体节点均匀分布在 (380, 210, rx=260, ry=142) 椭圆周界上，最大化节点间距，
 * 避免中心连线与节点标签重叠。
 */
function computeForceLayout(
  entities: readonly KbEntity[],
  relations: readonly KbRelation[],
): Map<string, NodePosition> {
  const positions = new Map<string, NodePosition>();
  const count = entities.length;
  if (count === 0) return positions;

  const degree = new Map<string, number>();
  for (const rel of relations) {
    degree.set(rel.sourceId, (degree.get(rel.sourceId) ?? 0) + 1);
    degree.set(rel.targetId, (degree.get(rel.targetId) ?? 0) + 1);
  }

  entities.forEach((ent, idx) => {
    const deg = degree.get(ent.id) ?? 0;
    const radius = Math.min(24, 16 + Math.min(deg, 4) * 1.5 + Math.min(ent.chunkIds.length, 2));
    if (count === 1) {
      positions.set(ent.id, {
        id: ent.id,
        x: ELLIPSE_CX,
        y: ELLIPSE_CY,
        radius,
      });
      return;
    }
    const angle = -Math.PI / 2 + (idx / count) * Math.PI * 2;
    positions.set(ent.id, {
      id: ent.id,
      x: Math.round(ELLIPSE_CX + Math.cos(angle) * ELLIPSE_RX),
      y: Math.round(ELLIPSE_CY + Math.sin(angle) * ELLIPSE_RY),
      radius,
    });
  });

  return positions;
}

/**
 * Claw v4.0 Pillar 5 知识图谱与三路混合检索工作台 (SQLite Float32 Vector + 2-Hop GraphRAG)：
 * - 交互式 SVG 力导向实体关系图谱（按实体类型着色、带关系标签边、点击节点检视关联证据分片）
 * - 一键生成向量索引 (`kb_index_embeddings`) 与一键构建实体关系图谱 (`kb_extract_graph`)
 * - 三路混合 GraphRAG 检索 (`FTS5 + Vector + 2-hop GraphRAG`) 命中明细与分通道打分条
 */
export function KnowledgeGraphPane({ kbId, kbName }: KnowledgeGraphPaneProps) {
  const loading = useSuperbrainStore((s) => s.loading);
  const error = useSuperbrainStore((s) => s.error);
  const graphSnapshot = useSuperbrainStore((s) => s.graphSnapshot);
  const hybridHits = useSuperbrainStore((s) => s.hybridHits);
  const lastIndexResult = useSuperbrainStore((s) => s.lastIndexResult);
  const lastExtractResult = useSuperbrainStore((s) => s.lastExtractResult);
  const loadGraphSnapshot = useSuperbrainStore((s) => s.loadGraphSnapshot);
  const indexEmbeddings = useSuperbrainStore((s) => s.indexEmbeddings);
  const extractGraph = useSuperbrainStore((s) => s.extractGraph);
  const hybridGraphSearch = useSuperbrainStore((s) => s.hybridGraphSearch);

  const [embeddingModel, setEmbeddingModel] = useState<string>('text-embedding-3-small');
  const [indexing, setIndexing] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [topK, setTopK] = useState('6');
  const [hasSearched, setHasSearched] = useState(false);
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<KbEntityType | 'all'>('all');
  const [zoom, setZoom] = useState<number>(1);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    setSelectedEntityId(null);
    setHasSearched(false);
    void loadGraphSnapshot(kbId).catch(() => {});
  }, [kbId, loadGraphSnapshot]);

  const snapshot = graphSnapshot?.kbId === kbId ? graphSnapshot : null;
  const allEntities = useMemo(() => snapshot?.entities ?? [], [snapshot]);
  const allRelations = useMemo(() => snapshot?.relations ?? [], [snapshot]);

  const visibleEntities = useMemo(
    () =>
      typeFilter === 'all'
        ? allEntities
        : allEntities.filter((e) => e.entityType === typeFilter),
    [allEntities, typeFilter],
  );

  const visibleEntityIds = useMemo(
    () => new Set(visibleEntities.map((e) => e.id)),
    [visibleEntities],
  );

  const visibleRelations = useMemo(
    () =>
      allRelations.filter(
        (r) => visibleEntityIds.has(r.sourceId) && visibleEntityIds.has(r.targetId),
      ),
    [allRelations, visibleEntityIds],
  );

  const layoutMap = useMemo(
    () => computeForceLayout(visibleEntities, visibleRelations),
    [visibleEntities, visibleRelations],
  );

  const selectedEntity = useMemo(
    () => allEntities.find((e) => e.id === selectedEntityId) ?? null,
    [allEntities, selectedEntityId],
  );

  const selectedEntityRelations = useMemo(() => {
    if (!selectedEntity) return [];
    const entityById = new Map(allEntities.map((e) => [e.id, e]));
    return allRelations
      .filter((r) => r.sourceId === selectedEntity.id || r.targetId === selectedEntity.id)
      .map((r) => {
        const outgoing = r.sourceId === selectedEntity.id;
        const neighborId = outgoing ? r.targetId : r.sourceId;
        return {
          relation: r,
          outgoing,
          neighbor: entityById.get(neighborId) ?? null,
        };
      });
  }, [allEntities, allRelations, selectedEntity]);

  const presentTypes = useMemo(() => {
    const set = new Set<KbEntityType>();
    for (const ent of allEntities) {
      set.add(ent.entityType);
    }
    return Array.from(set);
  }, [allEntities]);

  const handleBuildEmbeddings = async () => {
    setIndexing(true);
    setStatusMsg(null);
    try {
      const res = await indexEmbeddings({ kbId, model: embeddingModel });
      setStatusMsg(res.message);
    } finally {
      setIndexing(false);
    }
  };

  const handleExtractGraph = async () => {
    setExtracting(true);
    setStatusMsg(null);
    try {
      const res = await extractGraph(kbId);
      setStatusMsg(res.message);
    } finally {
      setExtracting(false);
    }
  };

  const runHybridSearch = async (queryText: string) => {
    const trimmed = queryText.trim();
    if (!trimmed) return;
    setSearching(true);
    setHasSearched(true);
    try {
      await hybridGraphSearch(kbId, trimmed, Number(topK) || 6);
    } finally {
      setSearching(false);
    }
  };

  const handleSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await runHybridSearch(searchQuery);
  };

  return (
    <div
      data-testid="knowledge-graph-pane"
      className="claw-panel-enter flex flex-col gap-4"
    >
      {/* Top Pipeline Controls: Vector Embedding + Entity Graph Build */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/75 bg-card p-3.5 shadow-2xs">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <NetworkIcon className="size-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">
              {kbName} · 知识图谱 (GraphRAG)
            </h3>
          </div>
          <Badge variant="secondary" className="font-mono text-[10.5px] tabular-nums">
            向量 {snapshot?.embeddedChunkCount ?? 0}/{snapshot?.totalChunkCount ?? 0}
          </Badge>
          <Badge variant="outline" className="font-mono text-[10.5px] tabular-nums">
            {allEntities.length} 实体 · {allRelations.length} 关系
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Select value={embeddingModel} onValueChange={setEmbeddingModel}>
            <SelectTrigger
              aria-label="向量 Embedding 模型"
              className="h-7 w-52 text-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {EMBEDDING_MODELS.map((m) => (
                <SelectItem key={m.value} value={m.value}>
                  {m.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={indexing}
            onClick={() => void handleBuildEmbeddings()}
            className="claw-press h-7 gap-1 px-2.5 text-xs"
          >
            {indexing ? <Spinner className="size-3" /> : <CpuIcon className="size-3" />}
            <span>{indexing ? '向量索引中…' : '构建向量索引'}</span>
          </Button>

          <Button
            type="button"
            size="sm"
            disabled={extracting}
            onClick={() => void handleExtractGraph()}
            className="claw-press h-7 gap-1 px-2.5 text-xs"
          >
            {extracting ? <Spinner className="size-3" /> : <GitForkIcon className="size-3" />}
            <span>{extracting ? '抽取图谱中…' : '构建实体图谱'}</span>
          </Button>
        </div>
      </div>

      {/* Status / Error feedback */}
      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          <AlertCircleIcon className="size-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {(statusMsg || lastIndexResult?.kbId === kbId || lastExtractResult?.kbId === kbId) && (
        <div
          role="status"
          className="flex items-center gap-1.5 rounded-lg border border-primary/25 bg-primary/8 px-3 py-1.5 text-xs text-primary"
        >
          <SparklesIcon className="size-3.5 shrink-0" />
          <span>
            {statusMsg ??
              (lastExtractResult?.kbId === kbId
                ? lastExtractResult.message
                : lastIndexResult?.message)}
          </span>
        </div>
      )}

      {/* Main Graph Viewer + Selected Entity Evidence Inspector */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Interactive SVG Force-Directed Graph */}
        <section
          aria-label="实体关系图谱视窗"
          className="flex flex-col overflow-hidden rounded-xl border border-border/75 bg-card shadow-2xs xl:col-span-8"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/20 px-3.5 py-2">
            {/* Entity Type Filter Legend */}
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                aria-pressed={typeFilter === 'all'}
                onClick={() => setTypeFilter('all')}
                className={cn(
                  'rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors cursor-pointer',
                  typeFilter === 'all'
                    ? 'border-primary bg-primary/12 text-primary'
                    : 'border-border/70 text-muted-foreground hover:text-foreground',
                )}
              >
                全部 ({allEntities.length})
              </button>
              {presentTypes.map((type) => {
                const meta = ENTITY_TYPE_META[type];
                const active = typeFilter === type;
                return (
                  <button
                    key={type}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setTypeFilter(type)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors cursor-pointer',
                      active
                        ? meta.badgeClass
                        : 'border-border/70 text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <span
                      className="size-2 rounded-full"
                      style={{ backgroundColor: meta.fill }}
                    />
                    <span>{meta.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Zoom controls */}
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="缩小图谱"
                onClick={() => setZoom((z) => Math.max(0.7, Number((z - 0.15).toFixed(2))))}
                className="size-6"
              >
                <ZoomOutIcon className="size-3.5" />
              </Button>
              <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                {Math.round(zoom * 100)}%
              </span>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="放大图谱"
                onClick={() => setZoom((z) => Math.min(1.5, Number((z + 0.15).toFixed(2))))}
                className="size-6"
              >
                <ZoomInIcon className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="重置图谱视角"
                onClick={() => setZoom(1)}
                className="size-6"
              >
                <RotateCcwIcon className="size-3" />
              </Button>
            </div>
          </div>

          <div className="relative flex min-h-[340px] flex-1 items-center justify-center overflow-hidden bg-surface-subtle/50 p-2 dark:bg-rail">
            {loading && !snapshot ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Spinner size="sm" />
                <span>加载知识图谱快照…</span>
              </div>
            ) : visibleEntities.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
                <NetworkIcon className="size-7 text-muted-foreground/50" />
                <p className="text-xs text-muted-foreground">
                  当前知识库尚未生成实体图谱，点击上方「构建实体图谱」自动抽取概念与关系。
                </p>
              </div>
            ) : (
              <svg
                data-testid="knowledge-graph-svg"
                role="img"
                aria-label="知识图谱实体与关系网络"
                viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
                className="h-[360px] w-full select-none"
              >
                <defs>
                  <marker
                    id={`kb-arrow-${kbId}`}
                    viewBox="0 0 10 10"
                    refX="18"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 10 5 L 0 9 z" className="fill-muted-foreground/55" />
                  </marker>
                </defs>

                <g
                  transform={`translate(${SVG_WIDTH / 2}, ${SVG_HEIGHT / 2}) scale(${zoom}) translate(${-SVG_WIDTH / 2}, ${-SVG_HEIGHT / 2})`}
                >
                  {/* Relation Edges */}
                  {visibleRelations.map((rel, relIdx) => {
                    const src = layoutMap.get(rel.sourceId);
                    const tgt = layoutMap.get(rel.targetId);
                    if (!src || !tgt) return null;
                    const highlighted =
                      selectedEntityId !== null &&
                      (rel.sourceId === selectedEntityId || rel.targetId === selectedEntityId);
                    const dx = tgt.x - src.x;
                    const dy = tgt.y - src.y;
                    const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
                    // Stagger label along edge (0.38 vs 0.62) + small normal offset so center chords never collide
                    const t = relIdx % 2 === 0 ? 0.38 : 0.62;
                    const normalSign = relIdx % 2 === 0 ? -1 : 1;
                    const nx = (-dy / dist) * 10 * normalSign;
                    const ny = (dx / dist) * 10 * normalSign;
                    const labelX = src.x + dx * t + nx;
                    const labelY = src.y + dy * t + ny;
                    const shortRel =
                      rel.relation.length > 14
                        ? `${rel.relation.slice(0, 13)}…`
                        : rel.relation;
                    const pillW = Math.max(46, shortRel.length * 5.8 + 12);
                    return (
                      <g key={rel.id} data-testid={`graph-edge-${rel.id}`}>
                        <title>{rel.relation}</title>
                        <line
                          x1={src.x}
                          y1={src.y}
                          x2={tgt.x}
                          y2={tgt.y}
                          markerEnd={`url(#kb-arrow-${kbId})`}
                          className={cn(
                            'transition-all duration-200',
                            highlighted
                              ? 'stroke-primary stroke-[2.2]'
                              : 'stroke-border stroke-[1.4] opacity-80',
                          )}
                        />
                        <rect
                          x={labelX - pillW / 2}
                          y={labelY - 8}
                          width={pillW}
                          height={15}
                          rx={4}
                          className={cn(
                            'pointer-events-none',
                            highlighted
                              ? 'fill-card stroke-primary/50 stroke-[1]'
                              : 'fill-card/95 stroke-border/70 stroke-[0.75]',
                          )}
                        />
                        <text
                          x={labelX}
                          y={labelY + 2.5}
                          textAnchor="middle"
                          className={cn(
                            'font-mono text-[8.5px] pointer-events-none',
                            highlighted
                              ? 'fill-primary font-semibold'
                              : 'fill-muted-foreground',
                          )}
                        >
                          {shortRel}
                        </text>
                      </g>
                    );
                  })}

                  {/* Entity Nodes */}
                  {visibleEntities.map((ent) => {
                    const pos = layoutMap.get(ent.id);
                    if (!pos) return null;
                    const meta = ENTITY_TYPE_META[ent.entityType] ?? ENTITY_TYPE_META.other;
                    const isSelected = selectedEntityId === ent.id;
                    const displayName =
                      ent.name.length > 22 ? `${ent.name.slice(0, 21)}…` : ent.name;
                    const namePillW = Math.max(64, displayName.length * 6.8 + 16);
                    // Place top-half node labels above the circle and bottom-half labels below, keeping them outside interior chords
                    const labelAbove = pos.y < ELLIPSE_CY - 40;
                    const pillY = labelAbove ? -(pos.radius + 24) : pos.radius + 6;
                    const textY = labelAbove ? -(pos.radius + 12) : pos.radius + 18;
                    return (
                      <g
                        key={ent.id}
                        data-testid={`graph-node-${ent.id}`}
                        role="button"
                        tabIndex={0}
                        aria-label={`实体节点 ${ent.name}`}
                        aria-pressed={isSelected}
                        onClick={() => setSelectedEntityId(ent.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedEntityId(ent.id);
                          }
                        }}
                        transform={`translate(${pos.x}, ${pos.y})`}
                        className="cursor-pointer outline-none"
                      >
                        <title>
                          {ent.summary ? `${ent.name} — ${ent.summary}` : ent.name}
                        </title>
                        {isSelected && (
                          <circle
                            r={pos.radius + 6}
                            fill="none"
                            stroke={meta.stroke}
                            strokeWidth={2.5}
                            strokeDasharray="4 3"
                          />
                        )}
                        <circle
                          r={pos.radius}
                          fill={meta.fill}
                          stroke={isSelected ? '#ffffff' : meta.stroke}
                          strokeWidth={isSelected ? 2.5 : 1.5}
                          className="transition-transform duration-150"
                        />
                        <text
                          y={4}
                          textAnchor="middle"
                          className="fill-white font-mono text-[9.5px] font-semibold pointer-events-none"
                        >
                          {ent.chunkIds.length}
                        </text>
                        <rect
                          x={-namePillW / 2}
                          y={pillY}
                          width={namePillW}
                          height={18}
                          rx={5}
                          className={cn(
                            'pointer-events-none',
                            isSelected
                              ? 'fill-card stroke-primary/60 stroke-[1]'
                              : 'fill-card/95 stroke-border/60 stroke-[0.75]',
                          )}
                        />
                        <text
                          y={textY}
                          textAnchor="middle"
                          className={cn(
                            'text-[10.5px] pointer-events-none',
                            isSelected
                              ? 'fill-foreground font-semibold'
                              : 'fill-foreground/90 font-medium',
                          )}
                        >
                          {displayName}
                        </text>
                      </g>
                    );
                  })}
                </g>
              </svg>
            )}
          </div>
        </section>

        {/* Right 4 cols: Selected Entity Inspector & Linked Evidence Chunks */}
        <aside
          aria-label="实体详情与证据分片"
          className="flex flex-col rounded-xl border border-border/75 bg-card p-4 shadow-2xs xl:col-span-4"
        >
          <h4 className="mb-3 text-xs font-semibold text-foreground">
            实体详情与关联证据分片
          </h4>

          {!selectedEntity ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border/70 px-4 py-10 text-center">
              <NetworkIcon className="size-6 text-muted-foreground/50" />
              <p className="text-xs text-muted-foreground">
                点击左侧图谱中的任意实体节点，查看摘要、2-hop 邻接关系与关联证据分片 ID。
              </p>
            </div>
          ) : (
            <div
              data-testid="entity-inspector"
              className="claw-panel-enter flex flex-1 flex-col justify-between gap-3"
            >
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-semibold text-foreground">
                      {selectedEntity.name}
                    </span>
                    <Badge
                      variant="outline"
                      className={cn(
                        'text-[10px]',
                        (ENTITY_TYPE_META[selectedEntity.entityType] ?? ENTITY_TYPE_META.other)
                          .badgeClass,
                      )}
                    >
                      {(ENTITY_TYPE_META[selectedEntity.entityType] ?? ENTITY_TYPE_META.other)
                        .label}
                    </Badge>
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {selectedEntity.summary || '暂无实体摘要'}
                  </p>
                </div>

                {/* Linked Evidence Chunks */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                    <span>关联证据分片 ({selectedEntity.chunkIds.length})</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedEntity.chunkIds.length === 0 ? (
                      <span className="text-[11px] text-muted-foreground">无关联分片</span>
                    ) : (
                      selectedEntity.chunkIds.map((chunkId) => (
                        <span
                          key={chunkId}
                          className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 font-mono text-[10.5px] text-foreground"
                        >
                          <FileTextIcon className="size-3 text-primary" />
                          {chunkId}
                        </span>
                      ))
                    )}
                  </div>
                </div>

                {/* Connected Relations */}
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    邻接关系边 ({selectedEntityRelations.length})
                  </div>
                  {selectedEntityRelations.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground">暂无直接关系边</p>
                  ) : (
                    <div className="max-h-36 space-y-1.5 overflow-y-auto pr-0.5">
                      {selectedEntityRelations.map(({ relation, outgoing, neighbor }) => (
                        <div
                          key={relation.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="min-w-0 truncate">
                            <span className="font-mono text-[10px] text-primary">
                              {outgoing ? '→' : '←'} {relation.relation}
                            </span>
                            {neighbor && (
                              <button
                                type="button"
                                onClick={() => setSelectedEntityId(neighbor.id)}
                                className="ml-1.5 font-medium text-foreground underline-offset-2 hover:underline cursor-pointer"
                              >
                                {neighbor.name}
                              </button>
                            )}
                          </div>
                          <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                            {relation.weight.toFixed(2)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setSearchQuery(selectedEntity.name);
                  void runHybridSearch(selectedEntity.name);
                }}
                className="claw-press h-8 w-full gap-1.5 text-xs"
              >
                <SearchIcon className="size-3.5" />
                <span>按此实体执行三路 GraphRAG 检索</span>
              </Button>
            </div>
          )}
        </aside>
      </div>

      {/* 3-Way Hybrid GraphRAG Search Panel */}
      <section
        aria-label="三路混合 GraphRAG 检索"
        className="rounded-xl border border-border/75 bg-card p-4 shadow-2xs"
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-foreground">
              三路混合检索（FTS5 + Vector + 2-hop GraphRAG）
            </h4>
            <p className="text-xs text-muted-foreground">
              同步融合全文倒排、Float32 余弦相似度与 2-hop 实体图谱邻居加权，返回可溯源证据片段。
            </p>
          </div>
          <Select value={topK} onValueChange={setTopK}>
            <SelectTrigger aria-label="GraphRAG 返回条数" className="h-8 w-24 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="4">Top 4</SelectItem>
              <SelectItem value="6">Top 6</SelectItem>
              <SelectItem value="10">Top 10</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <form onSubmit={(e) => void handleSearchSubmit(e)} className="flex gap-2">
          <div className="relative flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="GraphRAG 检索查询"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="输入实体或跨文档推理问题，例如：SQLite GraphRAG、Git Worktree Sandbox..."
              className="pl-8 text-xs"
            />
          </div>
          <Button
            type="submit"
            size="sm"
            disabled={searching || !searchQuery.trim()}
            className="claw-press shrink-0 gap-1 text-xs"
          >
            {searching ? <Spinner size="sm" /> : <SearchIcon className="size-3.5" />}
            <span>三路混合检索</span>
          </Button>
        </form>

        <div data-testid="graphrag-search-results" className="mt-4">
          {searching ? (
            <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
              <Spinner size="sm" />
              <span>正在执行 FTS5 + Vector + 2-hop GraphRAG 融合检索…</span>
            </div>
          ) : hybridHits.length > 0 ? (
            <div className="space-y-2.5">
              {hybridHits.map((hit, idx) => (
                <article
                  key={`${hit.chunkId}-${idx}`}
                  data-testid={`graphrag-hit-${idx}`}
                  className="rounded-lg border border-border/75 bg-muted/20 p-3 transition-colors hover:border-primary/40"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded bg-primary/12 font-mono text-[10px] font-semibold text-primary tabular-nums">
                        #{idx + 1}
                      </span>
                      <span className="truncate text-xs font-semibold text-foreground">
                        {hit.documentTitle || hit.chunkId}
                      </span>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {hit.chunkId}
                      </span>
                    </div>
                    <Badge
                      variant="secondary"
                      className="font-mono text-[11px] font-semibold text-primary tabular-nums"
                    >
                      综合分 {hit.combinedScore.toFixed(3)}
                    </Badge>
                  </div>

                  {hit.sourcePath && (
                    <p className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">
                      {hit.sourcePath}
                    </p>
                  )}

                  <p className="mt-2 text-xs leading-relaxed text-foreground/90">
                    {hit.content}
                  </p>

                  {/* 3-Way Score Breakdown + Matched Entities */}
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2">
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[10.5px] tabular-nums">
                      <span className="text-sky-700 dark:text-sky-300">
                        FTS5 {hit.ftsScore.toFixed(2)}
                      </span>
                      <span className="text-emerald-700 dark:text-emerald-300">
                        Vector {hit.vectorScore.toFixed(2)}
                      </span>
                      <span className="text-violet-700 dark:text-violet-300">
                        Graph {hit.graphScore.toFixed(2)}
                      </span>
                    </div>
                    {hit.matchedEntities.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        {hit.matchedEntities.map((name) => (
                          <Badge
                            key={name}
                            variant="outline"
                            className="px-1.5 py-0 text-[10px]"
                          >
                            {name}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
                </article>
              ))}
            </div>
          ) : hasSearched ? (
            <div className="rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
              未命中相关图谱片段，请尝试先构建向量索引与实体图谱，或更换查询词。
            </div>
          ) : (
            <div className="rounded-lg border border-dashed py-6 text-center text-xs text-muted-foreground">
              输入查询词或点击上方图谱节点，测试 FTS5 + Float32 Vector + 2-hop GraphRAG 三路融合召回效果。
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
