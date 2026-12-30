import { create } from 'zustand';

import {
  deleteAgentProfile as deleteAgentProfileApi,
  listAgentProfiles,
  upsertAgentProfile as upsertAgentProfileApi,
} from '@/lib/workstation';
import type { AgentProfile, AgentProfileInput } from '@/types/workstation';

export interface AgentsState {
  profiles: AgentProfile[];
  activeProfileId: string | null;
  hydrated: boolean;
  loading: boolean;
  error: string | null;

  hydrate: (options?: { force?: boolean }) => Promise<void>;
  setActiveProfile: (id: string | null) => void;
  upsertProfile: (input: AgentProfileInput) => Promise<AgentProfile>;
  deleteProfile: (id: string) => Promise<void>;
}

let hydrateInFlight: Promise<void> | null = null;

export const useAgentsStore = create<AgentsState>((set, get) => ({
  profiles: [],
  activeProfileId: null,
  hydrated: false,
  loading: false,
  error: null,

  hydrate: async (options) => {
    if (!options?.force && get().hydrated) return;
    if (hydrateInFlight) return hydrateInFlight;

    hydrateInFlight = (async () => {
      set({ loading: true, error: null });
      try {
        const profiles = await listAgentProfiles();
        set({ profiles, hydrated: true, loading: false, error: null });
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

  setActiveProfile: (activeProfileId) => set({ activeProfileId }),

  upsertProfile: async (input) => {
    const saved = await upsertAgentProfileApi(input);
    set((s) => {
      const exists = s.profiles.some((p) => p.id === saved.id);
      return {
        profiles: exists
          ? s.profiles.map((p) => (p.id === saved.id ? saved : p))
          : [saved, ...s.profiles],
        hydrated: true,
        error: null,
      };
    });
    return saved;
  },

  deleteProfile: async (id) => {
    await deleteAgentProfileApi(id);
    set((s) => ({
      profiles: s.profiles.filter((p) => p.id !== id),
      activeProfileId: s.activeProfileId === id ? null : s.activeProfileId,
      error: null,
    }));
  },
}));

/** 读取当前激活或按 ID 指定的 AgentProfile。 */
// @tenant-exempt: local single-user desktop Zustand store
export function getAgentProfileById(id: string | null | undefined): AgentProfile | null {
  if (!id) return null;
  return useAgentsStore.getState().profiles.find((p) => p.id === id) ?? null;
}

export function resetAgentsStoreForTest(): void {
  hydrateInFlight = null;
  useAgentsStore.setState({
    profiles: [],
    activeProfileId: null,
    hydrated: false,
    loading: false,
    error: null,
  });
}
