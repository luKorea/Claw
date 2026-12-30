import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { OnboardingWizard } from '@/components/onboarding/OnboardingWizard';
import { AddProviderModal } from '@/components/settings/AddProviderModal';
import { DisplayGeneralPanel } from '@/components/settings/DisplayGeneralPanel';
import { ModelProvidersPanel } from '@/components/settings/ModelProvidersPanel';
import { openExternalUrl } from '@/lib/external-links';
import { pickLocalDirectory } from '@/lib/local-picker';
import {
  detectOsSystemProxy,
  syncNetworkProxyConfig,
  testNetworkProxy,
} from '@/lib/network-proxy';
import { encodeProviderShareCode } from '@/lib/provider-share';
import {
  resetCustomProvidersStoreForTest,
  type CustomProvider,
  type CustomProviderInput,
} from '@/stores/customProviders';
import {
  resetProviderKeysStoreForTest,
  useProviderKeysStore,
} from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import { resetWorkspacesStoreForTest } from '@/stores/workspaces';
import type { CustomProviderId } from '@/types/providers';

vi.mock('@/lib/external-links', () => ({
  openExternalUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/local-picker', () => ({
  pickLocalDirectory: vi.fn(),
}));

vi.mock('@/lib/network-proxy', () => ({
  syncNetworkProxyConfig: vi.fn().mockResolvedValue(undefined),
  testNetworkProxy: vi.fn(),
  detectOsSystemProxy: vi.fn(),
}));

const mockedInvoke = vi.mocked(invoke);
const mockedOpenExternalUrl = vi.mocked(openExternalUrl);
const mockedPickLocalDirectory = vi.mocked(pickLocalDirectory);
const mockedDetectOsSystemProxy = vi.mocked(detectOsSystemProxy);
const mockedTestNetworkProxy = vi.mocked(testNetworkProxy);
const mockedSyncNetworkProxyConfig = vi.mocked(syncNetworkProxyConfig);

