/**
 * Claw v4.0 五大支柱统一 Zustand 状态中心
 *
 * 严格按懒加载边界设计：仅由各 v4.0 懒加载视图引入，绝不从 `App.tsx` 主入口静态导入。
 * 暴露 5 个高内聚 Store：
 * 1. `useJarvisStore`      — Pillar 1 (OS Computer Use + Jarvis Live Screen & Dual-Mode Voice)
 * 2. `useImBridgeStore`    — Pillar 2 (Zero-Server IM Channels + 7x24 Event Triggers + Mobile Approvals)
 * 3. `useEcosystemStore`   — Pillar 3 (Remote MCP 2025 + OAuth 2.1 PKCE + GitHub Catalog + Local Daemon)
 * 4. `useDirectorNleStore` — Pillar 4 (Cast Bible + Multi-Track NLE Timeline + Canvas PNG Render + Lip-Sync)
 * 5. `useSuperbrainStore`  — Pillar 5 (Git Worktree Sandbox + SQLite GraphRAG + Mission Eval & Replay Lab)
 */

import { create } from 'zustand';

import {
  desktopCaptureScreen,
  desktopEmergencyStop,
  desktopGetKillSwitchState,
  desktopListActionLogs,
  desktopListAppPolicies,
  desktopListWindows,
  desktopPerformAction,
  desktopSetAppPolicy,
  desktopUiTree,
  JarvisVoiceController,
} from '@/lib/v4/computer-use';
import {
  createDefaultNleTimeline,
  deleteCastProfile,
  generateTimelineCaptionFrames,
  getNleTimeline,
  listCastProfiles,
  renderNleTimeline,
  saveNleTimeline,
  submitLipsyncJob,
  upsertCastProfile,
} from '@/lib/v4/director-nle';
import {
  daemonCreateToken,
  daemonGetStatus,
  daemonListTokens,
  daemonRevokeToken,
  daemonStart,
  daemonStop,
  ecosystemDeleteSource,
  ecosystemFetchCatalog,
  ecosystemListSources,
  ecosystemUpsertSource,
  REMOTE_MCP_DEFAULT_PRESETS,
  remoteMcpConnectTest,
  remoteMcpGetOAuthStatus,
  remoteMcpListPresets,
  remoteMcpListTools,
  remoteMcpRevokeOAuth,
  remoteMcpStartOAuth,
} from '@/lib/v4/ecosystem';
import {
  deleteEventTrigger,
  deleteImChannel,
  listEventTriggers,
  listImApprovals,
  listImChannels,
  resolveImApproval,
  runEventTriggerNow,
  sendImMessage,
  startImChannel,
  stopImChannel,
  testImChannel,
  upsertEventTrigger,
  upsertImChannel,
} from '@/lib/v4/im-bridge';
import {
  deleteMissionEvalRun,
  kbExtractGraph,
  kbGetGraphSnapshot,
  kbHybridGraphSearch,
  kbIndexEmbeddings,
  listMissionEvalRuns,
  runMissionEvalMatrix,
  summarizeEvalMatrix,
  worktreeCleanup,
  worktreeCreate,
  worktreeDiff,
  worktreeList,
  worktreeMerge,
  type EvalVariantRunner,
} from '@/lib/v4/superbrain';
import type {
  CastProfile,
  CreateDaemonTokenResult,
  DaemonScope,
  DaemonTokenRecord,
  DesktopActionInput,
  DesktopActionLog,
  DesktopActionResult,
  DesktopAppPolicy,
  DesktopAppPolicyDecision,
  DesktopKillSwitchState,
  DesktopScreenCapture,
  DesktopUiTree,
  DesktopWindowInfo,
  EcosystemCatalogItem,
  EcosystemSource,
  EventTrigger,
  EventTriggerRunResult,
  ImApprovalRequest,
  ImChannel,
  ImChannelTestResult,
  JarvisVoiceEvent,
  JarvisVoiceMode,
  JarvisVoiceSessionConfig,
  JarvisVoiceState,
  KbExtractGraphResult,
  KbGraphSnapshot,
  KbHybridGraphHit,
  KbIndexEmbeddingsInput,
  KbIndexEmbeddingsResult,
  LipSyncJobInput,
  LipSyncJobResult,
  LocalDaemonStatus,
  MissionEvalMatrixSummary,
  MissionEvalRun,
  MissionEvalVariantConfig,
  MissionWorktree,
  NleCaptionStyle,
  NleClip,
  NleRenderResult,
  NleTimeline,
  RemoteMcpConnectResult,
  RemoteMcpOAuthStartInput,
  RemoteMcpOAuthStartResult,
  RemoteMcpOAuthStatus,
  RemoteMcpPreset,
  RemoteMcpServerConfig,
  RemoteMcpTool,
  SendImMessageInput,
  SendImMessageResult,
  UpsertCastProfileInput,
  UpsertEcosystemSourceInput,
  UpsertEventTriggerInput,
  UpsertImChannelInput,
  WorktreeDiffResult,
  WorktreeMergeResult,
} from '@/lib/v4/types';

