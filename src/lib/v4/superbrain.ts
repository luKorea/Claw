/**
 * Pillar 5: Superbrain Engine (Git Worktree Sandbox + SQLite GraphRAG + Mission Replay & Eval Matrix)
 *
 * - Git Worktree 并行编码沙箱 5 命令（与 `src-tauri/src/commands/worktree.rs` 对齐）
 * - 纯 SQLite Float32 向量 + 2-hop 实体关系图谱 GraphRAG 4 命令（与 `graph_rag.rs` 对齐）
 * - 任务时间旅行回放 + 多模型/多提示词评测矩阵 (`runMissionEvalMatrix`, Rubric 评分器, Pareto 前沿统计)
 */

import { shouldUseBrowserFallback, tauriInvoke } from '@/lib/tauri-bridge';
import { now, uuid } from '@/lib/utils';
import type {
  KbExtractGraphResult,
  KbGraphSnapshot,
  KbHybridGraphHit,
  KbIndexEmbeddingsInput,
  KbIndexEmbeddingsResult,
  MissionEvalMatrixSummary,
  MissionEvalRubric,
  MissionEvalRun,
  MissionEvalVariantConfig,
  MissionWorktree,
  WorktreeDiffResult,
  WorktreeMergeResult,
} from '@/lib/v4/types';

// ── Browser Fallback State ──────────────────────────────────────────────────

interface SuperbrainFallbackState {
  worktrees: MissionWorktree[];
  diffs: Record<string, WorktreeDiffResult>;
  graphs: Record<string, KbGraphSnapshot>;
  evalRuns: MissionEvalRun[];
}

function createDefaultGraphSnapshot(kbId: string): KbGraphSnapshot {
  return {
    kbId,
    embeddedChunkCount: 18,
    totalChunkCount: 18,
    entities: [
      {
        id: 'ent_claw_os',
        kbId,
        name: 'Claw v4.0 AGI OS',
        entityType: 'tech',
        summary: '桌面级全能自主代理工作站核心架构',
        chunkIds: ['chk_1', 'chk_2'],
      },
      {
        id: 'ent_sqlite_graph',
        kbId,
        name: 'SQLite GraphRAG',
        entityType: 'tech',
        summary: '零容器 Float32 向量 + FTS5 + 2-hop 图谱检索引擎',
        chunkIds: ['chk_2', 'chk_3'],
      },
      {
        id: 'ent_worktree',
        kbId,
        name: 'Git Worktree Sandbox',
        entityType: 'concept',
        summary: 'Swarm 多代理隔离分支并行编码与一键合入机制',
        chunkIds: ['chk_4'],
      },
      {
        id: 'ent_mcp_2025',
        kbId,
        name: 'Remote MCP 2025',
        entityType: 'api',
        summary: 'Streamable HTTP + OAuth 2.1 PKCE 远程工具生态协议',
        chunkIds: ['chk_5'],
      },
      {
        id: 'ent_nle_canvas',
        kbId,
        name: 'Canvas PNG Caption Engine',
        entityType: 'tech',
        summary: '免 libass 透明 PNG 花字字幕叠加引擎',
        chunkIds: ['chk_6'],
      },
    ],
    relations: [
      {
        id: 'rel_1',
        kbId,
        sourceId: 'ent_claw_os',
        targetId: 'ent_sqlite_graph',
        relation: 'POWERED_BY',
        weight: 0.95,
        evidenceChunkId: 'chk_2',
      },
      {
        id: 'rel_2',
        kbId,
        sourceId: 'ent_claw_os',
        targetId: 'ent_worktree',
        relation: 'ISOLATES_SWARM_WITH',
        weight: 0.91,
        evidenceChunkId: 'chk_4',
      },
      {
        id: 'rel_3',
        kbId,
        sourceId: 'ent_claw_os',
        targetId: 'ent_mcp_2025',
        relation: 'EXTENDS_VIA',
        weight: 0.88,
        evidenceChunkId: 'chk_5',
      },
      {
        id: 'rel_4',
        kbId,
        sourceId: 'ent_claw_os',
        targetId: 'ent_nle_canvas',
        relation: 'RENDERS_VIDEO_WITH',
        weight: 0.85,
        evidenceChunkId: 'chk_6',
      },
      {
        id: 'rel_5',
        kbId,
        sourceId: 'ent_worktree',
        targetId: 'ent_sqlite_graph',
        relation: 'INDEXES_DIFF_INTO',
        weight: 0.76,
        evidenceChunkId: 'chk_3',
      },
    ],
  };
}