function makeCustomProvider(
  input: CustomProviderInput,
  id: CustomProviderId = 'custom:onboarding_relay',
): CustomProvider {
  return {
    id,
    ...input,
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('OnboardingWizard', () => {
  beforeEach(() => {
    localStorage.clear();
    resetCustomProvidersStoreForTest();
    resetProviderKeysStoreForTest();
    resetWorkspacesStoreForTest();
    useSettingsStore.setState({
      theme: 'light',
      themePreset: 'cherry-green',
      defaultModel: 'MiniMax-M2.7',
      defaultImageModel: 'gpt-image-1',
      defaultVideoModel: 'MiniMax-Hailuo-02',
      onboardingCompleted: false,
      disabledProviders: [],
      providerHiddenModels: {},
      providerCustomModels: {},
      providerBaseUrlOverrides: {},
      networkProxyMode: 'system',
      networkProxyUrl: '',
      networkNoProxy: 'localhost,127.0.0.1,korealu.top',
    });

    mockedInvoke.mockReset();
    mockedOpenExternalUrl.mockClear();
    mockedPickLocalDirectory.mockReset();
    mockedDetectOsSystemProxy.mockReset();
    mockedDetectOsSystemProxy.mockResolvedValue(null);
    mockedTestNetworkProxy.mockReset();
    mockedSyncNetworkProxyConfig.mockClear();

    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_custom_providers') return [];
      if (command === 'list_custom_provider_models') {
        return ['qwen-image-2.0', 'wan3.0-video', 'claude-sonnet-4-6', 'deepseek-v4-pro'];
      }
      if (command === 'create_custom_provider') {
        const input = (args as { input: CustomProviderInput }).input;
        return makeCustomProvider(input, 'custom:relay_1');
      }
      if (command === 'set_api_key') return undefined;
      if (command === 'get_api_key_status') {
        return { configured: true, preview: 'sk-…test', metadataKnown: true };
      }
      if (command === 'list_api_key_statuses') {
        return {
          anthropic: { configured: false, preview: null, metadataKnown: true },
          openai: { configured: false, preview: null, metadataKnown: true },
          deepseek: { configured: false, preview: null, metadataKnown: true },
          minimaxi: { configured: false, preview: null, metadataKnown: true },
        };
      }
      if (command === 'discover_local_models') {
        return [
          {
            runtime: 'ollama',
            baseUrl: 'http://127.0.0.1:11434/v1',
            available: true,
            models: ['qwen2.5-coder:14b', 'llama3.3:latest'],
          },
          {
            runtime: 'lmstudio',
            baseUrl: 'http://127.0.0.1:1234/v1',
            available: false,
            models: [],
          },
        ];
      }
      if (command === 'create_workspace') {
        const input = (args as { input: { name: string; rootPath: string } }).input;
        return {
          id: 'ws_1',
          name: input.name,
          rootPath: input.rootPath,
          approvalMode: 'ask',
          createdAt: 1,
          updatedAt: 1,
        };
      }
      if (command === 'load_workspace_context') {
        return {
          workspace: {
            id: 'ws_1',
            name: 'my-app',
            rootPath: '/Users/dev/my-app',
            approvalMode: 'ask',
            createdAt: 1,
            updatedAt: 1,
          },
          rulesFiles: [],
          gitStatus: { isRepo: true, branch: 'main', dirtyCount: 0, entries: [] },
        };
      }
      if (command === 'read_file_tree') return [];
      return undefined;
    });
  });

  it('Step 1 粘贴无 Key 分享码自动填充配置，测试连接后按模态分配对话/生图/生视频默认模型并进入 Step 2 完成工作区与外观配置', async () => {
    const onComplete = vi.fn();
    const onSkip = vi.fn();
    const onRestoreFromBackup = vi.fn();

    mockedPickLocalDirectory.mockResolvedValueOnce({
      name: 'my-app',
      rootPath: '/Users/dev/my-app',
      files: [],
      source: 'tauri',
    });

    const shareCode = encodeProviderShareCode({
      name: '团队聚合中转站',
      protocol: 'openai-compatible',
      baseUrl: 'https://relay.team.dev/v1',
      streamMode: 'auto',
      modelIds: ['gpt-4o'],
      selectedModelId: 'gpt-4o',
      supportsThinking: true,
      supportsTools: true,
    });

    render(
      <OnboardingWizard
        onComplete={onComplete}
        onSkip={onSkip}
        onRestoreFromBackup={onRestoreFromBackup}
      />,
    );

    // 粘贴分享码自动填充服务商名与地址
    fireEvent.change(screen.getByLabelText(/分享码/), {
      target: { value: shareCode },
    });
    expect(
      (screen.getByLabelText('服务商名称') as HTMLInputElement).value,
    ).toBe('团队聚合中转站');
    expect(
      (screen.getByLabelText('API 地址 (Base URL)') as HTMLInputElement).value,
    ).toBe('https://relay.team.dev/v1');

    // 输入 API Key 并点击测试连接并拉取模型
    fireEvent.change(screen.getByLabelText(/API 密钥/), {
      target: { value: 'sk-relay-personal-key' },
    });
    fireEvent.click(screen.getByRole('button', { name: '测试连接并拉取模型' }));

    // 自动分配默认对话、默认生图与默认生视频模型并进入 Step 2
    const summary = await screen.findByTestId('onboarding-connected-summary');
    expect(summary).toHaveTextContent('团队聚合中转站');
    expect(summary).toHaveTextContent('qwen-image-2.0');
    expect(summary).toHaveTextContent('wan3.0-video');

    const settingsState = useSettingsStore.getState();
    expect(settingsState.defaultModel).toContain('custom-model:relay_1:');
    expect(settingsState.defaultImageModel).toBe('qwen-image-2.0');
    expect(settingsState.defaultVideoModel).toBe('wan3.0-video');
    expect(mockedInvoke).toHaveBeenCalledWith('set_api_key', {
      provider: 'custom:relay_1',
      apiKey: 'sk-relay-personal-key',
    });

    // Step 2：绑定首个本地项目工作区 + 选择深色主题 + 选择钴蓝强调色 -> 开始使用 Claw
    fireEvent.click(screen.getByRole('button', { name: '选择本地目录' }));
    const bound = await screen.findByTestId('onboarding-bound-workspace');
    expect(bound).toHaveTextContent('my-app');
    expect(bound).toHaveTextContent('/Users/dev/my-app');

    fireEvent.click(screen.getByRole('button', { name: /深色/ }));
    expect(useSettingsStore.getState().theme).toBe('dark');

    fireEvent.click(screen.getByRole('button', { name: '工程钴蓝' }));
    expect(useSettingsStore.getState().themePreset).toBe('cobalt-blue');

    fireEvent.click(screen.getByRole('button', { name: '开始使用 Claw' }));
    expect(useSettingsStore.getState().onboardingCompleted).toBe(true);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('Step 1 支持官方平台直连（含控制台外部链接）与一步保存 Key', async () => {
    render(
      <OnboardingWizard
        onComplete={vi.fn()}
        onSkip={vi.fn()}
        onRestoreFromBackup={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /官方平台直连/ }));
    fireEvent.click(screen.getByRole('button', { name: /OpenAI/ }));

    fireEvent.click(screen.getByRole('button', { name: /前往官方控制台获取 Key/ }));
    expect(mockedOpenExternalUrl).toHaveBeenCalledWith(
      'https://platform.openai.com/api-keys',
    );

    fireEvent.change(screen.getByLabelText('OpenAI API 密钥'), {
      target: { value: 'sk-openai-direct-key' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存密钥并继续' }));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_api_key', {
        provider: 'openai',
        apiKey: 'sk-openai-direct-key',
      });
    });
    expect(useProviderKeysStore.getState().keys.openai.configured).toBe(true);
    expect(await screen.findByTestId('onboarding-connected-summary')).toHaveTextContent(
      'OpenAI',
    );
  });

  it('Step 1 支持自动探测本机 Ollama / LM Studio 并一键启用免 Key 本地对话', async () => {
    render(
      <OnboardingWizard
        onComplete={vi.fn()}
        onSkip={vi.fn()}
        onRestoreFromBackup={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /本机 Ollama/ }));

    const ollamaCard = await screen.findByTestId('onboarding-local-ollama');
    expect(await within(ollamaCard).findByText('qwen2.5-coder:14b')).toBeInTheDocument();

    fireEvent.click(
      within(ollamaCard).getByRole('button', { name: /一键启用 Ollama 本地对话/ }),
    );

    expect(await screen.findByTestId('onboarding-connected-summary')).toHaveTextContent(
      'Ollama 本地服务',
    );
    expect(mockedInvoke).toHaveBeenCalledWith(
      'create_custom_provider',
      expect.objectContaining({
        input: expect.objectContaining({
          baseUrl: 'http://127.0.0.1:11434/v1',
          protocol: 'openai-compatible',
        }),
      }),
    );
  });

  it('Step 1 底部支持「从备份 JSON 恢复配置」与「稍后再配，先逛工作台」', () => {
    const onSkip = vi.fn();
    const onRestoreFromBackup = vi.fn();

    render(
      <OnboardingWizard
        onComplete={vi.fn()}
        onSkip={onSkip}
        onRestoreFromBackup={onRestoreFromBackup}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '从备份 JSON 恢复配置' }));
    expect(onRestoreFromBackup).toHaveBeenCalledTimes(1);
    expect(useSettingsStore.getState().onboardingCompleted).toBe(true);

    useSettingsStore.setState({ onboardingCompleted: false });
    fireEvent.click(screen.getByRole('button', { name: '稍后再配，先逛工作台' }));
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(useSettingsStore.getState().onboardingCompleted).toBe(true);
  });
});

