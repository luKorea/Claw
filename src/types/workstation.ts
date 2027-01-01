import type { Usage } from '@/types/claude';
import type { McpTransport } from '@/types/mcp';

/** 会话/工作区工具审批策略 */
export type ApprovalMode = 'read-only' | 'ask' | 'workspace-auto' | 'full-auto';

/** 用户对单次工具审批的决策 */
export type ApprovalDecision = 'allow-once' | 'allow-session' | 'deny';

/** 工作台主导航视图 */
export type WorkstationNavView =
  | 'chat'
  | 'media'
  | 'arena'
  | 'missions'
  | 'agents'
  | 'skills'
  | 'knowledge'
  | 'memories'
  | 'automations'
  | 'im-bridge'
  | 'ecosystem'
  | 'analytics'
  | 'settings';

/** 全页设置工作区导航分区 */
export type SettingsSection =
  | 'providers'
  | 'default-model'
  | 'web-search'
  | 'mcp'
  | 'tools'
  | 'display'
  | 'prompts'
  | 'shortcuts'
  | 'data'
  | 'about';

/** 设置页签（兼容旧版 apikey / models 别名） */
export type SettingsTab = SettingsSection | 'apikey' | 'models';

/** 内置网络搜索引擎类型 */
export type WebSearchEngine = 'duckduckgo' | 'tavily' | 'brave' | 'searxng';

/** 界面显示语言 */
export type AppLocale = 'system' | 'zh-CN' | 'en-US';

/** 界面字号档位 */
export type FontSizeScale = 'sm' | 'md' | 'lg';

/** 主题强调色预设（Cherry Studio 兼容） */
export type ThemePreset =
  | 'cherry-green'
  | 'cherry-crimson'
  | 'graphite'
  | 'cobalt-blue'
  | 'claude-amber'
  | 'violet';

/** 消息列表密度 */
export type MessageDensity = 'compact' | 'comfortable';

/** 发送消息快捷键模式 */
export type SendShortcutMode = 'enter' | 'mod+enter';

/** 全局网络代理模式 */
export type NetworkProxyMode = 'system' | 'custom' | 'direct';

/** 语音合成（TTS）引擎 */
export type VoiceTtsEngine = 'system' | 'api';

/** 云端同步存储提供商 */
export type CloudSyncProvider = 'webdav' | 's3';

/** 右侧工作画布标签页 */
export type RightCanvasTab =
  | 'files'
  | 'artifacts'
  | 'terminal'
  | 'checkpoints'
  | 'diff'
  | 'inspector';

export type AttachmentKind = 'image' | 'text' | 'pdf' | 'code' | 'file';

/** 消息附件（图片多模态 / 本地文本与文档抽取） */
export interface Attachment {
  id: string;
  kind: AttachmentKind;
  name: string;
  mimeType: string;
  sizeBytes: number;
  path?: string;
  dataUrl?: string;
  extractedText?: string;
  truncated?: boolean;
}

export interface ExtractedAttachment {
  name: string;
  path: string;
  mimeType: string;
  sizeBytes: number;
  extractedText: string;
  truncated: boolean;
}

/** @ 上下文引用项 */
export interface ContextMention {
  id: string;
  type: 'file' | 'folder' | 'git' | 'kb' | 'skill' | 'mcp-resource' | 'url';
  label: string;
  value: string;
  content?: string;
}

/** 全文消息检索命中项 */
export interface MessageSearchHit {
  messageId: string;
  conversationId: string;
  conversationTitle: string;
  role: 'user' | 'assistant';
  snippet: string;
  createdAt: number;
}

export interface UsageByDay {
  date: string;
  inputTokens: number;
  outputTokens: number;
  requests: number;
}

export interface UsageByModel {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  requests: number;
}

/** 用量与成本分析聚合数据 */
export interface UsageAnalytics {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalReasoningTokens: number;
  totalCacheReadTokens: number;
  totalRequests: number;
  byDay: UsageByDay[];
  byModel: UsageByModel[];
}

export interface EditFilePatchInput {
  path: string;
  target: string;
  replacement: string;
  replaceAll?: boolean;
  workspaceRoot?: string;
  conversationId?: string;
  messageId?: string;
  toolUseId?: string;
}

export interface EditFilePatchResult {
  path: string;
  checkpointId: string;
  diff: string;
  replacements: number;
  bytesWritten: number;
}

