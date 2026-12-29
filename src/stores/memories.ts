import { create } from 'zustand';

import {
  deleteMemory as deleteMemoryApi,
  listMemories,
  saveMemory as saveMemoryApi,
  toggleMemoryPin as toggleMemoryPinApi,
  updateMemory as updateMemoryApi,
} from '@/lib/workstation';
import type { MemoryEntry, MemoryInput, MemoryUpdateInput } from '@/types/workstation';

function sortMemoriesPinnedFirst(list: readonly MemoryEntry[]): MemoryEntry[] {
  return [...list].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) return pinDiff;
    return b.updatedAt - a.updatedAt;
  });
}

export interface MemoriesState {
  memories: MemoryEntry[];
  hydrated: boolean;
  loading: boolean;
  error: string | null;

  hydrate: (workspaceId?: string | null, options?: { force?: boolean }) => Promise<void>;
  saveMemory: (input: MemoryInput) => Promise<MemoryEntry>;
  upsertLocal: (entry: MemoryEntry) => void;
  updateMemory: (input: MemoryUpdateInput) => Promise<MemoryEntry>;
  toggleMemory: (id: string) => Promise<void>;
  togglePin: (id: string, pinned: boolean) => Promise<void>;
  deleteMemory: (id: string) => Promise<void>;
}

export const useMemoriesStore = create<MemoriesState>((set, get) => ({
  memories: [],
  hydrated: false,
  loading: false,
  error: null,

  hydrate: async (workspaceId, options) => {
    if (!options?.force && get().hydrated && workspaceId === undefined) return;
    set({ loading: true, error: null });
    try {
      const memories = sortMemoriesPinnedFirst(await listMemories(workspaceId));
      set({ memories, hydrated: true, loading: false, error: null });
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  saveMemory: async (input) => {
    const entry = await saveMemoryApi(input);
    set((s) => ({
      memories: sortMemoriesPinnedFirst([
        entry,
        ...s.memories.filter((m) => m.id !== entry.id),
      ]),
      hydrated: true,
      error: null,
    }));
    return entry;
  },

  upsertLocal: (entry) =>
    set((s) => ({
      memories: sortMemoriesPinnedFirst([
        entry,
        ...s.memories.filter((m) => m.id !== entry.id),
      ]),
    })),

  updateMemory: async (input) => {
    const updated = await updateMemoryApi(input);
    set((s) => ({
      memories: sortMemoriesPinnedFirst(
        s.memories.map((m) => (m.id === updated.id ? updated : m)),
      ),
      error: null,
    }));
    return updated;
  },

  toggleMemory: async (id) => {
    const current = get().memories.find((m) => m.id === id);
    if (!current) return;
    await get().updateMemory({ id, enabled: !current.enabled });
  },

  togglePin: async (id, pinned) => {
    const updated = await toggleMemoryPinApi(id, pinned);
    set((s) => ({
      memories: sortMemoriesPinnedFirst(
        s.memories.map((m) => (m.id === updated.id ? updated : m)),
      ),
      error: null,
    }));
  },

  deleteMemory: async (id) => {
    await deleteMemoryApi(id);
    set((s) => ({
      memories: s.memories.filter((m) => m.id !== id),
      error: null,
    }));
  },
}));

/** 获取适用于当前工作区的已启用记忆列表（全局 + 匹配工作区，置顶记忆优先排序）。 */
export function getActiveMemories(workspaceId?: string | null): MemoryEntry[] {
  return sortMemoriesPinnedFirst(
    useMemoriesStore
      .getState()
      .memories.filter(
        (m) =>
          m.enabled &&
          (m.scope === 'global' || (workspaceId && m.workspaceId === workspaceId)),
      ),
  );
}

export function resetMemoriesStoreForTest(): void {
  useMemoriesStore.setState({
    memories: [],
    hydrated: false,
    loading: false,
    error: null,
  });
}
