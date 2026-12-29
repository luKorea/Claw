import { create } from 'zustand';

import { cancelShellCommand } from '@/lib/workstation';
import { now } from '@/lib/utils';
import type {
  ApprovalDecision,
  ShellExecResult,
  ShellOutputEvent,
  ToolApprovalRequest,
} from '@/types/workstation';

export interface ShellRunBuffer {
  runId: string;
  command: string;
  cwd: string;
  status: 'running' | 'done' | 'failed' | 'cancelled';
  output: ShellOutputEvent[];
  exitCode: number | null;
  durationMs: number | null;
  startedAt: number;
}

export interface ApprovalsState {
  pending: ToolApprovalRequest[];
  sessionAllowedTools: string[];
  sessionConversationId: string | null;
  shellRuns: Record<string, ShellRunBuffer>;
  shellRunOrder: string[];
  activeShellRunId: string | null;

  requestApproval: (req: ToolApprovalRequest) => Promise<ApprovalDecision>;
  resolveApproval: (requestId: string, decision: ApprovalDecision) => void;
  denyAllPending: () => void;
  allowToolForSession: (toolName: string) => void;
  clearSessionAllowedTools: () => void;
  syncConversationSession: (conversationId: string | null) => void;

  startShellRun: (runId: string, command: string, cwd?: string) => void;
  appendShellOutput: (event: ShellOutputEvent) => void;
  finishShellRun: (result: ShellExecResult) => void;
  cancelShellRun: (runId: string) => Promise<boolean>;
  setActiveShellRunId: (runId: string | null) => void;
  clearShellRuns: () => void;
}

const pendingResolvers = new Map<string, (decision: ApprovalDecision) => void>();
const MAX_SHELL_OUTPUT_CHUNKS = 400;

export const useApprovalsStore = create<ApprovalsState>((set, get) => ({
  pending: [],
  sessionAllowedTools: [],
  sessionConversationId: null,
  shellRuns: {},
  shellRunOrder: [],
  activeShellRunId: null,

  requestApproval: (req) => {
    // 若工具已获得本会话级授权，直接放行
    if (get().sessionAllowedTools.includes(req.toolName)) {
      return Promise.resolve('allow-session');
    }
    return new Promise<ApprovalDecision>((resolve) => {
      pendingResolvers.set(req.id, resolve);
      set((s) => ({
        pending: [...s.pending.filter((item) => item.id !== req.id), req],
      }));
    });
  },

  resolveApproval: (requestId, decision) => {
    const req = get().pending.find((item) => item.id === requestId);
    const resolver = pendingResolvers.get(requestId);
    pendingResolvers.delete(requestId);

    set((s) => ({
      pending: s.pending.filter((item) => item.id !== requestId),
      sessionAllowedTools:
        decision === 'allow-session' && req
          ? Array.from(new Set([...s.sessionAllowedTools, req.toolName]))
          : s.sessionAllowedTools,
    }));

    resolver?.(decision);
  },

  denyAllPending: () => {
    const current = get().pending;
    set({ pending: [] });
    for (const req of current) {
      const resolver = pendingResolvers.get(req.id);
      pendingResolvers.delete(req.id);
      resolver?.('deny');
    }
  },

  allowToolForSession: (toolName) =>
    set((s) => ({
      sessionAllowedTools: Array.from(new Set([...s.sessionAllowedTools, toolName])),
    })),

  clearSessionAllowedTools: () => set({ sessionAllowedTools: [] }),

  syncConversationSession: (conversationId) =>
    set((s) => {
      if (s.sessionConversationId === conversationId) return s;
      return {
        sessionConversationId: conversationId,
        sessionAllowedTools: [],
      };
    }),

  startShellRun: (runId, command, cwd = '') =>
    set((s) => ({
      shellRuns: {
        ...s.shellRuns,
        [runId]: {
          runId,
          command,
          cwd,
          status: 'running',
          output: [],
          exitCode: null,
          durationMs: null,
          startedAt: now(),
        },
      },
      shellRunOrder: [runId, ...s.shellRunOrder.filter((id) => id !== runId)].slice(0, 30),
      activeShellRunId: runId,
    })),

  appendShellOutput: (event) =>
    set((s) => {
      const existing = s.shellRuns[event.runId] ?? {
        runId: event.runId,
        command: '',
        cwd: '',
        status: 'running' as const,
        output: [],
        exitCode: null,
        durationMs: null,
        startedAt: now(),
      };
      const nextOutput = [...existing.output, event];
      const trimmed =
        nextOutput.length > MAX_SHELL_OUTPUT_CHUNKS
          ? nextOutput.slice(nextOutput.length - MAX_SHELL_OUTPUT_CHUNKS)
          : nextOutput;
      return {
        shellRuns: {
          ...s.shellRuns,
          [event.runId]: {
            ...existing,
            output: trimmed,
          },
        },
        shellRunOrder: s.shellRunOrder.includes(event.runId)
          ? s.shellRunOrder
          : [event.runId, ...s.shellRunOrder].slice(0, 30),
        activeShellRunId: s.activeShellRunId ?? event.runId,
      };
    }),

  finishShellRun: (result) =>
    set((s) => {
      const existing = s.shellRuns[result.runId];
      const status: ShellRunBuffer['status'] = result.cancelled
        ? 'cancelled'
        : result.timedOut || (result.exitCode !== null && result.exitCode !== 0)
          ? 'failed'
          : 'done';
      const fallbackOutput: ShellOutputEvent[] =
        existing && existing.output.length > 0
          ? existing.output
          : [
              ...(result.stdout
                ? [{ runId: result.runId, stream: 'stdout' as const, chunk: result.stdout }]
                : []),
              ...(result.stderr
                ? [{ runId: result.runId, stream: 'stderr' as const, chunk: result.stderr }]
                : []),
            ];
      return {
        shellRuns: {
          ...s.shellRuns,
          [result.runId]: {
            runId: result.runId,
            command: existing?.command || result.command,
            cwd: existing?.cwd || result.cwd,
            status,
            output: fallbackOutput,
            exitCode: result.exitCode,
            durationMs: result.durationMs,
            startedAt: existing?.startedAt ?? now(),
          },
        },
        shellRunOrder: s.shellRunOrder.includes(result.runId)
          ? s.shellRunOrder
          : [result.runId, ...s.shellRunOrder].slice(0, 30),
      };
    }),

  cancelShellRun: async (runId) => {
    const ok = await cancelShellCommand(runId).catch(() => false);
    if (ok) {
      set((s) => {
        const target = s.shellRuns[runId];
        if (!target) return s;
        return {
          shellRuns: {
            ...s.shellRuns,
            [runId]: { ...target, status: 'cancelled' },
          },
        };
      });
    }
    return ok;
  },

  setActiveShellRunId: (activeShellRunId) => set({ activeShellRunId }),

  clearShellRuns: () => set({ shellRuns: {}, shellRunOrder: [], activeShellRunId: null }),
}));

export function resetApprovalsStoreForTest(): void {
  pendingResolvers.clear();
  useApprovalsStore.setState({
    pending: [],
    sessionAllowedTools: [],
    sessionConversationId: null,
    shellRuns: {},
    shellRunOrder: [],
    activeShellRunId: null,
  });
}