describe('Keyless Provider Share UI & DisplayGeneralPanel Network Proxy Card', () => {
  beforeEach(() => {
    localStorage.clear();
    resetCustomProvidersStoreForTest();
    resetProviderKeysStoreForTest();
    useSettingsStore.setState({
      theme: 'light',
      themePreset: 'cherry-green',
      networkProxyMode: 'system',
      networkProxyUrl: '',
      networkNoProxy: 'localhost,127.0.0.1,korealu.top',
      disabledProviders: [],
      providerHiddenModels: {},
      providerCustomModels: {},
      providerBaseUrlOverrides: {},
    });
    mockedInvoke.mockReset();
    mockedDetectOsSystemProxy.mockReset();
    mockedTestNetworkProxy.mockReset();
  });

  it('ModelProvidersPanel 自定义服务商支持一键复制无 Key 分享码并提示，AddProviderModal 支持粘贴分享码一键填充', async () => {
    const relay = makeCustomProvider(
      {
        name: 'QuWork Relay',
        protocol: 'anthropic-compatible',
        baseUrl: 'https://llm.quwork.cn',
        modelIds: ['claude-sonnet-4-6', 'qwen3.8-flash'],
        selectedModelId: 'claude-sonnet-4-6',
        supportsThinking: true,
        supportsTools: false,
        streamMode: 'stream',
      },
      'custom:quwork',
    );

    mockedInvoke.mockImplementation(async (command) => {
      if (command === 'list_custom_providers') return [relay];
      if (command === 'list_api_key_statuses') {
        return {
          anthropic: { configured: false, preview: null, metadataKnown: true },
          openai: { configured: false, preview: null, metadataKnown: true },
          deepseek: { configured: false, preview: null, metadataKnown: true },
          minimaxi: { configured: false, preview: null, metadataKnown: true },
        };
      }
      if (command === 'get_api_key_status') {
        return { configured: true, preview: 'sk-…1234', metadataKnown: true };
      }
      if (command === 'discover_local_models') return [];
      return undefined;
    });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const { unmount } = render(<ModelProvidersPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /QuWork Relay/ }));
    fireEvent.click(await screen.findByRole('button', { name: '分享模板' }));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copiedCode = writeText.mock.calls[0]?.[0] as string;
    expect(copiedCode.startsWith('claw-provider://v1/')).toBe(true);
    expect(await screen.findByTestId('provider-share-toast')).toHaveTextContent(
      '已复制无 Key 分享码，好友粘贴后仅需填写自己的密钥',
    );
    unmount();

    // 将复制的无 Key 分享码粘贴到 AddProviderModal，自动填充表单全部非敏感字段
    render(
      <AddProviderModal open onOpenChange={vi.fn()} onCreated={vi.fn()} />,
    );
    fireEvent.change(screen.getByLabelText('粘贴中转站分享码一键填充'), {
      target: { value: copiedCode },
    });

    expect(
      (screen.getByLabelText('服务商名称') as HTMLInputElement).value,
    ).toBe('QuWork Relay');
    expect(
      (screen.getByLabelText('API 地址 (Base URL)') as HTMLInputElement).value,
    ).toBe('https://llm.quwork.cn');
    expect(
      (screen.getByLabelText(/初始模型列表/) as HTMLInputElement).value,
    ).toBe('claude-sonnet-4-6, qwen3.8-flash');
    expect(screen.getByLabelText('支持深度思考')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByLabelText('支持工具调用')).toHaveAttribute(
      'aria-checked',
      'false',
    );
  });

  it('DisplayGeneralPanel 网络与全局代理卡片支持检测系统代理、切换自定义代理与连通性测试', async () => {
    mockedDetectOsSystemProxy.mockResolvedValue('http://127.0.0.1:7897');
    mockedTestNetworkProxy.mockResolvedValue({
      ok: true,
      statusCode: 200,
      latencyMs: 182,
      effectiveProxy: 'http://127.0.0.1:7897',
      message: 'ok',
    });

    render(<DisplayGeneralPanel />);

    const proxyCard = screen.getByTestId('network-proxy-card');
    expect(await within(proxyCard).findByText(/已检测到系统代理/)).toBeInTheDocument();
    expect(within(proxyCard).getByText('http://127.0.0.1:7897')).toBeInTheDocument();

    // 切换到自定义代理并输入代理地址与 NO_PROXY
    fireEvent.click(within(proxyCard).getByRole('button', { name: '自定义代理' }));
    expect(useSettingsStore.getState().networkProxyMode).toBe('custom');

    fireEvent.change(within(proxyCard).getByLabelText('自定义代理地址'), {
      target: { value: 'http://127.0.0.1:7890' },
    });
    fireEvent.change(within(proxyCard).getByLabelText('不走代理域名 (NO_PROXY)'), {
      target: { value: 'localhost,127.0.0.1,internal.corp' },
    });
    expect(useSettingsStore.getState().networkProxyUrl).toBe('http://127.0.0.1:7890');
    expect(useSettingsStore.getState().networkNoProxy).toBe(
      'localhost,127.0.0.1,internal.corp',
    );

    // 点击测试连通性展示通过徽章与延迟
    fireEvent.click(within(proxyCard).getByRole('button', { name: '测试连通性' }));
    const resultBadge = await within(proxyCard).findByTestId(
      'network-proxy-test-result',
    );
    expect(resultBadge).toHaveTextContent('✓ 连通正常 · 182ms');
    expect(mockedTestNetworkProxy).toHaveBeenCalledWith({
      mode: 'custom',
      customUrl: 'http://127.0.0.1:7890',
      noProxy: 'localhost,127.0.0.1,internal.corp',
    });

    // 切换到直连不走代理
    fireEvent.click(within(proxyCard).getByRole('button', { name: '直连不走代理' }));
    expect(useSettingsStore.getState().networkProxyMode).toBe('direct');
  });
});
