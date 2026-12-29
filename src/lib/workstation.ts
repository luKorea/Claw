/**
 * Claw 2.0 Workstation IPC 封装层
 *
 * 严格对应 `claw2-ipc-contract.md` 定义的全部命令与事件，
 * 通过 `tauriInvoke` / `tauriListen` 自动兼容 Tauri 桌面端、浏览器演示预览与 Vitest 单测。
 */

import { tauriInvoke, tauriListen } from '@/lib/tauri-bridge';
import type {
  AgentProfile,
  AgentProfileInput,
  ArtifactInput,
  ArtifactItem,
  AutomationDueEvent,
  AutomationInput,
  AutomationRun,
  AutomationRunInput,
  AutomationTask,
  EditFilePatchInput,
  EditFilePatchResult,
  ExtractedAttachment,
  FileCheckpoint,
  FileTreeNode,
  FindFilesInput,
  FindFilesResult,
  GitStatusResult,
  GrepSearchInput,
  GrepSearchResult,
  KbDocument,
  KbSearchHit,
  KnowledgeBase,
  LocalModelDiscovery,
  MemoryEntry,
  MemoryInput,
  MemoryUpdateInput,
  MessageSearchHit,
  RevertCheckpointResult,
  RunShellInput,
  ShellExecResult,
  ShellOutputEvent,
  SkillSummary,
  SpotlightPromoteEvent,
  UsageAnalytics,
  WebFetchResult,
  WebSearchEngine,
  WebSearchHit,
  Workspace,
  WorkspaceContext,
  WorkspaceInput,
  WorkspaceUpdateInput,
} from '@/types/workstation';

// ── Search & Usage Analytics ────────────────────────────────────────────────

/** 全文检索历史消息。 */
export function searchMessages(query: string, limit?: number): Promise<MessageSearchHit[]> {
  return tauriInvoke<MessageSearchHit[]>('search_messages', { query, limit });
}

/** 获取指定天数的 Token 与模型用量统计。 */
export function getUsageAnalytics(days?: number): Promise<UsageAnalytics> {
  return tauriInvoke<UsageAnalytics>('get_usage_analytics', days === undefined ? undefined : { days });
}

// ── Expanded Local Tools & File Checkpoints ─────────────────────────────────

/** 精确替换文件内容并自动创建可回滚 Checkpoint。 */
export function editFilePatch(input: EditFilePatchInput): Promise<EditFilePatchResult> {
  return tauriInvoke<EditFilePatchResult>('edit_file_patch', { input });
}

/** 回滚指定的文件 Checkpoint。 */
export function revertFileCheckpoint(checkpointId: string): Promise<RevertCheckpointResult> {
  return tauriInvoke<RevertCheckpointResult>('revert_file_checkpoint', { checkpointId });
}

/** 列出指定会话产生的全部文件 Checkpoint。 */
export function listFileCheckpoints(conversationId: string): Promise<FileCheckpoint[]> {
  return tauriInvoke<FileCheckpoint[]>('list_file_checkpoints', { conversationId });
}

/** 在工作区内执行文本/正则检索。 */
export function grepSearch(input: GrepSearchInput): Promise<GrepSearchResult> {
  return tauriInvoke<GrepSearchResult>('grep_search', { input });
}

/** 在工作区内按 glob / 名称模式查找文件。 */
export function findFiles(input: FindFilesInput): Promise<FindFilesResult> {
  return tauriInvoke<FindFilesResult>('find_files', { input });
}

/** 读取指定根目录下的文件树。 */
export function readFileTree(rootPath: string, maxDepth?: number): Promise<FileTreeNode[]> {
  return tauriInvoke<FileTreeNode[]>('read_file_tree', { rootPath, maxDepth });
}

/** 查询目录 Git 分支与脏文件状态。 */
export function getGitStatus(rootPath: string): Promise<GitStatusResult> {
  return tauriInvoke<GitStatusResult>('get_git_status', { rootPath });
}

/** 获取 Git diff 文本（可限定单个文件）。 */
export function getGitDiff(rootPath: string, filePath?: string): Promise<string> {
  return tauriInvoke<string>('get_git_diff', { rootPath, filePath });
}

/** 从本地文件抽取可注入模型的纯文本内容。 */
export function extractAttachmentText(path: string): Promise<ExtractedAttachment> {
  return tauriInvoke<ExtractedAttachment>('extract_attachment_text', { path });
}

// ── Streaming Shell Execution ───────────────────────────────────────────────

/** 执行本地 Shell 命令（实时输出通过 `onShellOutput` 事件流推送）。 */
export function runShellCommand(input: RunShellInput): Promise<ShellExecResult> {
  return tauriInvoke<ShellExecResult>('run_shell_command', { input });
}