// ============================================================================
// 1. Pillar 1: useJarvisStore
// ============================================================================

export interface JarvisStoreState {
  open: boolean;
  loading: boolean;
  error: string | null;
  voiceMode: JarvisVoiceMode;
  voiceState: JarvisVoiceState;
  audioLevel: number;
  lastTranscript: string;
  lastAssistantReply: string;
  voiceEvents: JarvisVoiceEvent[];
  killSwitch: DesktopKillSwitchState;
  windows: DesktopWindowInfo[];
  screenCapture: DesktopScreenCapture | null;
  uiTree: DesktopUiTree | null;
  policies: DesktopAppPolicy[];
  actionLogs: DesktopActionLog[];
  setOpen: (open: boolean) => void;
  toggleOpen: () => void;
  hydrate: () => Promise<void>;
  refreshScreen: (displayId?: string) => Promise<DesktopScreenCapture | null>;
  refreshUiTree: (appName?: string) => Promise<DesktopUiTree | null>;
  performAction: (input: DesktopActionInput) => Promise<DesktopActionResult>;
  triggerEmergencyStop: (active?: boolean, reason?: string) => Promise<DesktopKillSwitchState>;
  setAppPolicy: (
    appId: string,
    appName: string,
    policy: DesktopAppPolicyDecision,
  ) => Promise<DesktopAppPolicy>;
  setVoiceMode: (mode: JarvisVoiceMode) => Promise<void>;
  startVoiceSession: (config?: Partial<JarvisVoiceSessionConfig>) => Promise<void>;
  stopVoiceSession: (reason?: string) => void;
  submitVoiceTranscript: (text: string) => Promise<string>;
}

const sharedVoiceController = new JarvisVoiceController();

