import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import {
  DESKTOP_TOOLS,
  JarvisVoiceController,
  desktopCaptureScreen,
  desktopEmergencyStop,
  desktopGetKillSwitchState,
  desktopListActionLogs,
  desktopListAppPolicies,
  desktopListWindows,
  desktopPerformAction,
  desktopSetAppPolicy,
  desktopUiTree,
  executeDesktopTool,
  isBlockedSecurityApp,
  isDesktopToolName,
  resetComputerUseFallbackForTest,
} from '@/lib/v4/computer-use';

const mockedInvoke = vi.mocked(invoke);

describe('lib/v4/computer-use', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    resetComputerUseFallbackForTest();
    setBrowserFallbackOverrideForTest(null);
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
  });

  it('暴露 6 个 DESKTOP_TOOLS 且识别受保护安全应用黑名单', () => {
    expect(DESKTOP_TOOLS).toHaveLength(6);
    expect(isDesktopToolName('desktop_click')).toBe(true);
    expect(isDesktopToolName('read_file')).toBe(false);
    expect(isBlockedSecurityApp('1Password')).toBe(true);
    expect(isBlockedSecurityApp('com.apple.keychainaccess')).toBe(true);
    expect(isBlockedSecurityApp('Visual Studio Code')).toBe(false);
  });

  it('浏览器降级模式下完整支持 9 个命令、急停锁定、deny 策略与审计日志', async () => {
    setBrowserFallbackOverrideForTest(true);

    const windows = await desktopListWindows();
    expect(windows.length).toBeGreaterThanOrEqual(2);

    const screen = await desktopCaptureScreen();
    expect(screen.imageDataUrl.startsWith('data:image/svg+xml')).toBe(true);

    const tree = await desktopUiTree('Visual Studio Code');
    expect(tree.engine).toBe('ax');
    expect(tree.nodes.length).toBeGreaterThan(0);

    // Allowed app executes
    const okRes = await desktopPerformAction({
      action: 'click',
      appId: 'com.microsoft.VSCode',
      appName: 'Visual Studio Code',
      x: 100,
      y: 120,
    });
    expect(okRes.ok).toBe(true);

    // Blocked security app cannot be set to allow
    const lockedPolicy = await desktopSetAppPolicy(
      'com.1password.1password',
      '1Password',
      'allow',
    );
    expect(lockedPolicy.policy).toBe('deny');
    expect(lockedPolicy.locked).toBe(true);

    // Deny policy blocks execution
    await desktopSetAppPolicy('com.apple.Safari', 'Safari', 'deny');
    const deniedRes = await desktopPerformAction({
      action: 'type',
      appId: 'com.apple.Safari',
      appName: 'Safari',
      text: 'hello',
    });
    expect(deniedRes.ok).toBe(false);
    expect(deniedRes.blockedReason).toContain('deny');

    // Emergency kill-switch blocks even allowed apps
    const stopped = await desktopEmergencyStop(true, 'Red alert');
    expect(stopped.active).toBe(true);
    expect((await desktopGetKillSwitchState()).active).toBe(true);

    const toolBlocked = await executeDesktopTool('desktop_click', {
      x: 50,
      y: 60,
      app_name: 'Visual Studio Code',
    });
    expect(toolBlocked.ok).toBe(false);
    expect(toolBlocked.content).toContain('急停拦截');

    // Release kill-switch
    await desktopEmergencyStop(false);
    const logs = await desktopListActionLogs(10);
    expect(logs.length).toBeGreaterThanOrEqual(2);
    const policies = await desktopListAppPolicies();
    expect(policies.some((p) => p.appId === 'com.apple.Safari' && p.policy === 'deny')).toBe(true);
  });

  it('Tauri IPC 模式正确透传与归一化 Rust DTO 字段', async () => {
    setBrowserFallbackOverrideForTest(false);

    mockedInvoke.mockResolvedValueOnce({
      dataUrl: 'data:image/png;base64,AAAA',
      width: 1920,
      height: 1080,
      capturedAt: 123,
    });
    const cap = await desktopCaptureScreen('0');
    expect(cap.imageDataUrl).toBe('data:image/png;base64,AAAA');
    expect(mockedInvoke).toHaveBeenCalledWith('desktop_capture_screen', {
      input: { displayIndex: 0 },
    });

    mockedInvoke.mockResolvedValueOnce({
      ok: true,
      blocked: false,
      action: 'type',
      appName: 'VSCode',
      message: 'typed',
      executedAt: 456,
    });
    const act = await desktopPerformAction({ action: 'type', appName: 'VSCode', text: 'abc' });
    expect(act.ok).toBe(true);
    expect(act.targetApp).toBe('VSCode');
    expect(mockedInvoke).toHaveBeenCalledWith('desktop_perform_action', {
      request: { action: 'type', appName: 'VSCode', text: 'abc' },
    });
  });

  it('JarvisVoiceController 支持 Realtime 故障自动降级 VAD 管线与双模语音交互', async () => {
    const events: string[] = [];
    const controller = new JarvisVoiceController({
      onUtterance: async (text, mode) => `reply(${mode}): ${text}`,
    });
    const unsub = controller.subscribe((ev) => events.push(`${ev.type}:${ev.state ?? ev.mode ?? ''}`));

    // Invalid realtime endpoint auto-falls back to vad_pipeline
    const resolvedMode = await controller.start({
      mode: 'realtime',
      realtimeEndpoint: 'http://invalid-protocol',
      vadThreshold: 0.1,
    });
    expect(resolvedMode).toBe('vad_pipeline');
    expect(controller.getState()).toBe('listening');
    expect(events.some((e) => e.startsWith('fallback:'))).toBe(true);

    expect(controller.pushAudioFrame(0.02).speechDetected).toBe(false);
    expect(controller.pushAudioFrame(0.35).speechDetected).toBe(true);

    const reply = await controller.submitUtterance('打开终端并运行单测');
    expect(reply).toBe('reply(vad_pipeline): 打开终端并运行单测');
    expect(controller.getState()).toBe('listening');

    controller.stop('Kill switch');
    expect(controller.getState()).toBe('stopped');
    unsub();
  });
});
