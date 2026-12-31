/**
 * AGI 自主长程任务编排引擎（Module B & C Core Runner）
 *
 * 核心能力：
 * 1. **DAG 规划与环路检测**：Architect 将目标拆解为 2–8 个无环节点，通过 Kahn 算法
 *    `validateMissionDag` 严格校验无环与依赖完整性；
 * 2. **并发调度与失败自愈**：就绪节点按最大并发度 2 并行执行；单节点失败时携带结构化错误摘要
 *    自动重试最多 2 次（共 3 次尝试）；
 * 3. **三档自治审批与成本熔断**：
 *    - `plan_first`：规划完成后暂停在 `awaiting_plan`，经用户批准后再执行，且高危动作拦截；
 *    - `guard_risky`：自动开始执行，高危动作（写文件/Shell/浏览器交互/批量视频生成）拦截审批；
 *    - `full_auto`：全自主执行，仅在触及 `maxSteps` 或 `maxCostUsd` 熔断上限时暂停；
 * 4. **中途接管**：支持实时暂停、恢复、编辑节点指令、单节点重试、跳过失败节点与取消任务。
 */

import {
  resolveMaxTokens,
  runChatTurn,
} from '@/lib/chat-engine';
import { getApiKey, listConfiguredProviders } from '@/lib/keyring';
import { resolveRuntimeTarget } from '@/lib/model-routing';
import { calculateMessageUsageCostUsd } from '@/lib/pricing';
import { selectAdapter, type AdapterRequest } from '@/lib/providers';
import {
  BROWSER_DEMO_API_KEY,
  shouldUseBrowserFallback,
} from '@/lib/tauri-bridge';
import { filterEnabled, getToolRisk, isReadOnlyTool } from '@/lib/tools/builtin';
import { mergeToolDefinitions } from '@/lib/tools/executor';
import { listMcpTools } from '@/lib/mcp';
import { now, uuid } from '@/lib/utils';
import { runDirectorPipeline } from '@/lib/agi/director-pipeline';
import {
  SWARM_ROLES,
  filterToolsForSwarmRole,
  normalizeSwarmRole,
  resolveRoleModel,
} from '@/lib/agi/swarm-roles';
import type {
  DagValidationResult,
  Mission,
  MissionApprovalDecision,
  MissionApprovalMode,
  MissionArtifact,
  MissionNode,
  MissionToolLog,
  PendingMissionApproval,
  SwarmRole,
  UpsertMissionNodeInput,
} from '@/lib/agi/types';
import { useSettingsStore } from '@/stores/settings';
import { useToolsStore } from '@/stores/tools';
import { useWorkspacesStore } from '@/stores/workspaces';
import type { ChatMessage, ContentBlock, Usage } from '@/types/claude';
import type { ApprovalDecision, ToolApprovalRequest } from '@/types/workstation';

export const MISSION_MAX_CONCURRENCY = 2;
export const MISSION_MAX_NODE_RETRIES = 2; // 首次执行 + 最多 2 次自动重试 = 最多 3 次尝试
export const MISSION_MIN_PLAN_NODES = 2;
export const MISSION_MAX_PLAN_NODES = 8;

/**
 * 使用 Kahn 拓扑排序严格校验 Mission DAG：
 * - 检查所有前置依赖 ID 是否存在且不指向自身；
 * - 检测任意环路并返回参与环路的节点 ID 列表；
 * - 无环时返回稳定拓扑执行序。
 */
export function validateMissionDag(
  nodes: ReadonlyArray<Pick<MissionNode, 'id' | 'seq' | 'deps'>>,
): DagValidationResult {
  if (nodes.length === 0) {
    return {
      valid: false,
      order: [],
      cycleNodeIds: [],
      missingDeps: [],
      error: 'DAG 至少需要包含 1 个任务节点',
    };
  }

  const byId = new Map<string, Pick<MissionNode, 'id' | 'seq' | 'deps'>>();
  for (const node of nodes) {
    if (byId.has(node.id)) {
      return {
        valid: false,
        order: [],
        cycleNodeIds: [node.id],
        missingDeps: [],
        error: `存在重复节点 ID: ${node.id}`,
      };
    }
    byId.set(node.id, node);
  }

  const missingDeps: Array<{ nodeId: string; depId: string }> = [];
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const node of nodes) {
    inDegree.set(node.id, 0);
    dependents.set(node.id, []);
  }

  for (const node of nodes) {
    const seenDeps = new Set<string>();
    for (const depId of node.deps) {
      if (seenDeps.has(depId)) continue;
      seenDeps.add(depId);

      if (depId === node.id) {
        return {
          valid: false,
          order: [],
          cycleNodeIds: [node.id],
          missingDeps: [],
          error: `节点 ${node.id} 存在自环依赖`,
        };
      }
      if (!byId.has(depId)) {
        missingDeps.push({ nodeId: node.id, depId });
        continue;
      }
      inDegree.set(node.id, (inDegree.get(node.id) ?? 0) + 1);
      dependents.get(depId)!.push(node.id);
    }
  }

  if (missingDeps.length > 0) {
    return {
      valid: false,
      order: [],
      cycleNodeIds: [],
      missingDeps,
      error: `存在无效前置依赖：${missingDeps.map((m) => `${m.nodeId}->${m.depId}`).join(', ')}`,
    };
  }

  const queue: string[] = nodes
    .filter((n) => (inDegree.get(n.id) ?? 0) === 0)
    .sort((a, b) => a.seq - b.seq)
    .map((n) => n.id);

  const order: string[] = [];
  while (queue.length > 0) {
    const currentId = queue.shift()!;
    order.push(currentId);
    const nextIds = dependents.get(currentId) ?? [];
    for (const nextId of nextIds) {
      const nextDeg = (inDegree.get(nextId) ?? 1) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) {
        queue.push(nextId);
        queue.sort((a, b) => (byId.get(a)?.seq ?? 0) - (byId.get(b)?.seq ?? 0));
      }
    }
  }

  if (order.length !== nodes.length) {
    const visited = new Set(order);
    const cycleNodeIds = nodes
      .filter((n) => !visited.has(n.id))
      .map((n) => n.id);
    return {
      valid: false,
      order,
      cycleNodeIds,
      missingDeps: [],
      error: `检测到循环依赖（环路节点：${cycleNodeIds.join(', ')}）`,
    };
  }

  return {
    valid: true,
    order,
    cycleNodeIds: [],
    missingDeps: [],
  };
}