export interface RevertCheckpointResult {
  checkpointId: string;
  path: string;
  restored: boolean;
  deletedNewFile: boolean;
}

export interface FileCheckpoint {
  id: string;
  conversationId: string;
  messageId?: string | null;
  toolUseId?: string | null;
  filePath: string;
  diffText: string;
  existedBefore: boolean;
  reverted: boolean;
  createdAt: number;
}

export interface GrepSearchInput {
  pattern: string;
  rootPath: string;
  glob?: string;
  caseSensitive?: boolean;
  maxResults?: number;
}

export interface GrepMatch {
  path: string;
  lineNumber: number;
  lineText: string;
}

export interface GrepSearchResult {
  rootPath: string;
  matches: GrepMatch[];
  truncated: boolean;
}

export interface FindFilesInput {
  pattern: string;
  rootPath: string;
  maxResults?: number;
}

export interface FoundFileEntry {
  path: string;
  relativePath: string;
  isDir: boolean;
  size: number;
}

export interface FindFilesResult {
  rootPath: string;
  files: FoundFileEntry[];
  truncated: boolean;
}

export interface FileTreeNode {
  name: string;
  path: string;
  relativePath: string;
  isDir: boolean;
  size: number;
  children?: FileTreeNode[];
}

export interface GitStatusEntry {
  path: string;
  status: string;
}

export interface GitStatusResult {
  isRepo: boolean;
  branch: string | null;
  dirtyCount: number;
  entries: GitStatusEntry[];
}

export interface RunShellInput {
  runId: string;
  command: string;
  cwd?: string;
  timeoutSecs?: number;
}

export type ShellOutputStream = 'stdout' | 'stderr' | 'system';

export interface ShellOutputEvent {
  runId: string;
  stream: ShellOutputStream;
  chunk: string;
}

export interface ShellExecResult {
  runId: string;
  command: string;
  cwd: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  cancelled: boolean;
}

export interface WebFetchResult {
  url: string;
  finalUrl: string;
  status: number;
  title: string;
  contentMarkdown: string;
  truncated: boolean;
}

export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
}

export type LocalModelRuntime = 'ollama' | 'lmstudio';

export interface LocalModelDiscovery {
  runtime: LocalModelRuntime;
  baseUrl: string;
  available: boolean;
  models: string[];
}