function createInitialSuperbrainState(): SuperbrainFallbackState {
  const ts = now();
  return {
    worktrees: [
      {
        id: 'wt_demo_coder_1',
        missionId: 'mission_demo_1',
        nodeId: 'node_coder_1',
        repoRoot: '/workspace/claw-client',
        branchName: 'claw/wt-node-coder-1',
        worktreePath: '/workspace/claw-client/.claw-worktrees/wt-node-coder-1',
        status: 'active',
        createdAt: ts - 600_000,
      },
    ],
    diffs: {
      wt_demo_coder_1: {
        worktreeId: 'wt_demo_coder_1',
        branchName: 'claw/wt-node-coder-1',
        changedFiles: [
          {
            path: 'src/lib/v4/superbrain.ts',
            status: 'M',
            additions: 48,
            deletions: 6,
          },
          {
            path: 'src/lib/v4/superbrain.test.ts',
            status: 'A',
            additions: 92,
            deletions: 0,
          },
        ],
        diffText: [
          'diff --git a/src/lib/v4/superbrain.ts b/src/lib/v4/superbrain.ts',
          '--- a/src/lib/v4/superbrain.ts',
          '+++ b/src/lib/v4/superbrain.ts',
          '@@ -1,4 +1,8 @@',
          '+export function computeParetoFrontier(runs: MissionEvalRun[]): string[] {',
          '+  // Filter non-dominated runs across score(+), cost(-), latency(-)',
          '+  return runs.map((r) => r.id);',
          '+}',
        ].join('\n'),
        hasConflicts: false,
      },
    },
    graphs: {},
    evalRuns: [
      {
        id: 'eval_demo_1',
        missionId: 'mission_demo_1',
        baselineNodeId: 'node_coder_1',
        variantLabel: 'Claude Sonnet 4.6 · Strict Spec',
        model: 'claude-sonnet-4-6',
        promptOverride: 'Prioritize zero-regression TypeScript strict types and edge tests.',
        outputMarkdown:
          '### Verification Summary\n- Implemented isolated worktree merge guard\n- Added 12 unit tests covering conflict rollback\n- Latency and token budget within target.',
        tokensIn: 2400,
        tokensOut: 780,
        latencyMs: 2150,
        costUsd: 0.0189,
        score: 92,
        rubric: {
          accuracy: 95,
          completeness: 92,
          groundedness: 91,
          efficiency: 89,
          notes: 'High precision with concise diff.',
        },
        createdAt: ts - 300_000,
      },
      {
        id: 'eval_demo_2',
        missionId: 'mission_demo_1',
        baselineNodeId: 'node_coder_1',
        variantLabel: 'MiniMax-M2.7 · Fast Path',
        model: 'MiniMax-M2.7',
        promptOverride: 'Produce concise implementation with fast turnaround.',
        outputMarkdown:
          '### Fast Path Output\n- Added worktree wrapper and basic diff view\n- Passed smoke checks.',
        tokensIn: 1900,
        tokensOut: 520,
        latencyMs: 1180,
        costUsd: 0.0042,
        score: 84,
        rubric: {
          accuracy: 84,
          completeness: 80,
          groundedness: 83,
          efficiency: 94,
          notes: 'Lowest cost/latency on Pareto frontier.',
        },
        createdAt: ts - 240_000,
      },
    ],
  };
}

let superbrainFallback: SuperbrainFallbackState = createInitialSuperbrainState();

/** 仅供单元测试重置 Pillar 5 浏览器降级状态。 */
export function resetSuperbrainFallbackForTest(): void {
  superbrainFallback = createInitialSuperbrainState();
}

// ── Git Worktree Sandbox Wrappers (5 commands) ──────────────────────────────