/** 筛选当前所有前置依赖均已 completed 或 skipped 的就绪 pending 节点。 */
export function selectReadyMissionNodes(nodes: readonly MissionNode[]): MissionNode[] {
  const statusById = new Map(nodes.map((n) => [n.id, n.status]));
  return nodes
    .filter((node) => {
      if (node.status !== 'pending') return false;
      return node.deps.every((depId) => {
        const depStatus = statusById.get(depId);
        return depStatus === 'completed' || depStatus === 'skipped';
      });
    })
    .sort((a, b) => a.seq - b.seq);
}

/** 判断审批模式下某次工具/动作是否需要拦截人工确认。 */
export function shouldInterceptMissionAction(
  approvalMode: MissionApprovalMode,
  toolName: string,
  sessionApprovedTools?: ReadonlySet<string>,
): boolean {
  if (approvalMode === 'full_auto') return false;
  if (isReadOnlyTool(toolName)) return false;
  if (sessionApprovedTools?.has(toolName)) return false;
  // `plan_first` 与 `guard_risky` 均拦截高危动作（写文件 / Shell / 浏览器点击提交 / 批量视频生成）
  return true;
}

/** 检查步数与费用是否触发熔断上限。 */
export function checkCircuitBreaker(
  mission: Pick<Mission, 'stepsUsed' | 'maxSteps' | 'costUsd' | 'maxCostUsd'>,
): { tripped: boolean; reason?: string } {
  if (mission.stepsUsed >= mission.maxSteps) {
    return {
      tripped: true,
      reason: `已触达单任务最大步数熔断上限 (${mission.stepsUsed}/${mission.maxSteps})`,
    };
  }
  if (mission.maxCostUsd > 0 && mission.costUsd >= mission.maxCostUsd) {
    return {
      tripped: true,
      reason: `已触达单任务最大费用熔断上限 ($${mission.costUsd.toFixed(4)} / $${mission.maxCostUsd.toFixed(2)})`,
    };
  }
  return { tripped: false };
}

// ── DAG Planner (Architect) ─────────────────────────────────────────────────

interface RawPlannedNode {
  key?: string;
  id?: string;
  title?: string;
  description?: string;
  role?: string;
  deps?: unknown;
}

function extractPlanArray(rawText: string): RawPlannedNode[] | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText);
  const candidate = fenced?.[1]?.trim() || rawText.trim();
  const arrStart = candidate.indexOf('[');
  const objStart = candidate.indexOf('{');

  try {
    if (arrStart >= 0 && (objStart < 0 || arrStart < objStart)) {
      const arrEnd = candidate.lastIndexOf(']');
      if (arrEnd > arrStart) {
        const parsed: unknown = JSON.parse(candidate.slice(arrStart, arrEnd + 1));
        if (Array.isArray(parsed)) return parsed as RawPlannedNode[];
      }
    }
    if (objStart >= 0) {
      const objEnd = candidate.lastIndexOf('}');
      if (objEnd > objStart) {
        const parsed = JSON.parse(candidate.slice(objStart, objEnd + 1)) as {
          nodes?: unknown;
        };
        if (Array.isArray(parsed.nodes)) return parsed.nodes as RawPlannedNode[];
      }
    }
  } catch {
    return null;
  }
  return null;
}

