import { create } from 'zustand';

import { discoverLocalModels } from '@/lib/workstation';
import type {
  LocalModelDiscovery,
  RightCanvasTab,
  SettingsSection,
  SettingsTab,
  SpotlightPromoteEvent,
  WorkstationNavView,
} from '@/types/workstation';

export type NonSettingsNavView = Exclude<WorkstationNavView, 'settings'>;

/** 规范化旧版 SettingsTab 别名到新版 SettingsSection */
export function normalizeSettingsTab(tab?: SettingsTab): SettingsSection {
  if (!tab || tab === 'apikey') return 'providers';
  if (tab === 'models') return 'default-model';
  return tab;
}

export interface WorkstationState {
  activeNavView: WorkstationNavView;
  activeSettingsSection: SettingsSection;
  previousNavView: NonSettingsNavView;
  rightCanvasTab: RightCanvasTab;
  rightCanvasOpen: boolean;
  commandPaletteOpen: boolean;
  spotlightPreviewOpen: boolean;
  pendingSpotlightPrompt: SpotlightPromoteEvent | null;
  localModels: LocalModelDiscovery[];
  localModelsLoading: boolean;
  localModelsError: string | null;

  setActiveNavView: (view: WorkstationNavView) => void;
  setActiveSettingsSection: (section: SettingsSection) => void;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
  setRightCanvasTab: (tab: RightCanvasTab) => void;
  setRightCanvasOpen: (open: boolean) => void;
  toggleRightCanvas: () => void;
  openRightCanvas: (tab: RightCanvasTab) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  toggleCommandPalette: () => void;
  setSpotlightPreviewOpen: (open: boolean) => void;
  setPendingSpotlightPrompt: (payload: SpotlightPromoteEvent | null) => void;
  consumePendingSpotlightPrompt: () => SpotlightPromoteEvent | null;
  refreshLocalModels: () => Promise<LocalModelDiscovery[]>;
}

export const useWorkstationStore = create<WorkstationState>((set, get) => ({
  activeNavView: 'chat',
  activeSettingsSection: 'providers',
  previousNavView: 'chat',
  rightCanvasTab: 'files',
  rightCanvasOpen: false,
  commandPaletteOpen: false,
  spotlightPreviewOpen: false,
  pendingSpotlightPrompt: null,
  localModels: [],
  localModelsLoading: false,
  localModelsError: null,

  setActiveNavView: (activeNavView) =>
    set((state) => ({
      activeNavView,
      previousNavView:
        activeNavView === 'settings' && state.activeNavView !== 'settings'
          ? state.activeNavView
          : state.previousNavView,
    })),
  setActiveSettingsSection: (activeSettingsSection) =>
    set({ activeSettingsSection }),
  openSettings: (tab) =>
    set((state) => ({
      activeNavView: 'settings',
      previousNavView:
        state.activeNavView === 'settings'
          ? state.previousNavView
          : state.activeNavView,
      activeSettingsSection: tab
        ? normalizeSettingsTab(tab)
        : state.activeSettingsSection,
    })),
  closeSettings: () =>
    set((state) => ({
      activeNavView: state.previousNavView,
    })),
  setRightCanvasTab: (rightCanvasTab) => set({ rightCanvasTab }),
  setRightCanvasOpen: (rightCanvasOpen) => set({ rightCanvasOpen }),
  toggleRightCanvas: () => set((s) => ({ rightCanvasOpen: !s.rightCanvasOpen })),
  openRightCanvas: (rightCanvasTab) => set({ rightCanvasTab, rightCanvasOpen: true }),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  toggleCommandPalette: () => set((s) => ({ commandPaletteOpen: !s.commandPaletteOpen })),
  setSpotlightPreviewOpen: (spotlightPreviewOpen) => set({ spotlightPreviewOpen }),
  setPendingSpotlightPrompt: (pendingSpotlightPrompt) => set({ pendingSpotlightPrompt }),
  consumePendingSpotlightPrompt: () => {
    const current = get().pendingSpotlightPrompt;
    if (current) set({ pendingSpotlightPrompt: null });
    return current;
  },
  refreshLocalModels: async () => {
    set({ localModelsLoading: true, localModelsError: null });
    try {
      const localModels = await discoverLocalModels();
      set({ localModels, localModelsLoading: false, localModelsError: null });
      return localModels;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ localModelsLoading: false, localModelsError: msg });
      return [];
    }
  },
}));

/** 供单元测试隔离重置状态 */
export function resetWorkstationStoreForTest(): void {
  useWorkstationStore.setState({
    activeNavView: 'chat',
    activeSettingsSection: 'providers',
    previousNavView: 'chat',
    rightCanvasTab: 'files',
    rightCanvasOpen: false,
    commandPaletteOpen: false,
    spotlightPreviewOpen: false,
    pendingSpotlightPrompt: null,
    localModels: [],
    localModelsLoading: false,
    localModelsError: null,
  });
}