/** 1. 为指定 Mission 节点创建隔离的 Git Worktree（强制位于 `<repoRoot>/.claw-worktrees/`）。 */
export async function worktreeCreate(input: {
  missionId: string;
  nodeId: string;
  repoRoot: string;
  branchName?: string;
}): Promise<MissionWorktree> {
  if (shouldUseBrowserFallback()) {
    const id = `wt_${uuid().slice(0, 8)}`;
    const branchName = input.branchName?.trim() || `claw/${input.nodeId}-${id.slice(-4)}`;
    const cleanRoot = input.repoRoot.replace(/[\\/]+$/, '');
    const wt: MissionWorktree = {
      id,
      missionId: input.missionId,
      nodeId: input.nodeId,
      repoRoot: cleanRoot,
      branchName,
      worktreePath: `${cleanRoot}/.claw-worktrees/${id}`,
      status: 'active',
      createdAt: now(),
    };
    superbrainFallback.worktrees.unshift(wt);
    superbrainFallback.diffs[id] = {
      worktreeId: id,
      branchName,
      changedFiles: [],
      diffText: '# No uncommitted changes yet in this worktree.',
      hasConflicts: false,
    };
    return { ...wt };
  }
  return tauriInvoke<MissionWorktree>('worktree_create', { input });
}

/** 2. 列出指定任务（或全部）的 Git Worktree 沙箱。 */
export async function worktreeList(missionId?: string): Promise<MissionWorktree[]> {
  if (shouldUseBrowserFallback()) {
    const list = missionId
      ? superbrainFallback.worktrees.filter((w) => w.missionId === missionId)
      : superbrainFallback.worktrees;
    return list.map((w) => ({ ...w }));
  }
  const raw = await tauriInvoke<MissionWorktree[]>('worktree_list', {
    missionId: missionId ?? null,
  });
  return Array.isArray(raw) ? raw : [];
}

/** 3. 获取指定 Worktree 相对基线的统一 Diff 与冲突标记。 */
export async function worktreeDiff(worktreeId: string): Promise<WorktreeDiffResult> {
  if (shouldUseBrowserFallback()) {
    const existing = superbrainFallback.diffs[worktreeId];
    if (existing) return structuredClone(existing);
    const wt = superbrainFallback.worktrees.find((w) => w.id === worktreeId);
    return {
      worktreeId,
      branchName: wt?.branchName ?? 'unknown',
      changedFiles: [],
      diffText: '',
      hasConflicts: false,
    };
  }
  const raw = await tauriInvoke<Record<string, unknown>>('worktree_diff', { worktreeId });
  return {
    worktreeId: String(raw.worktreeId ?? worktreeId),
    branchName: String(raw.branchName ?? ''),
    changedFiles: Array.isArray(raw.changedFiles)
      ? (raw.changedFiles as WorktreeDiffResult['changedFiles'])
      : [],
    diffText: String(raw.diffText ?? raw.unifiedDiff ?? ''),
    hasConflicts: Boolean(raw.hasConflicts ?? false),
  };
}

/** 4. 一键将指定 Worktree 改动合入主工作区分支。 */
export async function worktreeMerge(
  worktreeId: string,
  commitMessage?: string,
): Promise<WorktreeMergeResult> {
  if (shouldUseBrowserFallback()) {
    const wt = superbrainFallback.worktrees.find((w) => w.id === worktreeId);
    if (!wt) {
      return {
        worktreeId,
        merged: false,
        conflictFiles: [],
        message: `未找到 Worktree: ${worktreeId}`,
      };
    }
    wt.status = 'merged';
    return {
      worktreeId,
      merged: true,
      commitHash: uuid().replace(/-/g, '').slice(0, 7),
      conflictFiles: [],
      message: `已将分支 ${wt.branchName} 合入当前工作区${commitMessage ? ` (${commitMessage})` : ''}`,
    };
  }
  const raw = await tauriInvoke<Record<string, unknown>>('worktree_merge', {
    input: { worktreeId, commitMessage: commitMessage ?? null },
  });
  return {
    worktreeId: String(raw.worktreeId ?? worktreeId),
    merged: Boolean(raw.merged),
    commitHash:
      typeof raw.commitHash === 'string'
        ? raw.commitHash
        : typeof raw.mergedCommit === 'string'
          ? raw.mergedCommit
          : null,
    conflictFiles: Array.isArray(raw.conflictFiles) ? raw.conflictFiles.map(String) : [],
    message: String(raw.message ?? ''),
  };
}