/** 确定性目标拆解兜底（根据目标关键词智能选择研发 / 调研 / 视觉导演 DAG，2–5 个无环节点）。 */
export function buildFallbackPlanNodes(
  missionId: string,
  goal: string,
): UpsertMissionNodeInput[] {
  const lower = goal.toLowerCase();
  const isVideo = /视频|短片|宣传片|分镜|导演|storyboard|video|film/i.test(goal);
  const isResearch = /调研|竞品|分析|对比|报告|research|competitor|benchmark/i.test(lower);
  const isCode = /代码|功能|开发|重构|修复|测试|bug|api|组件|feature|implement/i.test(lower);

  const id1 = `node_${uuid().slice(0, 8)}`;
  const id2 = `node_${uuid().slice(0, 8)}`;
  const id3 = `node_${uuid().slice(0, 8)}`;
  const id4 = `node_${uuid().slice(0, 8)}`;

  if (isVideo) {
    return [
      {
        id: id1,
        missionId,
        seq: 0,
        title: '创意策划与分镜架构',
        description: `围绕目标「${goal}」提炼核心卖点、视觉基调、角色设定与镜头节奏方案。`,
        role: 'architect',
        deps: [],
      },
      {
        id: id2,
        missionId,
        seq: 1,
        title: '视觉参考与竞品片单调研',
        description: `检索同类优质品牌短片与运镜参考，补充可供导演直接落地的光影与文案素材。`,
        role: 'researcher',
        deps: [],
      },
      {
        id: id3,
        missionId,
        seq: 2,
        title: '长视频全链路拍摄与合成',
        description: `基于策划方案与素材，执行剧本拆镜、定妆参考图生成、尾帧接力视频渲染、旁白字幕与成片输出。`,
        role: 'director',
        deps: [id1, id2],
      },
      {
        id: id4,
        missionId,
        seq: 3,
        title: '成片质量红队审校',
        description: '核查镜头连贯性、节奏时长、字幕/音频完整性并输出最终交付建议。',
        role: 'reviewer',
        deps: [id3],
      },
    ];
  }

  if (isResearch && !isCode) {
    return [
      {
        id: id1,
        missionId,
        seq: 0,
        title: '调研维度与评估框架设计',
        description: `针对「${goal}」确定对比维度、核心指标与信源采样策略。`,
        role: 'architect',
        deps: [],
      },
      {
        id: id2,
        missionId,
        seq: 1,
        title: '全网与浏览器深度情报采集',
        description: `通过联网搜索、网页抓取与本机 CDP 浏览器核实一手资料、产品功能与定价数据。`,
        role: 'researcher',
        deps: [id1],
      },
      {
        id: id3,
        missionId,
        seq: 2,
        title: '事实核查与反证审校',
        description: '交叉验证调研结论中的关键数据、时效性与潜在偏差。',
        role: 'reviewer',
        deps: [id2],
      },
      {
        id: id4,
        missionId,
        seq: 3,
        title: '结构化决策报告汇总',
        description: '整合调研证据与审校意见，输出可执行战略结论与对比矩阵。',
        role: 'architect',
        deps: [id3],
      },
    ];
  }

  return [
    {
      id: id1,
      missionId,
      seq: 0,
      title: '需求拆解与架构契约设计',
      description: `针对「${goal}」分析现有代码上下文，明确模块边界、类型接口与验证方案。`,
      role: 'architect',
      deps: [],
    },
    {
      id: id2,
      missionId,
      seq: 1,
      title: '核心模块实现与自动化测试',
      description: '依据架构契约落地代码修改并补充关键单元测试与构建校验。',
      role: 'coder',
      deps: [id1],
    },
    {
      id: id3,
      missionId,
      seq: 2,
      title: '安全与质量红队审校',
      description: '独立审计改动范围、边界条件、安全隐患与测试覆盖度，输出 PASS 或修订清单。',
      role: 'reviewer',
      deps: [id2],
    },
    {
      id: id4,
      missionId,
      seq: 3,
      title: '结案交付与总结报告',
      description: '汇总最终改动、验证证据与后续建议，完成任务闭环。',
      role: 'architect',
      deps: [id3],
    },
  ];
}

export interface PlanModelRunner {
  (prompt: string, systemPrompt: string): Promise<string>;
}

const PLANNER_SYSTEM_PROMPT = [
  '你是 Claw AGI 工作站的【主控架构师（DAG Planner）】。',
  `请将用户目标拆解为 ${MISSION_MIN_PLAN_NODES} 到 ${MISSION_MAX_PLAN_NODES} 个有向无环（DAG）可执行子任务节点，严格返回 JSON 数组（不要附加说明文字）：`,
  '[',
  '  { "key": "n1", "title": "节点标题", "description": "明确输入输出与验收标准的执行指令", "role": "architect|researcher|coder|reviewer|director", "deps": [] },',
  '  { "key": "n2", "title": "...", "description": "...", "role": "coder", "deps": ["n1"] }',
  ']',
  '规则：',
  '1. 严禁循环依赖，deps 仅能引用此前定义的 key；',
  '2. 合理利用并行分支（例如调研与架构可并行，最后汇总与审校收敛）；',
  '3. 若目标涉及长视频/宣传片/分镜制作，务必包含 director 角色节点。',
].join('\n');

