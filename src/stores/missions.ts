/**
 * AGI 自主任务台 Zustand Store（Modules B / C / D / E 统一状态中心）
 *
 * 管理：
 * - Missions 与 DAG 节点列表（SQLite / localStorage 双端持久化）
 * - 3 个内置高价值模板（`全栈功能开发`、`竞品深度调研`、`30 秒品牌宣传长视频`）
 * - 5 角色 Swarm 模型覆写配置（本地持久化）
 * - 实时流式运行日志、暂停/恢复/取消控制、单节点编辑/重试/跳过
 * - 本机 CDP Browser 实时截屏帧监听（`claw:browser-screenshot`）
 * - 人工审批挂起队列与回调解析
 * - 主动记忆与 `SKILL.md` 进化审阅抽屉状态
 */

import { create } from 'zustand';

import {
  browserClose,
  browserDetectRuntime,
  browserScreenshot,
  onBrowserScreenshot,
} from '@/lib/agi/browser-tools';
import {
  planMissionNodes,
  runMissionSchedule,
  validateMissionDag,
  type MissionNodeExecutor,
  type PlanModelRunner,
} from '@/lib/agi/mission-runner';
import {
  createMission as createMissionApi,
  deleteMission as deleteMissionApi,
  getMissionDetail,
  listMissions,
  updateMission as updateMissionApi,
  updateMissionNode as updateMissionNodeApi,
  upsertMissionNodes as upsertMissionNodesApi,
} from '@/lib/agi/missions-api';
import {
  commitReflectionSelections,
  generateConversationReflection,
  generateMissionReflection,
  type ReflectionModelRunner,
} from '@/lib/agi/reflection';
import type {
  BrowserLiveFrame,
  BrowserRuntimeStatus,
  MemoryCandidate,
  Mission,
  MissionApprovalDecision,
  MissionApprovalMode,
  MissionLogEntry,
  MissionNode,
  MissionReflection,
  MissionTemplate,
  PendingMissionApproval,
  ReflectionCommitResult,
  SkillCandidate,
  SwarmRole,
  UpsertMissionNodeInput,
} from '@/lib/agi/types';
import { now, uuid } from '@/lib/utils';
import { getActiveWorkspace } from '@/stores/workspaces';
import type { ChatMessage } from '@/types/claude';

const ROLE_MODEL_OVERRIDES_STORAGE_KEY = 'claw.v3.swarm-role-models.v1';
const MAX_LOGS_PER_MISSION = 300;

