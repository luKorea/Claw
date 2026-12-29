import { create } from 'zustand';

import {
  deleteLocalSkill,
  listLocalSkills,
  readSkillContent,
  saveLocalSkill,
} from '@/lib/workstation';
import type { SkillSummary } from '@/types/workstation';

export interface SkillsState {
  skills: SkillSummary[];
  selectedSkillNames: string[];
  contentCache: Record<string, string>;
  hydrated: boolean;
  loading: boolean;
  error: string | null;

  hydrate: (workspaceRoot?: string | null, options?: { force?: boolean }) => Promise<void>;
  toggleSkill: (name: string) => void;
  setSelectedSkillNames: (names: string[]) => void;
  readSkill: (path: string, options?: { force?: boolean }) => Promise<string>;
  saveSkill: (
    name: string,
    description: string,
    body: string,
    workspaceRoot?: string | null,
  ) => Promise<SkillSummary>;
  deleteSkill: (path: string) => Promise<void>;
}

export const useSkillsStore = create<SkillsState>((set, get) => ({
  skills: [],
  selectedSkillNames: [],
  contentCache: {},
  hydrated: false,
  loading: false,
  error: null,

  hydrate: async (workspaceRoot, options) => {
    if (!options?.force && get().hydrated && workspaceRoot === undefined) return;
    set({ loading: true, error: null });
    try {
      const skills = await listLocalSkills(workspaceRoot);
      set({ skills, hydrated: true, loading: false, error: null });
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  toggleSkill: (name) =>
    set((s) => {
      const exists = s.selectedSkillNames.includes(name);
      return {
        selectedSkillNames: exists
          ? s.selectedSkillNames.filter((item) => item !== name)
          : [...s.selectedSkillNames, name],
      };
    }),

  setSelectedSkillNames: (names) =>
    set({ selectedSkillNames: Array.from(new Set(names)) }),

  readSkill: async (path, options) => {
    const cached = get().contentCache[path];
    if (!options?.force && cached !== undefined) {
      return cached;
    }
    const content = await readSkillContent(path);
    set((s) => ({
      contentCache: { ...s.contentCache, [path]: content },
    }));
    return content;
  },

  saveSkill: async (name, description, body, workspaceRoot) => {
    const saved = await saveLocalSkill(name, description, body, workspaceRoot);
    set((s) => ({
      skills: [saved, ...s.skills.filter((item) => item.path !== saved.path)],
      contentCache: { ...s.contentCache, [saved.path]: body },
      hydrated: true,
      error: null,
    }));
    return saved;
  },

  deleteSkill: async (path) => {
    await deleteLocalSkill(path);
    set((s) => {
      const target = s.skills.find((item) => item.path === path);
      const nextCache = { ...s.contentCache };
      delete nextCache[path];
      return {
        skills: s.skills.filter((item) => item.path !== path),
        selectedSkillNames: target
          ? s.selectedSkillNames.filter((name) => name !== target.name)
          : s.selectedSkillNames,
        contentCache: nextCache,
        error: null,
      };
    });
  },
}));

export function resetSkillsStoreForTest(): void {
  useSkillsStore.setState({
    skills: [],
    selectedSkillNames: [],
    contentCache: {},
    hydrated: false,
    loading: false,
    error: null,
  });
}