async function invokeArchitectPlannerModel(
  prompt: string,
  systemPrompt: string,
  preferredModel?: string,
): Promise<string> {
  const settings = useSettingsStore.getState();
  const modelId = preferredModel?.trim() || settings.defaultModel.trim();
  const configured = await listConfiguredProviders().catch(() => []);
  const target = resolveRuntimeTarget(modelId, configured);
  if (!target) return '';

  let apiKey = '';
  try {
    apiKey = await getApiKey(target.provider);
  } catch {
    return '';
  }

  if (!apiKey || (shouldUseBrowserFallback() && apiKey === BROWSER_DEMO_API_KEY)) {
    return '';
  }

  const adapter = selectAdapter(target.provider);
  const controller = new AbortController();
  const req: AdapterRequest = {
    model: target.requestModel,
    system: systemPrompt,
    messages: [{ role: 'user', content: prompt }],
    tools: [],
    thinking: null,
    max_tokens: 2048,
  };

  let text = '';
  for await (const ev of adapter.stream(req, apiKey, controller.signal)) {
    if (ev.type === 'text_delta') {
      text += ev.text;
    } else if (ev.type === 'error') {
      throw new Error(ev.error.message);
    }
  }
  return text;
}

/**
 * 规划 Mission 的 2–8 个无环 DAG 节点：优先调用 Architect 模型并做 Kahn 拓扑校验，
 * 若模型不可用、输出无效或含环路，则自动回退到高质量确定性 DAG 计划。
 */
export async function planMissionNodes(
  missionId: string,
  goal: string,
  options: {
    architectModel?: string;
    plannerRunner?: PlanModelRunner;
  } = {},
): Promise<{ nodes: UpsertMissionNodeInput[]; usedLlm: boolean }> {
  const runner =
    options.plannerRunner ??
    ((prompt, sys) => invokeArchitectPlannerModel(prompt, sys, options.architectModel));

  try {
    const rawText = await runner(
      `请为以下目标设计最优的多 Agent 协同 DAG 执行计划：\n\n${goal.trim()}`,
      PLANNER_SYSTEM_PROMPT,
    );
    const parsed = rawText.trim() ? extractPlanArray(rawText) : null;
    if (parsed && parsed.length >= MISSION_MIN_PLAN_NODES) {
      const sliced = parsed.slice(0, MISSION_MAX_PLAN_NODES);
      const keyToId = new Map<string, string>();

      const provisional = sliced.map((item, idx) => {
        const key = String(item.key ?? item.id ?? `n${idx + 1}`).trim() || `n${idx + 1}`;
        const id = `node_${uuid().slice(0, 8)}`;
        keyToId.set(key, id);
        return { key, id, item, seq: idx };
      });

      const candidates: UpsertMissionNodeInput[] = provisional.map(({ id, item, seq }) => {
        const rawDeps = Array.isArray(item.deps) ? item.deps : [];
        const deps = rawDeps
          .map((d) => keyToId.get(String(d).trim()))
          .filter((mapped): mapped is string => Boolean(mapped && mapped !== id));

        return {
          id,
          missionId,
          seq,
          title: String(item.title ?? `步骤 ${seq + 1}`).trim() || `步骤 ${seq + 1}`,
          description:
            String(item.description ?? item.title ?? goal).trim() || goal.trim(),
          role: normalizeSwarmRole(item.role),
          deps: Array.from(new Set(deps)),
        };
      });

      const validation = validateMissionDag(candidates);
      if (validation.valid) {
        return { nodes: candidates, usedLlm: true };
      }
    }
  } catch {
    // 规划模型报错时回退到确定性拆解
  }

  return {
    nodes: buildFallbackPlanNodes(missionId, goal),
    usedLlm: false,
  };
}

// ── Single Node Execution & Concurrent DAG Scheduler ────────────────────────

export interface NodeExecutionResult {
  outputMarkdown: string;
  artifacts: MissionArtifact[];
  toolLogs: MissionToolLog[];
  stepsDelta: number;
  costDeltaUsd: number;
}

export interface MissionNodeExecutor {
  (params: {
    mission: Mission;
    node: MissionNode;
    upstreamNodes: MissionNode[];
    attempt: number;
    previousError: string | null;
    signal: AbortSignal;
    roleModelOverrides: Partial<Record<SwarmRole, string | null>>;
    requestApproval: (
      approval: Omit<PendingMissionApproval, 'id' | 'createdAt'>,
    ) => Promise<MissionApprovalDecision>;
    onLog: (level: 'info' | 'warn' | 'error' | 'tool' | 'delta', message: string) => void;
    onStepIncrement: (stepsDelta: number, costDeltaUsd: number) => void;
  }): Promise<NodeExecutionResult>;
}

/** 构造注入单个 Swarm 节点的完整上下文提示词（目标 + 上游产物 + 失败重试摘要）。 */
export function buildNodeExecutionPrompt(
  mission: Mission,
  node: MissionNode,
  upstreamNodes: readonly MissionNode[],
  previousError: string | null,
): string {
  const sections: string[] = [
    `## 总体任务目标\n${mission.goal}`,
    `## 当前节点任务\n- 标题：${node.title}\n- 角色：${SWARM_ROLES[node.role].labelZh} (${node.role})\n- 指令：${node.description}`,
  ];

  if (upstreamNodes.length > 0) {
    const upstreamDigest = upstreamNodes
      .map((up) => {
        const out = (up.outputMarkdown ?? '').trim();
        return `### 上游节点 [${up.role}] ${up.title} (${up.status})\n${out ? out.slice(0, 2400) : '（无文本输出）'}`;
      })
      .join('\n\n');
    sections.push(`## 上游节点产物\n${upstreamDigest}`);
  }

  if (previousError) {
    sections.push(
      `## 上次尝试失败错误摘要（本次为自动自愈重试，请先修正根因）\n${previousError}`,
    );
  }

  return sections.join('\n\n');
}