/** 3 个内置高价值自主任务模板（与蓝图 Section 4C 1:1 对齐）。 */
export const MISSION_TEMPLATES: readonly MissionTemplate[] = [
  {
    id: 'tpl-fullstack-feature',
    titleZh: '全栈功能开发',
    titleEn: 'Full-Stack Feature Delivery',
    descriptionZh: '架构师拆解契约 → 工程师落盘编码与单测 → 红队审校安全与回归 → 输出结案报告。',
    descriptionEn: 'Architect contract -> Coder implementation & unit tests -> Red-team review -> Final report.',
    goalTemplate:
      '在当前工作区端到端设计并实现一个完整新功能：梳理数据模型与接口契约、编写高质量 TypeScript/后端实现与单元测试、运行构建验证并完成安全与代码质量红队审校。',
    defaultApprovalMode: 'guard_risky',
    defaultMaxSteps: 40,
    defaultMaxCostUsd: 3.0,
    roles: ['architect', 'coder', 'reviewer'],
    tags: ['Engineering', 'TDD', 'Code Review'],
    presetNodes: [
      {
        key: 'arch',
        title: '需求拆解与接口契约设计',
        description: '分析目标仓库目录结构与现有规范，确定数据模型、接口签名与测试验收清单。',
        role: 'architect',
        deps: [],
      },
      {
        key: 'code',
        title: '全栈编码与单元测试落地',
        description: '依据架构契约编写核心业务代码与单元测试，运行类型检查与测试套件确保全绿。',
        role: 'coder',
        deps: ['arch'],
      },
      {
        key: 'review',
        title: '安全与边界红队审校',
        description: '独立检查改动中的类型安全、异常分支、安全隐患（注入/越权/XSS）与回归风险。',
        role: 'reviewer',
        deps: ['code'],
      },
      {
        key: 'summary',
        title: '结案交付报告汇总',
        description: '汇总改动清单、验证命令输出与后续演进建议，完成交付。',
        role: 'architect',
        deps: ['review'],
      },
    ],
  },
  {
    id: 'tpl-competitor-research',
    titleZh: '竞品深度调研',
    titleEn: 'Deep Competitor Research',
    descriptionZh: '架构师定维度 → 研究员联网 + 本机 CDP 浏览器实采 → 红队核验事实 → 输出决策矩阵。',
    descriptionEn: 'Define rubric -> Web & live CDP browser research -> Fact-check -> Decision matrix.',
    goalTemplate:
      '针对核心竞品开展深度调研：制定功能/体验/定价/架构对比维度，结合联网检索与本机浏览器实采官网及文档一手证据，交叉核验数据后输出可执行差异化战略报告。',
    defaultApprovalMode: 'guard_risky',
    defaultMaxSteps: 35,
    defaultMaxCostUsd: 2.5,
    roles: ['architect', 'researcher', 'reviewer'],
    tags: ['Research', 'Browser Agent', 'Strategy'],
    presetNodes: [
      {
        key: 'framework',
        title: '调研框架与对比维度设计',
        description: '明确竞品清单、核心能力评估维度、定价与技术栈观察指标。',
        role: 'architect',
        deps: [],
      },
      {
        key: 'collect',
        title: '全网检索与浏览器实采',
        description: '使用 web_search、web_fetch 与 browser_* 工具采集竞品官网、定价页与最新更新日志。',
        role: 'researcher',
        deps: ['framework'],
      },
      {
        key: 'verify',
        title: '事实核查与反证审校',
        description: '核查引用来源、时效性与遗漏竞品，剔除未验证推测并补充关键风险。',
        role: 'reviewer',
        deps: ['collect'],
      },
      {
        key: 'report',
        title: '竞品对比矩阵与战略建议',
        description: '整合所有证据产出结构化对比表格、机会空白与产品路线建议。',
        role: 'architect',
        deps: ['verify'],
      },
    ],
  },
  {
    id: 'tpl-brand-promo-video',
    titleZh: '30 秒品牌宣传长视频',
    titleEn: '30s Brand Promo Long Video',
    descriptionZh: '策划分镜脚本 + 视觉调研并行 → 视觉导演定妆图 + 尾帧接力连拍 + 旁白字幕成片 → 终片审校。',
    descriptionEn: 'Creative brief + visual research -> Director style anchor, last-frame relay & stitch -> Final QA.',
    goalTemplate:
      '制作一支 30 秒电影级品牌宣传长视频：提炼品牌核心故事线与分镜脚本，锁定统一角色/光影定妆锚点图，通过尾帧接力连拍多镜并合成带旁白与字幕的完整成片。',
    defaultApprovalMode: 'plan_first',
    defaultMaxSteps: 30,
    defaultMaxCostUsd: 5.0,
    roles: ['architect', 'researcher', 'director', 'reviewer'],
    tags: ['Long Video', 'Director', 'Storyboard'],
    presetNodes: [
      {
        key: 'script',
        title: '30 秒品牌创意脚本策划',
        description: '规划开场钩子、核心价值演示、高潮画面与结尾品牌定格，给出分镜节奏与旁白文案。',
        role: 'architect',
        deps: [],
      },
      {
        key: 'refs',
        title: '视觉风格与镜头语言调研',
        description: '收集目标赛道的电影级配色、光影参考与高转化品牌短片运镜套路。',
        role: 'researcher',
        deps: [],
      },
      {
        key: 'shoot',
        title: '长视频导演台拆镜、尾帧接力与成片',
        description: '直连长视频导演台：AI 拆镜 -> 定妆参考图 -> 尾帧接力逐镜生成 -> 旁白字幕与本地成片合成。',
        role: 'director',
        deps: ['script', 'refs'],
      },
      {
        key: 'qa',
        title: '成片连贯性与品牌表达审校',
        description: '核查首尾帧衔接、旁白字幕节奏与品牌信息露出，给出最终交付验收结论。',
        role: 'reviewer',
        deps: ['shoot'],
      },
    ],
  },
] as const;

