import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIcon,
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  BarChart3Icon,
  CoinsIcon,
  CpuIcon,
  RefreshCwIcon,
  ZapIcon,
} from 'lucide-react';

import {
  calculateAnalyticsTotalCostUsd,
  calculateUsageCostUsd,
  formatUsd,
  getModelPricing,
} from '@/lib/pricing';
import { cn } from '@/lib/utils';
import { getUsageAnalytics } from '@/lib/workstation';
import type { UsageAnalytics, UsageByDay, UsageByModel } from '@/types/workstation';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

type AnalyticsRange = '7' | '30' | 'all';
type SortField = 'cost' | 'totalTokens' | 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'requests';

const RANGE_OPTIONS: ReadonlyArray<{ id: AnalyticsRange; label: string; days?: number }> = [
  { id: '7', label: '近 7 天', days: 7 },
  { id: '30', label: '近 30 天', days: 30 },
  { id: 'all', label: '全部', days: undefined },
];

function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

function formatExactNumber(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

function shortDateLabel(dateStr: string): string {
  const parts = dateStr.split('-');
  if (parts.length === 3) return `${parts[1]}/${parts[2]}`;
  return dateStr;
}

interface ModelRow extends UsageByModel {
  totalTokens: number;
  costUsd: number;
  label: string;
  inputPerMillion: number;
  outputPerMillion: number;
}

interface DailyTokensChartProps {
  days: UsageByDay[];
}

function DailyTokensChart({ days }: DailyTokensChartProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  const barRefs = useRef<Array<SVGGElement | null>>([]);

  const chartWidth = 960;
  const chartHeight = 224;
  const padLeft = 54;
  const padRight = 24;
  const padTop = 16;
  const padBottom = 32;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = chartHeight - padTop - padBottom;

  const maxDailyTotal = useMemo(() => {
    const peak = days.reduce((acc, d) => Math.max(acc, d.inputTokens + d.outputTokens), 0);
    return peak > 0 ? peak : 1000;
  }, [days]);

  if (days.length === 0) {
    return (
      <div className="flex h-52 items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground">
        所选时间范围内暂无每日 Token 消耗数据
      </div>
    );
  }

  const slotW = plotW / Math.max(days.length, 1);
  const barW = Math.min(48, Math.max(4, Math.min(slotW - 2, slotW * 0.56)));
  const activeIndex = hoveredIndex ?? focusedIndex;
  const activeDay = activeIndex !== null ? days[activeIndex] ?? null : null;
  const yTicks = [0, 0.5, 1];
  const labelStep = days.length > 14 ? Math.ceil(days.length / 8) : 1;
  const lastIdx = days.length - 1;
  const minStrideGapToLast = labelStep === 1 ? 1 : Math.max(2, Math.floor(labelStep * 0.75));

  return (
    <div className="relative">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <span className="size-2.5 rounded-xs bg-primary" />
            Input Token
          </span>
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <span className="size-2.5 rounded-xs bg-chart-2" />
            Output Token
          </span>
        </div>

        {activeDay ? (
          <div
            key={activeDay.date}
            className="claw-panel-enter flex items-center gap-3 rounded-md border bg-muted/40 px-2.5 py-1 text-[11px] tabular-nums"
          >
            <span className="font-medium text-foreground">{activeDay.date}</span>
            <span className="text-accent-foreground">
              输入 {formatExactNumber(activeDay.inputTokens)}
            </span>
            <span className="text-chart-2">
              输出 {formatExactNumber(activeDay.outputTokens)}
            </span>
            <span className="text-muted-foreground">{activeDay.requests} 次请求</span>
          </div>
        ) : (
          <span className="text-[11px] text-muted-foreground">
            悬停或使用键盘聚焦柱状条查看当日明细
          </span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${chartWidth} ${chartHeight}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label="每日 Input 与 Output Token 柱状图"
        className="block h-52 w-full select-none overflow-visible"
      >
        {yTicks.map((ratio) => {
          const y = padTop + plotH * (1 - ratio);
          return (
            <g key={ratio}>
              <line
                x1={padLeft}
                x2={chartWidth - padRight}
                y1={y}
                y2={y}
                stroke="currentColor"
                strokeOpacity={0.12}
                strokeDasharray={ratio === 0 ? undefined : '3 3'}
              />
              <text
                x={padLeft - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-muted-foreground text-[10px] tabular-nums"
              >
                {formatCompactTokens(maxDailyTotal * ratio)}
              </text>
            </g>
          );
        })}

        {days.map((day, idx) => {
          const cx = padLeft + slotW * idx + slotW / 2;
          const x = cx - barW / 2;
          const inputH = (day.inputTokens / maxDailyTotal) * plotH;
          const outputH = (day.outputTokens / maxDailyTotal) * plotH;
          const inputY = padTop + plotH - inputH;
          const outputY = inputY - outputH;
          const isActive = activeIndex === idx;
          const isFocused = focusedIndex === idx;
          const showDateLabel =
            idx === lastIdx ||
            (idx % labelStep === 0 && lastIdx - idx >= minStrideGapToLast);

          return (
            <g
              key={day.date}
              ref={(el) => {
                barRefs.current[idx] = el;
              }}
              tabIndex={0}
              role="button"
              aria-label={`${day.date}：输入 ${formatExactNumber(day.inputTokens)}，输出 ${formatExactNumber(day.outputTokens)}，${day.requests} 次请求`}
              onMouseEnter={() => setHoveredIndex(idx)}
              onMouseLeave={() => setHoveredIndex(null)}
              onFocus={() => setFocusedIndex(idx)}
              onBlur={() => setFocusedIndex((cur) => (cur === idx ? null : cur))}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' && idx + 1 < days.length) {
                  e.preventDefault();
                  barRefs.current[idx + 1]?.focus();
                } else if (e.key === 'ArrowLeft' && idx > 0) {
                  e.preventDefault();
                  barRefs.current[idx - 1]?.focus();
                }
              }}
              className="cursor-pointer outline-none"
            >
              <rect
                x={padLeft + slotW * idx + 1}
                y={padTop}
                width={Math.max(0, slotW - 2)}
                height={plotH}
                rx={4}
                stroke={isFocused ? 'var(--primary)' : 'none'}
                strokeWidth={isFocused ? 1.5 : 0}
                className={cn(
                  'transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  isActive ? 'fill-primary/8' : 'fill-transparent',
                )}
              />
              {inputH > 0 && (
                <rect
                  x={x}
                  y={inputY}
                  width={barW}
                  height={Math.max(1, inputH)}
                  rx={outputH > 0 ? 0 : 2.5}
                  fill="var(--chart-1)"
                  fillOpacity={isActive ? 1 : 0.88}
                  className="transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
                />
              )}
              {outputH > 0 && (
                <rect
                  x={x}
                  y={outputY}
                  width={barW}
                  height={Math.max(1, outputH)}
                  rx={2.5}
                  fill="var(--chart-2)"
                  fillOpacity={isActive ? 1 : 0.9}
                  className="transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
                />
              )}
              {showDateLabel && (
                <text
                  x={cx}
                  y={chartHeight - 10}
                  textAnchor="middle"
                  className="fill-muted-foreground text-[10px] tabular-nums"
                >
                  {shortDateLabel(day.date)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/**
 * Claw 2.0 Token 用量与费用估算分析仪表盘。
 */
export function AnalyticsView() {
  const [range, setRange] = useState<AnalyticsRange>('7');
  const [analytics, setAnalytics] = useState<UsageAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<SortField>('cost');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');

  const fetchAnalytics = useCallback(async (selectedRange: AnalyticsRange) => {
    setLoading(true);
    setError(null);
    const option = RANGE_OPTIONS.find((item) => item.id === selectedRange);
    try {
      const data = await getUsageAnalytics(option?.days);
      setAnalytics(data ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAnalytics(range);
  }, [fetchAnalytics, range]);

  const totalTokens = useMemo(() => {
    if (!analytics) return 0;
    return analytics.totalInputTokens + analytics.totalOutputTokens;
  }, [analytics]);

  const totalCostUsd = useMemo(() => {
    if (!analytics) return 0;
    return calculateAnalyticsTotalCostUsd(analytics);
  }, [analytics]);

  // Anthropic/主流接口中 inputTokens 不含 cacheReadTokens，用 cacheRead / (input + cacheRead) 避免命中率虚高撞顶 100%
  const cacheHitRate = useMemo(() => {
    if (!analytics) return 0;
    const denominator = analytics.totalInputTokens + analytics.totalCacheReadTokens;
    if (denominator <= 0) return 0;
    return Math.min(100, (analytics.totalCacheReadTokens / denominator) * 100);
  }, [analytics]);

  const modelRows = useMemo<ModelRow[]>(() => {
    if (!analytics) return [];
    const enriched = analytics.byModel.map((item) => {
      const pricing = getModelPricing(item.model);
      const costUsd = calculateUsageCostUsd(item.model, {
        inputTokens: item.inputTokens,
        outputTokens: item.outputTokens,
        cacheReadTokens: item.cacheReadTokens,
      });
      return {
        ...item,
        totalTokens: item.inputTokens + item.outputTokens,
        costUsd,
        label: pricing.label,
        inputPerMillion: pricing.inputPerMillion,
        outputPerMillion: pricing.outputPerMillion,
      };
    });

    const dir = sortDir === 'desc' ? -1 : 1;
    return enriched.sort((a, b) => {
      const av = sortBy === 'cost' ? a.costUsd : a[sortBy];
      const bv = sortBy === 'cost' ? b.costUsd : b[sortBy];
      if (av !== bv) return (av - bv) * dir;
      return a.model.localeCompare(b.model);
    });
  }, [analytics, sortBy, sortDir]);

  const maxModelCost = useMemo(
    () => Math.max(...modelRows.map((r) => r.costUsd), 0.0001),
    [modelRows],
  );

  const toggleSort = (field: SortField) => {
    if (sortBy === field) {
      setSortDir((cur) => (cur === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(field);
      setSortDir('desc');
    }
  };

  const renderSortIcon = (field: SortField) => {
    if (sortBy !== field) {
      return <ArrowUpDownIcon className="size-3 opacity-50" />;
    }
    return sortDir === 'desc' ? (
      <ArrowDownIcon className="size-3 text-primary" />
    ) : (
      <ArrowUpIcon className="size-3 text-primary" />
    );
  };

  const getAriaSort = (field: SortField): 'ascending' | 'descending' | 'none' => {
    if (sortBy !== field) return 'none';
    return sortDir === 'asc' ? 'ascending' : 'descending';
  };

  const daysWindow = range;
  const activeRangeIndex = Math.max(
    0,
    RANGE_OPTIONS.findIndex((opt) => opt.id === daysWindow),
  );

  return (
    <div className="claw-view-enter flex h-full min-h-0 w-full min-w-0 flex-1 flex-col bg-background">
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-border/70 px-5">
        <div className="flex min-w-0 items-center gap-2">
          <BarChart3Icon className="size-4 shrink-0 text-primary" />
          <h1 className="shrink-0 text-sm font-semibold tracking-tight text-foreground">
            Token 用量与费用分析
          </h1>
          {analytics && (
            <Badge variant="secondary" className="shrink-0 px-1.5 py-0.5 text-[11px] tabular-nums">
              {analytics.byDay.length} 天记录
            </Badge>
          )}
          <p className="hidden lg:inline min-w-0 truncate text-xs text-muted-foreground">
            汇总本机各 Provider 模型的 Token 吞吐、缓存命中收益与实时美元费用估算
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div
            role="group"
            aria-label="统计时间范围"
            className="relative grid h-8 grid-cols-3 items-center rounded-lg border bg-muted/30 p-0.5"
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc((100%-0.25rem)/3)] rounded-md bg-background shadow-xs transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
              style={{ transform: `translateX(${activeRangeIndex * 100}%)` }}
            />
            {RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setRange(opt.id)}
                className={cn(
                  'claw-press relative z-10 rounded-md px-2.5 py-1 text-center text-xs font-medium whitespace-nowrap transition-colors duration-200',
                  daysWindow === opt.id
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <Button
            variant="outline"
            size="sm"
            className="claw-press h-8 text-xs"
            onClick={() => void fetchAnalytics(daysWindow)}
            disabled={loading}
          >
            {loading ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3.5" />}
            刷新
          </Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto w-full max-w-6xl space-y-4">
          {error && (
            <div className="claw-panel-enter rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}

          {loading && !analytics ? (
            <div className="flex items-center justify-center gap-2 py-20 text-sm text-muted-foreground">
              <Spinner size="sm" />
              正在汇总用量统计...
            </div>
          ) : (
            <div key={daysWindow} className="claw-panel-enter space-y-4">
              {/* 4 KPI 卡片：1024px+ (lg:) 单行 4 列，1200x800 下无需折行 */}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="rounded-xl border bg-card p-3.5 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:border-primary/35 hover:shadow-xs">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>总消耗 Token</span>
                    <CpuIcon className="size-4 text-primary" />
                  </div>
                  <div className="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums">
                    {formatCompactTokens(totalTokens)}
                  </div>
                  <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">
                    输入 {formatCompactTokens(analytics?.totalInputTokens ?? 0)} · 输出{' '}
                    {formatCompactTokens(analytics?.totalOutputTokens ?? 0)}
                  </p>
                </div>

                <div className="rounded-xl border bg-card p-3.5 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:border-primary/35 hover:shadow-xs">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>预估总费用 ($)</span>
                    <CoinsIcon className="size-4 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <div className="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums">
                    {formatUsd(totalCostUsd)}
                  </div>
                  <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">
                    单次均价{' '}
                    {formatUsd(
                      analytics && analytics.totalRequests > 0
                        ? totalCostUsd / analytics.totalRequests
                        : 0,
                    )}
                  </p>
                </div>

                <div className="rounded-xl border bg-card p-3.5 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:border-primary/35 hover:shadow-xs">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>总请求数</span>
                    <ActivityIcon className="size-4 text-sky-600 dark:text-sky-400" />
                  </div>
                  <div className="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums">
                    {formatExactNumber(analytics?.totalRequests ?? 0)}
                  </div>
                  <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">
                    覆盖 {analytics?.byModel.length ?? 0} 个模型
                  </p>
                </div>

                <div className="rounded-xl border bg-card p-3.5 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:border-primary/35 hover:shadow-xs">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>缓存命中 Token</span>
                    <ZapIcon className="size-4 text-amber-500" />
                  </div>
                  <div className="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums">
                    {formatCompactTokens(analytics?.totalCacheReadTokens ?? 0)}
                  </div>
                  <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">
                    缓存命中率 {cacheHitRate.toFixed(1)}%
                    {analytics && analytics.totalReasoningTokens > 0
                      ? ` · 推理 ${formatCompactTokens(analytics.totalReasoningTokens)}`
                      : ''}
                  </p>
                  <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-amber-500 transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
                      style={{ width: `${Math.min(100, Math.max(0, cacheHitRate))}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* 每日柱状图 */}
              <div className="rounded-xl border bg-card p-4">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold">每日 Token 吞吐趋势</h2>
                    <p className="text-xs text-muted-foreground">
                      按自然日堆叠展示 Input 与 Output Token 消耗量
                    </p>
                  </div>
                  <Badge variant="outline" className="tabular-nums">
                    {analytics?.byDay.length ?? 0} 天
                  </Badge>
                </div>
                <DailyTokensChart days={analytics?.byDay ?? []} />
              </div>

              {/* 模型费用明细表 */}
              <div className="overflow-hidden rounded-xl border bg-card">
                <div className="flex items-center justify-between border-b border-border/70 px-5 py-3">
                  <div>
                    <h2 className="text-sm font-semibold">模型用量与成本明细</h2>
                    <p className="text-xs text-muted-foreground">
                      点击列头可切换升降序排列，本地 Ollama/LM Studio 模型按 $0.00 计费
                    </p>
                  </div>
                </div>

                {modelRows.length === 0 ? (
                  <div className="py-12 text-center text-xs text-muted-foreground">
                    暂无模型调用明细
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b bg-muted/30 text-[11px] text-muted-foreground">
                        <tr>
                          <th className="px-5 py-2.5 font-medium">模型</th>
                          <th
                            aria-sort={getAriaSort('requests')}
                            className="px-3 py-2.5 text-right font-medium"
                          >
                            <button
                              type="button"
                              onClick={() => toggleSort('requests')}
                              className={cn(
                                'claw-press inline-flex items-center gap-1 transition-colors',
                                sortBy === 'requests'
                                  ? 'font-semibold text-primary'
                                  : 'hover:text-foreground',
                              )}
                            >
                              请求数
                              {renderSortIcon('requests')}
                            </button>
                          </th>
                          <th
                            aria-sort={getAriaSort('inputTokens')}
                            className="px-3 py-2.5 text-right font-medium"
                          >
                            <button
                              type="button"
                              onClick={() => toggleSort('inputTokens')}
                              className={cn(
                                'claw-press inline-flex items-center gap-1 transition-colors',
                                sortBy === 'inputTokens'
                                  ? 'font-semibold text-primary'
                                  : 'hover:text-foreground',
                              )}
                            >
                              输入 Token
                              {renderSortIcon('inputTokens')}
                            </button>
                          </th>
                          <th
                            aria-sort={getAriaSort('outputTokens')}
                            className="px-3 py-2.5 text-right font-medium"
                          >
                            <button
                              type="button"
                              onClick={() => toggleSort('outputTokens')}
                              className={cn(
                                'claw-press inline-flex items-center gap-1 transition-colors',
                                sortBy === 'outputTokens'
                                  ? 'font-semibold text-primary'
                                  : 'hover:text-foreground',
                              )}
                            >
                              输出 Token
                              {renderSortIcon('outputTokens')}
                            </button>
                          </th>
                          <th
                            aria-sort={getAriaSort('cacheReadTokens')}
                            className="px-3 py-2.5 text-right font-medium"
                          >
                            <button
                              type="button"
                              onClick={() => toggleSort('cacheReadTokens')}
                              className={cn(
                                'claw-press inline-flex items-center gap-1 transition-colors',
                                sortBy === 'cacheReadTokens'
                                  ? 'font-semibold text-primary'
                                  : 'hover:text-foreground',
                              )}
                            >
                              缓存命中
                              {renderSortIcon('cacheReadTokens')}
                            </button>
                          </th>
                          <th
                            aria-sort={getAriaSort('cost')}
                            className="px-5 py-2.5 text-right font-medium"
                          >
                            <button
                              type="button"
                              onClick={() => toggleSort('cost')}
                              className={cn(
                                'claw-press inline-flex items-center gap-1 transition-colors',
                                sortBy === 'cost'
                                  ? 'font-semibold text-primary'
                                  : 'hover:text-foreground',
                              )}
                            >
                              预估费用
                              {renderSortIcon('cost')}
                            </button>
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {modelRows.map((row) => {
                          const sharePct = Math.max(
                            4,
                            Math.round((row.costUsd / maxModelCost) * 100),
                          );
                          return (
                            <tr
                              key={row.model}
                              className="transition-colors duration-150 hover:bg-muted/30"
                            >
                              <td className="px-5 py-2.5">
                                <div className="font-medium text-foreground">{row.label}</div>
                                <div className="mt-0.5 flex items-center gap-2 font-mono text-[10px] text-muted-foreground">
                                  <span>{row.model}</span>
                                  <span>
                                    ${row.inputPerMillion}/${row.outputPerMillion} per 1M
                                  </span>
                                </div>
                              </td>
                              <td className="px-3 py-2.5 text-right tabular-nums">
                                {formatExactNumber(row.requests)}
                              </td>
                              <td className="px-3 py-2.5 text-right tabular-nums">
                                {formatExactNumber(row.inputTokens)}
                              </td>
                              <td className="px-3 py-2.5 text-right tabular-nums">
                                {formatExactNumber(row.outputTokens)}
                              </td>
                              <td className="px-3 py-2.5 text-right text-muted-foreground tabular-nums">
                                {formatExactNumber(row.cacheReadTokens)}
                              </td>
                              <td className="px-5 py-2.5 text-right">
                                <div className="font-semibold text-foreground tabular-nums">
                                  {formatUsd(row.costUsd)}
                                </div>
                                <div className="mt-1 ml-auto h-1 w-20 overflow-hidden rounded-full bg-muted">
                                  <div
                                    className="h-full rounded-full bg-primary transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
                                    style={{ width: `${row.costUsd > 0 ? sharePct : 0}%` }}
                                  />
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot className="border-t bg-muted/20 font-semibold">
                        <tr>
                          <td className="px-5 py-2.5">合计</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            {formatExactNumber(analytics?.totalRequests ?? 0)}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            {formatExactNumber(analytics?.totalInputTokens ?? 0)}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            {formatExactNumber(analytics?.totalOutputTokens ?? 0)}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            {formatExactNumber(analytics?.totalCacheReadTokens ?? 0)}
                          </td>
                          <td className="px-5 py-2.5 text-right text-primary tabular-nums">
                            {formatUsd(totalCostUsd)}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