/** 默认节点执行器：director 走长视频导演桥接，其他角色走 `runChatTurn` 多轮工具执行循环。 */
export const defaultMissionNodeExecutor: MissionNodeExecutor = async ({
  mission,
  node,
  upstreamNodes,
  previousError,
  signal,
  roleModelOverrides,
  requestApproval,
  onLog,
  onStepIncrement,
}) => {
  if (signal.aborted) {
    throw new Error('任务已中止');
  }

  // 1. 视觉导演角色直连 Module A 长视频导演台
  if (node.role === 'director') {
    if (shouldInterceptMissionAction(mission.approvalMode, 'director_batch')) {
      const decision = await requestApproval({
        missionId: mission.id,
        nodeId: node.id,
        nodeTitle: node.title,
        role: node.role,
        kind: 'director_batch',
        toolName: 'director_batch',
        risk: 'high',
        title: `批准视觉导演批量生成长视频：${node.title}`,
        reason: '长视频尾帧接力会连续调用生图与多段视频模型，可能产生较高 API 费用。',
        preview: node.description.slice(0, 180),
      });
      if (decision === 'reject') {
        throw new Error('用户拒绝启动批量长视频生成');
      }
    }

    const upstreamText = upstreamNodes
      .map((u) => u.outputMarkdown?.trim())
      .filter(Boolean)
      .join('\n\n');
    const concept = [node.description, upstreamText ? `参考策划与素材：\n${upstreamText.slice(0, 1200)}` : '']
      .filter(Boolean)
      .join('\n\n');

    const res = await runDirectorPipeline({
      missionId: mission.id,
      nodeId: node.id,
      title: node.title,
      concept,
      signal,
      onProgress: (msg) => onLog('info', msg),
    });

    onStepIncrement(Math.max(1, res.shotCount), 0);
    return {
      outputMarkdown: res.markdownReport,
      artifacts: res.artifacts,
      toolLogs: [],
      stepsDelta: Math.max(1, res.shotCount),
      costDeltaUsd: 0,
    };
  }

  // 2. 其他 Swarm 角色（architect / researcher / coder / reviewer）运行真实多轮 Agent 工具循环
  const settings = useSettingsStore.getState();
  const preferredModel = resolveRoleModel(
    node.role,
    settings.defaultModel,
    roleModelOverrides,
  );
  const configured = await listConfiguredProviders().catch(() => []);
  const target = resolveRuntimeTarget(preferredModel, configured);

  const wsState = useWorkspacesStore.getState();
  const workspace =
    wsState.workspaces.find((w) => w.id === (mission.workspaceId ?? wsState.activeWorkspaceId)) ??
    null;

  // 若未配置任何真实 API Key 且运行在浏览器演示模式，提供可演示结构化输出
  if (!target) {
    if (shouldUseBrowserFallback()) {
      const demoOut = [
        `### [${SWARM_ROLES[node.role].labelZh}] ${node.title}`,
        '',
        `已完成节点「${node.title}」的浏览器预览推演（目标：${mission.goal.slice(0, 100)}）。`,
        upstreamNodes.length > 0
          ? `- 已承接 ${upstreamNodes.length} 个上游节点上下文：${upstreamNodes.map((u) => u.title).join('、')}`
          : '- 作为首波次入口节点完成初始化分析。',
        '- 在桌面端配置真实模型 API Key 后，将自动调用真实模型与本机文件/Shell/CDP 浏览器工具链。',
      ].join('\n');
      onLog('delta', demoOut);
      onStepIncrement(1, 0);
      return {
        outputMarkdown: demoOut,
        artifacts: [
          {
            id: `art_${uuid().slice(0, 8)}`,
            kind: 'markdown',
            title: `${node.title} · 产物摘要`,
            content: demoOut,
            createdAt: now(),
          },
        ],
        toolLogs: [],
        stepsDelta: 1,
        costDeltaUsd: 0,
      };
    }
    throw new Error('未配置可用的模型 Provider API Key，无法执行 Mission 节点');
  }

  const apiKey = await getApiKey(target.provider);
  const disabledBuiltins = useToolsStore.getState().disabled;
  const builtinTools = filterEnabled(disabledBuiltins);
  const mcpTools = await listMcpTools().catch(() => []);
  const allTools = mergeToolDefinitions(builtinTools, mcpTools);
  const roleTools = filterToolsForSwarmRole(node.role, allTools);

  const userPrompt = buildNodeExecutionPrompt(mission, node, upstreamNodes, previousError);
  const history: ChatMessage[] = [
    {
      id: `mu_${uuid().slice(0, 8)}`,
      role: 'user',
      content: [{ type: 'text', text: userPrompt }],
      createdAt: now(),
    },
  ];

  const artifacts: MissionArtifact[] = [];
  const toolLogs: MissionToolLog[] = [];
  const pendingTools = new Map<string, { name: string; inputPreview: string; startedAt: number }>();

  let activeAssistant: ChatMessage | null = null;
  let stepsDelta = 0;
  let costDeltaUsd = 0;
  let runError: string | null = null;

  const mapChatApprovalMode =
    mission.approvalMode === 'full_auto' ? 'full-auto' : 'ask';

  const gen = runChatTurn({
    provider: target.provider,
    apiKey,
    model: target.requestModel,
    system: SWARM_ROLES[node.role].systemPrompt,
    thinking: null,
    maxTokens: resolveMaxTokens(target.provider, null),
    tools: roleTools,
    maxRounds: Math.min(12, Math.max(2, mission.maxSteps - mission.stepsUsed)),
    approvalMode: mapChatApprovalMode,
    workspaceRoot: workspace?.rootPath,
    workspaceId: workspace?.id,
    history: () => history,
    nextAssistantId: () => `ma_${uuid().slice(0, 8)}`,
    signal,
    requestApproval: async (req: ToolApprovalRequest): Promise<ApprovalDecision> => {
      const decision = await requestApproval({
        missionId: mission.id,
        nodeId: node.id,
        nodeTitle: node.title,
        role: node.role,
        kind: 'tool',
        toolName: req.toolName,
        risk: req.risk,
        title: `批准 ${SWARM_ROLES[node.role].labelZh} 调用 ${req.toolName}`,
        reason: req.reason,
        preview: req.preview ?? JSON.stringify(req.input ?? {}).slice(0, 180),
        input: req.input,
      });
      if (decision === 'approve_session') return 'allow-session';
      if (decision === 'approve') return 'allow-once';
      return 'deny';
    },
    onArtifactCreated: (art) => {
      artifacts.push({
        id: art.id,
        kind: art.kind === 'code' ? 'code' : 'markdown',
        title: art.title,
        content: art.content,
        language: art.language ?? undefined,
        createdAt: art.createdAt,
      });
    },
    onCheckpointCreated: (_cpId, filePath, diff) => {
      if (diff.trim()) {
        artifacts.push({
          id: `art_${uuid().slice(0, 8)}`,
          kind: 'diff',
          title: `Diff · ${filePath}`,
          path: filePath,
          content: diff,
          createdAt: now(),
        });
      }
    },
  });

  for await (const ev of gen) {
    switch (ev.type) {
      case 'turn_start': {
        activeAssistant = {
          id: ev.messageId,
          role: 'assistant',
          content: [],
          createdAt: now(),
        };
        history.push(activeAssistant);
        break;
      }
      case 'text_delta': {
        if (!activeAssistant) break;
        const last = activeAssistant.content[activeAssistant.content.length - 1];
        if (last && last.type === 'text') {
          last.text += ev.text;
        } else {
          activeAssistant.content.push({ type: 'text', text: ev.text });
        }
        onLog('delta', ev.text);
        break;
      }
      case 'tool_use_start': {
        activeAssistant?.content.push({
          type: 'tool_use',
          id: ev.id,
          name: ev.name,
          input: {},
        });
        pendingTools.set(ev.id, { name: ev.name, inputPreview: '', startedAt: now() });
        break;
      }
      case 'tool_use_end': {
        if (activeAssistant) {
          const tu = activeAssistant.content.find(
            (b): b is Extract<ContentBlock, { type: 'tool_use' }> =>
              b.type === 'tool_use' && b.id === ev.id,
          );
          if (tu) tu.input = ev.input;
        }
        const entry = pendingTools.get(ev.id);
        if (entry) {
          entry.inputPreview = JSON.stringify(ev.input ?? {}).slice(0, 240);
        }
        onLog('tool', `调用工具 ${entry?.name ?? ev.id}: ${entry?.inputPreview ?? ''}`);
        break;
      }
      case 'tool_result': {
        activeAssistant?.content.push({
          type: 'tool_result',
          tool_use_id: ev.toolUseId,
          content: ev.content,
          is_error: ev.isError,
        });
        const meta = pendingTools.get(ev.toolUseId);
        pendingTools.delete(ev.toolUseId);
        const toolName = meta?.name ?? 'tool';
        toolLogs.push({
          id: `tlog_${uuid().slice(0, 8)}`,
          toolName,
          inputPreview: meta?.inputPreview ?? '',
          outputPreview: ev.content.slice(0, 400),
          ok: !ev.isError,
          risk: getToolRisk(toolName),
          durationMs: meta ? Math.max(0, now() - meta.startedAt) : undefined,
          timestamp: now(),
        });
        break;
      }
      case 'turn_done': {
        const turnCost = calculateMessageUsageCostUsd(
          target.conversationModel,
          ev.usage as Usage | null,
        );
        stepsDelta += 1;
        costDeltaUsd = Number((costDeltaUsd + turnCost).toFixed(6));
        onStepIncrement(1, turnCost);
        break;
      }
      case 'error': {
        runError = ev.message;
        break;
      }
      case 'aborted': {
        runError = '节点执行已中止';
        break;
      }
    }
  }

  if (runError) {
    throw new Error(runError);
  }

  const outputMarkdown = history
    .filter((m) => m.role === 'assistant')
    .map((m) =>
      m.content
        .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join(''),
    )
    .filter((t) => t.trim().length > 0)
    .join('\n\n')
    .trim();

  return {
    outputMarkdown: outputMarkdown || `节点「${node.title}」已执行完成。`,
    artifacts,
    toolLogs,
    stepsDelta,
    costDeltaUsd,
  };
};

