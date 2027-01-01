import { tauriInvoke } from '@/lib/tauri-bridge';
import { isBrowserToolName } from '@/lib/agi/browser-tool-defs';
import { isDesktopToolName } from '@/lib/v4/desktop-tool-defs';
import { getApiKey } from '@/lib/keyring';
import { callMcpTool } from '@/lib/mcp';
import { buildArtifactFromToolInput } from '@/lib/artifacts';
import {
  editFilePatch,
  findFiles,
  grepSearch,
  runShellCommand,
  saveArtifact,
  saveMemory,
  searchKnowledgeBase,
  webFetch,
  webSearch,
} from '@/lib/workstation';
import { uuid } from '@/lib/utils';
import { useSettingsStore } from '@/stores/settings';
import { useToolsStore } from '@/stores/tools';
import type { McpTool } from '@/types/mcp';
import type { ToolDefinition, ToolParameters } from '@/types/tool';
import type {
  ArtifactItem,
  MemoryCategory,
  MemoryEntry,
  MemoryScope,
  ShellExecResult,
} from '@/types/workstation';

export interface ToolExecResult {
  ok: boolean;
  content: string;
}

export interface ToolExecOptions {
  toolUseId?: string;
  workspaceRoot?: string;
  workspaceId?: string;
  conversationId?: string;
  messageId?: string;
  kbIds?: string[];
  existingArtifacts?: readonly ArtifactItem[];
  onArtifactCreated?: (artifact: ArtifactItem) => void;
  onCheckpointCreated?: (checkpointId: string, filePath: string, diff: string) => void;
  onMemorySaved?: (entry: MemoryEntry) => void;
  onShellStarted?: (runId: string, command: string, cwd?: string) => void;
  onShellFinished?: (result: ShellExecResult) => void;
}

export const MCP_TOOL_PREFIX = 'mcp__';

function sanitizeRuntimeNamePart(value: string): string {
  const next = value
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return next || 'tool';
}

/** 为 MCP 工具生成可暴露给模型的稳定 runtime name。 */
export function makeMcpRuntimeToolName(serverId: string, originalName: string): string {
  return `${MCP_TOOL_PREFIX}${sanitizeRuntimeNamePart(serverId)}__${sanitizeRuntimeNamePart(originalName)}`;
}

/** 判断工具名是否属于 MCP runtime name。 */
export function isMcpRuntimeToolName(name: string): boolean {
  return name.startsWith(MCP_TOOL_PREFIX);
}

/** 将后端发现的 MCP tool 映射为聊天可用的 provider-agnostic ToolDefinition。 */
export function mcpToolToDefinition(tool: McpTool): ToolDefinition {
  return {
    name: tool.runtimeName || makeMcpRuntimeToolName(tool.serverId, tool.originalName),
    description: `[MCP: ${tool.serverName}] ${tool.description || tool.originalName}`,
    parameters: normalizeToolParameters(tool.inputSchema),
    source: 'mcp',
    category: 'mcp',
    risk: 'network',
    mcp_server_id: tool.serverId,
    mcp_original_name: tool.originalName,
    mcp_server_name: tool.serverName,
  };
}

/** 合并内置工具和 MCP 工具，内置工具优先保留同名定义。 */
export function mergeToolDefinitions(
  builtinTools: readonly ToolDefinition[],
  mcpTools: readonly McpTool[],
): ToolDefinition[] {
  const merged = [...builtinTools];
  const seen = new Set(merged.map((tool) => tool.name));
  for (const tool of mcpTools) {
    if (!tool.enabled) continue;
    const definition = mcpToolToDefinition(tool);
    if (seen.has(definition.name)) continue;
    merged.push(definition);
    seen.add(definition.name);
  }
  return merged;
}

function normalizeToolParameters(schema: Record<string, unknown>): ToolParameters {
  if (schema.type === 'object') {
    return schema as ToolParameters;
  }
  return {
    type: 'object',
    properties: {},
    required: [],
  };
}

function asRecord(input: unknown): Record<string, unknown> {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  return {};
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const filtered = value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  return filtered.length > 0 ? filtered : undefined;
}

const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;

