/**
 * AGI Mission 持久化 API 封装层
 *
 * 严格对应 Rust `src-tauri/src/commands/mission.rs` 的 7 个 Mission IPC 命令：
 * - `list_missions(workspaceId?)`
 * - `get_mission_detail(id)`
 * - `create_mission(input)`
 * - `update_mission(input)`
 * - `delete_mission(id)`
 * - `upsert_mission_nodes(missionId, nodes, replaceExisting?)`
 * - `update_mission_node(input)`
 *
 * 在 Tauri 桌面端走真实 SQLite IPC；在纯浏览器预览降级模式下自动回退至
 * `localStorage` 持久化，保障无 Rust 环境也能完整运行与持久化任务图。
 */

import { shouldUseBrowserFallback, tauriInvoke } from '@/lib/tauri-bridge';
import { now, uuid } from '@/lib/utils';
import type {
  CreateMissionInput,
  Mission,
  MissionApprovalMode,
  MissionArtifact,
  MissionDetail,
  MissionNode,
  MissionNodeStatus,
  MissionStatus,
  MissionToolLog,
  SwarmRole,
  UpdateMissionInput,
  UpdateMissionNodeInput,
  UpsertMissionNodeInput,
} from '@/lib/agi/types';

const FALLBACK_MISSIONS_KEY = 'claw.v3.missions.v1';
const FALLBACK_NODES_KEY = 'claw.v3.mission_nodes.v1';

const VALID_MISSION_STATUS = new Set<MissionStatus>([
  'planning',
  'awaiting_plan',
  'running',
  'paused',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
]);

const VALID_NODE_STATUS = new Set<MissionNodeStatus>([
  'pending',
  'running',
  'completed',
  'failed',
  'skipped',
  'awaiting_approval',
]);

const VALID_APPROVAL_MODE = new Set<MissionApprovalMode>([
  'plan_first',
  'guard_risky',
  'full_auto',
]);