// ── Concurrent Mission Scheduler ────────────────────────────────────────────

export interface RunMissionScheduleOptions {
  missionId: string;
  maxConcurrency?: number;
  maxRetries?: number;
  getMission: () => Mission | undefined;
  getNodes: () => MissionNode[];
  getRoleModelOverrides: () => Partial<Record<SwarmRole, string | null>>;
  isPaused: () => boolean;
  signal: AbortSignal;
  updateMissionState: (patch: Partial<Mission>) => Promise<void>;
  updateNodeState: (nodeId: string, patch: Partial<MissionNode>) => Promise<void>;
  requestApproval: (
    approval: Omit<PendingMissionApproval, 'id' | 'createdAt'>,
  ) => Promise<MissionApprovalDecision>;
  appendLog: (
    nodeId: string | null,
    role: SwarmRole | 'system',
    level: 'info' | 'warn' | 'error' | 'tool' | 'delta',
    message: string,
  ) => void;
  nodeExecutor?: MissionNodeExecutor;
}

/**
 * 并发 DAG 任务调度主循环：
 * - 校验无环后持续派发所有就绪节点（最大并发数默认 2）；
 * - 支持失败后自动携带错误摘要重试（默认最多 2 次重试）；
 * - 每次计步/计费后实时校验 `maxSteps` / `maxCostUsd` 熔断上限，触发时优雅暂停；
 * - 响应暂停信号与 AbortSignal；全部节点完成后自动生成结案摘要并标记 `completed`。
 */
