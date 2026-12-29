import { create } from 'zustand';

import {
  createKnowledgeBase as createKnowledgeBaseApi,
  deleteKbDocument as deleteKbDocumentApi,
  deleteKnowledgeBase as deleteKnowledgeBaseApi,
  ingestKbPaths,
  listKbDocuments,
  listKnowledgeBases,
  searchKnowledgeBase,
} from '@/lib/workstation';
import type { KbDocument, KbSearchHit, KnowledgeBase } from '@/types/workstation';

export interface KnowledgeState {
  knowledgeBases: KnowledgeBase[];
  documentsByKb: Record<string, KbDocument[]>;
  selectedKbIds: string[];
  lastSearchHits: KbSearchHit[];
  hydrated: boolean;
  loading: boolean;
  ingesting: boolean;
  searching: boolean;
  error: string | null;

  hydrate: (options?: { force?: boolean }) => Promise<void>;
  toggleSelectedKb: (id: string) => void;
  setSelectedKbIds: (ids: string[]) => void;
  createKnowledgeBase: (
    name: string,
    description: string,
    embeddingModel?: string | null,
  ) => Promise<KnowledgeBase>;
  deleteKnowledgeBase: (id: string) => Promise<void>;
  loadDocuments: (kbId: string) => Promise<KbDocument[]>;
  ingestPaths: (kbId: string, paths: string[]) => Promise<KbDocument[]>;
  deleteDocument: (kbId: string, documentId: string) => Promise<void>;
  search: (query: string, kbIds?: string[], topK?: number) => Promise<KbSearchHit[]>;
}

let hydrateInFlight: Promise<void> | null = null;

export const useKnowledgeStore = create<KnowledgeState>((set, get) => ({
  knowledgeBases: [],
  documentsByKb: {},
  selectedKbIds: [],
  lastSearchHits: [],
  hydrated: false,
  loading: false,
  ingesting: false,
  searching: false,
  error: null,

  hydrate: async (options) => {
    if (!options?.force && get().hydrated) return;
    if (hydrateInFlight) return hydrateInFlight;

    hydrateInFlight = (async () => {
      set({ loading: true, error: null });
      try {
        const knowledgeBases = await listKnowledgeBases();
        set((s) => ({
          knowledgeBases,
          selectedKbIds:
            s.selectedKbIds.length > 0
              ? s.selectedKbIds.filter((id) => knowledgeBases.some((kb) => kb.id === id))
              : knowledgeBases.slice(0, 1).map((kb) => kb.id),
          hydrated: true,
          loading: false,
          error: null,
        }));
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

  toggleSelectedKb: (id) =>
    set((s) => ({
      selectedKbIds: s.selectedKbIds.includes(id)
        ? s.selectedKbIds.filter((item) => item !== id)
        : [...s.selectedKbIds, id],
    })),

  setSelectedKbIds: (ids) => set({ selectedKbIds: Array.from(new Set(ids)) }),

  createKnowledgeBase: async (name, description, embeddingModel) => {
    const kb = await createKnowledgeBaseApi(name, description, embeddingModel);
    set((s) => ({
      knowledgeBases: [kb, ...s.knowledgeBases],
      selectedKbIds: Array.from(new Set([...s.selectedKbIds, kb.id])),
      hydrated: true,
      error: null,
    }));
    return kb;
  },

  deleteKnowledgeBase: async (id) => {
    await deleteKnowledgeBaseApi(id);
    set((s) => {
      const nextDocs = { ...s.documentsByKb };
      delete nextDocs[id];
      return {
        knowledgeBases: s.knowledgeBases.filter((kb) => kb.id !== id),
        documentsByKb: nextDocs,
        selectedKbIds: s.selectedKbIds.filter((item) => item !== id),
        error: null,
      };
    });
  },

  loadDocuments: async (kbId) => {
    const docs = await listKbDocuments(kbId);
    set((s) => ({
      documentsByKb: { ...s.documentsByKb, [kbId]: docs },
    }));
    return docs;
  },

  ingestPaths: async (kbId, paths) => {
    set({ ingesting: true, error: null });
    try {
      const added = await ingestKbPaths(kbId, paths);
      const docs = await listKbDocuments(kbId).catch(() => [
        ...added,
        ...(get().documentsByKb[kbId] ?? []),
      ]);
      const kbs = await listKnowledgeBases().catch(() => get().knowledgeBases);
      set((s) => ({
        knowledgeBases: kbs,
        documentsByKb: { ...s.documentsByKb, [kbId]: docs },
        ingesting: false,
        error: null,
      }));
      return added;
    } catch (err) {
      set({
        ingesting: false,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  },

  deleteDocument: async (kbId, documentId) => {
    await deleteKbDocumentApi(documentId);
    set((s) => ({
      documentsByKb: {
        ...s.documentsByKb,
        [kbId]: (s.documentsByKb[kbId] ?? []).filter((d) => d.id !== documentId),
      },
    }));
  },

  search: async (query, kbIds, topK = 6) => {
    const targetIds = kbIds ?? get().selectedKbIds;
    set({ searching: true, error: null });
    try {
      const hits = await searchKnowledgeBase(targetIds, query, topK);
      set({ lastSearchHits: hits, searching: false, error: null });
      return hits;
    } catch (err) {
      set({
        searching: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  },
}));

export function resetKnowledgeStoreForTest(): void {
  hydrateInFlight = null;
  useKnowledgeStore.setState({
    knowledgeBases: [],
    documentsByKb: {},
    selectedKbIds: [],
    lastSearchHits: [],
    hydrated: false,
    loading: false,
    ingesting: false,
    searching: false,
    error: null,
  });
}
