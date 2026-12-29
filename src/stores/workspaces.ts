import { create } from 'zustand';

import {
  createWorkspace as createWorkspaceApi,
  deleteWorkspace as deleteWorkspaceApi,
  listWorkspaces,
  loadWorkspaceContext,
  readFileTree,
  updateWorkspace as updateWorkspaceApi,
} from '@/lib/workstation';
import type {
  FileTreeNode,
  Workspace,
  WorkspaceContext,
  WorkspaceInput,
  WorkspaceUpdateInput,
} from '@/types/workstation';

export interface WorkspacesState {
  workspaces: Workspace[];
  activeWorkspaceId: string | null;
  activeContext: WorkspaceContext | null;
  fileTree: FileTreeNode[];
  hydrated: boolean;
  loading: boolean;
  contextLoading: boolean;
  error: string | null;

  hydrate: (options?: { force?: boolean }) => Promise<void>;
  setActiveWorkspace: (id: string | null) => Promise<void>;
  refreshActiveContext: () => Promise<WorkspaceContext | null>;
  refreshFileTree: (maxDepth?: number) => Promise<FileTreeNode[]>;
  createWorkspace: (input: WorkspaceInput) => Promise<Workspace>;
  updateWorkspace: (input: WorkspaceUpdateInput) => Promise<Workspace>;
  deleteWorkspace: (id: string) => Promise<void>;
}

const ACTIVE_WS_STORAGE_KEY = 'claw.active-workspace.v2';

function readPersistedActiveId(): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(ACTIVE_WS_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writePersistedActiveId(id: string | null): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (id) localStorage.setItem(ACTIVE_WS_STORAGE_KEY, id);
    else localStorage.removeItem(ACTIVE_WS_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

let hydrateInFlight: Promise<void> | null = null;

export const useWorkspacesStore = create<WorkspacesState>((set, get) => ({
  workspaces: [],
  activeWorkspaceId: null,
  activeContext: null,
  fileTree: [],
  hydrated: false,
  loading: false,
  contextLoading: false,
  error: null,

  hydrate: async (options) => {
    if (!options?.force && get().hydrated) return;
    if (hydrateInFlight) return hydrateInFlight;

    hydrateInFlight = (async () => {
      set({ loading: true, error: null });
      try {
        const workspaces = await listWorkspaces();
        const persisted = readPersistedActiveId();
        const currentActive = get().activeWorkspaceId;
        const resolvedId =
          workspaces.find((w) => w.id === currentActive)?.id ??
          workspaces.find((w) => w.id === persisted)?.id ??
          workspaces[0]?.id ??
          null;
        set({
          workspaces,
          activeWorkspaceId: resolvedId,
          hydrated: true,
          loading: false,
          error: null,
        });
        writePersistedActiveId(resolvedId);
        if (resolvedId) {
          await get().refreshActiveContext();
        }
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

  setActiveWorkspace: async (id) => {
    set({ activeWorkspaceId: id, activeContext: null, fileTree: [] });
    writePersistedActiveId(id);
    if (id) {
      await get().refreshActiveContext();
    }
  },

  refreshActiveContext: async () => {
    const id = get().activeWorkspaceId;
    if (!id) {
      set({ activeContext: null, fileTree: [] });
      return null;
    }
    set({ contextLoading: true, error: null });
    try {
      const ctx = await loadWorkspaceContext(id);
      const tree = await readFileTree(ctx.workspace.rootPath, 4).catch(() => []);
      set({
        activeContext: ctx,
        fileTree: tree,
        contextLoading: false,
        error: null,
      });
      return ctx;
    } catch (err) {
      set({
        contextLoading: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  },

  refreshFileTree: async (maxDepth = 4) => {
    const ws = get().workspaces.find((w) => w.id === get().activeWorkspaceId);
    if (!ws) return [];
    const tree = await readFileTree(ws.rootPath, maxDepth);
    set({ fileTree: tree });
    return tree;
  },

  createWorkspace: async (input) => {
    const created = await createWorkspaceApi(input);
    set((s) => ({
      workspaces: [created, ...s.workspaces.filter((w) => w.id !== created.id)],
      hydrated: true,
      error: null,
    }));
    await get().setActiveWorkspace(created.id);
    return created;
  },

  updateWorkspace: async (input) => {
    const updated = await updateWorkspaceApi(input);
    set((s) => ({
      workspaces: s.workspaces.map((w) => (w.id === updated.id ? updated : w)),
      activeContext:
        s.activeContext?.workspace.id === updated.id
          ? { ...s.activeContext, workspace: updated }
          : s.activeContext,
      error: null,
    }));
    return updated;
  },

  deleteWorkspace: async (id) => {
    await deleteWorkspaceApi(id);
    const remaining = get().workspaces.filter((w) => w.id !== id);
    const wasActive = get().activeWorkspaceId === id;
    const nextActiveId = wasActive ? (remaining[0]?.id ?? null) : get().activeWorkspaceId;
    set({
      workspaces: remaining,
      activeWorkspaceId: nextActiveId,
      ...(wasActive ? { activeContext: null, fileTree: [] } : {}),
    });
    writePersistedActiveId(nextActiveId);
    if (wasActive && nextActiveId) {
      await get().refreshActiveContext();
    }
  },
}));

/** 获取当前激活的工作区实体（无副作用）。 */
export function getActiveWorkspace(): Workspace | null {
  const { workspaces, activeWorkspaceId } = useWorkspacesStore.getState();
  return workspaces.find((w) => w.id === activeWorkspaceId) ?? null;
}

export function resetWorkspacesStoreForTest(): void {
  hydrateInFlight = null;
  useWorkspacesStore.setState({
    workspaces: [],
    activeWorkspaceId: null,
    activeContext: null,
    fileTree: [],
    hydrated: false,
    loading: false,
    contextLoading: false,
    error: null,
  });
}
