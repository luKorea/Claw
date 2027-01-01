import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getVersion } from '@tauri-apps/api/app';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiKeyState } from '@/hooks/useSettings';
import type { ProviderId } from '@/types/providers';
import { ALL_PROVIDER_IDS } from '@/types/providers';

vi.mock('react-hotkeys-hook', () => ({
  useHotkeys: vi.fn(),
}));

vi.mock('@/components/sidebar/Sidebar', () => ({
  Sidebar: () => <aside data-testid="sidebar" />,
}));

vi.mock('@/components/chat/ChatLayout', () => ({
  ChatLayout: () => <main data-testid="chat-layout" />,
}));

vi.mock('@/components/updater/UpdatePrompt', () => ({
  UpdatePrompt: () => <div data-testid="update-prompt" />,
}));

vi.mock('@/components/onboarding/OnboardingWizard', () => ({
  OnboardingWizard: ({ onSkip }: { onSkip: () => void }) => (
    <div data-testid="onboarding-wizard">
      <button type="button" onClick={onSkip}>
        跳过引导
      </button>
    </div>
  ),
}));

vi.mock('@/lib/network-proxy', () => ({
  syncNetworkProxyConfig: vi.fn().mockResolvedValue(undefined),
  testNetworkProxy: vi.fn(),
  detectOsSystemProxy: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/cloud-sync', () => ({
  runCloudSyncIfEnabled: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/updater', () => ({
  CLAW_RELEASES_DOWNLOAD_URL: 'https://korealu.top/claw-releases/',
  checkForUpdate: vi.fn().mockResolvedValue({
    status: 'not-available',
    message: '已是最新版本。',
  }),
}));

vi.mock('@/lib/external-links', () => ({
  openExternalUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/diagnostics', () => ({
  exportDiagnosticsBundle: vi.fn(),
  openLogsDirectory: vi.fn(),
}));

vi.mock('@/hooks/useSettings', () => ({
  useSettings: vi.fn(),
}));

vi.mock('@/hooks/useConversations', () => ({
  useConversations: vi.fn(),
}));

vi.mock('@/hooks/useWorkstationBootstrap', () => ({
  useWorkstationBootstrap: vi.fn(),
}));

vi.mock('@/hooks/useModels', () => ({
  LISTABLE_PROVIDERS_FRONTEND: ['deepseek', 'openai'],
  useModels: vi.fn(),
}));

import { useHotkeys } from 'react-hotkeys-hook';
import App from '@/App';
import { ShortcutsOverlay } from '@/components/command/ShortcutsOverlay';
import { AboutTab } from '@/components/settings/AboutTab';
import {
  APP_RELEASE_VERSION,
  OPEN_WHATS_NEW_EVENT,
  WhatsNewDialog,
} from '@/components/updater/WhatsNewDialog';
import { useConversations } from '@/hooks/useConversations';
import { useModels } from '@/hooks/useModels';
import { useSettings } from '@/hooks/useSettings';
import {
  resetCustomProvidersStoreForTest,
  useCustomProvidersStore,
} from '@/stores/customProviders';
import { useSettingsStore } from '@/stores/settings';
import { resetWorkstationStoreForTest } from '@/stores/workstation';

const mockedUseSettings = vi.mocked(useSettings);
const mockedUseConversations = vi.mocked(useConversations);
const mockedUseModels = vi.mocked(useModels);
const mockedUseHotkeys = vi.mocked(useHotkeys);
const mockedGetVersion = vi.mocked(getVersion);

const readyMissingKey: ApiKeyState = {
  configured: false,
  preview: null,
  metadataKnown: true,
  loading: false,
  saving: false,
  error: null,
};

function makeKeys(configured: ProviderId[]) {
  return Object.fromEntries(
    ALL_PROVIDER_IDS.map((provider) => [
      provider,
      {
        ...readyMissingKey,
        configured: configured.includes(provider),
      },
    ]),
  ) as Record<ProviderId, ApiKeyState>;
}