/**
 * 将相对路径按激活工作区根目录解析为绝对路径，避免打包后 macOS `.app` 默认 CWD 为 `/`
 * 时触发后端路径越界拦截（例如模型调用 `list_dir(".")` 或 `read_file("package.json")`）。
 */
export function resolveWorkspacePath(
  rawPath: string | undefined,
  workspaceRoot?: string,
  allowEmptyAsRoot = false,
): string {
  const trimmedPath = rawPath?.trim() ?? '';
  const trimmedRoot = workspaceRoot?.trim() ?? '';
  const normalizedRoot =
    trimmedRoot.length > 1 ? trimmedRoot.replace(/[\\/]+$/, '') : trimmedRoot;

  if (!trimmedPath) {
    return allowEmptyAsRoot && normalizedRoot ? normalizedRoot : trimmedPath;
  }

  if (!normalizedRoot) {
    return trimmedPath;
  }

  if (
    trimmedPath.startsWith('/') ||
    trimmedPath.startsWith('~') ||
    trimmedPath.startsWith('$HOME') ||
    trimmedPath.startsWith('${HOME}') ||
    WINDOWS_DRIVE_RE.test(trimmedPath)
  ) {
    return trimmedPath;
  }

  if (trimmedPath === '.' || trimmedPath === './' || trimmedPath === '.\\') {
    return normalizedRoot;
  }

  const strippedRelative = trimmedPath.replace(/^(?:\.[\\/])+/, '');
  if (!strippedRelative) {
    return normalizedRoot;
  }

  const sep =
    normalizedRoot.includes('\\') && !normalizedRoot.includes('/') ? '\\' : '/';
  return `${normalizedRoot}${sep}${strippedRelative}`;
}

/**
 * 执行一个内置工具调用。
 * 返回的 content 是 JSON 字符串或纯文本，将作为 tool_result 块回传模型。
 */
