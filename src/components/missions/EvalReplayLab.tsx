import { useEffect, useMemo, useState } from 'react';
import {
  AwardIcon,
  ChevronDownIcon,
  ClockIcon,
  DollarSignIcon,
  FlaskConicalIcon,
  PlayIcon,
  SparklesIcon,
  Trash2Icon,
} from 'lucide-react';

import type { MissionNode } from '@/lib/agi/types';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useSuperbrainStore } from '@/stores/v4Workstation';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';

export interface EvalReplayLabProps {
  missionId: string;
  nodes: readonly MissionNode[];
}

/**
 * Pillar 5: Mission Time-Travel Fork & Replay + Multi-Model Benchmark Eval Matrix
 */
export function EvalReplayLab({ missionId, nodes }: EvalReplayLabProps) {
  const { t } = useI18n();

  const evalRuns = useSuperbrainStore((s) => s.evalRuns);
  const evalSummary = useSuperbrainStore((s) => s.evalSummary);
  const runningEval = useSuperbrainStore((s) => s.runningEval);
  const error = useSuperbrainStore((s) => s.error);

  const loadEvalRuns = useSuperbrainStore((s) => s.loadEvalRuns);
  const runEvalMatrix = useSuperbrainStore((s) => s.runEvalMatrix);
  const removeEvalRun = useSuperbrainStore((s) => s.removeEvalRun);

  const defaultNodeId = nodes[0]?.id ?? 'node_baseline';
  const [forkNodeId, setForkNodeId] = useState(defaultNodeId);
  const [modelsDraft, setModelsDraft] = useState(
    'claude-sonnet-4-6, gpt-4o, deepseek-chat',
  );
  const [promptOverride, setPromptOverride] = useState('');

  useEffect(() => {
    setForkNodeId(defaultNodeId);
  }, [defaultNodeId]);

  useEffect(() => {
    void loadEvalRuns(missionId);
  }, [missionId, loadEvalRuns]);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === forkNodeId) ?? null,
    [nodes, forkNodeId],
  );

  const maxLatency = useMemo(
    () => Math.max(1, ...evalRuns.map((r) => r.latencyMs)),
    [evalRuns],
  );
  const maxCost = useMemo(
    () => Math.max(0.001, ...evalRuns.map((r) => r.costUsd)),
    [evalRuns],
  );

  const handleRunMatrix = async () => {
    const models = modelsDraft
      .split(/[\n,，]+/)
      .map((m) => m.trim())
      .filter(Boolean);
    if (models.length === 0 || runningEval) return;

    const variants = models.map((model, idx) => ({
      label: `Fork #${idx + 1} · ${model}`,
      model,
      promptOverride: promptOverride.trim() || undefined,
    }));

    await runEvalMatrix({
      missionId,
      baselineNodeId: forkNodeId,
      baselineOutput:
        selectedNode?.outputMarkdown ?? selectedNode?.description ?? undefined,
      variants,
    });
  };

  return (
    <div data-testid="eval-replay-lab" className="space-y-4">
      {/* Time-Travel Fork & Replay Configurator */}
      <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-2xs">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <FlaskConicalIcon className="size-4 text-primary" />
              <h3 className="text-sm font-semibold">{t('evalLab.title')}</h3>
              <Badge variant="secondary" className="text-[10px] tabular-nums">
                {evalRuns.length} Runs
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              {t('evalLab.subtitle')}
            </p>
          </div>

          <Button
            type="button"
            size="sm"
            data-testid="eval-run-matrix-btn"
            disabled={runningEval || !modelsDraft.trim()}
            onClick={() => void handleRunMatrix()}
            className="h-8 gap-1.5 px-3 text-xs"
          >
            {runningEval ? (
              <Spinner size="sm" className="size-3.5" />
            ) : (
              <PlayIcon className="size-3.5" />
            )}
            {t('evalLab.runEval')}
          </Button>
        </div>

        <div className="grid items-end gap-3 md:grid-cols-2">
          <div className="min-w-0 space-y-1.5">
            <Label
              htmlFor="eval-fork-node"
              className="block whitespace-nowrap text-xs"
            >
              {t('evalLab.forkNode')}
            </Label>
            <div className="relative h-8 w-full min-w-0">
              <select
                id="eval-fork-node"
                data-testid="eval-fork-node-select"
                value={forkNodeId}
                onChange={(e) => setForkNodeId(e.target.value)}
                className="block h-8 min-h-8 max-h-8 w-full appearance-none truncate overflow-hidden rounded-md border border-input bg-background py-0 pr-7 pl-2.5 text-xs leading-8 whitespace-nowrap text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              >
                {nodes.length === 0 ? (
                  <option value="node_baseline">node_baseline</option>
                ) : (
                  nodes.map((node) => (
                    <option key={node.id} value={node.id}>
                      #{node.seq + 1} [{node.role}] {node.title}
                    </option>
                  ))
                )}
              </select>
              <ChevronDownIcon
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
            </div>
          </div>

          <div className="min-w-0 space-y-1.5">
            <Label
              htmlFor="eval-models-input"
              className="block whitespace-nowrap text-xs"
            >
              {t('evalLab.modelsLabel')}
            </Label>
            <Input
              id="eval-models-input"
              value={modelsDraft}
              onChange={(e) => setModelsDraft(e.target.value)}
              placeholder="claude-sonnet-4-6, gpt-4o, deepseek-chat"
              className="h-8 font-mono text-xs"
            />
          </div>
        </div>

        <div className="space-y-1">
          <Label htmlFor="eval-prompt-override" className="text-xs">
            {t('evalLab.promptOverride')}
          </Label>
          <Textarea
            id="eval-prompt-override"
            data-testid="eval-prompt-override"
            rows={2}
            value={promptOverride}
            onChange={(e) => setPromptOverride(e.target.value)}
            placeholder="例如：要求输出包含严格边界条件测试与性能压测指标…"
            className="text-xs"
          />
        </div>

        {error && (
          <div className="rounded-md border border-rose-500/35 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}
      </section>

      {/* Summary KPI Bar */}
      {evalRuns.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-border bg-card p-3 shadow-2xs">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <SparklesIcon className="size-3.5 text-primary" />
              <span>Pareto 前沿候选</span>
            </div>
            <div className="mt-1 font-mono text-base font-semibold tabular-nums">
              {evalSummary.paretoFrontierIds.length} / {evalRuns.length}
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-3 shadow-2xs">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <ClockIcon className="size-3.5 text-sky-500" />
              <span>平均延迟</span>
            </div>
            <div className="mt-1 font-mono text-base font-semibold tabular-nums">
              {Math.round(evalSummary.avgLatencyMs)} ms
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-3 shadow-2xs">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <DollarSignIcon className="size-3.5 text-emerald-500" />
              <span>累计评测费用</span>
            </div>
            <div className="mt-1 font-mono text-base font-semibold tabular-nums">
              ${evalSummary.totalCostUsd.toFixed(4)}
            </div>
          </div>
        </div>
      )}

      {/* Eval Matrix Comparison Bars */}
      <div className="space-y-2.5">
        {evalRuns.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-card/50 px-4 py-8 text-center text-xs text-muted-foreground">
            暂无评测记录。选择历史节点与多模型组合后点击「{t('evalLab.runEval')}」开始时间旅行对比评测。
          </div>
        ) : (
          evalRuns.map((run) => {
            const isBest = evalSummary.bestScoreRunId === run.id;
            const isPareto = evalSummary.paretoFrontierIds.includes(run.id);
            const scorePct = Math.max(0, Math.min(100, Math.round(run.score)));
            const latencyPct = Math.max(
              6,
              Math.min(100, Math.round((run.latencyMs / maxLatency) * 100)),
            );
            const costPct = Math.max(
              6,
              Math.min(100, Math.round((run.costUsd / maxCost) * 100)),
            );

            return (
              <div
                key={run.id}
                data-testid={`eval-run-card-${run.id}`}
                className={cn(
                  'space-y-3 rounded-xl border bg-card p-4 shadow-2xs',
                  isBest ? 'border-primary/45 ring-1 ring-primary/15' : 'border-border',
                )}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold text-foreground">
                        {run.variantLabel}
                      </span>
                      <Badge variant="secondary" className="font-mono text-[10px]">
                        {run.model}
                      </Badge>
                      {isBest && (
                        <Badge className="gap-1 text-[10px]">
                          <AwardIcon className="size-3" />
                          Best Score
                        </Badge>
                      )}
                      {isPareto && (
                        <Badge
                          variant="outline"
                          className="border-emerald-500/40 bg-emerald-500/12 text-[10px] text-emerald-700 dark:text-emerald-300"
                        >
                          Pareto Optimal
                        </Badge>
                      )}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      节点：{run.baselineNodeId} · Tokens: {run.tokensIn} in /{' '}
                      {run.tokensOut} out
                    </div>
                  </div>

                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`删除评测 ${run.variantLabel}`}
                    onClick={() => void removeEvalRun(run.id)}
                    className="size-7 p-0 text-muted-foreground hover:text-destructive"
                  >
                    <Trash2Icon className="size-3.5" />
                  </Button>
                </div>

                {/* Comparison Bars: Score / Latency / Cost */}
                <div className="grid gap-2.5 md:grid-cols-3">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-muted-foreground">综合得分</span>
                      <span className="font-mono font-semibold tabular-nums">
                        {scorePct}/100
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-emerald-500 transition-all"
                        style={{ width: `${scorePct}%` }}
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-muted-foreground">延迟</span>
                      <span className="font-mono font-semibold tabular-nums">
                        {run.latencyMs} ms
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-sky-500 transition-all"
                        style={{ width: `${latencyPct}%` }}
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-muted-foreground">费用</span>
                      <span className="font-mono font-semibold tabular-nums">
                        ${run.costUsd.toFixed(4)}
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-amber-500 transition-all"
                        style={{ width: `${costPct}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* Rubric Breakdown */}
                <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-muted-foreground tabular-nums">
                  <span>Accuracy: {Math.round(run.rubric.accuracy)}</span>
                  <span>·</span>
                  <span>Completeness: {Math.round(run.rubric.completeness)}</span>
                  <span>·</span>
                  <span>Groundedness: {Math.round(run.rubric.groundedness)}</span>
                  <span>·</span>
                  <span>Efficiency: {Math.round(run.rubric.efficiency)}</span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
