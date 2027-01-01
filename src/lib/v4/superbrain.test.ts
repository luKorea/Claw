import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import {
  computeParetoFrontier,
  deleteMissionEvalRun,
  kbExtractGraph,
  kbGetGraphSnapshot,
  kbHybridGraphSearch,
  kbIndexEmbeddings,
  listMissionEvalRuns,
  resetSuperbrainFallbackForTest,
  runMissionEvalMatrix,
  scoreEvalOutput,
  worktreeCleanup,
  worktreeCreate,
  worktreeDiff,
  worktreeList,
  worktreeMerge,
} from '@/lib/v4/superbrain';
import type { MissionEvalRun } from '@/lib/v4/types';

const mockedInvoke = vi.mocked(invoke);

describe('lib/v4/superbrain', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    resetSuperbrainFallbackForTest();
    setBrowserFallbackOverrideForTest(null);
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
  });

  it('浏览器降级模式下支持 Git Worktree 沙箱与 GraphRAG 全链路', async () => {
    setBrowserFallbackOverrideForTest(true);

    const wt = await worktreeCreate({
      missionId: 'm_1',
      nodeId: 'n_coder',
      repoRoot: '/workspace/demo',
    });
    expect(wt.worktreePath).toContain('/workspace/demo/.claw-worktrees/');
    expect((await worktreeList('m_1')).some((w) => w.id === wt.id)).toBe(true);

    const diff = await worktreeDiff(wt.id);
    expect(diff.worktreeId).toBe(wt.id);

    const merged = await worktreeMerge(wt.id, 'feat: swarm merge');
    expect(merged.merged).toBe(true);
    expect(await worktreeCleanup(wt.id)).toBe(true);

    // GraphRAG
    const idxRes = await kbIndexEmbeddings({ kbId: 'kb_main' });
    expect(idxRes.indexedChunks).toBeGreaterThan(0);

    const extRes = await kbExtractGraph('kb_main');
    expect(extRes.entityCount).toBeGreaterThan(0);
    expect(extRes.relationCount).toBeGreaterThan(0);

    const snap = await kbGetGraphSnapshot('kb_main');
    expect(snap.entities.length).toBe(extRes.entityCount);

    const hits = await kbHybridGraphSearch({ kbId: 'kb_main', query: 'GraphRAG', topK: 4 });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]!.combinedScore).toBeGreaterThan(0);
  });

  it('Rubric 评分器、Pareto 前沿统计与 runMissionEvalMatrix 正确运转', async () => {
    setBrowserFallbackOverrideForTest(true);

    const scored = scoreEvalOutput({
      outputMarkdown: '### Plan\n- Implemented GraphRAG hybrid retrieval\n- Verified worktree merge',
      baselineOutput: 'GraphRAG hybrid retrieval worktree merge',
      latencyMs: 1200,
      costUsd: 0.005,
    });
    expect(scored.score).toBeGreaterThan(70);
    expect(scored.rubric.groundedness).toBeGreaterThan(80);

    // Pareto check: A dominates B (higher score, lower cost, lower latency); C is cheaper so also Pareto
    const mockRuns: MissionEvalRun[] = [
      {
        id: 'A',
        missionId: 'm1',
        baselineNodeId: 'n1',
        variantLabel: 'A',
        model: 'mA',
        promptOverride: '',
        outputMarkdown: 'x',
        tokensIn: 100,
        tokensOut: 100,
        latencyMs: 1000,
        costUsd: 0.01,
        score: 95,
        rubric: { accuracy: 95, completeness: 95, groundedness: 95, efficiency: 95 },
        createdAt: 1,
      },
      {
        id: 'B',
        missionId: 'm1',
        baselineNodeId: 'n1',
        variantLabel: 'B',
        model: 'mB',
        promptOverride: '',
        outputMarkdown: 'x',
        tokensIn: 100,
        tokensOut: 100,
        latencyMs: 2000,
        costUsd: 0.02,
        score: 80,
        rubric: { accuracy: 80, completeness: 80, groundedness: 80, efficiency: 80 },
        createdAt: 2,
      },
      {
        id: 'C',
        missionId: 'm1',
        baselineNodeId: 'n1',
        variantLabel: 'C',
        model: 'mC',
        promptOverride: '',
        outputMarkdown: 'x',
        tokensIn: 100,
        tokensOut: 100,
        latencyMs: 600,
        costUsd: 0.002,
        score: 85,
        rubric: { accuracy: 85, completeness: 85, groundedness: 85, efficiency: 98 },
        createdAt: 3,
      },
    ];
    expect(computeParetoFrontier(mockRuns)).toEqual(['A', 'C']);

    const summary = await runMissionEvalMatrix({
      missionId: 'm_eval_1',
      baselineNodeId: 'n_1',
      baselineOutput: 'Implement strict TypeScript parser with tests',
      variants: [
        { label: 'Sonnet 4.6', model: 'claude-sonnet-4-6', promptOverride: 'Strict mode' },
        { label: 'MiniMax M2.7', model: 'MiniMax-M2.7', promptOverride: 'Fast path' },
      ],
    });
    expect(summary.runs).toHaveLength(2);
    expect(summary.bestScoreRunId).toBeTruthy();
    expect(summary.paretoFrontierIds.length).toBeGreaterThanOrEqual(1);

    const saved = await listMissionEvalRuns('m_eval_1');
    expect(saved).toHaveLength(2);
    expect(await deleteMissionEvalRun(saved[0]!.id)).toBe(true);
  });

  it('Tauri IPC 模式正确映射 worktree.rs 与 graph_rag.rs 参数与返回结构', async () => {
    setBrowserFallbackOverrideForTest(false);

    mockedInvoke.mockResolvedValueOnce({
      worktreeId: 'wt_1',
      branchName: 'claw/b1',
      changedFiles: [{ path: 'a.ts', status: 'M', additions: 5, deletions: 1 }],
      unifiedDiff: '+hello',
    });
    const diff = await worktreeDiff('wt_1');
    expect(diff.diffText).toBe('+hello');

    mockedInvoke.mockResolvedValueOnce([
      {
        chunkId: 'c1',
        kbId: 'kb1',
        documentId: 'd1',
        documentTitle: 'arch.md',
        sourcePath: '/arch.md',
        content: 'GraphRAG',
        score: 0.91,
        bm25Score: 0.8,
        vectorScore: 0.95,
        graphScore: 0.88,
        matchedEntities: ['GraphRAG'],
      },
    ]);
    const hits = await kbHybridGraphSearch({ kbId: 'kb1', query: 'GraphRAG', topK: 5 });
    expect(hits[0]).toMatchObject({
      ftsScore: 0.8,
      vectorScore: 0.95,
      graphScore: 0.88,
      combinedScore: 0.91,
    });
    expect(mockedInvoke).toHaveBeenCalledWith('kb_hybrid_graph_search', {
      input: { kbIds: ['kb1'], query: 'GraphRAG', topK: 5, queryVector: null },
    });
  });
});