/** 5. 回收并清理指定 Worktree 目录与分支元数据。 */
export async function worktreeCleanup(worktreeId: string): Promise<boolean> {
  if (shouldUseBrowserFallback()) {
    const wt = superbrainFallback.worktrees.find((w) => w.id === worktreeId);
    if (!wt) return false;
    wt.status = 'cleaned';
    return true;
  }
  const raw = await tauriInvoke<boolean | { removedWorktree?: boolean }>('worktree_cleanup', {
    worktreeId,
  });
  if (typeof raw === 'boolean') return raw;
  return Boolean(raw?.removedWorktree ?? true);
}

// ── SQLite Float32 Vector + 2-Hop GraphRAG Wrappers (4 commands) ────────────

/** 6. 对知识库分片生成 Float32 Embedding 向量索引（云端 Embedding API 或本机 Ollama）。 */
export async function kbIndexEmbeddings(
  input: KbIndexEmbeddingsInput,
): Promise<KbIndexEmbeddingsResult> {
  if (shouldUseBrowserFallback()) {
    const snap =
      superbrainFallback.graphs[input.kbId] ?? createDefaultGraphSnapshot(input.kbId);
    snap.embeddedChunkCount = snap.totalChunkCount;
    superbrainFallback.graphs[input.kbId] = snap;
    return {
      kbId: input.kbId,
      model: input.model?.trim() || 'text-embedding-3-small',
      dims: 1536,
      indexedChunks: snap.totalChunkCount,
      skippedChunks: 0,
      message: `已为知识库 ${input.kbId} 完成 ${snap.totalChunkCount} 个分片向量化索引`,
    };
  }
  const raw = await tauriInvoke<Record<string, unknown>>('kb_index_embeddings', {
    input: {
      kbId: input.kbId,
      model: input.model ?? null,
      baseUrl: input.endpointUrl ?? input.ollamaBaseUrl ?? null,
    },
  });
  const indexedChunks =
    typeof raw.indexedChunks === 'number'
      ? raw.indexedChunks
      : typeof raw.indexedCount === 'number'
        ? raw.indexedCount
        : 0;
  const skippedChunks =
    typeof raw.skippedChunks === 'number'
      ? raw.skippedChunks
      : typeof raw.skippedCount === 'number'
        ? raw.skippedCount
        : 0;
  return {
    kbId: String(raw.kbId ?? input.kbId),
    model: String(raw.model ?? input.model ?? 'local-hash'),
    dims: typeof raw.dims === 'number' ? raw.dims : 0,
    indexedChunks,
    skippedChunks,
    message:
      typeof raw.message === 'string'
        ? raw.message
        : `已向量化 ${indexedChunks} 个分片（跳过 ${skippedChunks}）`,
  };
}

/** 7. 从知识库分片抽取实体与关系三元组构建 GraphRAG 图谱。 */
export async function kbExtractGraph(kbId: string): Promise<KbExtractGraphResult> {
  if (shouldUseBrowserFallback()) {
    const snap = createDefaultGraphSnapshot(kbId);
    superbrainFallback.graphs[kbId] = snap;
    return {
      kbId,
      entityCount: snap.entities.length,
      relationCount: snap.relations.length,
      processedChunks: snap.totalChunkCount,
      message: `已抽取 ${snap.entities.length} 个核心实体与 ${snap.relations.length} 条关系边`,
    };
  }
  const raw = await tauriInvoke<Record<string, unknown>>('kb_extract_graph', {
    input: { kbId },
  });
  const entityCount = typeof raw.entityCount === 'number' ? raw.entityCount : 0;
  const relationCount = typeof raw.relationCount === 'number' ? raw.relationCount : 0;
  const processedChunks = typeof raw.processedChunks === 'number' ? raw.processedChunks : 0;
  return {
    kbId: String(raw.kbId ?? kbId),
    entityCount,
    relationCount,
    processedChunks,
    message:
      typeof raw.message === 'string'
        ? raw.message
        : `已抽取 ${entityCount} 个实体与 ${relationCount} 条关系`,
  };
}

