import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiKeyState } from '@/hooks/useSettings';
import type { ProviderId } from '@/types/providers';
import { ALL_PROVIDER_IDS } from '@/types/providers';
import type { SettingsSection } from '@/types/workstation';

vi.mock('react-hotkeys-hook', () => ({
  useHotkeys: vi.fn(),
}));

vi.mock('@/components/sidebar/Sidebar', () => ({
  Sidebar: () => <aside data-testid="sidebar" />,
}));

vi.mock('@/components/chat/ChatLayout', () => ({
  ChatLayout: () => <main data-testid="chat-layout" />,
}));

vi.mock('@/components/canvas/WorkbenchCanvas', () => ({
  WorkbenchCanvas: () => <section data-testid="workbench-canvas" />,
}));

vi.mock('@/components/media/MediaStudioView', () => ({
  MediaStudioView: () => <section data-testid="media-studio-view" />,
}));

vi.mock('@/components/arena/ArenaView', () => ({
  ArenaView: () => <section data-testid="arena-view" />,
}));

vi.mock('@/components/studios/AgentsSkillsView', () => ({
  AgentsSkillsView: () => <section data-testid="agents-skills-view" />,
}));

vi.mock('@/components/studios/KnowledgeView', () => ({
  KnowledgeView: () => <section data-testid="knowledge-view" />,
}));

vi.mock('@/components/studios/MemoryView', () => ({
  MemoryView: () => <section data-testid="memory-view" />,
}));

vi.mock('@/components/studios/AutomationsView', () => ({
  AutomationsView: () => <section data-testid="automations-view" />,
}));

vi.mock('@/components/studios/AnalyticsView', () => ({
  AnalyticsView: () => <section data-testid="analytics-view" />,
}));

vi.mock('@/components/spotlight/SpotlightApp', () => ({
  SpotlightApp: ({ onClose }: { onClose?: () => void }) => (
    <div data-testid="spotlight-app" data-has-close={String(Boolean(onClose))} />
  ),
}));

vi.mock('@/components/settings/SettingsWorkspace', () => ({
  SettingsWorkspace: ({
    activeSection,
    onSectionChange,
    onBack,
  }: {
    activeSection: SettingsSection;
    onSectionChange: (section: SettingsSection) => void;
    onBack?: () => void;
  }) => (
    <section
      data-testid="settings-workspace"
      data-active-section={activeSection}
    >
      <button type="button" onClick={() => onSectionChange('display')}>
        切换显示设置
      </button>
      {onBack && (
        <button type="button" onClick={onBack}>
          返回工作台
        </button>
      )}
    </section>
  ),
}));

vi.mock('@/components/updater/UpdatePrompt', () => ({
  UpdatePrompt: () => <div data-testid="update-prompt" />,
}));