export async function executeBuiltinTool(
  name: string,
  input: unknown,
  options: ToolExecOptions = {},
): Promise<ToolExecResult> {
  try {
    switch (name) {
      case 'read_file': {
        const raw = asRecord(input);
        const path = resolveWorkspacePath(
          typeof raw.path === 'string' ? raw.path : undefined,
          options.workspaceRoot,
        );
        const maxBytes =
          asOptionalNumber(raw.max_bytes) ?? asOptionalNumber(raw.maxBytes);
        const result = await tauriInvoke<{ path: string; content: string; size: number }>(
          'read_text_file',
          { path, maxBytes },
        );
        return {
          ok: true,
          content: JSON.stringify(
            { path: result.path, size: result.size, content: result.content },
            null,
            2,
          ),
        };
      }
      case 'list_dir': {
        const raw = asRecord(input);
        const path = resolveWorkspacePath(
          typeof raw.path === 'string' ? raw.path : undefined,
          options.workspaceRoot,
          true,
        );
        const result = await tauriInvoke<{
          path: string;
          entries: { name: string; path: string; is_dir: boolean; size: number }[];
        }>('list_dir', { path });
        return { ok: true, content: JSON.stringify(result, null, 2) };
      }
      case 'write_file': {
        const raw = asRecord(input);
        const path = resolveWorkspacePath(
          typeof raw.path === 'string' ? raw.path : undefined,
          options.workspaceRoot,
        );
        const content = String(raw.content ?? '');
        const invokeArgs: Record<string, unknown> = { path, content };
        if (options.workspaceRoot !== undefined) {
          invokeArgs.workspaceRoot = options.workspaceRoot;
        }
        if (options.conversationId !== undefined) {
          invokeArgs.conversationId = options.conversationId;
        }
        if (options.messageId !== undefined) {
          invokeArgs.messageId = options.messageId;
        }
        if (options.toolUseId !== undefined) {
          invokeArgs.toolUseId = options.toolUseId;
        }
        const result = await tauriInvoke<{
          path: string;
          bytes_written: number;
          checkpoint_id?: string | null;
          checkpointId?: string | null;
          diff?: string | null;
        }>('write_text_file', invokeArgs);
        const checkpointId = result.checkpoint_id ?? result.checkpointId ?? null;
        if (checkpointId) {
          options.onCheckpointCreated?.(checkpointId, result.path, result.diff ?? '');
        }
        return {
          ok: true,
          content: JSON.stringify({
            path: result.path,
            bytes_written: result.bytes_written,
            ...(checkpointId ? { checkpoint_id: checkpointId } : {}),
          }),
        };
      }
      case 'edit_file': {
        const raw = asRecord(input);
        const path = resolveWorkspacePath(
          typeof raw.path === 'string' ? raw.path : undefined,
          options.workspaceRoot,
        );
        const target = String(raw.target ?? '');
        const replacement = String(raw.replacement ?? '');
        const replaceAll = raw.replace_all === true || raw.replaceAll === true;
        const result = await editFilePatch({
          path,
          target,
          replacement,
          replaceAll,
          workspaceRoot: options.workspaceRoot,
          conversationId: options.conversationId,
          messageId: options.messageId,
          toolUseId: options.toolUseId,
        });
        options.onCheckpointCreated?.(result.checkpointId, result.path, result.diff);
        return { ok: true, content: JSON.stringify(result, null, 2) };
      }
      case 'grep_search': {
        const raw = asRecord(input);
        const pattern = String(raw.pattern ?? '');
        const rawRoot =
          asOptionalString(raw.root_path) ?? asOptionalString(raw.rootPath);
        const rootPath =
          resolveWorkspacePath(rawRoot, options.workspaceRoot, true) || '.';
        const result = await grepSearch({
          pattern,
          rootPath,
          glob: asOptionalString(raw.glob),
          caseSensitive: raw.case_sensitive === true || raw.caseSensitive === true,
          maxResults: asOptionalNumber(raw.max_results) ?? asOptionalNumber(raw.maxResults),
        });
        return { ok: true, content: JSON.stringify(result, null, 2) };
      }
      case 'find_files': {
        const raw = asRecord(input);
        const pattern = String(raw.pattern ?? '');
        const rawRoot =
          asOptionalString(raw.root_path) ?? asOptionalString(raw.rootPath);
        const rootPath =
          resolveWorkspacePath(rawRoot, options.workspaceRoot, true) || '.';
        const result = await findFiles({
          pattern,
          rootPath,
          maxResults: asOptionalNumber(raw.max_results) ?? asOptionalNumber(raw.maxResults),
        });
        return { ok: true, content: JSON.stringify(result, null, 2) };
      }
      case 'run_shell': {
        const raw = asRecord(input);
        const command = String(raw.command ?? '');
        const cwd =
          resolveWorkspacePath(
            asOptionalString(raw.cwd),
            options.workspaceRoot,
            true,
          ) || undefined;
        const timeoutSecs =
          asOptionalNumber(raw.timeout_secs) ?? asOptionalNumber(raw.timeoutSecs);
        const runId = `sh_${uuid().slice(0, 8)}`;
        options.onShellStarted?.(runId, command, cwd);
        const result = await runShellCommand({
          runId,
          command,
          cwd,
          timeoutSecs,
        });
        options.onShellFinished?.(result);
        return {
          ok: !result.timedOut && !result.cancelled && (result.exitCode === 0 || result.exitCode === null),
          content: JSON.stringify(result, null, 2),
        };
      }
      case 'web_fetch': {
        const settingsState = useSettingsStore.getState();
        const toolsState = useToolsStore.getState();
        if (!settingsState.webFetchEnabled || toolsState.disabled.includes('web_fetch')) {
          return {
            ok: false,
            content: '网页抓取工具 (web_fetch) 已在设置中禁用',
          };
        }
        const raw = asRecord(input);
        const url = String(raw.url ?? '');
        const maxChars = asOptionalNumber(raw.max_chars) ?? asOptionalNumber(raw.maxChars);
        const result = await webFetch(url, maxChars);
        return { ok: true, content: JSON.stringify(result, null, 2) };
      }
      case 'web_search': {
        const raw = asRecord(input);
        const query = String(raw.query ?? '');
        const settingsState = useSettingsStore.getState();
        const maxResults =
          asOptionalNumber(raw.max_results) ??
          asOptionalNumber(raw.maxResults) ??
          settingsState.webSearchMaxResults;
        const provider = settingsState.webSearchProvider;
        let apiKey: string | undefined;
        if (provider !== 'duckduckgo') {
          try {
            const stored = await getApiKey(`web_search_${provider}`);
            if (stored?.trim()) apiKey = stored.trim();
          } catch {
            // 未在安全存储配置时回退兼容旧字段（如有）
          }
          if (!apiKey && settingsState.webSearchApiKey.trim()) {
            apiKey = settingsState.webSearchApiKey.trim();
          }
        }
        const baseUrl = settingsState.webSearchBaseUrl.trim() || undefined;
        const hits = await webSearch(query, maxResults, {
          provider,
          apiKey,
          baseUrl,
        });
        return { ok: true, content: JSON.stringify({ query, provider, hits }, null, 2) };
      }
      case 'kb_search': {
        const raw = asRecord(input);
        const query = String(raw.query ?? '');
        const kbIds =
          asStringArray(raw.kb_ids) ??
          asStringArray(raw.kbIds) ??
          options.kbIds ??
          [];
        const topK = asOptionalNumber(raw.top_k) ?? asOptionalNumber(raw.topK);
        const hits = await searchKnowledgeBase(kbIds, query, topK);
        return { ok: true, content: JSON.stringify({ query, hits }, null, 2) };
      }
      case 'memory_save': {
        const raw = asRecord(input);
        const content = String(raw.content ?? '').trim();
        if (!content) {
          return { ok: false, content: '记忆内容不能为空' };
        }
        const rawCategory = asOptionalString(raw.category);
        const category: MemoryCategory =
          rawCategory === 'preference' ||
          rawCategory === 'fact' ||
          rawCategory === 'decision' ||
          rawCategory === 'workflow'
            ? rawCategory
            : 'fact';
        const rawScope = asOptionalString(raw.scope);
        const scope: MemoryScope =
          rawScope === 'workspace' && options.workspaceId ? 'workspace' : 'global';
        const saved = await saveMemory({
          scope,
          workspaceId: scope === 'workspace' ? options.workspaceId ?? null : null,
          category,
          content,
          sourceConversationId: options.conversationId ?? null,
          enabled: true,
        });
        options.onMemorySaved?.(saved);
        return { ok: true, content: JSON.stringify(saved, null, 2) };
      }
      case 'create_artifact': {
        const conversationId = options.conversationId ?? 'local';
        const parsed = buildArtifactFromToolInput(input, {
          conversationId,
          messageId: options.messageId,
          existingArtifacts: options.existingArtifacts,
        });
        if (!parsed) {
          return { ok: false, content: 'Artifact 参数无效：需要非空 content' };
        }
        const saved = await saveArtifact(parsed);
        options.onArtifactCreated?.(saved);
        return {
          ok: true,
          content: JSON.stringify(
            {
              id: saved.id,
              title: saved.title,
              kind: saved.kind,
              version: saved.version,
            },
            null,
            2,
          ),
        };
      }
      case 'spawn_subagent': {
        return {
          ok: false,
          content: 'spawn_subagent 必须由 chat-engine 运行时调度执行',
        };
      }
      default: {
        if (isBrowserToolName(name)) {
          const { executeBrowserTool } = await import('@/lib/agi/browser-tools');
          return executeBrowserTool(name, input);
        }
        if (isDesktopToolName(name)) {
          const { executeDesktopTool } = await import('@/lib/v4/computer-use');
          return executeDesktopTool(name, input);
        }
        return { ok: false, content: `未知工具: ${name}` };
      }
    }
  } catch (err) {
    return {
      ok: false,
      content: `工具执行失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function normalizeMcpArguments(input: unknown): Record<string, unknown> {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  return {};
}

/**
 * 执行 provider tool call。
 * 内置工具保持原路径，MCP runtime tool 统一路由到 Rust MCP runtime。
 */
export async function executeTool(
  name: string,
  input: unknown,
  options: ToolExecOptions = {},
): Promise<ToolExecResult> {
  if (!isMcpRuntimeToolName(name)) {
    return executeBuiltinTool(name, input, options);
  }

  try {
    const result = await callMcpTool({
      runtimeName: name,
      arguments: normalizeMcpArguments(input),
      toolUseId: options.toolUseId ?? name,
    });
    return {
      ok: !result.isError,
      content: result.content,
    };
  } catch (err) {
    return {
      ok: false,
      content: `MCP 工具执行失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
