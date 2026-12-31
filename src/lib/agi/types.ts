/**
 * Claw v3.0 AGI 自主工作站核心类型契约（Modules B / C / D / E）
 *
 * 严格遵循 TypeScript strict 模式：无裸 `any`、接口不使用 `I` 前缀、
 * 枚举优先采用联合字面量或 `as const` 对象，与 Rust `mission.rs` / `browser_cdp.rs`
 * 的 `#[serde(rename_all = "camelCase")]` 保持 1:1 对齐。
 */

import type { MemoryCategory, MemoryScope, ToolApprovalRisk } from '@/types/workstation';

/** 自主任务生命周期状态 */
export type MissionStatus =
  | 'planning'
  | 'awaiting_plan'
  | 'running'
  | 'paused'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

/** DAG 单个任务节点状态 */
export type MissionNodeStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'skipped'
  | 'awaiting_approval';

/** 三档自治审批策略 */
export type MissionApprovalMode = 'plan_first' | 'guard_risky' | 'full_auto';

/** 多 Agent Swarm 5 个内置角色 */
export type SwarmRole = 'architect' | 'researcher' | 'coder' | 'reviewer' | 'director';

/** 节点产物类型 */
export type MissionArtifactKind =
  | 'markdown'
  | 'diff'
  | 'video'
  | 'image'
  | 'browser_screenshot'
  | 'code'
  | 'json';

/** 节点产出的结构化产物 */
export interface MissionArtifact {
  id: string;
  kind: MissionArtifactKind;
  title: string;
  content?: string;
  url?: string;
  path?: string;
  mimeType?: string;
  language?: string;
  metadata?: Record<string, unknown>;
  createdAt: number;
}

/** 节点内单次工具调用日志 */
export interface MissionToolLog {
  id: string;
  toolName: string;
  inputPreview: string;
  outputPreview: string;
  ok: boolean;
  risk: ToolApprovalRisk;
  durationMs?: number;
  timestamp: number;
}

/** 自主长程任务主实体（对应 SQLite `missions` 表） */
export interface Mission {
  id: string;
  title: string;
  goal: string;
  status: MissionStatus;
  approvalMode: MissionApprovalMode;
  maxSteps: number;
  maxCostUsd: number;
  stepsUsed: number;
  costUsd: number;
  workspaceId: string | null;
  summary: string | null;
  reflectionJson: string | null;
  createdAt: number;
  updatedAt: number;
}

/** DAG 任务节点实体（对应 SQLite `mission_nodes` 表） */
export interface MissionNode {
  id: string;
  missionId: string;
  seq: number;
  title: string;
  description: string;
  role: SwarmRole;
  deps: string[];
  status: MissionNodeStatus;
  attempts: number;
  inputJson: string | null;
  outputMarkdown: string | null;
  artifacts: MissionArtifact[];
  toolLogs: MissionToolLog[];
  startedAt: number | null;
  finishedAt: number | null;
}

/** Mission 与其全部 DAG 节点的聚合详情 */
export interface MissionDetail {
  mission: Mission;
  nodes: MissionNode[];
}

/** 创建任务输入 */
export interface CreateMissionInput {
  id?: string;
  title: string;
  goal: string;
  status?: MissionStatus;
  approvalMode?: MissionApprovalMode;
  maxSteps?: number;
  maxCostUsd?: number;
  workspaceId?: string | null;
}

/** 更新任务字段输入 */
export interface UpdateMissionInput {
  id: string;
  title?: string;
  goal?: string;
  status?: MissionStatus;
  approvalMode?: MissionApprovalMode;
  maxSteps?: number;
  maxCostUsd?: number;
  stepsUsed?: number;
  costUsd?: number;
  workspaceId?: string | null;
  summary?: string | null;
  reflectionJson?: string | null;
}