/** 取消正在运行的 Shell 命令。 */
export function cancelShellCommand(runId: string): Promise<boolean> {
  return tauriInvoke<boolean>('cancel_shell_command', { runId });
}

// ── Web Fetch, Search & Local Models ────────────────────────────────────────

/** 抓取网页并转为 Markdown 正文。 */
export function webFetch(url: string, maxChars?: number): Promise<WebFetchResult> {
  return tauriInvoke<WebFetchResult>('web_fetch', { url, maxChars });
}

export interface WebSearchOptions {
  provider?: WebSearchEngine;
  apiKey?: string;
  baseUrl?: string;
}

/** 执行联网搜索（兼容旧两参调用与完整多引擎配置）。 */
export function webSearch(
  query: string,
  maxResults?: number,
  options?: WebSearchOptions,
): Promise<WebSearchHit[]> {
  if (!options) {
    return tauriInvoke<WebSearchHit[]>('web_search', { query, maxResults });
  }
  const args: Record<string, unknown> = { query, maxResults };
  if (options.provider) args.provider = options.provider;
  if (options.apiKey) args.apiKey = options.apiKey;
  if (options.baseUrl) args.baseUrl = options.baseUrl;
  return tauriInvoke<WebSearchHit[]>('web_search', args);
}

/** 自动探测本机运行的 Ollama / LM Studio 服务与模型列表。 */
export function discoverLocalModels(): Promise<LocalModelDiscovery[]> {
  return tauriInvoke<LocalModelDiscovery[]>('discover_local_models');
}

// ── Workspaces ──────────────────────────────────────────────────────────────

export function listWorkspaces(): Promise<Workspace[]> {
  return tauriInvoke<Workspace[]>('list_workspaces');
}

export function createWorkspace(input: WorkspaceInput): Promise<Workspace> {
  return tauriInvoke<Workspace>('create_workspace', { input });
}

export function updateWorkspace(input: WorkspaceUpdateInput): Promise<Workspace> {
  return tauriInvoke<Workspace>('update_workspace', { input });
}

export function deleteWorkspace(id: string): Promise<void> {
  return tauriInvoke<void>('delete_workspace', { id });
}

export function loadWorkspaceContext(id: string): Promise<WorkspaceContext> {
  return tauriInvoke<WorkspaceContext>('load_workspace_context', { id });
}

// ── Agent Profiles ──────────────────────────────────────────────────────────

export function listAgentProfiles(): Promise<AgentProfile[]> {
  return tauriInvoke<AgentProfile[]>('list_agent_profiles');
}

export function upsertAgentProfile(input: AgentProfileInput): Promise<AgentProfile> {
  return tauriInvoke<AgentProfile>('upsert_agent_profile', { input });
}

export function deleteAgentProfile(id: string): Promise<void> {
  return tauriInvoke<void>('delete_agent_profile', { id });
}

// ── Native SKILL.md Skills ──────────────────────────────────────────────────

export function listLocalSkills(workspaceRoot?: string | null): Promise<SkillSummary[]> {
  return tauriInvoke<SkillSummary[]>('list_local_skills', {
    workspaceRoot: workspaceRoot ?? null,
  });
}

export function readSkillContent(path: string): Promise<string> {
  return tauriInvoke<string>('read_skill_content', { path });
}

export function saveLocalSkill(
  name: string,
  description: string,
  body: string,
  workspaceRoot?: string | null,
): Promise<SkillSummary> {
  return tauriInvoke<SkillSummary>('save_local_skill', {
    name,
    description,
    body,
    workspaceRoot: workspaceRoot ?? null,
  });
}

export function deleteLocalSkill(path: string): Promise<void> {
  return tauriInvoke<void>('delete_local_skill', { path });
}

// ── Artifacts ───────────────────────────────────────────────────────────────

export function listArtifacts(conversationId: string): Promise<ArtifactItem[]> {
  return tauriInvoke<ArtifactItem[]>('list_artifacts', { conversationId });
}

export function saveArtifact(input: ArtifactInput): Promise<ArtifactItem> {
  return tauriInvoke<ArtifactItem>('save_artifact', { input });
}

export function deleteArtifact(id: string): Promise<void> {
  return tauriInvoke<void>('delete_artifact', { id });
}

// ── Knowledge Base (SQLite FTS5 + Hybrid RAG) ───────────────────────────────

export function listKnowledgeBases(): Promise<KnowledgeBase[]> {
  return tauriInvoke<KnowledgeBase[]>('list_knowledge_bases');
}