function readPersistedRoleModelOverrides(): Partial<Record<SwarmRole, string>> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(ROLE_MODEL_OVERRIDES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Partial<Record<SwarmRole, string>> = {};
    for (const role of ['architect', 'researcher', 'coder', 'reviewer', 'director'] as const) {
      if (typeof parsed[role] === 'string' && parsed[role].trim()) {
        out[role] = parsed[role].trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writePersistedRoleModelOverrides(
  overrides: Partial<Record<SwarmRole, string>>,
): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(ROLE_MODEL_OVERRIDES_STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // ignore storage errors
  }
}

/** 根据模板预置节点生成带唯一 ID 的 `UpsertMissionNodeInput[]`。 */
export function instantiateTemplateNodes(
  missionId: string,
  template: MissionTemplate,
): UpsertMissionNodeInput[] {
  const keyToId = new Map<string, string>();
  for (const preset of template.presetNodes) {
    keyToId.set(preset.key, `node_${uuid().slice(0, 8)}`);
  }
  return template.presetNodes.map((preset, index) => ({
    id: keyToId.get(preset.key)!,
    missionId,
    seq: index,
    title: preset.title,
    description: preset.description,
    role: preset.role,
    deps: preset.deps
      .map((depKey) => keyToId.get(depKey))
      .filter((id): id is string => Boolean(id)),
    status: 'pending',
    attempts: 0,
  }));
}

export interface CreateAndPlanMissionOptions {
  title?: string;
  goal: string;
  approvalMode?: MissionApprovalMode;
  maxSteps?: number;
  maxCostUsd?: number;
  workspaceId?: string | null;
  templateId?: string | null;
  autoStart?: boolean;
  plannerRunner?: PlanModelRunner;
  nodeExecutor?: MissionNodeExecutor;
}

export interface MissionsState {
  missions: Mission[];
  nodesByMissionId: Record<string, MissionNode[]>;
  activeMissionId: string | null;
  selectedNodeId: string | null;
  roleModelOverrides: Partial<Record<SwarmRole, string>>;
  logsByMissionId: Record<string, MissionLogEntry[]>;
  browserLiveFrame: BrowserLiveFrame | null;
  browserRuntime: BrowserRuntimeStatus | null;
  pendingApprovals: PendingMissionApproval[];
  reflectionDrawerOpen: boolean;
  activeReflection: MissionReflection | null;
  reflectionLoading: boolean;
  hydrated: boolean;
  loading: boolean;
  planningMissionId: string | null;
  runningMissionIds: string[];
  error: string | null;

  hydrate: (options?: { force?: boolean }) => Promise<Mission[]>;
  selectMission: (id: string | null) => Promise<void>;
  setSelectedNodeId: (nodeId: string | null) => void;
  setRoleModelOverride: (role: SwarmRole, modelId: string | null) => void;
  createMissionFromGoal: (options: CreateAndPlanMissionOptions) => Promise<Mission>;
  createMissionFromTemplate: (
    templateId: string,
    overrides?: Partial<CreateAndPlanMissionOptions>,
  ) => Promise<Mission>;
  updateMissionConfig: (
    missionId: string,
    patch: Partial<Pick<Mission, 'title' | 'goal' | 'approvalMode' | 'maxSteps' | 'maxCostUsd'>>,
  ) => Promise<Mission | null>;
  deleteMission: (missionId: string) => Promise<void>;

  approvePlanAndStart: (
    missionId: string,
    options?: { nodeExecutor?: MissionNodeExecutor },
  ) => Promise<void>;
  startMission: (
    missionId: string,
    options?: { nodeExecutor?: MissionNodeExecutor },
  ) => Promise<void>;
  pauseMission: (missionId: string) => void;
  resumeMission: (
    missionId: string,
    options?: { nodeExecutor?: MissionNodeExecutor },
  ) => Promise<void>;
  cancelMission: (missionId: string) => Promise<void>;

  editMissionNode: (
    missionId: string,
    nodeId: string,
    patch: Partial<Pick<MissionNode, 'title' | 'description' | 'role' | 'deps'>>,
  ) => Promise<MissionNode | null>;
  addMissionNode: (
    missionId: string,
    draft: Pick<MissionNode, 'title' | 'description' | 'role' | 'deps'>,
  ) => Promise<MissionNode[]>;
  removeMissionNode: (missionId: string, nodeId: string) => Promise<MissionNode[]>;
  retryMissionNode: (
    missionId: string,
    nodeId: string,
    options?: { nodeExecutor?: MissionNodeExecutor },
  ) => Promise<void>;
  skipMissionNode: (
    missionId: string,
    nodeId: string,
    options?: { autoResume?: boolean; nodeExecutor?: MissionNodeExecutor },
  ) => Promise<void>;

  resolveMissionApproval: (
    approvalId: string,
    decision: MissionApprovalDecision,
  ) => void;

  initBrowserFrameListener: () => Promise<() => void>;
  refreshBrowserRuntime: (customPath?: string) => Promise<BrowserRuntimeStatus>;
  captureBrowserFrame: () => Promise<BrowserLiveFrame | null>;
  closeBrowserSession: () => Promise<void>;

  openReflectionForMission: (
    missionId: string,
    options?: { forceRegenerate?: boolean; modelRunner?: ReflectionModelRunner },
  ) => Promise<MissionReflection | null>;
  openReflectionForConversation: (
    title: string,
    messages: readonly ChatMessage[],
    options?: { workspaceId?: string | null; modelRunner?: ReflectionModelRunner },
  ) => Promise<MissionReflection>;
  closeReflectionDrawer: () => void;
  toggleMemoryCandidate: (candidateId: string) => void;
  updateMemoryCandidate: (
    candidateId: string,
    patch: Partial<Pick<MemoryCandidate, 'content' | 'category' | 'scope' | 'selected'>>,
  ) => void;
  toggleSkillCandidate: (candidateId: string) => void;
  updateSkillCandidate: (
    candidateId: string,
    patch: Partial<Pick<SkillCandidate, 'name' | 'description' | 'skillMarkdown' | 'scope' | 'selected'>>,
  ) => void;
  commitActiveReflection: () => Promise<ReflectionCommitResult>;
  clearError: () => void;
}

const activeControllers = new Map<string, AbortController>();
const pausedMissionIds = new Set<string>();
const approvalResolvers = new Map<string, (decision: MissionApprovalDecision) => void>();
let browserFrameUnlisten: (() => void) | null = null;

function appendLogImmutable(
  logsMap: Record<string, MissionLogEntry[]>,
  entry: MissionLogEntry,
): Record<string, MissionLogEntry[]> {
  const prev = logsMap[entry.missionId] ?? [];
  // 合并连续 delta 日志，避免高频流式分片撑爆列表
  if (
    entry.level === 'delta' &&
    prev.length > 0 &&
    prev[prev.length - 1]!.level === 'delta' &&
    prev[prev.length - 1]!.nodeId === entry.nodeId
  ) {
    const merged = [...prev];
    const tail = merged[merged.length - 1]!;
    merged[merged.length - 1] = {
      ...tail,
      message: `${tail.message}${entry.message}`,
      timestamp: entry.timestamp,
    };
    return { ...logsMap, [entry.missionId]: merged };
  }
  const next = [...prev, entry];
  const trimmed =
    next.length > MAX_LOGS_PER_MISSION
      ? next.slice(next.length - MAX_LOGS_PER_MISSION)
      : next;
  return { ...logsMap, [entry.missionId]: trimmed };
}

export const useMissionsStore = create<MissionsState>((set, get) => ({
  missions: [],
  nodesByMissionId: {},
  activeMissionId: null,
  selectedNodeId: null,
  roleModelOverrides: readPersistedRoleModelOverrides(),
  logsByMissionId: {},
  browserLiveFrame: null,
  browserRuntime: null,
  pendingApprovals: [],
  reflectionDrawerOpen: false,
  activeReflection: null,
  reflectionLoading: false,
  hydrated: false,
  loading: false,
  planningMissionId: null,
  runningMissionIds: [],
  error: null,

  hydrate: async (options) => {
    if (!options?.force && get().hydrated) {
      return get().missions;
    }
    set({ loading: true, error: null });
    try {
      const missions = await listMissions();
      const currentActive = get().activeMissionId;
      const resolvedActive =
        missions.find((m) => m.id === currentActive)?.id ?? missions[0]?.id ?? null;

      set({
        missions,
        activeMissionId: resolvedActive,
        hydrated: true,
        loading: false,
        error: null,
      });

      if (resolvedActive) {
        await get().selectMission(resolvedActive);
      }
      return missions;
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  },

  selectMission: async (id) => {
    set({ activeMissionId: id, selectedNodeId: null, error: null });
    if (!id) return;
    try {
      const detail = await getMissionDetail(id);
      set((s) => ({
        missions: [
          detail.mission,
          ...s.missions.filter((m) => m.id !== detail.mission.id),
        ].sort((a, b) => b.updatedAt - a.updatedAt),
        nodesByMissionId: {
          ...s.nodesByMissionId,
          [id]: detail.nodes,
        },
        selectedNodeId: detail.nodes[0]?.id ?? null,
      }));
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    }
  },

  setSelectedNodeId: (selectedNodeId) => set({ selectedNodeId }),

  setRoleModelOverride: (role, modelId) =>
    set((s) => {
      const next = { ...s.roleModelOverrides };
      const trimmed = modelId?.trim() ?? '';
      if (trimmed) {
        next[role] = trimmed;
      } else {
        delete next[role];
      }
      writePersistedRoleModelOverrides(next);
      return { roleModelOverrides: next };
    }),

  createMissionFromGoal: async (options) => {
    const goal = options.goal.trim();
    if (!goal) {
      throw new Error('任务目标不能为空');
    }

    const template = options.templateId
      ? MISSION_TEMPLATES.find((t) => t.id === options.templateId) ?? null
      : null;

    const approvalMode: MissionApprovalMode =
      options.approvalMode ?? template?.defaultApprovalMode ?? 'guard_risky';
    const maxSteps = options.maxSteps ?? template?.defaultMaxSteps ?? 40;
    const maxCostUsd = options.maxCostUsd ?? template?.defaultMaxCostUsd ?? 3.0;
    const title =
      options.title?.trim() ||
      template?.titleZh ||
      (goal.length > 36 ? `${goal.slice(0, 36)}…` : goal);
    const workspaceId =
      options.workspaceId !== undefined
        ? options.workspaceId
        : getActiveWorkspace()?.id ?? null;

    set({ loading: true, error: null });
    try {
      const created = await createMissionApi({
        title,
        goal,
        status: 'planning',
        approvalMode,
        maxSteps,
        maxCostUsd,
        workspaceId,
      });

      set((s) => ({
        missions: [created, ...s.missions.filter((m) => m.id !== created.id)],
        activeMissionId: created.id,
        planningMissionId: created.id,
        loading: false,
      }));

      // 优先使用模板预置骨架（仅当目标未大幅偏离且指定了模板时），否则调用 Architect DAG Planner
      let plannedInputs: UpsertMissionNodeInput[];
      if (template) {
        plannedInputs = instantiateTemplateNodes(created.id, template);
      } else {
        const architectModel = get().roleModelOverrides.architect;
        const planned = await planMissionNodes(created.id, goal, {
          architectModel,
          plannerRunner: options.plannerRunner,
        });
        plannedInputs = planned.nodes;
      }

      const persistedNodes = await upsertMissionNodesApi(created.id, plannedInputs, true);
      const nextStatus: Mission['status'] =
        approvalMode === 'plan_first' ? 'awaiting_plan' : 'running';

      const updatedMission = await updateMissionApi({
        id: created.id,
        status: nextStatus,
      });

      set((s) => ({
        missions: s.missions.map((m) => (m.id === updatedMission.id ? updatedMission : m)),
        nodesByMissionId: {
          ...s.nodesByMissionId,
          [created.id]: persistedNodes,
        },
        selectedNodeId: persistedNodes[0]?.id ?? null,
        planningMissionId: null,
        logsByMissionId: appendLogImmutable(s.logsByMissionId, {
          id: `mlog_${uuid().slice(0, 8)}`,
          missionId: created.id,
          nodeId: null,
          role: 'architect',
          level: 'info',
          message:
            approvalMode === 'plan_first'
              ? `已生成 ${persistedNodes.length} 个 DAG 节点，等待你确认计划后启动。`
              : `已生成 ${persistedNodes.length} 个 DAG 节点，准备自动执行。`,
          timestamp: now(),
        }),
      }));

      const shouldAutoStart =
        options.autoStart !== false && approvalMode !== 'plan_first';
      if (shouldAutoStart) {
        void get().startMission(created.id, { nodeExecutor: options.nodeExecutor });
      }

      return updatedMission;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ loading: false, planningMissionId: null, error: msg });
      throw err;
    }
  },

  createMissionFromTemplate: async (templateId, overrides = {}) => {
    const template = MISSION_TEMPLATES.find((t) => t.id === templateId);
    if (!template) {
      throw new Error(`未知任务模板: ${templateId}`);
    }
    return get().createMissionFromGoal({
      title: overrides.title ?? template.titleZh,
      goal: overrides.goal ?? template.goalTemplate,
      approvalMode: overrides.approvalMode ?? template.defaultApprovalMode,
      maxSteps: overrides.maxSteps ?? template.defaultMaxSteps,
      maxCostUsd: overrides.maxCostUsd ?? template.defaultMaxCostUsd,
      workspaceId: overrides.workspaceId,
      templateId: template.id,
      autoStart: overrides.autoStart,
      plannerRunner: overrides.plannerRunner,
      nodeExecutor: overrides.nodeExecutor,
    });
  },

  updateMissionConfig: async (missionId, patch) => {
    const updated = await updateMissionApi({ id: missionId, ...patch });
    set((s) => ({
      missions: s.missions.map((m) => (m.id === updated.id ? updated : m)),
    }));
    return updated;
  },

  deleteMission: async (missionId) => {
    // 若正在运行先中止
    const controller = activeControllers.get(missionId);
    if (controller) {
      controller.abort();
      activeControllers.delete(missionId);
    }
    pausedMissionIds.delete(missionId);

    await deleteMissionApi(missionId);
    set((s) => {
      const remaining = s.missions.filter((m) => m.id !== missionId);
      const nextNodes = { ...s.nodesByMissionId };
      delete nextNodes[missionId];
      const nextLogs = { ...s.logsByMissionId };
      delete nextLogs[missionId];
      const nextActive =
        s.activeMissionId === missionId ? (remaining[0]?.id ?? null) : s.activeMissionId;
      return {
        missions: remaining,
        nodesByMissionId: nextNodes,
        logsByMissionId: nextLogs,
        activeMissionId: nextActive,
        selectedNodeId:
          s.activeMissionId === missionId
            ? (nextActive ? (nextNodes[nextActive]?.[0]?.id ?? null) : null)
            : s.selectedNodeId,
        pendingApprovals: s.pendingApprovals.filter((a) => a.missionId !== missionId),
        runningMissionIds: s.runningMissionIds.filter((id) => id !== missionId),
      };
    });
  },

  approvePlanAndStart: async (missionId, options) => {
    await get().startMission(missionId, options);
  },

  startMission: async (missionId, options) => {
    if (activeControllers.has(missionId)) {
      return;
    }

    pausedMissionIds.delete(missionId);
    const controller = new AbortController();
    activeControllers.set(missionId, controller);

    set((s) => ({
      runningMissionIds: Array.from(new Set([...s.runningMissionIds, missionId])),
      error: null,
    }));

    try {
      // 确保节点已加载
      if (!get().nodesByMissionId[missionId]) {
        await get().selectMission(missionId);
      }

      const result = await runMissionSchedule({
        missionId,
        getMission: () => get().missions.find((m) => m.id === missionId),
        getNodes: () => get().nodesByMissionId[missionId] ?? [],
        getRoleModelOverrides: () => get().roleModelOverrides,
        isPaused: () => pausedMissionIds.has(missionId),
        signal: controller.signal,
        nodeExecutor: options?.nodeExecutor,
        updateMissionState: async (patch) => {
          const current = get().missions.find((m) => m.id === missionId);
          if (!current) return;
          const optimistic: Mission = { ...current, ...patch, updatedAt: now() };
          set((s) => ({
            missions: s.missions.map((m) => (m.id === missionId ? optimistic : m)),
          }));
          await updateMissionApi({
            id: missionId,
            status: patch.status,
            stepsUsed: patch.stepsUsed,
            costUsd: patch.costUsd,
            summary: patch.summary,
            reflectionJson: patch.reflectionJson,
          }).catch(() => {});
        },
        updateNodeState: async (nodeId, patch) => {
          const list = get().nodesByMissionId[missionId] ?? [];
          const existing = list.find((n) => n.id === nodeId);
          if (!existing) return;
          const optimistic: MissionNode = { ...existing, ...patch };
          set((s) => ({
            nodesByMissionId: {
              ...s.nodesByMissionId,
              [missionId]: (s.nodesByMissionId[missionId] ?? []).map((n) =>
                n.id === nodeId ? optimistic : n,
              ),
            },
          }));
          await updateMissionNodeApi({
            id: nodeId,
            status: patch.status,
            attempts: patch.attempts,
            outputMarkdown: patch.outputMarkdown,
            artifacts: patch.artifacts,
            toolLogs: patch.toolLogs,
            startedAt: patch.startedAt,
            finishedAt: patch.finishedAt,
          }).catch(() => {});
        },
        requestApproval: (approvalInput) => {
          const approval: PendingMissionApproval = {
            ...approvalInput,
            id: `mapr_${uuid().slice(0, 8)}`,
            createdAt: now(),
          };
          return new Promise<MissionApprovalDecision>((resolve) => {
            approvalResolvers.set(approval.id, resolve);
            set((s) => ({
              pendingApprovals: [...s.pendingApprovals, approval],
              missions: s.missions.map((m) =>
                m.id === missionId ? { ...m, status: 'awaiting_approval' } : m,
              ),
              nodesByMissionId: approval.nodeId
                ? {
                    ...s.nodesByMissionId,
                    [missionId]: (s.nodesByMissionId[missionId] ?? []).map((n) =>
                      n.id === approval.nodeId
                        ? { ...n, status: 'awaiting_approval' }
                        : n,
                    ),
                  }
                : s.nodesByMissionId,
            }));
          });
        },
        appendLog: (nodeId, role, level, message) => {
          set((s) => ({
            logsByMissionId: appendLogImmutable(s.logsByMissionId, {
              id: `mlog_${uuid().slice(0, 8)}`,
              missionId,
              nodeId,
              role,
              level,
              message,
              timestamp: now(),
            }),
          }));
        },
      });

      // 任务结案完成时自动后台生成一份复盘摘要（不强制弹窗打断，随时可点 EvolutionDrawer 审阅）
      if (result.status === 'completed') {
        const finalMission = get().missions.find((m) => m.id === missionId);
        const finalNodes = get().nodesByMissionId[missionId] ?? [];
        if (finalMission && !finalMission.reflectionJson) {
          void generateMissionReflection(finalMission, finalNodes)
            .then(async (reflection) => {
              const serialized = JSON.stringify(reflection);
              await updateMissionApi({ id: missionId, reflectionJson: serialized }).catch(() => {});
              set((s) => ({
                missions: s.missions.map((m) =>
                  m.id === missionId ? { ...m, reflectionJson: serialized } : m,
                ),
              }));
            })
            .catch(() => {});
        }
      }
    } finally {
      activeControllers.delete(missionId);
      set((s) => ({
        runningMissionIds: s.runningMissionIds.filter((id) => id !== missionId),
      }));
    }
  },

  pauseMission: (missionId) => {
    pausedMissionIds.add(missionId);
    set((s) => ({
      missions: s.missions.map((m) =>
        m.id === missionId && m.status === 'running' ? { ...m, status: 'paused' } : m,
      ),
    }));
  },

  resumeMission: async (missionId, options) => {
    pausedMissionIds.delete(missionId);
    await get().startMission(missionId, options);
  },

  cancelMission: async (missionId) => {
    pausedMissionIds.delete(missionId);
    const controller = activeControllers.get(missionId);
    if (controller) {
      controller.abort();
      activeControllers.delete(missionId);
    }

    // 拒绝该任务所有挂起审批，避免 Promise 悬挂
    const pendingForMission = get().pendingApprovals.filter(
      (a) => a.missionId === missionId,
    );
    for (const apr of pendingForMission) {
      const resolver = approvalResolvers.get(apr.id);
      approvalResolvers.delete(apr.id);
      resolver?.('reject');
    }

    const updated = await updateMissionApi({
      id: missionId,
      status: 'cancelled',
      summary: '任务已被用户中止。',
    }).catch(() => null);

    set((s) => ({
      missions: s.missions.map((m) =>
        m.id === missionId
          ? updated ?? { ...m, status: 'cancelled', summary: '任务已被用户中止。' }
          : m,
      ),
      pendingApprovals: s.pendingApprovals.filter((a) => a.missionId !== missionId),
      runningMissionIds: s.runningMissionIds.filter((id) => id !== missionId),
    }));
  },

  editMissionNode: async (missionId, nodeId, patch) => {
    const currentNodes = get().nodesByMissionId[missionId] ?? [];
    const target = currentNodes.find((n) => n.id === nodeId);
    if (!target) return null;

    const candidateNodes = currentNodes.map((n) =>
      n.id === nodeId ? { ...n, ...patch } : n,
    );
    if (patch.deps !== undefined) {
      const validation = validateMissionDag(candidateNodes);
      if (!validation.valid) {
        set({ error: validation.error ?? '修改依赖后产生循环依赖' });
        return null;
      }
    }

    const updated = await updateMissionNodeApi({ id: nodeId, ...patch });
    set((s) => ({
      nodesByMissionId: {
        ...s.nodesByMissionId,
        [missionId]: (s.nodesByMissionId[missionId] ?? []).map((n) =>
          n.id === nodeId ? updated : n,
        ),
      },
      error: null,
    }));
    return updated;
  },

  addMissionNode: async (missionId, draft) => {
    const currentNodes = get().nodesByMissionId[missionId] ?? [];
    const nextNode: UpsertMissionNodeInput = {
      id: `node_${uuid().slice(0, 8)}`,
      missionId,
      seq: currentNodes.length,
      title: draft.title.trim() || `步骤 ${currentNodes.length + 1}`,
      description: draft.description.trim() || draft.title.trim(),
      role: draft.role,
      deps: [...draft.deps],
      status: 'pending',
      attempts: 0,
    };

    const allInputs: UpsertMissionNodeInput[] = [
      ...currentNodes.map((n) => ({ ...n })),
      nextNode,
    ];
    const validation = validateMissionDag(allInputs);
    if (!validation.valid) {
      throw new Error(validation.error ?? '新节点依赖非法');
    }

    const saved = await upsertMissionNodesApi(missionId, allInputs, true);
    set((s) => ({
      nodesByMissionId: { ...s.nodesByMissionId, [missionId]: saved },
      selectedNodeId: nextNode.id,
      error: null,
    }));
    return saved;
  },

  removeMissionNode: async (missionId, nodeId) => {
    const currentNodes = get().nodesByMissionId[missionId] ?? [];
    const filtered: UpsertMissionNodeInput[] = currentNodes
      .filter((n) => n.id !== nodeId)
      .map((n, index) => ({
        ...n,
        seq: index,
        deps: n.deps.filter((depId) => depId !== nodeId),
      }));

    const saved = await upsertMissionNodesApi(missionId, filtered, true);
    set((s) => ({
      nodesByMissionId: { ...s.nodesByMissionId, [missionId]: saved },
      selectedNodeId:
        s.selectedNodeId === nodeId ? (saved[0]?.id ?? null) : s.selectedNodeId,
    }));
    return saved;
  },

  retryMissionNode: async (missionId, nodeId, options) => {
    const updated = await updateMissionNodeApi({
      id: nodeId,
      status: 'pending',
      attempts: 0,
      finishedAt: null,
    });
    set((s) => ({
      nodesByMissionId: {
        ...s.nodesByMissionId,
        [missionId]: (s.nodesByMissionId[missionId] ?? []).map((n) =>
          n.id === nodeId ? updated : n,
        ),
      },
    }));
    await get().startMission(missionId, options);
  },

  skipMissionNode: async (missionId, nodeId, options) => {
    const updated = await updateMissionNodeApi({
      id: nodeId,
      status: 'skipped',
      finishedAt: now(),
    });
    set((s) => ({
      nodesByMissionId: {
        ...s.nodesByMissionId,
        [missionId]: (s.nodesByMissionId[missionId] ?? []).map((n) =>
          n.id === nodeId ? updated : n,
        ),
      },
    }));
    if (options?.autoResume !== false && !activeControllers.has(missionId)) {
      await get().startMission(missionId, { nodeExecutor: options?.nodeExecutor });
    }
  },

  resolveMissionApproval: (approvalId, decision) => {
    const target = get().pendingApprovals.find((a) => a.id === approvalId);
    const resolver = approvalResolvers.get(approvalId);
    approvalResolvers.delete(approvalId);

    set((s) => ({
      pendingApprovals: s.pendingApprovals.filter((a) => a.id !== approvalId),
      missions: target
        ? s.missions.map((m) =>
            m.id === target.missionId && m.status === 'awaiting_approval'
              ? { ...m, status: 'running' }
              : m,
          )
        : s.missions,
      nodesByMissionId:
        target?.nodeId
          ? {
              ...s.nodesByMissionId,
              [target.missionId]: (s.nodesByMissionId[target.missionId] ?? []).map((n) =>
                n.id === target.nodeId && n.status === 'awaiting_approval'
                  ? { ...n, status: 'running' }
                  : n,
              ),
            }
          : s.nodesByMissionId,
    }));

    resolver?.(decision);
  },

  initBrowserFrameListener: async () => {
    if (browserFrameUnlisten) {
      return browserFrameUnlisten;
    }
    const unlisten = await onBrowserScreenshot((frame) => {
      set({ browserLiveFrame: frame });
    });
    browserFrameUnlisten = () => {
      unlisten();
      browserFrameUnlisten = null;
    };
    return browserFrameUnlisten;
  },

  refreshBrowserRuntime: async (customPath) => {
    const status = await browserDetectRuntime(customPath);
    set({ browserRuntime: status });
    return status;
  },

  captureBrowserFrame: async () => {
    try {
      const frame = await browserScreenshot();
      set({ browserLiveFrame: frame });
      return frame;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  closeBrowserSession: async () => {
    await browserClose().catch(() => {});
    set({ browserLiveFrame: null });
    await get().refreshBrowserRuntime().catch(() => {});
  },

  openReflectionForMission: async (missionId, options) => {
    const mission = get().missions.find((m) => m.id === missionId);
    if (!mission) return null;

    set({ reflectionDrawerOpen: true, reflectionLoading: true, error: null });

    if (!options?.forceRegenerate && mission.reflectionJson) {
      try {
        const cached = JSON.parse(mission.reflectionJson) as MissionReflection;
        set({ activeReflection: cached, reflectionLoading: false });
        return cached;
      } catch {
        // 缓存损坏时重新生成
      }
    }

    const nodes = get().nodesByMissionId[missionId] ?? [];
    try {
      const reflection = await generateMissionReflection(mission, nodes, {
        modelRunner: options?.modelRunner,
      });
      const serialized = JSON.stringify(reflection);
      await updateMissionApi({ id: missionId, reflectionJson: serialized }).catch(() => {});
      set((s) => ({
        missions: s.missions.map((m) =>
          m.id === missionId ? { ...m, reflectionJson: serialized } : m,
        ),
        activeReflection: reflection,
        reflectionLoading: false,
      }));
      return reflection;
    } catch (err) {
      set({
        reflectionLoading: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  },

  openReflectionForConversation: async (title, messages, options) => {
    set({ reflectionDrawerOpen: true, reflectionLoading: true, error: null });
    const reflection = await generateConversationReflection(title, messages, options);
    set({ activeReflection: reflection, reflectionLoading: false });
    return reflection;
  },

  closeReflectionDrawer: () => set({ reflectionDrawerOpen: false }),

  toggleMemoryCandidate: (candidateId) =>
    set((s) => {
      if (!s.activeReflection) return s;
      return {
        activeReflection: {
          ...s.activeReflection,
          memoryCandidates: s.activeReflection.memoryCandidates.map((item) =>
            item.id === candidateId ? { ...item, selected: !item.selected } : item,
          ),
        },
      };
    }),

  updateMemoryCandidate: (candidateId, patch) =>
    set((s) => {
      if (!s.activeReflection) return s;
      return {
        activeReflection: {
          ...s.activeReflection,
          memoryCandidates: s.activeReflection.memoryCandidates.map((item) =>
            item.id === candidateId ? { ...item, ...patch } : item,
          ),
        },
      };
    }),

  toggleSkillCandidate: (candidateId) =>
    set((s) => {
      if (!s.activeReflection) return s;
      return {
        activeReflection: {
          ...s.activeReflection,
          skillCandidates: s.activeReflection.skillCandidates.map((item) =>
            item.id === candidateId ? { ...item, selected: !item.selected } : item,
          ),
        },
      };
    }),

  updateSkillCandidate: (candidateId, patch) =>
    set((s) => {
      if (!s.activeReflection) return s;
      return {
        activeReflection: {
          ...s.activeReflection,
          skillCandidates: s.activeReflection.skillCandidates.map((item) =>
            item.id === candidateId ? { ...item, ...patch } : item,
          ),
        },
      };
    }),

  commitActiveReflection: async () => {
    const reflection = get().activeReflection;
    if (!reflection) {
      return { savedMemories: 0, savedSkills: 0, errors: [] };
    }
    const ws = getActiveWorkspace();
    const res = await commitReflectionSelections({
      memories: reflection.memoryCandidates,
      skills: reflection.skillCandidates,
      workspaceId: ws?.id ?? null,
      workspaceRoot: ws?.rootPath ?? null,
    });
    if (res.errors.length > 0) {
      set({ error: res.errors.join('；') });
    }
    return res;
  },

  clearError: () => set({ error: null }),
}));

/** 仅供单元测试重置 Missions Store 全部运行时状态。 */
export function resetMissionsStoreForTest(): void {
  for (const controller of activeControllers.values()) {
    controller.abort();
  }
  activeControllers.clear();
  pausedMissionIds.clear();
  approvalResolvers.clear();
  if (browserFrameUnlisten) {
    browserFrameUnlisten();
    browserFrameUnlisten = null;
  }
  useMissionsStore.setState({
    missions: [],
    nodesByMissionId: {},
    activeMissionId: null,
    selectedNodeId: null,
    roleModelOverrides: {},
    logsByMissionId: {},
    browserLiveFrame: null,
    browserRuntime: null,
    pendingApprovals: [],
    reflectionDrawerOpen: false,
    activeReflection: null,
    reflectionLoading: false,
    hydrated: false,
    loading: false,
    planningMissionId: null,
    runningMissionIds: [],
    error: null,
  });
}