/** 8. 三路混合 GraphRAG 检索（FTS5 BM25 + Float32 Cosine + 2-hop 图谱邻居重排）。 */
export async function kbHybridGraphSearch(input: {
  kbId: string;
  query: string;
  topK?: number;
  queryVector?: number[];
}): Promise<KbHybridGraphHit[]> {
  if (shouldUseBrowserFallback()) {
    const snap =
      superbrainFallback.graphs[input.kbId] ?? createDefaultGraphSnapshot(input.kbId);
    const q = input.query.trim().toLowerCase();
    const matched = snap.entities.filter(
      (e) =>
        !q ||
        e.name.toLowerCase().includes(q) ||
        e.summary.toLowerCase().includes(q) ||
        e.entityType.toLowerCase().includes(q),
    );
    const sourceEntities = matched.length > 0 ? matched : snap.entities.slice(0, 3);
    const topK = Math.max(1, input.topK ?? 6);
    return sourceEntities.slice(0, topK).map((ent, idx) => {
      const ftsScore = Number((0.88 - idx * 0.09).toFixed(3));
      const vectorScore = Number((0.92 - idx * 0.07).toFixed(3));
      const graphScore = Number((0.85 - idx * 0.08).toFixed(3));
      const combinedScore = Number(
        (ftsScore * 0.35 + vectorScore * 0.4 + graphScore * 0.25).toFixed(3),
      );
      return {
        chunkId: ent.chunkIds[0] ?? `chk_${idx + 1}`,
        kbId: input.kbId,
        documentId: `doc_${idx + 1}`,
        documentTitle: `${ent.name}.md`,
        sourcePath: `/docs/${ent.name.toLowerCase().replace(/\s+/g, '-')}.md`,
        content: `[${ent.entityType.toUpperCase()}] ${ent.name} — ${ent.summary}`,
        ftsScore,
        vectorScore,
        graphScore,
        combinedScore,
        matchedEntities: [ent.name],
      };
    });
  }
  const raw = await tauriInvoke<Array<Record<string, unknown>>>('kb_hybrid_graph_search', {
    input: {
      kbIds: [input.kbId],
      query: input.query,
      topK: input.topK ?? 8,
      queryVector: input.queryVector ?? null,
    },
  });
  if (!Array.isArray(raw)) return [];
  return raw.map((hit) => ({
    chunkId: String(hit.chunkId ?? ''),
    kbId: String(hit.kbId ?? input.kbId),
    documentId: String(hit.documentId ?? ''),
    documentTitle: String(hit.documentTitle ?? ''),
    sourcePath: String(hit.sourcePath ?? ''),
    content: String(hit.content ?? ''),
    ftsScore:
      typeof hit.ftsScore === 'number'
        ? hit.ftsScore
        : typeof hit.bm25Score === 'number'
          ? hit.bm25Score
          : 0,
    vectorScore: typeof hit.vectorScore === 'number' ? hit.vectorScore : 0,
    graphScore: typeof hit.graphScore === 'number' ? hit.graphScore : 0,
    combinedScore:
      typeof hit.combinedScore === 'number'
        ? hit.combinedScore
        : typeof hit.score === 'number'
          ? hit.score
          : 0,
    matchedEntities: Array.isArray(hit.matchedEntities) ? hit.matchedEntities.map(String) : [],
  }));
}

/** 9. 拉取指定知识库的实体与关系图谱快照（供 SVG 力导向图谱渲染）。 */
export async function kbGetGraphSnapshot(kbId: string): Promise<KbGraphSnapshot> {
  if (shouldUseBrowserFallback()) {
    const snap =
      superbrainFallback.graphs[kbId] ?? createDefaultGraphSnapshot(kbId);
    superbrainFallback.graphs[kbId] = snap;
    return structuredClone(snap);
  }
  return tauriInvoke<KbGraphSnapshot>('kb_get_graph_snapshot', { kbId });
}

// ── Mission Replay & Eval Matrix (3 IPC commands + Scorer/Pareto) ───────────