export function createKnowledgeBase(
  name: string,
  description: string,
  embeddingModel?: string | null,
): Promise<KnowledgeBase> {
  return tauriInvoke<KnowledgeBase>('create_knowledge_base', {
    name,
    description,
    embeddingModel: embeddingModel ?? null,
  });
}

export function deleteKnowledgeBase(id: string): Promise<void> {
  return tauriInvoke<void>('delete_knowledge_base', { id });
}

export function listKbDocuments(kbId: string): Promise<KbDocument[]> {
  return tauriInvoke<KbDocument[]>('list_kb_documents', { kbId });
}

export function ingestKbPaths(kbId: string, paths: string[]): Promise<KbDocument[]> {
  return tauriInvoke<KbDocument[]>('ingest_kb_paths', { kbId, paths });
}

export function deleteKbDocument(documentId: string): Promise<void> {
  return tauriInvoke<void>('delete_kb_document', { documentId });
}

export function searchKnowledgeBase(
  kbIds: string[],
  query: string,
  topK?: number,
): Promise<KbSearchHit[]> {
  return tauriInvoke<KbSearchHit[]>('search_knowledge_base', { kbIds, query, topK });
}

// ── Long-Term Memory ────────────────────────────────────────────────────────

export function listMemories(workspaceId?: string | null): Promise<MemoryEntry[]> {
  return tauriInvoke<MemoryEntry[]>('list_memories', {
    workspaceId: workspaceId ?? null,
  });
}

export function saveMemory(input: MemoryInput): Promise<MemoryEntry> {
  return tauriInvoke<MemoryEntry>('save_memory', { input });
}

export function updateMemory(input: MemoryUpdateInput): Promise<MemoryEntry> {
  return tauriInvoke<MemoryEntry>('update_memory', { input });
}

export function deleteMemory(id: string): Promise<void> {
  return tauriInvoke<void>('delete_memory', { id });
}

export function toggleMemoryPin(id: string, pinned: boolean): Promise<MemoryEntry> {
  return tauriInvoke<MemoryEntry>('toggle_memory_pin', { id, pinned });
}

// ── Scheduled Automations ───────────────────────────────────────────────────

export function listAutomations(): Promise<AutomationTask[]> {
  return tauriInvoke<AutomationTask[]>('list_automations');
}

export function upsertAutomation(input: AutomationInput): Promise<AutomationTask> {
  return tauriInvoke<AutomationTask>('upsert_automation', { input });
}

export function deleteAutomation(id: string): Promise<void> {
  return tauriInvoke<void>('delete_automation', { id });
}

export function listAutomationRuns(
  automationId?: string | null,
  limit?: number,
): Promise<AutomationRun[]> {
  return tauriInvoke<AutomationRun[]>('list_automation_runs', {
    automationId: automationId ?? null,
    limit,
  });
}

export function recordAutomationRun(input: AutomationRunInput): Promise<AutomationRun> {
  return tauriInvoke<AutomationRun>('record_automation_run', { input });
}

// ── Desktop Window & Spotlight ──────────────────────────────────────────────

export function toggleSpotlightWindow(): Promise<void> {
  return tauriInvoke<void>('toggle_spotlight_window');
}

export function promoteSpotlightToMain(
  prompt: string,
  reply?: string | null,
  model?: string | null,
  thinkingEnabled?: boolean | null,
): Promise<void> {
  const args: Record<string, unknown> = {
    prompt,
    reply: reply ?? null,
  };
  if (model !== undefined) args.model = model;
  if (thinkingEnabled !== undefined) args.thinkingEnabled = thinkingEnabled;
  return tauriInvoke<void>('promote_spotlight_to_main', args);
}

export function setCloseToTray(enabled: boolean): Promise<void> {
  return tauriInvoke<void>('set_close_to_tray', { enabled });
}

export function sendDesktopNotification(title: string, body: string): Promise<void> {
  return tauriInvoke<void>('send_desktop_notification', { title, body });
}

// ── Event Listeners ─────────────────────────────────────────────────────────

/** 监听实时 Shell 输出事件。 */
export function onShellOutput(handler: (ev: ShellOutputEvent) => void): Promise<() => void> {
  return tauriListen<ShellOutputEvent>('shell-output', handler);
}

/** 监听 Rust 后台 Cron 触发事件。 */
export function onAutomationDue(
  handler: (ev: AutomationDueEvent) => void,
): Promise<() => void> {
  return tauriListen<AutomationDueEvent>('automation-due', handler);
}

/** 监听 Spotlight 窗口提升到主窗口事件。 */
export function onSpotlightPromote(
  handler: (ev: SpotlightPromoteEvent) => void,
): Promise<() => void> {
  return tauriListen<SpotlightPromoteEvent>('spotlight-promote', handler);
}