describe('WhatsNewDialog & ShortcutsOverlay', () => {
  const setDefaultModel = vi.fn();

  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    resetCustomProvidersStoreForTest();
    resetWorkstationStoreForTest();
    useCustomProvidersStore.setState({ hydrated: true });
    useSettingsStore.setState({
      locale: 'system',
      lastSeenVersion: '',
      theme: 'light',
      fontSize: 'md',
      messageDensity: 'comfortable',
      disabledProviders: [],
      providerHiddenModels: {},
      providerCustomModels: {},
      onboardingCompleted: true,
      networkProxyMode: 'system',
      networkProxyUrl: '',
      networkNoProxy: 'localhost,127.0.0.1,korealu.top',
      cloudSyncEnabled: false,
      cloudSyncAutoIntervalMins: 15,
    });
    setDefaultModel.mockReset();
    mockedUseHotkeys.mockClear();
    mockedGetVersion.mockReset();
    mockedGetVersion.mockResolvedValue('4.0.0');
    mockedUseSettings.mockReturnValue({
      settings: {
        defaultModel: 'claude-opus-4-6',
        setDefaultModel,
      },
      keys: makeKeys(['anthropic']),
      configuredProviders: new Set<ProviderId>(['anthropic']),
    } as never);
    mockedUseConversations.mockReturnValue({
      list: [],
      current: null,
      createNew: vi.fn(),
      update: vi.fn(),
      selectConversation: vi.fn(),
    } as never);
    mockedUseModels.mockReturnValue({
      fetchProvider: vi.fn(),
    } as never);
  });

  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('WhatsNewDialog 导出约定常量并在 zh-CN / en-US 下完整渲染 v2.2.0 / GA 1.0 亮点', () => {
    expect(OPEN_WHATS_NEW_EVENT).toBe('claw:open-whats-new');
    expect(APP_RELEASE_VERSION).toBe('4.0.0');

    const onOpenChange = vi.fn();
    const { rerender } = render(
      <WhatsNewDialog open={true} onOpenChange={onOpenChange} />,
    );

    const dialog = screen.getByTestId('whats-new-dialog');
    expect(dialog).toHaveTextContent('Claw v4.0.0 更新亮点');
    expect(dialog).toHaveTextContent('Jarvis 桌面操控');
    expect(dialog).toHaveTextContent('远程遥控');
    expect(dialog).toHaveTextContent('开放生态');
    expect(dialog).toHaveTextContent('多轨 NLE 剪辑台 2.0');
    expect(dialog).toHaveTextContent('AGI 任务台');
    expect(dialog).toHaveTextContent('长视频导演台');
    expect(dialog).toHaveTextContent('Chrome / Edge CDP');
    expect(dialog).toHaveTextContent('GA 1.0');
    expect(dialog).toHaveTextContent('AES-256-GCM');
    expect(dialog).toHaveTextContent('79%');
    expect(dialog).toHaveTextContent('BYOK');
    expect(dialog).toHaveTextContent('无密钥中转站分享码');
    expect(dialog).toHaveTextContent('全局网络代理引擎');
    expect(dialog).toHaveTextContent('E2EE WebDAV / S3');
    expect(dialog).toHaveTextContent('Retina PNG');
    expect(dialog).toHaveTextContent('STT / TTS');
    expect(dialog).toHaveTextContent('中英双语界面');
    expect(dialog).toHaveTextContent('Cobalt Blue');

    // 切换至英文
    act(() => {
      useSettingsStore.setState({ locale: 'en-US' });
    });
    rerender(<WhatsNewDialog open={true} onOpenChange={onOpenChange} />);

    expect(dialog).toHaveTextContent("What's New in Claw v4.0.0");
    expect(dialog).toHaveTextContent('Hybrid OS Computer Use & Jarvis Live Voice');
    expect(dialog).toHaveTextContent('24/7 Event Triggers & Zero-Server IM Remote Control');
    expect(dialog).toHaveTextContent('Remote MCP 2025 OAuth, Skill Hub & Local Daemon/CLI');
    expect(dialog).toHaveTextContent('Multi-Track NLE 2.0, Git Worktree Sandbox & GraphRAG');
    expect(dialog).toHaveTextContent('Autonomous DAG Mission Engine & 5-Role Swarm');
    expect(dialog).toHaveTextContent('Last-Frame Continuation, AI Storyboard & FFmpeg Stitch');
    expect(dialog).toHaveTextContent('Zero-Dep Local Chrome / Edge CDP Agent');
    expect(dialog).toHaveTextContent('AES-256-GCM At-Rest Encryption & Hardened CSP');
    expect(dialog).toHaveTextContent('79% Lighter Bundle & Windowed Long Chats');
    expect(dialog).toHaveTextContent('Pure BYOK 2-Step Onboarding');
    expect(dialog).toHaveTextContent('Keyless Relay Share Codes');
    expect(dialog).toHaveTextContent('Global Network Proxy');
    expect(dialog).toHaveTextContent('E2EE WebDAV / S3 Cloud Sync');
    expect(dialog).toHaveTextContent('Retina PNG / HTML / MD Export & Tags');
    expect(dialog).toHaveTextContent('Dual-Engine Voice STT / TTS');
    expect(dialog).toHaveTextContent('Bilingual UI (zh-CN / en-US)');
    expect(dialog).toHaveTextContent('Cobalt Blue Default Accent');

    fireEvent.click(screen.getByTestId('whats-new-close-btn'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('ShortcutsOverlay 在 zh-CN / en-US 下分组展示全部快捷键并支持关闭按钮与 Esc 关闭', () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(
      <ShortcutsOverlay open={true} onOpenChange={onOpenChange} />,
    );

    const overlay = screen.getByTestId('shortcuts-overlay');
    expect(overlay).toHaveTextContent('键盘快捷键速查');
    expect(screen.getByTestId('shortcuts-group-navigation')).toHaveTextContent(
      '导航与窗口',
    );
    expect(screen.getByTestId('shortcuts-group-chat-ai')).toHaveTextContent(
      '对话与 AI',
    );

    for (const keyLabel of [
      '⌘K',
      '⌘N',
      '⌘,',
      '⌥Space',
      '⌘/',
      '⌘⇧T',
      '⌘⇧L',
      'Enter',
      '⌘Enter',
      'Esc',
    ]) {
      expect(overlay).toHaveTextContent(keyLabel);
    }

    // 切换至英文
    act(() => {
      useSettingsStore.setState({ locale: 'en-US' });
    });
    rerender(<ShortcutsOverlay open={true} onOpenChange={onOpenChange} />);

    expect(overlay).toHaveTextContent('Keyboard Shortcuts');
    expect(screen.getByTestId('shortcuts-group-navigation')).toHaveTextContent(
      'Navigation & Windows',
    );
    expect(screen.getByTestId('shortcuts-group-chat-ai')).toHaveTextContent(
      'Chat & AI',
    );

    // Esc 关闭
    fireEvent.keyDown(overlay, { key: 'Escape', code: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);

    onOpenChange.mockClear();
    fireEvent.click(screen.getByTestId('shortcuts-close-btn'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('AboutTab 的更新日志按钮支持中英双语并派发 OPEN_WHATS_NEW_EVENT 事件', () => {
    const listener = vi.fn();
    window.addEventListener(OPEN_WHATS_NEW_EVENT, listener);

    const { rerender } = render(<AboutTab />);
    const btn = screen.getByTestId('about-whats-new-btn');
    expect(btn).toHaveTextContent('更新日志');

    fireEvent.click(btn);
    expect(listener).toHaveBeenCalledTimes(1);

    act(() => {
      useSettingsStore.setState({ locale: 'en-US' });
    });
    rerender(<AboutTab />);
    expect(screen.getByTestId('about-whats-new-btn')).toHaveTextContent("What's New");

    window.removeEventListener(OPEN_WHATS_NEW_EVENT, listener);
  });

  it('App.tsx：全新安装 (lastSeenVersion="") 不自动弹窗；事件按需懒加载 WhatsNewDialog，mod+/ 按需懒加载 ShortcutsOverlay', async () => {
    render(<App />);

    // 全新安装默认不挂载两个弹窗
    expect(screen.queryByTestId('whats-new-dialog')).not.toBeInTheDocument();
    expect(screen.queryByTestId('shortcuts-overlay')).not.toBeInTheDocument();

    // 派发 OPEN_WHATS_NEW_EVENT -> 按需懒加载并展示 WhatsNewDialog
    act(() => {
      window.dispatchEvent(new CustomEvent(OPEN_WHATS_NEW_EVENT));
    });
    expect(await screen.findByTestId('whats-new-dialog')).toBeInTheDocument();

    // 关闭时写入 lastSeenVersion = APP_RELEASE_VERSION
    fireEvent.click(screen.getByTestId('whats-new-close-btn'));
    await waitFor(() =>
      expect(screen.queryByTestId('whats-new-dialog')).not.toBeInTheDocument(),
    );
    expect(useSettingsStore.getState().lastSeenVersion).toBe(APP_RELEASE_VERSION);

    // 注册了 mod+/ 快捷键 -> 触发后按需懒加载并切换 ShortcutsOverlay
    const shortcutsHotkeyCall = mockedUseHotkeys.mock.calls.find(
      (call) => call[0] === 'mod+/',
    );
    expect(shortcutsHotkeyCall).toBeDefined();

    const preventDefault = vi.fn();
    act(() => {
      const handler = shortcutsHotkeyCall?.[1] as (e: {
        preventDefault: () => void;
      }) => void;
      handler({ preventDefault });
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('shortcuts-overlay')).toBeInTheDocument();

    // 关闭 ShortcutsOverlay
    fireEvent.click(screen.getByTestId('shortcuts-close-btn'));
    await waitFor(() =>
      expect(screen.queryByTestId('shortcuts-overlay')).not.toBeInTheDocument(),
    );
  });

  it('App.tsx：仅在老版本真实升级 (lastSeenVersion="2.1.2") 且无 Onboarding 遮挡时自动弹出 WhatsNewDialog，关闭后记录 2.2.0', async () => {
    useSettingsStore.setState({
      lastSeenVersion: '2.1.2',
      onboardingCompleted: true,
    });

    const { unmount } = render(<App />);

    expect(await screen.findByTestId('whats-new-dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('whats-new-close-btn'));
    await waitFor(() =>
      expect(screen.queryByTestId('whats-new-dialog')).not.toBeInTheDocument(),
    );
    expect(useSettingsStore.getState().lastSeenVersion).toBe(APP_RELEASE_VERSION);
    unmount();

    // 升级已读后再次启动绝不再自动弹出
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('chat-layout')).toBeInTheDocument());
    expect(screen.queryByTestId('whats-new-dialog')).not.toBeInTheDocument();
  });

  it('App.tsx：当 OnboardingWizard 打开时不叠加弹出 WhatsNewDialog，关闭引导后再平滑弹出', async () => {
    mockedUseSettings.mockReturnValue({
      settings: {
        defaultModel: 'MiniMax-M2.7',
        setDefaultModel,
      },
      keys: makeKeys([]),
      configuredProviders: new Set<ProviderId>(),
    } as never);
    useSettingsStore.setState({
      lastSeenVersion: '2.1.2',
      onboardingCompleted: false,
    });

    render(<App />);

    expect(await screen.findByTestId('onboarding-wizard')).toBeInTheDocument();
    expect(screen.queryByTestId('whats-new-dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '跳过引导' }));
    await waitFor(() =>
      expect(screen.queryByTestId('onboarding-wizard')).not.toBeInTheDocument(),
    );
    expect(await screen.findByTestId('whats-new-dialog')).toBeInTheDocument();
  });
});