/** 10. 列出指定任务的历史评测回放记录。 */
export async function listMissionEvalRuns(missionId?: string): Promise<MissionEvalRun[]> {
  if (shouldUseBrowserFallback()) {
    const list = missionId
      ? superbrainFallback.evalRuns.filter((r) => r.missionId === missionId)
      : superbrainFallback.evalRuns;
    return list.map((r) => structuredClone(r));
  }
  const raw = await tauriInvoke<MissionEvalRun[]>('list_mission_eval_runs', {
    missionId: missionId ?? null,
  });
  return Array.isArray(raw) ? raw : [];
}

/** 11. 保存单条时间旅行回放/多模型评测记录到 SQLite。 */
export async function saveMissionEvalRun(run: MissionEvalRun): Promise<MissionEvalRun> {
  if (shouldUseBrowserFallback()) {
    const idx = superbrainFallback.evalRuns.findIndex((r) => r.id === run.id);
    if (idx >= 0) {
      superbrainFallback.evalRuns[idx] = structuredClone(run);
    } else {
      superbrainFallback.evalRuns.unshift(structuredClone(run));
    }
    return structuredClone(run);
  }
  return tauriInvoke<MissionEvalRun>('save_mission_eval_run', { input: run });
}

/** 12. 删除指定评测记录。 */
export async function deleteMissionEvalRun(id: string): Promise<boolean> {
  if (shouldUseBrowserFallback()) {
    const before = superbrainFallback.evalRuns.length;
    superbrainFallback.evalRuns = superbrainFallback.evalRuns.filter((r) => r.id !== id);
    return superbrainFallback.evalRuns.length < before;
  }
  await tauriInvoke<void>('delete_mission_eval_run', { id });
  return true;
}

/**
 * 启发式多维 Rubric 自动评分器：
 * 结合输出结构完整度、与基线关键术语覆盖度、响应延迟与成本计算 0..100 综合分。
 */
export function scoreEvalOutput(params: {
  outputMarkdown: string;
  baselineOutput?: string;
  latencyMs: number;
  costUsd: number;
}): { score: number; rubric: MissionEvalRubric } {
  const text = params.outputMarkdown.trim();
  const wordLen = text.length;
  const hasStructure = /^#{1,3}\s|\n[-*]\s|```/m.test(text);

  // Completeness: non-empty structured markdown
  const completeness = Math.min(
    100,
    Math.max(20, Math.round(Math.min(wordLen / 6, 75) + (hasStructure ? 20 : 5))),
  );

  // Groundedness: overlap with baseline keywords if baseline is provided
  let groundedness = 82;
  if (params.baselineOutput && params.baselineOutput.trim().length > 0) {
    const baseTokens = new Set(
      params.baselineOutput
        .toLowerCase()
        .split(/[^a-z0-9\u4e00-\u9fa5]+/)
        .filter((t) => t.length >= 3),
    );
    if (baseTokens.size > 0) {
      const lowerOut = text.toLowerCase();
      let hits = 0;
      for (const tok of baseTokens) {
        if (lowerOut.includes(tok)) hits += 1;
      }
      groundedness = Math.min(100, Math.max(45, Math.round(50 + (hits / baseTokens.size) * 50)));
    }
  }

  // Accuracy proxy combines completeness & groundedness without error markers
  const hasFailureSignal = /\b(error|failed|exception|todo|fixme)\b/i.test(text);
  const accuracy = Math.min(
    100,
    Math.max(30, Math.round(completeness * 0.45 + groundedness * 0.55 - (hasFailureSignal ? 12 : 0))),
  );

  // Efficiency: faster & cheaper scores higher
  const latencyPenalty = Math.min(45, params.latencyMs / 250);
  const costPenalty = Math.min(35, params.costUsd * 400);
  const efficiency = Math.min(100, Math.max(20, Math.round(100 - latencyPenalty - costPenalty)));

  const score = Math.round(
    accuracy * 0.35 + completeness * 0.25 + groundedness * 0.2 + efficiency * 0.2,
  );

  return {
    score,
    rubric: {
      accuracy,
      completeness,
      groundedness,
      efficiency,
    },
  };
}

/**
 * 计算评测结果集的 Pareto 前沿 ID 列表：
 * 若不存在其他运行记录在「得分不低于且成本不高于且延迟不高于」同时至少一项严格占优，则该记录位于 Pareto 最优前沿。
 */
