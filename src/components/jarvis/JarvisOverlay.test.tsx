import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { JarvisOverlay } from '@/components/jarvis/JarvisOverlay';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import { resetComputerUseFallbackForTest } from '@/lib/v4/computer-use';
import { useJarvisStore } from '@/stores/v4Workstation';

describe('JarvisOverlay (Pillar 1 Live Screen & Dual-Mode Voice)', () => {
  beforeEach(() => {
    localStorage.clear();
    setBrowserFallbackOverrideForTest(true);
    resetComputerUseFallbackForTest();
    useJarvisStore.setState({
      open: true,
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
    });
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
  });

  it('渲染实时桌面画面、AX 无障碍树检查器、分应用沙箱策略与审计日志', async () => {
    render(<JarvisOverlay open={true} onClose={vi.fn()} />);

    expect(screen.getByTestId('jarvis-overlay')).toBeInTheDocument();

    // Hydrates screen preview, AX UI tree, policies, and logs
    expect(await screen.findByTestId('jarvis-screen-preview')).toBeInTheDocument();
    expect(screen.getByTestId('jarvis-ui-tree')).toHaveTextContent('Visual Studio Code');

    const policyTable = screen.getByTestId('jarvis-policy-table');
    expect(policyTable).toHaveTextContent('Visual Studio Code');
    expect(policyTable).toHaveTextContent('1Password');

    // Locked security app policy buttons are disabled
    const onePassRow = screen.getByTestId('jarvis-policy-row-com.1password.1password');
    expect(within(onePassRow).getByRole('button', { name: '允许' })).toBeDisabled();

    // Regular app policy can be toggled
    const safariRow = screen.getByTestId('jarvis-policy-row-com.apple.Safari');
    fireEvent.click(within(safariRow).getByRole('button', { name: '允许' }));
    await waitFor(() => {
      expect(
        useJarvisStore
          .getState()
          .policies.find((p) => p.appId === 'com.apple.Safari')?.policy,
      ).toBe('allow');
    });

    expect(screen.getByTestId('jarvis-audit-log')).toHaveTextContent('focus_app');
  });

  it('支持双模语音切换与红色紧急急停按钮（Kill-Switch）', async () => {
    render(<JarvisOverlay open={true} onClose={vi.fn()} />);

    await screen.findByTestId('jarvis-screen-preview');

    // Switch to Realtime mode & back to VAD mode
    fireEvent.click(screen.getByTestId('jarvis-mode-realtime'));
    await waitFor(() => {
      expect(useJarvisStore.getState().voiceMode).toBe('realtime');
    });

    fireEvent.click(screen.getByTestId('jarvis-mode-vad'));
    await waitFor(() => {
      expect(useJarvisStore.getState().voiceMode).toBe('vad_pipeline');
    });

    // Start voice session
    fireEvent.click(screen.getByTestId('jarvis-voice-toggle-btn'));
    await waitFor(() => {
      expect(useJarvisStore.getState().voiceState).toBe('listening');
    });

    // Trigger Emergency Kill-Switch -> shows alert banner and disables voice button
    fireEvent.click(screen.getByTestId('jarvis-kill-switch-btn'));
    expect(await screen.findByTestId('jarvis-kill-switch-banner')).toBeInTheDocument();
    expect(useJarvisStore.getState().killSwitch.active).toBe(true);
    expect(screen.getByTestId('jarvis-voice-toggle-btn')).toBeDisabled();

    // Press again to resume
    fireEvent.click(screen.getByTestId('jarvis-kill-switch-btn'));
    await waitFor(() => {
      expect(useJarvisStore.getState().killSwitch.active).toBe(false);
    });
  });
});