/** 批量写入/覆盖任务节点的输入项 */
export interface UpsertMissionNodeInput {
  id: string;
  missionId: string;
  seq: number;
  title: string;
  description: string;
  role: SwarmRole;
  deps: string[];
  status?: MissionNodeStatus;
  attempts?: number;
  inputJson?: string | null;
  outputMarkdown?: string | null;
  artifacts?: MissionArtifact[];
  toolLogs?: MissionToolLog[];
  startedAt?: number | null;
  finishedAt?: number | null;
}

/** 局部更新单个任务节点状态或输出的输入 */
export interface UpdateMissionNodeInput {
  id: string;
  title?: string;
  description?: string;
  role?: SwarmRole;
  deps?: string[];
  status?: MissionNodeStatus;
  attempts?: number;
  inputJson?: string | null;
  outputMarkdown?: string | null;
  artifacts?: MissionArtifact[];
  toolLogs?: MissionToolLog[];
  startedAt?: number | null;
  finishedAt?: number | null;
}

/** 多 Agent Swarm 角色配置 */
export interface SwarmRoleConfig {
  role: SwarmRole;
  labelZh: string;
  labelEn: string;
  shortLabelZh: string;
  shortLabelEn: string;
  descriptionZh: string;
  descriptionEn: string;
  /** Lucide 图标语义名（供 UI 映射） */
  icon: 'Compass' | 'Globe' | 'Code2' | 'ShieldCheck' | 'Clapperboard';
  /** 角色主题色标识与 Tailwind 样式 token */
  color: string;
  badgeClass: string;
  systemPrompt: string;
  allowedTools: readonly string[];
  /** 可选按角色覆写的模型 ID */
  modelOverride?: string | null;
}

/** 内置高价值自主任务模板 */
export interface MissionTemplate {
  id: string;
  titleZh: string;
  titleEn: string;
  descriptionZh: string;
  descriptionEn: string;
  goalTemplate: string;
  defaultApprovalMode: MissionApprovalMode;
  defaultMaxSteps: number;
  defaultMaxCostUsd: number;
  roles: readonly SwarmRole[];
  tags: readonly string[];
  /** 模板预置的初始规划节点草案（支持离线或一键快速启动） */
  presetNodes: ReadonlyArray<{
    key: string;
    title: string;
    description: string;
    role: SwarmRole;
    deps: readonly string[];
  }>;
}

/** 实时流式运行日志条目（用于任务台中间栏与 Swarm 泳道） */
export interface MissionLogEntry {
  id: string;
  missionId: string;
  nodeId: string | null;
  role: SwarmRole | 'system';
  level: 'info' | 'warn' | 'error' | 'tool' | 'delta';
  message: string;
  timestamp: number;
}

/** 人工审批决策 */
export type MissionApprovalDecision = 'approve' | 'approve_session' | 'reject';

/** 挂起等待人工确认的高危动作或计划审批请求 */
export interface PendingMissionApproval {
  id: string;
  missionId: string;
  nodeId: string | null;
  nodeTitle: string;
  role: SwarmRole;
  kind: 'plan' | 'tool' | 'director_batch';
  toolName?: string;
  risk: ToolApprovalRisk;
  title: string;
  reason: string;
  preview: string;
  input?: unknown;
  createdAt: number;
}

// ── Module D: Native CDP Browser Agent Types ────────────────────────────────

/** 本机 Chrome / Edge / Chromium 探测结果 */
export interface BrowserRuntimeStatus {
  available: boolean;
  executablePath: string | null;
  browserName: string | null;
  version: string | null;
  activeSessionId: string | null;
  headless: boolean;
  error?: string | null;
}

/** 页面精简可交互元素索引项 */
export interface BrowserInteractiveElement {
  ref: string;
  tag: string;
  role?: string;
  text: string;
  selector?: string;
  type?: string;
  href?: string;
  placeholder?: string;
  disabled?: boolean;
}

/** `browser_snapshot` 返回的精简页面快照 */
export interface BrowserSnapshot {
  sessionId: string;
  url: string;
  title: string;
  elements: BrowserInteractiveElement[];
  textSummary: string;
  truncated: boolean;
  capturedAt: number;
}