export function computeParetoFrontier(runs: readonly MissionEvalRun[]): string[] {
  const frontier: string[] = [];
  for (const candidate of runs) {
    const dominated = runs.some((other) => {
      if (other.id === candidate.id) return false;
      const betterOrEqScore = other.score >= candidate.score;
      const betterOrEqCost = other.costUsd <= candidate.costUsd;
      const betterOrEqLatency = other.latencyMs <= candidate.latencyMs;
      const strictlyBetter =
        other.score > candidate.score ||
        other.costUsd < candidate.costUsd ||
        other.latencyMs < candidate.latencyMs;
      return betterOrEqScore && betterOrEqCost && betterOrEqLatency && strictlyBetter;
    });
    if (!dominated) {
      frontier.push(candidate.id);
    }
  }
  return frontier;
}

/** 汇总评测矩阵统计指标（最高分、Pareto 前沿、平均延迟、总成本）。 */
export function summarizeEvalMatrix(runs: readonly MissionEvalRun[]): MissionEvalMatrixSummary {
  if (runs.length === 0) {
    return {
      runs: [],
      bestScoreRunId: null,
      paretoFrontierIds: [],
      avgLatencyMs: 0,
      totalCostUsd: 0,
    };
  }
  let best = runs[0]!;
  let totalLatency = 0;
  let totalCost = 0;
  for (const r of runs) {
    if (r.score > best.score) best = r;
    totalLatency += r.latencyMs;
    totalCost += r.costUsd;
  }
  return {
    runs: [...runs],
    bestScoreRunId: best.id,
    paretoFrontierIds: computeParetoFrontier(runs),
    avgLatencyMs: Math.round(totalLatency / runs.length),
    totalCostUsd: Number(totalCost.toFixed(6)),
  };
}

export type EvalVariantRunner = (
  variant: MissionEvalVariantConfig,
) => Promise<{
  outputMarkdown: string;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  costUsd: number;
}>;

/**
 * 运行任务时间旅行分叉 & 多模型/多提示词评测矩阵：
 * 并行或顺序执行多个变体，自动按 Rubric 打分、落盘保存并返回 Pareto 统计摘要。
 */
export async function runMissionEvalMatrix(params: {
  missionId: string;
  baselineNodeId: string;
  baselineOutput?: string;
  variants: readonly MissionEvalVariantConfig[];
  runner?: EvalVariantRunner;
}): Promise<MissionEvalMatrixSummary> {
  const runs: MissionEvalRun[] = [];

  for (let i = 0; i < params.variants.length; i += 1) {
    const variant = params.variants[i]!;
    const execResult = params.runner
      ? await params.runner(variant)
      : {
          outputMarkdown: [
            `### ${variant.label} (${variant.model})`,
            `- Forked from node \`${params.baselineNodeId}\``,
            `- Strategy: ${variant.promptOverride?.trim() || 'Default baseline prompt'}`,
            params.baselineOutput ? `- Grounded reference: ${params.baselineOutput.slice(0, 120)}` : '- Verified implementation plan and edge cases.',
          ].join('\n'),
          tokensIn: 1400 + i * 320,
          tokensOut: 520 + i * 140,
          latencyMs: 1100 + i * 480,
          costUsd: Number((0.004 + i * 0.0065).toFixed(4)),
        };

    const { score, rubric } = scoreEvalOutput({
      outputMarkdown: execResult.outputMarkdown,
      baselineOutput: params.baselineOutput,
      latencyMs: execResult.latencyMs,
      costUsd: execResult.costUsd,
    });

    const record: MissionEvalRun = {
      id: `eval_${uuid().slice(0, 8)}`,
      missionId: params.missionId,
      baselineNodeId: params.baselineNodeId,
      variantLabel: variant.label,
      model: variant.model,
      promptOverride: variant.promptOverride ?? '',
      outputMarkdown: execResult.outputMarkdown,
      tokensIn: execResult.tokensIn,
      tokensOut: execResult.tokensOut,
      latencyMs: execResult.latencyMs,
      costUsd: execResult.costUsd,
      score,
      rubric,
      createdAt: now(),
    };

    const saved = await saveMissionEvalRun(record);
    runs.push(saved);
  }

  return summarizeEvalMatrix(runs);
}