export const useJarvisStore = create<JarvisStoreState>((set, get) => {
  sharedVoiceController.subscribe((ev) => {
    set((prev) => ({
      voiceMode: ev.mode ?? prev.voiceMode,
      voiceState: ev.state ?? prev.voiceState,
      audioLevel: ev.type === 'audio_level' && ev.level !== undefined ? ev.level : prev.audioLevel,
      lastTranscript: ev.type === 'transcript' && ev.text ? ev.text : prev.lastTranscript,
      lastAssistantReply:
        ev.type === 'assistant_text' && ev.text ? ev.text : prev.lastAssistantReply,
      voiceEvents: [ev, ...prev.voiceEvents].slice(0, 30),
    }));
  });

  return {
    open: false,
    loading: false,
    error: null,
    voiceMode: 'vad_pipeline',
    voiceState: 'idle',
    audioLevel: 0,
    lastTranscript: '',
    lastAssistantReply: '',
    voiceEvents: [],
    killSwitch: { active: false, reason: null, triggeredAt: null },
    windows: [],
    screenCapture: null,
    uiTree: null,
    policies: [],
    actionLogs: [],

    setOpen: (open) => set({ open }),
    toggleOpen: () => set((s) => ({ open: !s.open })),

    hydrate: async () => {
      set({ loading: true, error: null });
      try {
        const [killSwitch, windows, policies, actionLogs, screenCapture, uiTree] =
          await Promise.all([
            desktopGetKillSwitchState(),
            desktopListWindows(),
            desktopListAppPolicies(),
            desktopListActionLogs(40),
            desktopCaptureScreen(),
            desktopUiTree(),
          ]);
        set({
          killSwitch,
          windows,
          policies,
          actionLogs,
          screenCapture,
          uiTree,
          loading: false,
        });
      } catch (err) {
        set({
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },

    refreshScreen: async (displayId) => {
      try {
        const screenCapture = await desktopCaptureScreen(displayId);
        set({ screenCapture, error: null });
        return screenCapture;
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return null;
      }
    },

    refreshUiTree: async (appName) => {
      try {
        const uiTree = await desktopUiTree(appName);
        set({ uiTree, error: null });
        return uiTree;
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return null;
      }
    },

    performAction: async (input) => {
      const result = await desktopPerformAction(input);
      const actionLogs = await desktopListActionLogs(40);
      set({ actionLogs });
      return result;
    },

    triggerEmergencyStop: async (active = true, reason) => {
      if (active) {
        sharedVoiceController.stop(reason ?? 'Emergency Kill-Switch triggered');
      }
      const killSwitch = await desktopEmergencyStop(active, reason);
      const actionLogs = await desktopListActionLogs(40);
      set({ killSwitch, actionLogs });
      return killSwitch;
    },

    setAppPolicy: async (appId, appName, policy) => {
      const updated = await desktopSetAppPolicy(appId, appName, policy);
      set((s) => {
        const exists = s.policies.some((p) => p.appId === updated.appId);
        return {
          policies: exists
            ? s.policies.map((p) => (p.appId === updated.appId ? updated : p))
            : [...s.policies, updated],
        };
      });
      return updated;
    },

    setVoiceMode: async (mode) => {
      const activeMode = await sharedVoiceController.setMode(mode);
      set({ voiceMode: activeMode });
    },

    startVoiceSession: async (config) => {
      const nextMode = config?.mode ?? get().voiceMode;
      const resolvedMode = await sharedVoiceController.start({
        mode: nextMode,
        ...config,
      });
      set({ voiceMode: resolvedMode, voiceState: sharedVoiceController.getState() });
    },

    stopVoiceSession: (reason) => {
      sharedVoiceController.stop(reason);
      set({ voiceState: sharedVoiceController.getState() });
    },

    submitVoiceTranscript: async (text) => {
      return sharedVoiceController.submitUtterance(text);
    },
  };
});

// ============================================================================
// 2. Pillar 2: useImBridgeStore
// ============================================================================

export interface ImBridgeStoreState {
  loading: boolean;
  error: string | null;
  channels: ImChannel[];
  triggers: EventTrigger[];
  approvals: ImApprovalRequest[];
  lastTestResult: ImChannelTestResult | null;
  lastTriggerRun: EventTriggerRunResult | null;
  hydrate: () => Promise<void>;
  upsertChannel: (input: UpsertImChannelInput) => Promise<ImChannel>;
  removeChannel: (id: string) => Promise<boolean>;
  testChannel: (id: string) => Promise<ImChannelTestResult>;
  startChannel: (id: string) => Promise<ImChannel>;
  stopChannel: (id: string) => Promise<ImChannel>;
  sendMessage: (input: SendImMessageInput) => Promise<SendImMessageResult>;
  upsertTrigger: (input: UpsertEventTriggerInput) => Promise<EventTrigger>;
  removeTrigger: (id: string) => Promise<boolean>;
  runTriggerNow: (id: string) => Promise<EventTriggerRunResult>;
  resolveApproval: (
    id: string,
    decision: 'approved' | 'rejected',
    resolvedBy?: string,
  ) => Promise<ImApprovalRequest>;
}

export const useImBridgeStore = create<ImBridgeStoreState>((set) => ({
  loading: false,
  error: null,
  channels: [],
  triggers: [],
  approvals: [],
  lastTestResult: null,
  lastTriggerRun: null,

  hydrate: async () => {
    set({ loading: true, error: null });
    try {
      const [channels, triggers, approvals] = await Promise.all([
        listImChannels(),
        listEventTriggers(),
        listImApprovals(),
      ]);
      set({ channels, triggers, approvals, loading: false });
    } catch (err) {
      set({ loading: false, error: err instanceof Error ? err.message : String(err) });
    }
  },

  upsertChannel: async (input) => {
    const saved = await upsertImChannel(input);
    set((s) => {
      const exists = s.channels.some((c) => c.id === saved.id);
      return {
        channels: exists
          ? s.channels.map((c) => (c.id === saved.id ? saved : c))
          : [saved, ...s.channels],
      };
    });
    return saved;
  },

  removeChannel: async (id) => {
    const ok = await deleteImChannel(id);
    if (ok) {
      set((s) => ({ channels: s.channels.filter((c) => c.id !== id) }));
    }
    return ok;
  },

  testChannel: async (id) => {
    const res = await testImChannel(id);
    set({ lastTestResult: res });
    return res;
  },

  startChannel: async (id) => {
    const updated = await startImChannel(id);
    set((s) => ({
      channels: s.channels.map((c) => (c.id === updated.id ? updated : c)),
    }));
    return updated;
  },

  stopChannel: async (id) => {
    const updated = await stopImChannel(id);
    set((s) => ({
      channels: s.channels.map((c) => (c.id === updated.id ? updated : c)),
    }));
    return updated;
  },

  sendMessage: async (input) => sendImMessage(input),

  upsertTrigger: async (input) => {
    const saved = await upsertEventTrigger(input);
    set((s) => {
      const exists = s.triggers.some((t) => t.id === saved.id);
      return {
        triggers: exists
          ? s.triggers.map((t) => (t.id === saved.id ? saved : t))
          : [saved, ...s.triggers],
      };
    });
    return saved;
  },

  removeTrigger: async (id) => {
    const ok = await deleteEventTrigger(id);
    if (ok) {
      set((s) => ({ triggers: s.triggers.filter((t) => t.id !== id) }));
    }
    return ok;
  },

  runTriggerNow: async (id) => {
    const res = await runEventTriggerNow(id);
    const triggers = await listEventTriggers();
    set({ lastTriggerRun: res, triggers });
    return res;
  },

  resolveApproval: async (id, decision, resolvedBy) => {
    const updated = await resolveImApproval(id, decision, resolvedBy);
    set((s) => ({
      approvals: s.approvals.map((a) => (a.id === updated.id ? updated : a)),
    }));
    return updated;
  },
}));

// ============================================================================
// 3. Pillar 3: useEcosystemStore
// ============================================================================

export interface EcosystemStoreState {
  loading: boolean;
  error: string | null;
  presets: RemoteMcpPreset[];
  oauthStatuses: Record<string, RemoteMcpOAuthStatus>;
  discoveredTools: Record<string, RemoteMcpTool[]>;
  lastConnectResult: RemoteMcpConnectResult | null;
  sources: EcosystemSource[];
  catalog: EcosystemCatalogItem[];
  installedItemIds: string[];
  daemonStatus: LocalDaemonStatus | null;
  daemonTokens: DaemonTokenRecord[];
  lastCreatedToken: CreateDaemonTokenResult | null;
  hydrate: () => Promise<void>;
  testRemoteMcp: (config: RemoteMcpServerConfig) => Promise<RemoteMcpConnectResult>;
  loadRemoteMcpTools: (config: RemoteMcpServerConfig) => Promise<RemoteMcpTool[]>;
  startOAuth: (input: RemoteMcpOAuthStartInput) => Promise<RemoteMcpOAuthStartResult>;
  revokeOAuth: (serverId: string) => Promise<boolean>;
  upsertSource: (input: UpsertEcosystemSourceInput) => Promise<EcosystemSource>;
  removeSource: (id: string) => Promise<boolean>;
  refreshCatalog: (sourceId?: string) => Promise<EcosystemCatalogItem[]>;
  markCatalogItemInstalled: (itemId: string) => void;
  startDaemon: (port?: number) => Promise<LocalDaemonStatus>;
  stopDaemon: () => Promise<LocalDaemonStatus>;
  createDaemonToken: (name: string, scopes: DaemonScope[]) => Promise<CreateDaemonTokenResult>;
  revokeDaemonToken: (id: string) => Promise<boolean>;
  clearLastCreatedToken: () => void;
}

export const useEcosystemStore = create<EcosystemStoreState>((set) => ({
  loading: false,
  error: null,
  presets: [...REMOTE_MCP_DEFAULT_PRESETS],
  oauthStatuses: {},
  discoveredTools: {},
  lastConnectResult: null,
  sources: [],
  catalog: [],
  installedItemIds: [],
  daemonStatus: null,
  daemonTokens: [],
  lastCreatedToken: null,

  hydrate: async () => {
    set({ loading: true, error: null });
    try {
      const [presets, sources, catalog, daemonStatus, daemonTokens] = await Promise.all([
        remoteMcpListPresets(),
        ecosystemListSources(),
        ecosystemFetchCatalog(),
        daemonGetStatus(),
        daemonListTokens(),
      ]);

      const oauthPairs = await Promise.all(
        presets
          .filter((p) => p.requiresOAuth)
          .map(async (p) => [p.id, await remoteMcpGetOAuthStatus(p.id)] as const),
      );
      const oauthStatuses: Record<string, RemoteMcpOAuthStatus> = {};
      for (const [id, st] of oauthPairs) {
        oauthStatuses[id] = st;
      }

      set({
        presets,
        oauthStatuses,
        sources,
        catalog,
        daemonStatus,
        daemonTokens,
        loading: false,
      });
    } catch (err) {
      set({ loading: false, error: err instanceof Error ? err.message : String(err) });
    }
  },

  testRemoteMcp: async (config) => {
    const res = await remoteMcpConnectTest(config);
    set({ lastConnectResult: res });
    return res;
  },

  loadRemoteMcpTools: async (config) => {
    const tools = await remoteMcpListTools(config);
    set((s) => ({
      discoveredTools: { ...s.discoveredTools, [config.id]: tools },
    }));
    return tools;
  },

  startOAuth: async (input) => {
    const res = await remoteMcpStartOAuth(input);
    const st = await remoteMcpGetOAuthStatus(input.serverId);
    set((s) => ({
      oauthStatuses: { ...s.oauthStatuses, [input.serverId]: st },
    }));
    return res;
  },

  revokeOAuth: async (serverId) => {
    const ok = await remoteMcpRevokeOAuth(serverId);
    const st = await remoteMcpGetOAuthStatus(serverId);
    set((s) => ({
      oauthStatuses: { ...s.oauthStatuses, [serverId]: st },
    }));
    return ok;
  },

  upsertSource: async (input) => {
    const saved = await ecosystemUpsertSource(input);
    set((s) => {
      const exists = s.sources.some((src) => src.id === saved.id);
      return {
        sources: exists
          ? s.sources.map((src) => (src.id === saved.id ? saved : src))
          : [saved, ...s.sources],
      };
    });
    return saved;
  },

  removeSource: async (id) => {
    const ok = await ecosystemDeleteSource(id);
    if (ok) {
      set((s) => ({ sources: s.sources.filter((src) => src.id !== id) }));
    }
    return ok;
  },

  refreshCatalog: async (sourceId) => {
    const catalog = await ecosystemFetchCatalog(sourceId);
    set({ catalog });
    return catalog;
  },

  markCatalogItemInstalled: (itemId) => {
    set((s) => ({
      installedItemIds: s.installedItemIds.includes(itemId)
        ? s.installedItemIds
        : [...s.installedItemIds, itemId],
      catalog: s.catalog.map((item) =>
        item.id === itemId ? { ...item, installed: true } : item,
      ),
    }));
  },

  startDaemon: async (port) => {
    const daemonStatus = await daemonStart(port);
    set({ daemonStatus });
    return daemonStatus;
  },

  stopDaemon: async () => {
    const daemonStatus = await daemonStop();
    set({ daemonStatus });
    return daemonStatus;
  },

  createDaemonToken: async (name, scopes) => {
    const created = await daemonCreateToken(name, scopes);
    const [daemonTokens, daemonStatus] = await Promise.all([
      daemonListTokens(),
      daemonGetStatus(),
    ]);
    set({ lastCreatedToken: created, daemonTokens, daemonStatus });
    return created;
  },

  revokeDaemonToken: async (id) => {
    const ok = await daemonRevokeToken(id);
    const [daemonTokens, daemonStatus] = await Promise.all([
      daemonListTokens(),
      daemonGetStatus(),
    ]);
    set({ daemonTokens, daemonStatus });
    return ok;
  },

  clearLastCreatedToken: () => set({ lastCreatedToken: null }),
}));

// ============================================================================
// 4. Pillar 4: useDirectorNleStore
// ============================================================================

export interface DirectorNleStoreState {
  loading: boolean;
  rendering: boolean;
  error: string | null;
  casts: CastProfile[];
  timeline: NleTimeline | null;
  lastRenderResult: NleRenderResult | null;
  lipsyncJobs: LipSyncJobResult[];
  hydrate: (storyboardId?: string) => Promise<void>;
  loadTimeline: (storyboardId: string) => Promise<NleTimeline>;
  updateTimeline: (patch: Partial<NleTimeline>) => void;
  updateCaptionStyle: (patch: Partial<NleCaptionStyle>) => void;
  updateClip: (trackId: string, clipId: string, patch: Partial<NleClip>) => void;
  addClip: (trackId: string, clip: NleClip) => void;
  removeClip: (trackId: string, clipId: string) => void;
  toggleTrackMute: (trackId: string) => void;
  saveCurrentTimeline: () => Promise<NleTimeline | null>;
  renderCurrentTimeline: (outputFileName?: string) => Promise<NleRenderResult | null>;
  upsertCast: (input: UpsertCastProfileInput) => Promise<CastProfile>;
  removeCast: (id: string) => Promise<boolean>;
  submitLipsync: (input: LipSyncJobInput) => Promise<LipSyncJobResult>;
}

export const useDirectorNleStore = create<DirectorNleStoreState>((set, get) => ({
  loading: false,
  rendering: false,
  error: null,
  casts: [],
  timeline: null,
  lastRenderResult: null,
  lipsyncJobs: [],

  hydrate: async (storyboardId = 'default-storyboard') => {
    set({ loading: true, error: null });
    try {
      const [casts, timeline] = await Promise.all([
        listCastProfiles(),
        getNleTimeline(storyboardId),
      ]);
      set({ casts, timeline, loading: false });
    } catch (err) {
      set({
        loading: false,
        timeline: get().timeline ?? createDefaultNleTimeline(storyboardId),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  loadTimeline: async (storyboardId) => {
    const timeline = await getNleTimeline(storyboardId);
    set({ timeline });
    return timeline;
  },

  updateTimeline: (patch) => {
    set((s) => (s.timeline ? { timeline: { ...s.timeline, ...patch } } : s));
  },

  updateCaptionStyle: (patch) => {
    set((s) =>
      s.timeline
        ? {
            timeline: {
              ...s.timeline,
              captionStyle: { ...s.timeline.captionStyle, ...patch },
            },
          }
        : s,
    );
  },

  updateClip: (trackId, clipId, patch) => {
    set((s) => {
      if (!s.timeline) return s;
      return {
        timeline: {
          ...s.timeline,
          tracks: s.timeline.tracks.map((track) =>
            track.id !== trackId
              ? track
              : {
                  ...track,
                  clips: track.clips.map((clip) =>
                    clip.id === clipId ? { ...clip, ...patch } : clip,
                  ),
                },
          ),
        },
      };
    });
  },

  addClip: (trackId, clip) => {
    set((s) => {
      if (!s.timeline) return s;
      return {
        timeline: {
          ...s.timeline,
          tracks: s.timeline.tracks.map((track) =>
            track.id !== trackId ? track : { ...track, clips: [...track.clips, clip] },
          ),
        },
      };
    });
  },

  removeClip: (trackId, clipId) => {
    set((s) => {
      if (!s.timeline) return s;
      return {
        timeline: {
          ...s.timeline,
          tracks: s.timeline.tracks.map((track) =>
            track.id !== trackId
              ? track
              : { ...track, clips: track.clips.filter((c) => c.id !== clipId) },
          ),
        },
      };
    });
  },

  toggleTrackMute: (trackId) => {
    set((s) => {
      if (!s.timeline) return s;
      return {
        timeline: {
          ...s.timeline,
          tracks: s.timeline.tracks.map((track) =>
            track.id !== trackId ? track : { ...track, muted: !track.muted },
          ),
        },
      };
    });
  },

  saveCurrentTimeline: async () => {
    const current = get().timeline;
    if (!current) return null;
    const saved = await saveNleTimeline(current);
    set({ timeline: saved });
    return saved;
  },

  renderCurrentTimeline: async (outputFileName) => {
    const current = get().timeline;
    if (!current) return null;
    set({ rendering: true, error: null });
    try {
      const captionFrames = generateTimelineCaptionFrames(current);
      const result = await renderNleTimeline({
        timeline: current,
        captionFrames,
        outputFileName,
      });
      set({
        rendering: false,
        lastRenderResult: result,
        timeline: { ...current, exportPath: result.exportPath },
      });
      return result;
    } catch (err) {
      set({ rendering: false, error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  upsertCast: async (input) => {
    const saved = await upsertCastProfile(input);
    set((s) => {
      const exists = s.casts.some((c) => c.id === saved.id);
      return {
        casts: exists
          ? s.casts.map((c) => (c.id === saved.id ? saved : c))
          : [saved, ...s.casts],
      };
    });
    return saved;
  },

  removeCast: async (id) => {
    const ok = await deleteCastProfile(id);
    if (ok) {
      set((s) => ({ casts: s.casts.filter((c) => c.id !== id) }));
    }
    return ok;
  },

  submitLipsync: async (input) => {
    const job = await submitLipsyncJob(input);
    set((s) => ({ lipsyncJobs: [job, ...s.lipsyncJobs].slice(0, 20) }));
    return job;
  },
}));

// ============================================================================
// 5. Pillar 5: useSuperbrainStore
// ============================================================================

export interface SuperbrainStoreState {
  loading: boolean;
  error: string | null;
  worktrees: MissionWorktree[];
  activeDiff: WorktreeDiffResult | null;
  lastMergeResult: WorktreeMergeResult | null;
  graphSnapshot: KbGraphSnapshot | null;
  hybridHits: KbHybridGraphHit[];
  lastIndexResult: KbIndexEmbeddingsResult | null;
  lastExtractResult: KbExtractGraphResult | null;
  evalRuns: MissionEvalRun[];
  evalSummary: MissionEvalMatrixSummary;
  runningEval: boolean;
  loadWorktrees: (missionId?: string) => Promise<MissionWorktree[]>;
  createWorktree: (input: {
    missionId: string;
    nodeId: string;
    repoRoot: string;
    branchName?: string;
  }) => Promise<MissionWorktree>;
  inspectWorktreeDiff: (worktreeId: string) => Promise<WorktreeDiffResult>;
  mergeWorktree: (worktreeId: string, commitMessage?: string) => Promise<WorktreeMergeResult>;
  cleanupWorktree: (worktreeId: string) => Promise<boolean>;
  loadGraphSnapshot: (kbId: string) => Promise<KbGraphSnapshot>;
  indexEmbeddings: (input: KbIndexEmbeddingsInput) => Promise<KbIndexEmbeddingsResult>;
  extractGraph: (kbId: string) => Promise<KbExtractGraphResult>;
  hybridGraphSearch: (kbId: string, query: string, topK?: number) => Promise<KbHybridGraphHit[]>;
  loadEvalRuns: (missionId?: string) => Promise<MissionEvalRun[]>;
  runEvalMatrix: (params: {
    missionId: string;
    baselineNodeId: string;
    baselineOutput?: string;
    variants: readonly MissionEvalVariantConfig[];
    runner?: EvalVariantRunner;
  }) => Promise<MissionEvalMatrixSummary>;
  removeEvalRun: (id: string) => Promise<boolean>;
}

export const useSuperbrainStore = create<SuperbrainStoreState>((set) => ({
  loading: false,
  error: null,
  worktrees: [],
  activeDiff: null,
  lastMergeResult: null,
  graphSnapshot: null,
  hybridHits: [],
  lastIndexResult: null,
  lastExtractResult: null,
  evalRuns: [],
  evalSummary: summarizeEvalMatrix([]),
  runningEval: false,

  loadWorktrees: async (missionId) => {
    set({ loading: true, error: null });
    try {
      const worktrees = await worktreeList(missionId);
      set({ worktrees, loading: false });
      return worktrees;
    } catch (err) {
      set({ loading: false, error: err instanceof Error ? err.message : String(err) });
      return [];
    }
  },

  createWorktree: async (input) => {
    const wt = await worktreeCreate(input);
    set((s) => ({ worktrees: [wt, ...s.worktrees] }));
    return wt;
  },

  inspectWorktreeDiff: async (worktreeId) => {
    const diff = await worktreeDiff(worktreeId);
    set({ activeDiff: diff });
    return diff;
  },

  mergeWorktree: async (worktreeId, commitMessage) => {
    const res = await worktreeMerge(worktreeId, commitMessage);
    set((s) => ({
      lastMergeResult: res,
      worktrees: s.worktrees.map((w) =>
        w.id === worktreeId ? { ...w, status: res.merged ? 'merged' : 'conflict' } : w,
      ),
    }));
    return res;
  },

  cleanupWorktree: async (worktreeId) => {
    const ok = await worktreeCleanup(worktreeId);
    if (ok) {
      set((s) => ({
        worktrees: s.worktrees.map((w) =>
          w.id === worktreeId ? { ...w, status: 'cleaned' } : w,
        ),
      }));
    }
    return ok;
  },

  loadGraphSnapshot: async (kbId) => {
    set({ loading: true, error: null });
    try {
      const graphSnapshot = await kbGetGraphSnapshot(kbId);
      set({ graphSnapshot, loading: false });
      return graphSnapshot;
    } catch (err) {
      set({ loading: false, error: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  },

  indexEmbeddings: async (input) => {
    const res = await kbIndexEmbeddings(input);
    const graphSnapshot = await kbGetGraphSnapshot(input.kbId);
    set({ lastIndexResult: res, graphSnapshot });
    return res;
  },

  extractGraph: async (kbId) => {
    const res = await kbExtractGraph(kbId);
    const graphSnapshot = await kbGetGraphSnapshot(kbId);
    set({ lastExtractResult: res, graphSnapshot });
    return res;
  },

  hybridGraphSearch: async (kbId, query, topK = 6) => {
    const hybridHits = await kbHybridGraphSearch({ kbId, query, topK });
    set({ hybridHits });
    return hybridHits;
  },

  loadEvalRuns: async (missionId) => {
    const evalRuns = await listMissionEvalRuns(missionId);
    set({ evalRuns, evalSummary: summarizeEvalMatrix(evalRuns) });
    return evalRuns;
  },

  runEvalMatrix: async (params) => {
    set({ runningEval: true, error: null });
    try {
      await runMissionEvalMatrix(params);
      const evalRuns = await listMissionEvalRuns(params.missionId);
      const evalSummary = summarizeEvalMatrix(evalRuns);
      set({ evalRuns, evalSummary, runningEval: false });
      return evalSummary;
    } catch (err) {
      set({ runningEval: false, error: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  },

  removeEvalRun: async (id) => {
    const ok = await deleteMissionEvalRun(id);
    if (ok) {
      set((s) => {
        const evalRuns = s.evalRuns.filter((r) => r.id !== id);
        return { evalRuns, evalSummary: summarizeEvalMatrix(evalRuns) };
      });
    }
    return ok;
  },
}));
