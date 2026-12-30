import type {
  McpCatalogEntry,
  McpServer,
  McpServerInput,
  McpServerStatus,
  McpTransport,
} from '@/types/mcp';

export type DialogMode =
  | { kind: 'add'; initialTab: 'json' | 'form'; initialTransport?: McpTransport }
  | { kind: 'edit'; server: McpServer; initialTab: 'json' | 'form' };

export type SchemaTab = 'tools' | 'resources' | 'prompts' | 'all';

export interface StructuredFormState {
  name: string;
  transport: McpTransport;
  command: string;
  argsText: string;
  workingDirectory: string;
  envText: string;
  url: string;
  headersText: string;
  timeoutSecsText: string;
  enabled: boolean;
}

export const TRANSPORT_LABELS: Record<McpTransport, string> = {
  'local-command': '本地命令 (stdio)',
  'streamable-http': 'Streamable HTTP',
  sse: 'SSE (Server-Sent Events)',
};

export const TRANSPORT_SHORT_LABELS: Record<McpTransport, string> = {
  'local-command': 'STDIO',
  'streamable-http': 'HTTP',
  sse: 'SSE',
};

/**
 * Returns the concise localized status summary text for an MCP server status.
 */
export function getStatusSummaryText(status: McpServerStatus): string {
  if (status.phase === 'ready') {
    return status.toolCount > 0 ? `${status.toolCount} 个工具已启用` : '暂无可用工具';
  }
  if (status.phase === 'failed') {
    return '连接异常';
  }
  return '未测试';
}

function normalizeMcpBaseName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s*[(（][^)）]*[)）]\s*$/g, '')
    .replace(/[\s_-]+/g, ' ')
    .trim();
}

function normalizeMcpUrl(raw?: string): string {
  return (raw ?? '').trim().toLowerCase().replace(/\/+$/, '');
}

function extractMcpPackageToken(args?: readonly string[]): string | null {
  if (!args) return null;
  for (const raw of args) {
    const token = raw.trim().toLowerCase();
    if (!token || token.startsWith('-') || token.startsWith('/') || token.startsWith('.')) {
      continue;
    }
    if (
      token.startsWith('@') ||
      token.includes('mcp-server') ||
      token.includes('server-') ||
      token.endsWith('-mcp')
    ) {
      return token.replace(/@latest$/i, '');
    }
  }
  return null;
}

/**
 * Checks whether a catalog template entry matches any currently configured MCP server
 * by normalized name, endpoint URL, package token, or local command signature.
 */
export function isCatalogEntryInstalled(
  entry: McpCatalogEntry,
  servers: readonly McpServer[],
): boolean {
  const entryExact = entry.name.trim().toLowerCase();
  const entryNorm = normalizeMcpBaseName(entry.name);
  const entryUrl = normalizeMcpUrl(entry.url);
  const entryPkg =
    entry.transport === 'local-command' ? extractMcpPackageToken(entry.args) : null;
  const entryCmdSig =
    entry.transport === 'local-command' && entry.command
      ? [
          entry.command.trim().toLowerCase(),
          ...(entry.args ?? [])
            .map((a) => a.trim().toLowerCase())
            .filter((a) => a && !a.startsWith('-')),
        ].join(' ')
      : '';

  return servers.some((server) => {
    const serverExact = server.name.trim().toLowerCase();
    if (serverExact === entryExact) return true;

    const serverNorm = normalizeMcpBaseName(server.name);
    if (entryNorm && serverNorm === entryNorm) return true;
    if (
      entryNorm &&
      (serverExact.startsWith(`${entryNorm} (`) ||
        serverExact.startsWith(`${entryNorm}（`) ||
        serverExact.startsWith(`${entryNorm} -`))
    ) {
      return true;
    }

    if (entryUrl && entryUrl === normalizeMcpUrl(server.url)) {
      return true;
    }

    if (entry.transport === 'local-command' && server.transport === 'local-command') {
      const serverPkg = extractMcpPackageToken(server.args);
      if (entryPkg && serverPkg && entryPkg === serverPkg) {
        return true;
      }
      if (entryCmdSig) {
        const serverCmdSig = [
          server.command.trim().toLowerCase(),
          ...server.args
            .map((a) => a.trim().toLowerCase())
            .filter((a) => a && !a.startsWith('-')),
        ].join(' ');
        if (serverCmdSig === entryCmdSig) {
          return true;
        }
      }
    }

    return false;
  });
}

/**
 * Maps an MCP server status phase to its indicator dot Tailwind background class.
 */
export function statusDotClass(status: McpServerStatus): string {
  if (status.phase === 'ready') return 'bg-emerald-500';
  if (status.phase === 'failed') return 'bg-rose-500';
  return 'bg-muted-foreground/50';
}

/**
 * Extracts the uppercase avatar initial for a server name.
 */
export function serverInitial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '+';
}

/**
 * Returns the canonical JSON map key for an MCP server input.
 */
export function serverJsonKey(input: McpServerInput): string {
  return input.name.trim();
}

/**
 * Parses newline-delimited key-value entries split on the first separator occurrence.
 */
export function parseKeyValueLines(raw: string, separator: '=' | ':'): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(separator);
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim();
    if (key) result[key] = val;
  }
  return result;
}

/**
 * Creates an empty structured MCP server form initialized with the given transport.
 */
export function defaultStructuredForm(
  transport: McpTransport = 'local-command',
): StructuredFormState {
  return {
    name: '',
    transport,
    command: '',
    argsText: '',
    workingDirectory: '',
    envText: '',
    url: '',
    headersText: '',
    timeoutSecsText: '30',
    enabled: true,
  };
}

