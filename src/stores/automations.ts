import { create } from 'zustand';

import {
  deleteAutomation as deleteAutomationApi,
  listAutomationRuns,
  listAutomations,
  recordAutomationRun as recordAutomationRunApi,
  upsertAutomation as upsertAutomationApi,
} from '@/lib/workstation';
import type {
  AutomationInput,
  AutomationRun,
  AutomationRunInput,
  AutomationTask,
} from '@/types/workstation';

export interface AutomationsState {
  tasks: AutomationTask[];
  runs: AutomationRun[];
  runningIds: string[];
  hydrated: boolean;
  loading: boolean;
  error: string | null;

  hydrate: (options?: { force?: boolean }) => Promise<void>;
  upsertTask: (input: AutomationInput) => Promise<AutomationTask>;
  toggleTask: (id: string) => Promise<void>;
  deleteTask: (id: string) => Promise<void>;
  loadRuns: (automationId?: string | null, limit?: number) => Promise<AutomationRun[]>;
  recordRun: (input: AutomationRunInput) => Promise<AutomationRun>;
  markRunning: (automationId: string, running: boolean) => void;
}

let hydrateInFlight: Promise<void> | null = null;

export const useAutomationsStore = create<AutomationsState>((set, get) => ({
  tasks: [],
  runs: [],
  runningIds: [],
  hydrated: false,
  loading: false,
  error: null,

  hydrate: async (options) => {
    if (!options?.force && get().hydrated) return;
    if (hydrateInFlight) return hydrateInFlight;

    hydrateInFlight = (async () => {
      set({ loading: true, error: null });
      try {
        const [tasks, runs] = await Promise.all([
          listAutomations(),
          listAutomationRuns(null, 50).catch(() => []),
        ]);
        set({ tasks, runs, hydrated: true, loading: false, error: null });
      } catch (err) {
        set({
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })().finally(() => {
      hydrateInFlight = null;
    });

    return hydrateInFlight;
  },

  upsertTask: async (input) => {
    const saved = await upsertAutomationApi(input);
    set((s) => {
      const exists = s.tasks.some((t) => t.id === saved.id);
      return {
        tasks: exists
          ? s.tasks.map((t) => (t.id === saved.id ? saved : t))
          : [saved, ...s.tasks],
        hydrated: true,
        error: null,
      };
    });
    return saved;
  },

  toggleTask: async (id) => {
    const task = get().tasks.find((t) => t.id === id);
    if (!task) return;
    await get().upsertTask({
      id: task.id,
      name: task.name,
      cronExpr: task.cronExpr,
      prompt: task.prompt,
      workspaceId: task.workspaceId ?? null,
      agentProfileId: task.agentProfileId ?? null,
      model: task.model ?? null,
      enabled: !task.enabled,
    });
  },

  deleteTask: async (id) => {
    await deleteAutomationApi(id);
    set((s) => ({
      tasks: s.tasks.filter((t) => t.id !== id),
      runs: s.runs.filter((r) => r.automationId !== id),
      runningIds: s.runningIds.filter((item) => item !== id),
      error: null,
    }));
  },

  loadRuns: async (automationId, limit = 50) => {
    const runs = await listAutomationRuns(automationId, limit);
    set({ runs });
    return runs;
  },

  recordRun: async (input) => {
    const saved = await recordAutomationRunApi(input);
    set((s) => ({
      runs: [saved, ...s.runs.filter((r) => r.id !== saved.id)].slice(0, 100),
      tasks: s.tasks.map((t) =>
        t.id === saved.automationId
          ? { ...t, lastRunAt: saved.startedAt, lastStatus: saved.status }
          : t,
      ),
    }));
    return saved;
  },

  markRunning: (automationId, running) =>
    set((s) => ({
      runningIds: running
        ? Array.from(new Set([...s.runningIds, automationId]))
        : s.runningIds.filter((id) => id !== automationId),
    })),
}));

export function resetAutomationsStoreForTest(): void {
  hydrateInFlight = null;
  useAutomationsStore.setState({
    tasks: [],
    runs: [],
    runningIds: [],
    hydrated: false,
    loading: false,
    error: null,
  });
}
