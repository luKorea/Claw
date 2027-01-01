import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import { resetComputerUseFallbackForTest } from '@/lib/v4/computer-use';
import { resetDirectorNleFallbackForTest } from '@/lib/v4/director-nle';
import { resetEcosystemFallbackForTest } from '@/lib/v4/ecosystem';
import { resetImBridgeFallbackForTest } from '@/lib/v4/im-bridge';
import { resetSuperbrainFallbackForTest } from '@/lib/v4/superbrain';
import {
  useDirectorNleStore,
  useEcosystemStore,
  useImBridgeStore,
  useJarvisStore,
  useSuperbrainStore,
} from '@/stores/v4Workstation';

describe('stores/v4Workstation (all 5 Pillar Zustand stores)', () => {
  beforeEach(() => {
    setBrowserFallbackOverrideForTest(true);
    resetComputerUseFallbackForTest();
    resetImBridgeFallbackForTest();
    resetEcosystemFallbackForTest();
    resetDirectorNleFallbackForTest();
    resetSuperbrainFallbackForTest();
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
  });

  it('useJarvisStore hydrates, toggles emergency stop, updates policies, and runs dual-mode voice', async () => {
    const store = useJarvisStore.getState();
    await store.hydrate();
    expect(useJarvisStore.getState().windows.length).toBeGreaterThan(0);
    expect(useJarvisStore.getState().screenCapture?.imageDataUrl).toContain('data:image/svg+xml');

    await useJarvisStore.getState().setAppPolicy('com.apple.Safari', 'Safari', 'deny');
    expect(
      useJarvisStore.getState().policies.find((p) => p.appId === 'com.apple.Safari')?.policy,
    ).toBe('deny');

    await useJarvisStore.getState().startVoiceSession({ mode: 'vad_pipeline' });
    const reply = await useJarvisStore.getState().submitVoiceTranscript('截图并分析当前界面');
    expect(reply).toContain('截图并分析当前界面');

    await useJarvisStore.getState().triggerEmergencyStop(true, 'Panic button');
    expect(useJarvisStore.getState().killSwitch.active).toBe(true);
    expect(useJarvisStore.getState().voiceState).toBe('stopped');
  });

  it('useImBridgeStore hydrates channels/triggers/approvals and resolves mobile approval', async () => {
    await useImBridgeStore.getState().hydrate();
    const state = useImBridgeStore.getState();
    expect(state.channels.length).toBeGreaterThan(0);
    expect(state.triggers.length).toBeGreaterThan(0);
    expect(state.approvals.length).toBeGreaterThan(0);

    const ch = state.channels[0]!;
    await useImBridgeStore.getState().stopChannel(ch.id);
    expect(useImBridgeStore.getState().channels.find((c) => c.id === ch.id)?.status).toBe(
      'stopped',
    );

    const appr = state.approvals[0]!;
    await useImBridgeStore.getState().resolveApproval(appr.id, 'approved');
    expect(useImBridgeStore.getState().approvals.find((a) => a.id === appr.id)?.status).toBe(
      'approved',
    );
  });

  it('useEcosystemStore hydrates presets/catalog/daemon and manages scoped tokens', async () => {
    await useEcosystemStore.getState().hydrate();
    expect(useEcosystemStore.getState().presets).toHaveLength(7);
    expect(useEcosystemStore.getState().catalog.length).toBeGreaterThan(0);

    await useEcosystemStore.getState().startDaemon(18789);
    expect(useEcosystemStore.getState().daemonStatus?.running).toBe(true);

    const created = await useEcosystemStore
      .getState()
      .createDaemonToken('Dev CLI', ['read', 'mission']);
    expect(created.plaintextToken).toContain('claw_live_');
    expect(useEcosystemStore.getState().lastCreatedToken?.plaintextToken).toBe(
      created.plaintextToken,
    );

    useEcosystemStore.getState().clearLastCreatedToken();
    expect(useEcosystemStore.getState().lastCreatedToken).toBeNull();
  });

  it('useDirectorNleStore hydrates casts/timeline, mutates tracks, and renders PNG captions', async () => {
    await useDirectorNleStore.getState().hydrate('sb_store_test');
    expect(useDirectorNleStore.getState().casts.length).toBeGreaterThan(0);
    expect(useDirectorNleStore.getState().timeline?.tracks).toHaveLength(5);

    useDirectorNleStore.getState().updateCaptionStyle({ preset: 'box' });
    expect(useDirectorNleStore.getState().timeline?.captionStyle.preset).toBe('box');

    const rendered = await useDirectorNleStore.getState().renderCurrentTimeline('demo.mp4');
    expect(rendered?.ok).toBe(true);
    expect(rendered?.subtitleMode).toBe('png_overlay');
  });

  it('useSuperbrainStore manages worktrees, GraphRAG snapshot/search, and eval matrix', async () => {
    const wt = await useSuperbrainStore.getState().createWorktree({
      missionId: 'm_store',
      nodeId: 'n_1',
      repoRoot: '/repo',
    });
    expect(useSuperbrainStore.getState().worktrees.some((w) => w.id === wt.id)).toBe(true);

    await useSuperbrainStore.getState().mergeWorktree(wt.id);
    expect(useSuperbrainStore.getState().lastMergeResult?.merged).toBe(true);

    await useSuperbrainStore.getState().extractGraph('kb_store');
    const hits = await useSuperbrainStore.getState().hybridGraphSearch('kb_store', 'Claw');
    expect(hits.length).toBeGreaterThan(0);

    const summary = await useSuperbrainStore.getState().runEvalMatrix({
      missionId: 'm_store',
      baselineNodeId: 'n_1',
      variants: [
        { label: 'V1', model: 'claude-sonnet-4-6' },
        { label: 'V2', model: 'MiniMax-M2.7' },
      ],
    });
    expect(summary.runs).toHaveLength(2);
    expect(useSuperbrainStore.getState().evalRuns).toHaveLength(2);
  });
});
