import { create } from 'zustand';

import type * as MediaLib from '@/lib/media';
import type {
  GenerateImageInput,
  GenerateVideoInput,
  MediaGeneration,
  MediaHandoffFrame,
  MediaKind,
} from '@/types/media';

let mediaLibPromise: Promise<typeof MediaLib> | null = null;

function loadMediaLib(): Promise<typeof MediaLib> {
  if (!mediaLibPromise) {
    mediaLibPromise = import('@/lib/media').catch((err) => {
      mediaLibPromise = null;
      throw err;
    });
  }
  return mediaLibPromise;
}

export interface MediaState {
  items: MediaGeneration[];
  hydrated: boolean;
  loading: boolean;
  activeTab: MediaKind;
  selectedItemId: string | null;
  handoffFirstFrame: MediaHandoffFrame | null;
  handoffImageReference: MediaHandoffFrame | null;
  error: string | null;

  setActiveTab: (tab: MediaKind) => void;
  setSelectedItemId: (id: string | null) => void;
  clearHandoff: () => void;
  clearImageHandoff: () => void;
  handoffImageToImage: (url: string, prompt?: string) => void;
  handoffImageToVideo: (url: string, prompt?: string) => void;
  hydrate: () => Promise<MediaGeneration[]>;
  createImage: (input: GenerateImageInput) => Promise<MediaGeneration>;
  createVideo: (input: GenerateVideoInput) => Promise<MediaGeneration>;
  pollVideo: (id: string) => Promise<MediaGeneration>;
  removeItem: (id: string) => Promise<void>;
  saveToDisk: (url: string, name: string) => Promise<string>;
}

function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function upsertPrepended(items: MediaGeneration[], next: MediaGeneration): MediaGeneration[] {
  return [next, ...items.filter((existing) => existing.id !== next.id)];
}

function replaceOrPrepend(items: MediaGeneration[], next: MediaGeneration): MediaGeneration[] {
  const index = items.findIndex((existing) => existing.id === next.id);
  if (index < 0) {
    return [next, ...items];
  }
  const copy = [...items];
  copy[index] = next;
  return copy;
}

export const useMediaStore = create<MediaState>((set) => ({
  items: [],
  hydrated: false,
  loading: false,
  activeTab: 'image',
  selectedItemId: null,
  handoffFirstFrame: null,
  handoffImageReference: null,
  error: null,

  setActiveTab: (activeTab) => set({ activeTab }),

  setSelectedItemId: (selectedItemId) => set({ selectedItemId }),

  clearHandoff: () => set({ handoffFirstFrame: null }),

  clearImageHandoff: () => set({ handoffImageReference: null }),

  handoffImageToImage: (url, prompt) =>
    set({
      activeTab: 'image',
      handoffImageReference: prompt ? { url, prompt } : { url },
    }),

  handoffImageToVideo: (url, prompt) =>
    set({
      activeTab: 'video',
      handoffFirstFrame: prompt ? { url, prompt } : { url },
    }),

  hydrate: async () => {
    set({ loading: true, error: null });
    try {
      const { listMediaGenerations } = await loadMediaLib();
      const items = await listMediaGenerations();
      set({
        items,
        hydrated: true,
        loading: false,
        error: null,
      });
      return items;
    } catch (err) {
      set({
        loading: false,
        error: errorMessageOf(err),
      });
      return [];
    }
  },

  createImage: async (input) => {
    set({ loading: true, error: null });
    try {
      const { generateImage } = await loadMediaLib();
      const created = await generateImage(input);
      set((state) => ({
        items: upsertPrepended(state.items, created),
        hydrated: true,
        loading: false,
        selectedItemId: created.id,
        error: created.status === 'failed' ? (created.errorMessage ?? '图片生成失败') : null,
      }));
      return created;
    } catch (err) {
      set({
        loading: false,
        error: errorMessageOf(err),
      });
      throw err;
    }
  },

  createVideo: async (input) => {
    set({ loading: true, error: null });
    try {
      const { generateVideo } = await loadMediaLib();
      const created = await generateVideo(input);
      set((state) => ({
        items: upsertPrepended(state.items, created),
        hydrated: true,
        loading: false,
        selectedItemId: created.id,
        error: created.status === 'failed' ? (created.errorMessage ?? '视频任务提交失败') : null,
      }));
      return created;
    } catch (err) {
      set({
        loading: false,
        error: errorMessageOf(err),
      });
      throw err;
    }
  },

  pollVideo: async (id) => {
    try {
      const { pollVideoGeneration } = await loadMediaLib();
      const updated = await pollVideoGeneration(id);
      set((state) => ({
        items: replaceOrPrepend(state.items, updated),
        error:
          updated.status === 'failed'
            ? (updated.errorMessage ?? '视频生成失败')
            : state.error,
      }));
      return updated;
    } catch (err) {
      set({ error: errorMessageOf(err) });
      throw err;
    }
  },

  removeItem: async (id) => {
    try {
      const { deleteMediaGeneration } = await loadMediaLib();
      await deleteMediaGeneration(id);
      set((state) => ({
        items: state.items.filter((item) => item.id !== id),
        selectedItemId: state.selectedItemId === id ? null : state.selectedItemId,
      }));
    } catch (err) {
      set({ error: errorMessageOf(err) });
      throw err;
    }
  },

  saveToDisk: async (url, name) => {
    try {
      const { saveMediaToDisk } = await loadMediaLib();
      return await saveMediaToDisk(url, name);
    } catch (err) {
      set({ error: errorMessageOf(err) });
      throw err;
    }
  },
}));

/** 仅供单元测试重置媒体工坊 store 状态。 */
export function resetMediaStoreForTest(): void {
  useMediaStore.setState({
    items: [],
    hydrated: false,
    loading: false,
    activeTab: 'image',
    selectedItemId: null,
    handoffFirstFrame: null,
    handoffImageReference: null,
    error: null,
  });
}