vi.mock('@/lib/network-proxy', () => ({
  syncNetworkProxyConfig: vi.fn().mockResolvedValue(undefined),
  testNetworkProxy: vi.fn(),
  detectOsSystemProxy: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/cloud-sync', () => ({
  runCloudSyncIfEnabled: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/components/onboarding/OnboardingWizard', () => ({
  OnboardingWizard: ({
    onComplete,
    onSkip,
    onRestoreFromBackup,
  }: {
    onComplete: () => void;
    onSkip: () => void;
    onRestoreFromBackup: () => void;
  }) => (
    <div data-testid="onboarding-wizard">
      <button type="button" onClick={onComplete}>
        完成引导
      </button>
      <button type="button" onClick={onSkip}>
        稍后再配，先逛工作台
      </button>
      <button type="button" onClick={onRestoreFromBackup}>
        从备份 JSON 恢复配置
      </button>
    </div>
  ),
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
import { useSettings } from '@/hooks/useSettings';
import { useConversations } from '@/hooks/useConversations';
import { useModels } from '@/hooks/useModels';
import {
  resetCustomProvidersStoreForTest,
  useCustomProvidersStore,
} from '@/stores/customProviders';
import { useSettingsStore } from '@/stores/settings';
import {
  resetWorkstationStoreForTest,
  useWorkstationStore,
} from '@/stores/workstation';

const mockedUseSettings = vi.mocked(useSettings);
const mockedUseConversations = vi.mocked(useConversations);
const mockedUseModels = vi.mocked(useModels);
const mockedUseHotkeys = vi.mocked(useHotkeys);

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

describe('App startup API Key guidance & Claw 2.0 Workstation Shell', () => {
  const setDefaultModel = vi.fn();

  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    document.documentElement.classList.remove('dark', 'light');
    delete document.documentElement.dataset.fontSize;
    delete document.documentElement.dataset.density;
    resetCustomProvidersStoreForTest();
    resetWorkstationStoreForTest();
    useCustomProvidersStore.setState({ hydrated: true });
    useSettingsStore.setState({
      theme: 'light',
      fontSize: 'md',
      messageDensity: 'comfortable',
      disabledProviders: [],
      providerHiddenModels: {},
      providerCustomModels: {},
      onboardingCompleted: false,
      networkProxyMode: 'system',
      networkProxyUrl: '',
      networkNoProxy: 'localhost,127.0.0.1,korealu.top',
      cloudSyncEnabled: false,
      cloudSyncAutoIntervalMins: 15,
    });
    setDefaultModel.mockReset();
    mockedUseHotkeys.mockClear();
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

  it('默认 MiniMax 未配置但 Anthropic 已配置时自动 fallback,不打开全页设置', async () => {
    mockedUseSettings.mockReturnValue({
      settings: {
        defaultModel: 'MiniMax-M2.7',
        setDefaultModel,
      },
      keys: makeKeys(['anthropic']),
      configuredProviders: new Set<ProviderId>(['anthropic']),
    } as never);

    render(<App />);

    await waitFor(() =>
      expect(setDefaultModel).toHaveBeenCalledWith('claude-opus-4-6'),
    );
    expect(screen.queryByTestId('settings-workspace')).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-layout')).toBeInTheDocument();
  });

  it('0 个已配置服务商且未完成引导时展示 2 步 OnboardingWizard，不强行跳设置，并支持跳过与从备份恢复', async () => {
    mockedUseSettings.mockReturnValue({
      settings: {
        defaultModel: 'MiniMax-M2.7',
        setDefaultModel,
      },
      keys: makeKeys([]),
      configuredProviders: new Set<ProviderId>(),
    } as never);

    render(<App />);

    expect(await screen.findByTestId('onboarding-wizard')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-workspace')).not.toBeInTheDocument();
    expect(setDefaultModel).not.toHaveBeenCalled();

    // 点击跳过 -> 标记 onboardingCompleted=true 并留在主工作台
    fireEvent.click(screen.getByRole('button', { name: '稍后再配，先逛工作台' }));
    await waitFor(() =>
      expect(screen.queryByTestId('onboarding-wizard')).not.toBeInTheDocument(),
    );
    expect(useSettingsStore.getState().onboardingCompleted).toBe(true);
    expect(screen.getByTestId('chat-layout')).toBeInTheDocument();
  });

  it('已完成引导（onboardingCompleted=true）时即使 0 服务商也绝不再弹出 OnboardingWizard，且引导中点备份恢复直达数据设置页', async () => {
    mockedUseSettings.mockReturnValue({
      settings: {
        defaultModel: 'MiniMax-M2.7',
        setDefaultModel,
      },
      keys: makeKeys([]),
      configuredProviders: new Set<ProviderId>(),
    } as never);

    useSettingsStore.setState({ onboardingCompleted: true });
    const { unmount } = render(<App />);

    expect(screen.queryByTestId('onboarding-wizard')).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-layout')).toBeInTheDocument();
    unmount();

    // 未完成引导时点击「从备份 JSON 恢复配置」-> 关闭引导并打开 SettingsWorkspace(data)
    useSettingsStore.setState({ onboardingCompleted: false });
    render(<App />);
    expect(await screen.findByTestId('onboarding-wizard')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '从备份 JSON 恢复配置' }));

    await waitFor(() =>
      expect(screen.getByTestId('settings-workspace')).toHaveAttribute(
        'data-active-section',
        'data',
      ),
    );
    expect(screen.queryByTestId('onboarding-wizard')).not.toBeInTheDocument();
    expect(useSettingsStore.getState().onboardingCompleted).toBe(true);
  });

  it('?mode=spotlight 时直接渲染独立 SpotlightApp 窗口', async () => {
    window.history.replaceState({}, '', '/?mode=spotlight');
    mockedUseSettings.mockReturnValue({
      settings: {
        defaultModel: 'claude-opus-4-6',
        setDefaultModel,
      },
      keys: makeKeys(['anthropic']),
      configuredProviders: new Set<ProviderId>(['anthropic']),
    } as never);

    render(<App />);

    expect(screen.getByTestId('spotlight-standalone')).toBeInTheDocument();
    expect(await screen.findByTestId('spotlight-app')).toHaveAttribute(
      'data-has-close',
      'false',
    );
    expect(screen.queryByTestId('activity-rail')).not.toBeInTheDocument();
  });

  it('左侧 Activity Rail 支持切换 8 大工作台视图（含视觉创作）、进入全页设置并返回原视图', async () => {
    mockedUseSettings.mockReturnValue({
      settings: {
        defaultModel: 'claude-opus-4-6',
        setDefaultModel,
      },
      keys: makeKeys(['anthropic']),
      configuredProviders: new Set<ProviderId>(['anthropic']),
    } as never);

    render(<App />);

    // 默认在对话工作台，先挂载 ChatLayout，WorkbenchCanvas 在 rightCanvasOpen=true 时按需加载
    expect(screen.getByTestId('chat-layout')).toBeInTheDocument();
    expect(screen.queryByTestId('workbench-canvas')).not.toBeInTheDocument();

    act(() => {
      useWorkstationStore.getState().setRightCanvasOpen(true);
    });
    expect(await screen.findByTestId('workbench-canvas')).toBeInTheDocument();

    // 切换到视觉创作（AI 生图与生视频）视图
    fireEvent.click(screen.getByRole('button', { name: '视觉创作' }));
    expect(await screen.findByTestId('media-studio-view')).toBeInTheDocument();
    expect(screen.queryByTestId('sidebar')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '多模型 Arena' }));
    expect(await screen.findByTestId('arena-view')).toBeInTheDocument();
    expect(screen.queryByTestId('sidebar')).not.toBeInTheDocument();

    // 从 Arena 进入全页 SettingsWorkspace，切换分区后点击返回回到 Arena
    fireEvent.click(screen.getByRole('button', { name: '打开设置' }));
    expect(await screen.findByTestId('settings-workspace')).toHaveAttribute(
      'data-active-section',
      'providers',
    );
    expect(screen.getByRole('button', { name: '打开设置' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    fireEvent.click(screen.getByRole('button', { name: '切换显示设置' }));
    expect(screen.getByTestId('settings-workspace')).toHaveAttribute(
      'data-active-section',
      'display',
    );

    fireEvent.click(screen.getByRole('button', { name: '返回工作台' }));
    expect(await screen.findByTestId('arena-view')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-workspace')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Agent 与 Skills' }));
    expect(await screen.findByTestId('agents-skills-view')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '本地知识库' }));
    expect(await screen.findByTestId('knowledge-view')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '长期记忆' }));
    expect(await screen.findByTestId('memory-view')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '定时自动化' }));
    expect(await screen.findByTestId('automations-view')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '用量与成本' }));
    expect(await screen.findByTestId('analytics-view')).toBeInTheDocument();

    // 打开 Spotlight 预览浮层（由 SpotlightApp 自身承载单一 backdrop）
    fireEvent.click(screen.getByRole('button', { name: '快问浮窗' }));
    expect(screen.queryByTestId('spotlight-overlay')).not.toBeInTheDocument();
    expect(await screen.findByTestId('spotlight-app')).toHaveAttribute(
      'data-has-close',
      'true',
    );

    // 注册全局快捷键，且 mod+, 打开 providers 设置页
    const registeredHotkeys = mockedUseHotkeys.mock.calls.map((c) => c[0]);
    expect(registeredHotkeys).toEqual(
      expect.arrayContaining([
        'mod+k',
        'mod+n',
        'mod+,',
        'mod+shift+t',
        'mod+shift+l',
        'mod+shift+p',
      ]),
    );

    const settingsHotkeyCall = mockedUseHotkeys.mock.calls.find(
      (call) => call[0] === 'mod+,',
    );
    expect(settingsHotkeyCall).toBeDefined();
    act(() => {
      const handler = settingsHotkeyCall?.[1] as (e: {
        preventDefault: () => void;
      }) => void;
      handler({ preventDefault: vi.fn() });
    });
    expect(useWorkstationStore.getState().activeNavView).toBe('settings');
    expect(useWorkstationStore.getState().activeSettingsSection).toBe('providers');
  });

  it('启动及订阅期间同步应用 data-font-size 与 data-density 到根元素', () => {
    mockedUseSettings.mockReturnValue({
      settings: {
        defaultModel: 'claude-opus-4-6',
        setDefaultModel,
      },
      keys: makeKeys(['anthropic']),
      configuredProviders: new Set<ProviderId>(['anthropic']),
    } as never);

    render(<App />);

    expect(document.documentElement.getAttribute('data-font-size')).toBe('md');
    expect(document.documentElement.getAttribute('data-density')).toBe('comfortable');

    act(() => {
      useSettingsStore.getState().setFontSize('lg');
      useSettingsStore.getState().setMessageDensity('compact');
    });

    expect(document.documentElement.getAttribute('data-font-size')).toBe('lg');
    expect(document.documentElement.getAttribute('data-density')).toBe('compact');
  });

  it('支持通过 store 切换 activeNavView="skills" 路由到 AgentsSkillsView', async () => {
    mockedUseSettings.mockReturnValue({
      settings: {
        defaultModel: 'claude-opus-4-6',
        setDefaultModel,
      },
      keys: makeKeys(['anthropic']),
      configuredProviders: new Set<ProviderId>(['anthropic']),
    } as never);

    useWorkstationStore.setState({ activeNavView: 'skills' });
    render(<App />);

    expect(await screen.findByTestId('agents-skills-view')).toBeInTheDocument();
  });

  it('禁用当前默认静态 Provider 后，自动切换 defaultModel 到可用的自定义 Provider', async () => {
    useCustomProvidersStore.setState({
      providers: [
        {
          id: 'custom:quwork',
          name: 'QuWork',
          protocol: 'openai-compatible',
          baseUrl: 'https://llm.quwork.cn/v1',
          modelIds: ['deepseek-v4-pro'],
          selectedModelId: 'deepseek-v4-pro',
          enabled: true,
          supportsThinking: true,
          supportsTools: true,
          streamMode: 'auto',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      hydrated: true,
    });
    useSettingsStore.setState({
      disabledProviders: ['deepseek'],
    });
    mockedUseSettings.mockReturnValue({
      settings: {
        defaultModel: 'deepseek-chat',
        setDefaultModel,
      },
      keys: makeKeys(['deepseek']),
      configuredProviders: new Set<ProviderId>(['deepseek']),
    } as never);

    render(<App />);

    await waitFor(() =>
      expect(setDefaultModel).toHaveBeenCalledWith('custom-model:quwork:deepseek-v4-pro'),
    );
    expect(screen.queryByTestId('settings-workspace')).not.toBeInTheDocument();
  });
});
