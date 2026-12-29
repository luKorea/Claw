import { create } from 'zustand';

import {
  deleteArtifact as deleteArtifactApi,
  listArtifacts,
  saveArtifact as saveArtifactApi,
} from '@/lib/workstation';
import type { ArtifactInput, ArtifactItem } from '@/types/workstation';

export interface ArtifactsState {
  byConversation: Record<string, ArtifactItem[]>;
  activeArtifactId: string | null;
  loading: boolean;
  error: string | null;

  loadForConversation: (conversationId: string) => Promise<ArtifactItem[]>;
  saveArtifact: (input: ArtifactInput) => Promise<ArtifactItem>;
  upsertLocal: (item: ArtifactItem) => void;
  deleteArtifact: (conversationId: string, id: string) => Promise<void>;
  setActiveArtifact: (id: string | null) => void;
  getConversationArtifacts: (conversationId: string) => ArtifactItem[];
}

export const useArtifactsStore = create<ArtifactsState>((set, get) => ({
  byConversation: {},
  activeArtifactId: null,
  loading: false,
  error: null,

  loadForConversation: async (conversationId) => {
    set({ loading: true, error: null });
    try {
      const items = await listArtifacts(conversationId);
      set((s) => ({
        byConversation: { ...s.byConversation, [conversationId]: items },
        activeArtifactId:
          s.activeArtifactId && items.some((a) => a.id === s.activeArtifactId)
            ? s.activeArtifactId
            : (items[0]?.id ?? null),
        loading: false,
        error: null,
      }));
      return items;
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  },

  saveArtifact: async (input) => {
    const saved = await saveArtifactApi(input);
    get().upsertLocal(saved);
    return saved;
  },

  upsertLocal: (item) =>
    set((s) => {
      const prev = s.byConversation[item.conversationId] ?? [];
      const next = [item, ...prev.filter((existing) => existing.id !== item.id)];
      return {
        byConversation: { ...s.byConversation, [item.conversationId]: next },
        activeArtifactId: item.id,
      };
    }),

  deleteArtifact: async (conversationId, id) => {
    await deleteArtifactApi(id);
    set((s) => {
      const next = (s.byConversation[conversationId] ?? []).filter((item) => item.id !== id);
      return {
        byConversation: { ...s.byConversation, [conversationId]: next },
        activeArtifactId: s.activeArtifactId === id ? (next[0]?.id ?? null) : s.activeArtifactId,
      };
    });
  },

  setActiveArtifact: (activeArtifactId) => set({ activeArtifactId }),

  getConversationArtifacts: (conversationId) =>
    get().byConversation[conversationId] ?? [],
}));

export function resetArtifactsStoreForTest(): void {
  useArtifactsStore.setState({
    byConversation: {},
    activeArtifactId: null,
    loading: false,
    error: null,
  });
}