export async function runMissionSchedule(
  opts: RunMissionScheduleOptions,
): Promise<{ status: Mission['status']; summary: string }> {
  const maxConcurrency = Math.max(1, opts.maxConcurrency ?? MISSION_MAX_CONCURRENCY);
  const maxRetries = Math.max(0, opts.maxRetries ?? MISSION_MAX_NODE_RETRIES);
  const executor = opts.nodeExecutor ?? defaultMissionNodeExecutor;

  const initialNodes = opts.getNodes();
  const validation = validateMissionDag(initialNodes);
  if (!validation.valid) {
    const summary = validation.error ?? 'DAG 拓扑校验失败';
    await opts.updateMissionState({ status: 'failed', summary });
    opts.appendLog(null, 'system', 'error', summary);
    return { status: 'failed', summary };
  }

  await opts.updateMissionState({ status: 'running' });

  const inFlight = new Map<string, Promise<void>>();
  let circuitTrippedReason: string | null = null;

  const executeOneNode = async (nodeId: string): Promise<void> => {
    let previousError: string | null = null;

    for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
      if (opts.signal.aborted || opts.isPaused() || circuitTrippedReason) {
        // 中止或暂停时把未完成的节点恢复回 pending 以便恢复续跑
        const latest = opts.getNodes().find((n) => n.id === nodeId);
        if (latest && latest.status === 'running') {
          await opts.updateNodeState(nodeId, { status: 'pending' });
        }
        return;
      }

      const mission = opts.getMission();
      const currentNode = opts.getNodes().find((n) => n.id === nodeId);
      if (!mission || !currentNode) return;

      // 每次执行前核查熔断线
      const breaker = checkCircuitBreaker(mission);
      if (breaker.tripped) {
        circuitTrippedReason = breaker.reason ?? '已触发任务熔断上限';
        return;
      }

      await opts.updateNodeState(nodeId, {
        status: 'running',
        attempts: Math.max(currentNode.attempts, attempt),
        startedAt: currentNode.startedAt ?? now(),
      });

      opts.appendLog(
        nodeId,
        currentNode.role,
        'info',
        attempt === 1
          ? `开始执行节点「${currentNode.title}」`
          : `第 ${attempt - 1} 次自动自愈重试「${currentNode.title}」`,
      );

      const allNodes = opts.getNodes();
      const upstreamNodes = currentNode.deps
        .map((depId) => allNodes.find((n) => n.id === depId))
        .filter((n): n is MissionNode => Boolean(n));

      try {
        const result = await executor({
          mission,
          node: { ...currentNode, attempts: attempt },
          upstreamNodes,
          attempt,
          previousError,
          signal: opts.signal,
          roleModelOverrides: opts.getRoleModelOverrides(),
          requestApproval: opts.requestApproval,
          onLog: (level, msg) => opts.appendLog(nodeId, currentNode.role, level, msg),
          onStepIncrement: (stepsDelta, costDeltaUsd) => {
            const latestMission = opts.getMission();
            if (!latestMission) return;
            const nextSteps = latestMission.stepsUsed + stepsDelta;
            const nextCost = Number((latestMission.costUsd + costDeltaUsd).toFixed(6));
            void opts.updateMissionState({
              stepsUsed: nextSteps,
              costUsd: nextCost,
            });
            const afterBreaker = checkCircuitBreaker({
              stepsUsed: nextSteps,
              maxSteps: latestMission.maxSteps,
              costUsd: nextCost,
              maxCostUsd: latestMission.maxCostUsd,
            });
            if (afterBreaker.tripped) {
              circuitTrippedReason = afterBreaker.reason ?? '已触发任务熔断上限';
            }
          },
        });

        await opts.updateNodeState(nodeId, {
          status: 'completed',
          attempts: attempt,
          outputMarkdown: result.outputMarkdown,
          artifacts: [...currentNode.artifacts, ...result.artifacts],
          toolLogs: [...currentNode.toolLogs, ...result.toolLogs],
          finishedAt: now(),
        });

        opts.appendLog(
          nodeId,
          currentNode.role,
          'info',
          `节点「${currentNode.title}」执行完成。`,
        );
        return;
      } catch (err) {
        if (opts.signal.aborted) {
          await opts.updateNodeState(nodeId, { status: 'pending' });
          return;
        }
        const errMsg = err instanceof Error ? err.message : String(err);
        previousError = errMsg;
        opts.appendLog(
          nodeId,
          currentNode.role,
          'warn',
          `节点「${currentNode.title}」第 ${attempt} 次尝试失败：${errMsg}`,
        );

        if (attempt > maxRetries) {
          await opts.updateNodeState(nodeId, {
            status: 'failed',
            attempts: attempt,
            outputMarkdown: `执行失败（已重试 ${maxRetries} 次）：\n\n\`\`\`\n${errMsg}\n\`\`\``,
            finishedAt: now(),
          });
          opts.appendLog(
            nodeId,
            currentNode.role,
            'error',
            `节点「${currentNode.title}」达到重试上限，已标记为失败。`,
          );
          return;
        }
      }
    }
  };

  while (true) {
    if (opts.signal.aborted) {
      await Promise.allSettled(Array.from(inFlight.values()));
      const summary = '任务已被用户手动取消。';
      await opts.updateMissionState({ status: 'cancelled', summary });
      opts.appendLog(null, 'system', 'warn', summary);
      return { status: 'cancelled', summary };
    }

    if (circuitTrippedReason) {
      await Promise.allSettled(Array.from(inFlight.values()));
      await opts.updateMissionState({
        status: 'paused',
        summary: circuitTrippedReason,
      });
      opts.appendLog(null, 'system', 'warn', `熔断暂停：${circuitTrippedReason}`);
      return { status: 'paused', summary: circuitTrippedReason };
    }

    if (opts.isPaused()) {
      await Promise.allSettled(Array.from(inFlight.values()));
      const summary = '任务已暂停，可调整节点或配额后随时恢复执行。';
      await opts.updateMissionState({ status: 'paused', summary });
      opts.appendLog(null, 'system', 'info', summary);
      return { status: 'paused', summary };
    }

    const mission = opts.getMission();
    if (!mission) {
      return { status: 'cancelled', summary: '任务不存在' };
    }

    const breaker = checkCircuitBreaker(mission);
    if (breaker.tripped) {
      circuitTrippedReason = breaker.reason ?? '已触发熔断上限';
      continue;
    }

    const nodes = opts.getNodes();
    const ready = selectReadyMissionNodes(nodes).filter((n) => !inFlight.has(n.id));

    while (inFlight.size < maxConcurrency && ready.length > 0) {
      const nextNode = ready.shift()!;
      const taskPromise = executeOneNode(nextNode.id).finally(() => {
        inFlight.delete(nextNode.id);
      });
      inFlight.set(nextNode.id, taskPromise);
    }

    if (inFlight.size === 0) {
      // 没有在跑节点且没有新就绪节点 -> 检查完成或阻塞失败
      const finalNodes = opts.getNodes();
      const failedNodes = finalNodes.filter((n) => n.status === 'failed');
      const allResolved = finalNodes.every(
        (n) => n.status === 'completed' || n.status === 'skipped',
      );

      if (allResolved) {
        const lastCompleted = [...finalNodes]
          .reverse()
          .find((n) => n.status === 'completed' && n.outputMarkdown?.trim());
        const summary =
          lastCompleted?.outputMarkdown?.slice(0, 400) ||
          `全部 ${finalNodes.length} 个 DAG 节点已执行完成。`;
        await opts.updateMissionState({ status: 'completed', summary });
        opts.appendLog(null, 'system', 'info', '任务已全部完成！');
        return { status: 'completed', summary };
      }

      const summary =
        failedNodes.length > 0
          ? `存在 ${failedNodes.length} 个失败节点（${failedNodes.map((n) => n.title).join('、')}），请编辑重试或跳过后继续。`
          : '任务无可执行就绪节点，请检查依赖状态。';
      await opts.updateMissionState({ status: 'failed', summary });
      opts.appendLog(null, 'system', 'error', summary);
      return { status: 'failed', summary };
    }

    await Promise.race(Array.from(inFlight.values()));
  }
}