/** 实时浏览器截屏帧（由 `claw:browser-screenshot` 事件或 `browser_screenshot` 推送） */
export interface BrowserLiveFrame {
  sessionId: string;
  url: string;
  title: string;
  imageDataUrl: string;
  width?: number;
  height?: number;
  headless: boolean;
  capturedAt: number;
}

/** 浏览器交互动作统一响应 */
export interface BrowserActionResult {
  ok: boolean;
  sessionId: string;
  url: string;
  title: string;
  message: string;
  extractedText?: string;
  screenshotDataUrl?: string;
}

export interface BrowserNavigateInput {
  url: string;
  headless?: boolean;
  allowLocalhost?: boolean;
  executablePath?: string;
  timeoutMs?: number;
}

export interface BrowserClickInput {
  refOrSelector: string;
}

export interface BrowserTypeInput {
  refOrSelector: string;
  text: string;
  submit?: boolean;
  clear?: boolean;
}

export interface BrowserScrollInput {
  direction: 'up' | 'down' | 'top' | 'bottom';
  amount?: number;
}

export interface BrowserScreenshotInput {
  fullPage?: boolean;
}

export interface BrowserExtractInput {
  selector?: string;
  maxChars?: number;
}

// ── Module E: Active Memory & Self-Evolution Types ──────────────────────────

/** 复盘提炼出的候选长期记忆 */
export interface MemoryCandidate {
  id: string;
  content: string;
  category: MemoryCategory;
  scope: MemoryScope;
  rationale: string;
  selected: boolean;
}

/** 复盘提炼出的候选 `SKILL.md` 技能模板 */
export interface SkillCandidate {
  id: string;
  name: string;
  description: string;
  triggerWhen: string;
  steps: string[];
  /** 带合法 YAML frontmatter 的完整 SKILL.md 源码 */
  skillMarkdown: string;
  scope: 'global' | 'workspace';
  selected: boolean;
}

/** 结案/长对话结构化复盘结果 */
export interface MissionReflection {
  missionId: string | null;
  sourceTitle: string;
  summary: string;
  lessonsLearned: string[];
  memoryCandidates: MemoryCandidate[];
  skillCandidates: SkillCandidate[];
  generatedAt: number;
  modelUsed: string | null;
}

/** 用户勾选提交进化成果的结果统计 */
export interface ReflectionCommitResult {
  savedMemories: number;
  savedSkills: number;
  errors: string[];
}

// ── DAG Validation & Director Pipeline Types ────────────────────────────────

/** DAG 拓扑校验结果 */
export interface DagValidationResult {
  valid: boolean;
  /** Kahn 拓扑排序后的节点 ID 列表（仅 valid=true 时完整） */
  order: string[];
  /** 参与环路的节点 ID 列表 */
  cycleNodeIds: string[];
  /** 缺失的前置依赖列表 */
  missingDeps: Array<{ nodeId: string; depId: string }>;
  error?: string;
}

/** Director 节点联动长视频导演台的输入配置 */
export interface DirectorPipelineOptions {
  missionId: string;
  nodeId: string;
  concept: string;
  title?: string;
  targetDurationSecs?: 15 | 25 | 40 | 60;
  aspectRatio?: '16:9' | '9:16' | '1:1';
  resolution?: '720p' | '1080p';
  voiceoverEnabled?: boolean;
  subtitleEnabled?: boolean;
  transition?: 'cut' | 'fade';
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}

/** Director 节点联动结果 */
export interface DirectorPipelineResult {
  storyboardId: string;
  title: string;
  shotCount: number;
  succeededShotCount: number;
  styleAnchorImageUrl: string | null;
  videoUrls: string[];
  finalVideoPath: string | null;
  ffmpegAvailable: boolean;
  bundleExported: boolean;
  markdownReport: string;
  artifacts: MissionArtifact[];
}