const VALID_SWARM_ROLE = new Set<SwarmRole>([
  'architect',
  'researcher',
  'coder',
  'reviewer',
  'director',
]);

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function parseJsonArray<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) {
    return raw as T[];
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseOptionalJsonValue(raw: string | null | undefined): unknown {
  if (!raw || !raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function stringifyOptionalJsonValue(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') return raw;
  try {
    return JSON.stringify(raw);
  } catch {
    return null;
  }
}

function toNumber(raw: unknown, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
}

function toNullableNumber(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

function toNullableString(raw: unknown): string | null {
  return typeof raw === 'string' ? raw : null;
}

/** 归一化来自 Rust IPC 或 localStorage 的 Mission 对象（兼容 `reflection` Value 与 `reflectionJson`）。 */
export function normalizeMission(raw: unknown): Mission {
  const r = asRecord(raw);
  const rawStatus = String(r.status ?? 'planning') as MissionStatus;
  const rawApproval = String(
    r.approvalMode ?? r.approval_mode ?? 'guard_risky',
  ) as MissionApprovalMode;
  const ts = now();

  const reflectionRaw = r.reflectionJson ?? r.reflection_json ?? r.reflection;

  return {
    id: String(r.id ?? uuid()),
    title: String(r.title ?? '未命名任务'),
    goal: String(r.goal ?? ''),
    status: VALID_MISSION_STATUS.has(rawStatus) ? rawStatus : 'planning',
    approvalMode: VALID_APPROVAL_MODE.has(rawApproval) ? rawApproval : 'guard_risky',
    maxSteps: toNumber(r.maxSteps ?? r.max_steps, 40),
    maxCostUsd: toNumber(r.maxCostUsd ?? r.max_cost_usd, 3.0),
    stepsUsed: toNumber(r.stepsUsed ?? r.steps_used, 0),
    costUsd: toNumber(r.costUsd ?? r.cost_usd, 0),
    workspaceId: toNullableString(r.workspaceId ?? r.workspace_id),
    summary: toNullableString(r.summary),
    reflectionJson: stringifyOptionalJsonValue(reflectionRaw),
    createdAt: toNumber(r.createdAt ?? r.created_at, ts),
    updatedAt: toNumber(r.updatedAt ?? r.updated_at, ts),
  };
}

/** 归一化来自 Rust IPC 或 localStorage 的 MissionNode 对象。 */
export function normalizeMissionNode(raw: unknown): MissionNode {
  const r = asRecord(raw);
  const rawRole = String(r.role ?? 'architect') as SwarmRole;
  const rawStatus = String(r.status ?? 'pending') as MissionNodeStatus;

  const depsRaw = r.deps ?? r.depsJson ?? r.deps_json;
  const artifactsRaw = r.artifacts ?? r.artifactsJson ?? r.artifacts_json;
  const toolLogsRaw = r.toolLogs ?? r.tool_logs ?? r.toolLogsJson ?? r.tool_logs_json;
  const inputRaw = r.inputJson ?? r.input_json ?? r.input;

  return {
    id: String(r.id ?? uuid()),
    missionId: String(r.missionId ?? r.mission_id ?? ''),
    seq: toNumber(r.seq, 0),
    title: String(r.title ?? '未命名节点'),
    description: String(r.description ?? ''),
    role: VALID_SWARM_ROLE.has(rawRole) ? rawRole : 'architect',
    deps: parseJsonArray<string>(depsRaw).filter((item): item is string => typeof item === 'string'),
    status: VALID_NODE_STATUS.has(rawStatus) ? rawStatus : 'pending',
    attempts: toNumber(r.attempts, 0),
    inputJson: stringifyOptionalJsonValue(inputRaw),
    outputMarkdown: toNullableString(r.outputMarkdown ?? r.output_markdown),
    artifacts: parseJsonArray<MissionArtifact>(artifactsRaw),
    toolLogs: parseJsonArray<MissionToolLog>(toolLogsRaw),
    startedAt: toNullableNumber(r.startedAt ?? r.started_at),
    finishedAt: toNullableNumber(r.finishedAt ?? r.finished_at),
  };
}

// ── Browser localStorage Fallback Persistence ───────────────────────────────

function readFallbackMissions(): Mission[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(FALLBACK_MISSIONS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeMission)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

function writeFallbackMissions(missions: readonly Mission[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(FALLBACK_MISSIONS_KEY, JSON.stringify(missions));
  } catch {
    // ignore quota error
  }
}

function readFallbackNodesMap(): Record<string, MissionNode[]> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(FALLBACK_NODES_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, MissionNode[]> = {};
    for (const [missionId, nodes] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(nodes)) {
        result[missionId] = nodes
          .map(normalizeMissionNode)
          .sort((a, b) => a.seq - b.seq);
      }
    }
    return result;
  } catch {
    return {};
  }
}

function writeFallbackNodesMap(map: Record<string, MissionNode[]>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(FALLBACK_NODES_KEY, JSON.stringify(map));
  } catch {
    // ignore quota error
  }
}

/** 序列化节点为 Rust `mission.rs` `MissionNodeInput` 兼容载荷。 */
function serializeNodeInputForRust(node: UpsertMissionNodeInput): Record<string, unknown> {
  return {
    id: node.id,
    seq: node.seq,
    title: node.title,
    description: node.description,
    role: node.role,
    deps: [...(node.deps ?? [])],
    status: node.status ?? 'pending',
    attempts: node.attempts ?? 0,
    input: parseOptionalJsonValue(node.inputJson),
    outputMarkdown: node.outputMarkdown ?? null,
    artifacts: [...(node.artifacts ?? [])],
    toolLogs: [...(node.toolLogs ?? [])],
    startedAt: node.startedAt ?? null,
    finishedAt: node.finishedAt ?? null,
  };
}

// ── 7 Mission Persistence Commands ──────────────────────────────────────────

/** 列出全部自主任务（可按 workspaceId 过滤，按更新时间倒序）。 */
export async function listMissions(workspaceId?: string | null): Promise<Mission[]> {
  if (shouldUseBrowserFallback()) {
    const all = readFallbackMissions();
    if (workspaceId) {
      return all.filter((m) => m.workspaceId === workspaceId);
    }
    return all;
  }
  const rows = await tauriInvoke<unknown[]>(
    'list_missions',
    workspaceId !== undefined ? { workspaceId } : undefined,
  );
  return Array.isArray(rows) ? rows.map(normalizeMission) : [];
}

/** 获取单个任务及其全部 DAG 节点详情。 */
export async function getMissionDetail(id: string): Promise<MissionDetail> {
  if (shouldUseBrowserFallback()) {
    const missions = readFallbackMissions();
    const mission = missions.find((m) => m.id === id);
    if (!mission) {
      throw new Error(`Mission not found: ${id}`);
    }
    const nodesMap = readFallbackNodesMap();
    return {
      mission,
      nodes: [...(nodesMap[id] ?? [])].sort((a, b) => a.seq - b.seq),
    };
  }
  const raw = await tauriInvoke<unknown>('get_mission_detail', { id });
  const r = asRecord(raw);
  const nodesRaw = Array.isArray(r.nodes) ? r.nodes : [];
  return {
    mission: normalizeMission(r.mission ?? r),
    nodes: nodesRaw.map(normalizeMissionNode).sort((a, b) => a.seq - b.seq),
  };
}

/** 创建新自主任务并持久化。 */
export async function createMission(input: CreateMissionInput): Promise<Mission> {
  const ts = now();
  const payload = {
    id: input.id ?? `mis_${uuid().slice(0, 12)}`,
    title: input.title.trim() || '新建自主任务',
    goal: input.goal.trim(),
    status: input.status ?? 'planning',
    approvalMode: input.approvalMode ?? 'guard_risky',
    maxSteps: input.maxSteps ?? 40,
    maxCostUsd: input.maxCostUsd ?? 3.0,
    workspaceId: input.workspaceId ?? null,
  };

  if (shouldUseBrowserFallback()) {
    const created: Mission = {
      ...payload,
      stepsUsed: 0,
      costUsd: 0,
      summary: null,
      reflectionJson: null,
      createdAt: ts,
      updatedAt: ts,
    };
    const list = readFallbackMissions();
    writeFallbackMissions([created, ...list.filter((m) => m.id !== created.id)]);
    return created;
  }

  const raw = await tauriInvoke<unknown>('create_mission', { input: payload });
  return normalizeMission(raw);
}

/** 更新自主任务状态、配额、步数、费用、摘要或复盘 JSON。 */
export async function updateMission(input: UpdateMissionInput): Promise<Mission> {
  if (shouldUseBrowserFallback()) {
    const list = readFallbackMissions();
    const existing = list.find((m) => m.id === input.id);
    if (!existing) {
      throw new Error(`Mission not found: ${input.id}`);
    }
    const updated: Mission = {
      ...existing,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.goal !== undefined ? { goal: input.goal } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.approvalMode !== undefined ? { approvalMode: input.approvalMode } : {}),
      ...(input.maxSteps !== undefined ? { maxSteps: input.maxSteps } : {}),
      ...(input.maxCostUsd !== undefined ? { maxCostUsd: input.maxCostUsd } : {}),
      ...(input.stepsUsed !== undefined ? { stepsUsed: input.stepsUsed } : {}),
      ...(input.costUsd !== undefined ? { costUsd: input.costUsd } : {}),
      ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      ...(input.reflectionJson !== undefined ? { reflectionJson: input.reflectionJson } : {}),
      updatedAt: now(),
    };
    writeFallbackMissions([updated, ...list.filter((m) => m.id !== updated.id)]);
    return updated;
  }

  const payload: Record<string, unknown> = { id: input.id };
  if (input.title !== undefined) payload.title = input.title;
  if (input.goal !== undefined) payload.goal = input.goal;
  if (input.status !== undefined) payload.status = input.status;
  if (input.approvalMode !== undefined) payload.approvalMode = input.approvalMode;
  if (input.maxSteps !== undefined) payload.maxSteps = input.maxSteps;
  if (input.maxCostUsd !== undefined) payload.maxCostUsd = input.maxCostUsd;
  if (input.stepsUsed !== undefined) payload.stepsUsed = input.stepsUsed;
  if (input.costUsd !== undefined) payload.costUsd = input.costUsd;
  if (input.workspaceId !== undefined) payload.workspaceId = input.workspaceId;
  if (input.summary !== undefined) payload.summary = input.summary;
  if (input.reflectionJson !== undefined) {
    payload.reflection = parseOptionalJsonValue(input.reflectionJson);
  }

  const raw = await tauriInvoke<unknown>('update_mission', { input: payload });
  return normalizeMission(raw);
}

/** 删除自主任务（级联清理关联 DAG 节点）。 */
export async function deleteMission(id: string): Promise<void> {
  if (shouldUseBrowserFallback()) {
    const list = readFallbackMissions().filter((m) => m.id !== id);
    writeFallbackMissions(list);
    const nodesMap = readFallbackNodesMap();
    delete nodesMap[id];
    writeFallbackNodesMap(nodesMap);
    return;
  }
  await tauriInvoke<void>('delete_mission', { id });
}

/** 批量写入或替换指定 Mission 的 DAG 节点列表。 */
export async function upsertMissionNodes(
  missionId: string,
  nodes: readonly UpsertMissionNodeInput[],
  replaceExisting = true,
): Promise<MissionNode[]> {
  if (shouldUseBrowserFallback()) {
    const normalized: MissionNode[] = nodes
      .map((n, index) => ({
        id: n.id,
        missionId,
        seq: Number.isFinite(n.seq) ? n.seq : index,
        title: n.title,
        description: n.description,
        role: n.role,
        deps: [...(n.deps ?? [])],
        status: n.status ?? 'pending',
        attempts: n.attempts ?? 0,
        inputJson: n.inputJson ?? null,
        outputMarkdown: n.outputMarkdown ?? null,
        artifacts: [...(n.artifacts ?? [])],
        toolLogs: [...(n.toolLogs ?? [])],
        startedAt: n.startedAt ?? null,
        finishedAt: n.finishedAt ?? null,
      }))
      .sort((a, b) => a.seq - b.seq);
    const map = readFallbackNodesMap();
    if (replaceExisting) {
      map[missionId] = normalized;
    } else {
      const existing = map[missionId] ?? [];
      const byId = new Map(existing.map((item) => [item.id, item]));
      for (const item of normalized) {
        byId.set(item.id, item);
      }
      map[missionId] = Array.from(byId.values()).sort((a, b) => a.seq - b.seq);
    }
    writeFallbackNodesMap(map);
    return map[missionId] ?? [];
  }

  const raw = await tauriInvoke<unknown[]>('upsert_mission_nodes', {
    missionId,
    nodes: nodes.map(serializeNodeInputForRust),
    replaceExisting,
  });
  return Array.isArray(raw)
    ? raw.map(normalizeMissionNode).sort((a, b) => a.seq - b.seq)
    : [];
}

/** 局部更新单个任务节点的状态、重试次数、输出、产物或工具日志。 */
export async function updateMissionNode(
  input: UpdateMissionNodeInput,
): Promise<MissionNode> {
  if (shouldUseBrowserFallback()) {
    const map = readFallbackNodesMap();
    for (const [missionId, nodes] of Object.entries(map)) {
      const idx = nodes.findIndex((n) => n.id === input.id);
      if (idx >= 0) {
        const current = nodes[idx]!;
        const updated: MissionNode = {
          ...current,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.role !== undefined ? { role: input.role } : {}),
          ...(input.deps !== undefined ? { deps: [...input.deps] } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.attempts !== undefined ? { attempts: input.attempts } : {}),
          ...(input.inputJson !== undefined ? { inputJson: input.inputJson } : {}),
          ...(input.outputMarkdown !== undefined ? { outputMarkdown: input.outputMarkdown } : {}),
          ...(input.artifacts !== undefined ? { artifacts: [...input.artifacts] } : {}),
          ...(input.toolLogs !== undefined ? { toolLogs: [...input.toolLogs] } : {}),
          ...(input.startedAt !== undefined ? { startedAt: input.startedAt } : {}),
          ...(input.finishedAt !== undefined ? { finishedAt: input.finishedAt } : {}),
        };
        const nextNodes = [...nodes];
        nextNodes[idx] = updated;
        map[missionId] = nextNodes;
        writeFallbackNodesMap(map);
        return updated;
      }
    }
    throw new Error(`Mission node not found: ${input.id}`);
  }

  const payload: Record<string, unknown> = { id: input.id };
  if (input.title !== undefined) payload.title = input.title;
  if (input.description !== undefined) payload.description = input.description;
  if (input.role !== undefined) payload.role = input.role;
  if (input.deps !== undefined) payload.deps = [...input.deps];
  if (input.status !== undefined) payload.status = input.status;
  if (input.attempts !== undefined) payload.attempts = input.attempts;
  if (input.inputJson !== undefined) payload.input = parseOptionalJsonValue(input.inputJson);
  if (input.outputMarkdown !== undefined) payload.outputMarkdown = input.outputMarkdown;
  if (input.artifacts !== undefined) payload.artifacts = [...input.artifacts];
  if (input.toolLogs !== undefined) payload.toolLogs = [...input.toolLogs];
  if (input.startedAt !== undefined) payload.startedAt = input.startedAt;
  if (input.finishedAt !== undefined) payload.finishedAt = input.finishedAt;

  const raw = await tauriInvoke<unknown>('update_mission_node', { input: payload });
  return normalizeMissionNode(raw);
}