/**
 * Builds editable form state from an existing persisted MCP server record.
 */
export function structuredFormFromServer(server: McpServer): StructuredFormState {
  return {
    name: server.name,
    transport: server.transport,
    command: server.command,
    argsText: server.args.join(' '),
    workingDirectory: server.workingDirectory ?? '',
    envText: server.envKeys.map((k) => `${k}=`).join('\n'),
    url: server.url ?? '',
    headersText: (server.headerKeys ?? []).map((k) => `${k}: `).join('\n'),
    timeoutSecsText: server.timeoutSecs ? String(server.timeoutSecs) : '30',
    enabled: server.enabled,
  };
}

/**
 * Builds editable form state from a parsed MCP server input payload.
 */
export function structuredFormFromInput(input: McpServerInput): StructuredFormState {
  return {
    name: input.name,
    transport: input.transport,
    command: input.command,
    argsText: input.args.join(' '),
    workingDirectory: input.workingDirectory ?? '',
    envText: Object.entries(input.env ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join('\n'),
    url: input.url ?? '',
    headersText: Object.entries(input.headers ?? {})
      .map(([k, v]) => `${k}: ${v}`)
      .join('\n'),
    timeoutSecsText: input.timeoutSecs ? String(input.timeoutSecs) : '30',
    enabled: input.enabled,
  };
}

/**
 * Performs shallow field-by-field equality comparison on two structured form states.
 */
export function formsEqual(a: StructuredFormState, b: StructuredFormState): boolean {
  return (
    a.name === b.name &&
    a.transport === b.transport &&
    a.command === b.command &&
    a.argsText === b.argsText &&
    a.workingDirectory === b.workingDirectory &&
    a.envText === b.envText &&
    a.url === b.url &&
    a.headersText === b.headersText &&
    a.timeoutSecsText === b.timeoutSecsText &&
    a.enabled === b.enabled
  );
}

/**
 * Merges structured form edits into an existing MCP JSON config string without dropping
 * sibling server definitions.
 */
export function mergeFormIntoJsonText(
  currentJsonText: string,
  form: StructuredFormState,
  originalServerName?: string,
): string {
  let mcpServers: Record<string, Record<string, unknown>> = {};
  try {
    const parsed = JSON.parse(currentJsonText) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      'mcpServers' in parsed
    ) {
      const candidate = (parsed as { mcpServers?: unknown }).mcpServers;
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        mcpServers = { ...(candidate as Record<string, Record<string, unknown>>) };
      }
    }
  } catch {
    mcpServers = {};
  }

  const trimmedName = form.name.trim();
  const hasDraft =
    Boolean(trimmedName) ||
    Boolean(form.command.trim()) ||
    Boolean(form.url.trim());
  if (!hasDraft) {
    return currentJsonText;
  }

  const targetKey = trimmedName || originalServerName || 'New MCP Server';
  if (originalServerName && originalServerName !== targetKey) {
    delete mcpServers[originalServerName];
  }

  const isRemote = form.transport === 'streamable-http' || form.transport === 'sse';
  const entry: Record<string, unknown> = isRemote
    ? {
        transport: form.transport,
        url: form.url.trim(),
      }
    : {
        command: form.command.trim(),
        args: form.argsText
          .trim()
          .split(/\s+/)
          .filter(Boolean),
      };

  if (!isRemote && form.workingDirectory.trim()) {
    entry.workingDirectory = form.workingDirectory.trim();
  }
  const envObj = parseKeyValueLines(form.envText, '=');
  if (!isRemote && Object.keys(envObj).length > 0) {
    entry.env = envObj;
  }
  const headersObj = parseKeyValueLines(form.headersText, ':');
  if (isRemote && Object.keys(headersObj).length > 0) {
    entry.headers = headersObj;
  }
  const timeoutNum = form.timeoutSecsText.trim()
    ? Number(form.timeoutSecsText.trim())
    : undefined;
  if (timeoutNum !== undefined && Number.isFinite(timeoutNum) && timeoutNum > 0) {
    entry.timeoutSecs = Math.floor(timeoutNum);
  }
  if (!form.enabled) {
    entry.disabled = true;
  }

  mcpServers[targetKey] = entry;
  return JSON.stringify({ mcpServers }, null, 2);
}

/**
 * Validates and converts structured form state into a backend-ready MCP server input payload.
 */
export function buildInputFromForm(form: StructuredFormState): {
  input?: McpServerInput;
  error?: string;
} {
  const trimmedName = form.name.trim();
  if (!trimmedName) {
    return { error: 'MCP Server 名称不能为空' };
  }

  const timeoutNum = form.timeoutSecsText.trim()
    ? Number(form.timeoutSecsText.trim())
    : undefined;
  if (timeoutNum !== undefined && (!Number.isFinite(timeoutNum) || timeoutNum <= 0)) {
    return { error: '超时时间必须是正整数（秒）' };
  }

  const isRemote = form.transport === 'streamable-http' || form.transport === 'sse';
  const input: McpServerInput = {
    name: trimmedName,
    transport: form.transport,
    command: isRemote ? '' : form.command.trim(),
    args: isRemote
      ? []
      : form.argsText
          .trim()
          .split(/\s+/)
          .filter(Boolean),
    workingDirectory: isRemote ? undefined : form.workingDirectory.trim() || undefined,
    env: isRemote ? {} : parseKeyValueLines(form.envText, '='),
    ...(isRemote
      ? {
          url: form.url.trim(),
          headers: parseKeyValueLines(form.headersText, ':'),
        }
      : {}),
    ...(timeoutNum !== undefined ? { timeoutSecs: Math.floor(timeoutNum) } : {}),
    enabled: form.enabled,
  };

  return { input };
}