export interface McpResource {
  serverId: string;
  serverName: string;
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpResourceContent {
  uri: string;
  mimeType?: string;
  text: string;
}

export interface McpPromptArgument {
  name: string;
  description?: string;
  required: boolean;
}

export interface McpPrompt {
  serverId: string;
  serverName: string;
  name: string;
  description?: string;
  arguments: McpPromptArgument[];
}

export interface McpCatalogEntry {
  id: string;
  name: string;
  description: string;
  category: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  envHints: string[];
}

export interface Workspace {
  id: string;
  name: string;
  rootPath: string;
  defaultModel?: string | null;
  approvalMode: ApprovalMode;
  createdAt: number;
  updatedAt: number;
}

export interface WorkspaceInput {
  name: string;
  rootPath: string;
  defaultModel?: string | null;
  approvalMode?: ApprovalMode;
}

export interface WorkspaceUpdateInput {
  id: string;
  name?: string;
  rootPath?: string;
  defaultModel?: string | null;
  approvalMode?: ApprovalMode;
}

export interface WorkspaceRuleFile {
  name: string;
  path: string;
  content: string;
}

export interface WorkspaceContext {
  workspace: Workspace;
  rulesFiles: WorkspaceRuleFile[];
  gitStatus: GitStatusResult;
}

export interface AgentProfile {
  id: string;
  name: string;
  avatar: string;
  description: string;
  model?: string | null;
  thinkingBudget?: number | null;
  systemPrompt: string;
  enabledTools: string[];
  mcpServerIds: string[];
  skillNames: string[];
  kbIds: string[];
  builtin: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AgentProfileInput {
  id?: string;
  name: string;
  avatar: string;
  description: string;
  model?: string | null;
  thinkingBudget?: number | null;
  systemPrompt: string;
  enabledTools: string[];
  mcpServerIds: string[];
  skillNames: string[];
  kbIds: string[];
  builtin?: boolean;
}

export type SkillSource = 'global' | 'workspace' | 'claude';

export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  source: SkillSource;
  path: string;
  updatedAt: number;
}

export type ArtifactKind =
  | 'html'
  | 'react'
  | 'svg'
  | 'mermaid'
  | 'markdown'
  | 'code'
  | 'csv';

export interface ArtifactItem {
  id: string;
  conversationId: string;
  messageId?: string | null;
  title: string;
  kind: ArtifactKind;
  language?: string | null;
  content: string;
  version: number;
  createdAt: number;
}

export interface ArtifactInput {
  id?: string;
  conversationId: string;
  messageId?: string | null;
  title: string;
  kind: ArtifactKind;
  language?: string | null;
  content: string;
  version?: number;
}

export interface KnowledgeBase {
  id: string;
  name: string;
  description: string;
  embeddingModel?: string | null;
  documentCount?: number;
  chunkCount?: number;
  createdAt: number;
  updatedAt: number;
}

export interface KbDocument {
  id: string;
  kbId: string;
  title: string;
  sourcePath: string;
  mimeType?: string | null;
  chunkCount: number;
  sizeBytes: number;
  createdAt: number;
}

export interface KbSearchHit {
  chunkId: string;
  kbId: string;
  documentId: string;
  documentTitle: string;
  sourcePath: string;
  chunkIndex: number;
  content: string;
  score: number;
}

export type MemoryScope = 'global' | 'workspace';

export type MemoryCategory = 'preference' | 'fact' | 'decision' | 'workflow';

export interface MemoryEntry {
  id: string;
  scope: MemoryScope;
  workspaceId?: string | null;
  category: MemoryCategory;
  content: string;
  sourceConversationId?: string | null;
  enabled: boolean;
  pinned?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface MemoryInput {
  scope: MemoryScope;
  workspaceId?: string | null;
  category: MemoryCategory;
  content: string;
  sourceConversationId?: string | null;
  enabled?: boolean;
  pinned?: boolean;
}

export interface MemoryUpdateInput {
  id: string;
  scope?: MemoryScope;
  workspaceId?: string | null;
  category?: MemoryCategory;
  content?: string;
  enabled?: boolean;
  pinned?: boolean;
}

export type AutomationRunStatus = 'running' | 'success' | 'failed';

export interface AutomationTask {
  id: string;
  name: string;
  cronExpr: string;
  prompt: string;
  workspaceId?: string | null;
  agentProfileId?: string | null;
  model?: string | null;
  enabled: boolean;
  lastRunAt?: number | null;
  nextRunAt?: number | null;
  lastStatus?: AutomationRunStatus | null;
  createdAt: number;
  updatedAt: number;
}

export interface AutomationInput {
  id?: string;
  name: string;
  cronExpr: string;
  prompt: string;
  workspaceId?: string | null;
  agentProfileId?: string | null;
  model?: string | null;
  enabled: boolean;
}

export interface AutomationRun {
  id: string;
  automationId: string;
  status: AutomationRunStatus;
  startedAt: number;
  finishedAt?: number | null;
  summary?: string | null;
  conversationId?: string | null;
  errorMessage?: string | null;
}

export interface AutomationRunInput {
  id?: string;
  automationId: string;
  status: AutomationRunStatus;
  startedAt?: number;
  finishedAt?: number | null;
  summary?: string | null;
  conversationId?: string | null;
  errorMessage?: string | null;
}

export interface AutomationDueEvent {
  automationId: string;
  name: string;
  prompt: string;
  workspaceId?: string | null;
  agentProfileId?: string | null;
  model?: string | null;
}

export interface SpotlightPromoteEvent {
  prompt: string;
  reply?: string | null;
  model?: string | null;
  thinkingEnabled?: boolean | null;
}

export type ToolApprovalRisk = 'low' | 'medium' | 'high';

export interface ToolApprovalRequest {
  id: string;
  toolUseId: string;
  toolName: string;
  input: unknown;
  risk: ToolApprovalRisk;
  reason: string;
  preview?: string;
  createdAt: number;
}

export type ArenaColumnStatus = 'idle' | 'streaming' | 'done' | 'error' | 'aborted';

export interface ArenaColumnState {
  id: string;
  model: string;
  status: ArenaColumnStatus;
  text: string;
  thinking: string;
  usage: Usage | null;
  durationMs: number | null;
  estimatedCostUsd: number | null;
  error: string | null;
}
