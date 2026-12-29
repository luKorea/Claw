import { create } from 'zustand';

import {
  listFileCheckpoints,
  revertFileCheckpoint as revertFileCheckpointApi,
} from '@/lib/workstation';
import type { FileCheckpoint, RevertCheckpointResult } from '@/types/workstation';

export interface CheckpointsState {
  byConversation: Record<string, FileCheckpoint[]>;
  loading: boolean;
  revertingId: string | null;
  error: string | null;

  loadForConversation: (conversationId: string) => Promise<FileCheckpoint[]>;
  addLocalCheckpoint: (checkpoint: FileCheckpoint) => void;
  revertCheckpoint: (
    conversationId: string,
    checkpointId: string,
  ) => Promise<RevertCheckpointResult>;
}

export const useCheckpointsStore = create<CheckpointsState>((set) => ({
  byConversation: {},
  loading: false,
  revertingId: null,
  error: null,

  loadForConversation: async (conversationId) => {
    set({ loading: true, error: null });
    try {
      const items = await listFileCheckpoints(conversationId);
      set((s) => ({
        byConversation: { ...s.byConversation, [conversationId]: items },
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

  addLocalCheckpoint: (checkpoint) =>
    set((s) => {
      const prev = s.byConversation[checkpoint.conversationId] ?? [];
      return {
        byConversation: {
          ...s.byConversation,
          [checkpoint.conversationId]: [
            checkpoint,
            ...prev.filter((item) => item.id !== checkpoint.id),
          ],
        },
      };
    }),

  revertCheckpoint: async (conversationId, checkpointId) => {
    set({ revertingId: checkpointId, error: null });
    try {
      const result = await revertFileCheckpointApi(checkpointId);
      set((s) => ({
        byConversation: {
          ...s.byConversation,
          [conversationId]: (s.byConversation[conversationId] ?? []).map((cp) =>
            cp.id === checkpointId ? { ...cp, reverted: true } : cp,
          ),
        },
        revertingId: null,
        error: null,
      }));
      return result;
    } catch (err) {
      set({
        revertingId: null,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  },
}));

export function resetCheckpointsStoreForTest(): void {
  useCheckpointsStore.setState({
    byConversation: {},
    loading: false,
    revertingId: null,
    error: null,
  });
}
