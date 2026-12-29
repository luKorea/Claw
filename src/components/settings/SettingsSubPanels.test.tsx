import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { DefaultModelsPanel } from '@/components/settings/DefaultModelsPanel';
import { WebSearchPanel } from '@/components/settings/WebSearchPanel';
import { DisplayGeneralPanel } from '@/components/settings/DisplayGeneralPanel';
import { DataBackupPanel } from '@/components/settings/DataBackupPanel';
import { ShortcutsPanel } from '@/components/settings/ShortcutsPanel';
import { useSettingsStore } from '@/stores/settings';
import { useToolsStore, DEFAULT_DISABLED_TOOLS } from '@/stores/tools';
import { useAgentsStore } from '@/stores/agents';
import { useAutomationsStore } from '@/stores/automations';
import { useConversationsStore } from '@/stores/conversations';
import { useKnowledgeStore } from '@/stores/knowledge';
import { useMemoriesStore } from '@/stores/memories';
import { usePromptsStore } from '@/stores/prompts';
import {
  resetCustomProvidersStoreForTest,
  type CustomProviderInput,
} from '@/stores/customProviders';
import { resetMcpServersStoreForTest } from '@/stores/mcpServers';
import {
  resetProviderKeysStoreForTest,
  useProviderKeysStore,
} from '@/stores/providerKeys';

const mockedInvoke = vi.mocked(invoke);

describe('DefaultModelsPanel', () => {
  beforeEach(() => {
    localStorage.clear();
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation(async (command) => {
      if (command === 'list_conversations') return [];
      if (command === 'list_custom_providers') return [];
      return undefined;
    });
    resetProviderKeysStoreForTest();
    resetCustomProvidersStoreForTest();
    useProviderKeysStore.setState({
      initialized: true,
      keys: {
        anthropic: {
          configured: true,
          preview: 'sk-…1111',
          metadataKnown: true,
          loading: false,
          saving: false,
          error: null,
        },
        openai: {
          configured: false,
          preview: null,
          metadataKnown: true,
          loading: false,
          saving: false,
          error: null,
        },
        deepseek: {
          configured: false,
          preview: null,
          metadataKnown: true,
          loading: false,
          saving: false,
          error: null,
        },
        minimaxi: {
          configured: false,
          preview: null,
          metadataKnown: true,
          loading: false,
          saving: false,
          error: null,
        },
      },
    });
    useSettingsStore.setState({
      defaultModel: 'claude-sonnet-4-6',
      defaultImageModel: 'gpt-image-1',
      defaultVideoModel: 'MiniMax-Hailuo-02',
      quickModel: '',
      translationModel: '',
      defaultThinkingEnabled: false,
      defaultThinkingBudget: 10000,
      disabledProviders: [],
      providerHiddenModels: {},
      providerCustomModels: {},
    });
  });

  it('展示 5 个角色路由卡片（含默认生图与生视频模型）并支持切换思考开关与预算预设芯片', () => {
    render(<DefaultModelsPanel />);

    expect(screen.getByText('默认助手模型')).toBeInTheDocument();
    expect(screen.getByText('话题命名与快问模型')).toBeInTheDocument();
    expect(screen.getByText('翻译与划词模型')).toBeInTheDocument();
    expect(screen.getByText('默认生图模型')).toBeInTheDocument();
    expect(screen.getByText('默认生视频模型')).toBeInTheDocument();

    // 输入过程中不向 Select 插入中间前缀，仅在失焦/回车后提交
    const imageInput = screen.getByLabelText('自定义默认生图模型 ID');
    fireEvent.change(imageInput, { target: { value: 'flux' } });
    expect(useSettingsStore.getState().defaultImageModel).toBe('gpt-image-1');
    fireEvent.change(imageInput, { target: { value: 'flux-pro-1.1' } });
    fireEvent.blur(imageInput);
    expect(useSettingsStore.getState().defaultImageModel).toBe('flux-pro-1.1');

    const videoInput = screen.getByLabelText('自定义默认生视频模型 ID');
    fireEvent.change(videoInput, { target: { value: 'sora-2' } });
    fireEvent.keyDown(videoInput, { key: 'Enter' });
    expect(useSettingsStore.getState().defaultVideoModel).toBe('sora-2');

    fireEvent.click(screen.getByLabelText('默认启用思考模式'));
    expect(useSettingsStore.getState().defaultThinkingEnabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /16k/ }));
    expect(useSettingsStore.getState().defaultThinkingBudget).toBe(16384);

    // 预算输入框允许自由键入 8 -> 80 -> 8000 不回弹，回车或失焦后 clamp 到 1024..64000
    const budgetInput = screen.getByLabelText(
      '默认思考预算 (tokens)',
    ) as HTMLInputElement;
    fireEvent.change(budgetInput, { target: { value: '8' } });
    expect(budgetInput.value).toBe('8');
    expect(useSettingsStore.getState().defaultThinkingBudget).toBe(16384);
    fireEvent.change(budgetInput, { target: { value: '8000' } });
    fireEvent.keyDown(budgetInput, { key: 'Enter' });
    expect(useSettingsStore.getState().defaultThinkingBudget).toBe(8000);

    fireEvent.change(budgetInput, { target: { value: '500' } });
    fireEvent.blur(budgetInput);
    expect(useSettingsStore.getState().defaultThinkingBudget).toBe(1024);

    fireEvent.change(budgetInput, { target: { value: '99999' } });
    fireEvent.blur(budgetInput);
    expect(useSettingsStore.getState().defaultThinkingBudget).toBe(64000);
  });
});

describe('WebSearchPanel', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation(async (command) => {
      if (command === 'get_api_key_status') {
        return { configured: false, preview: null, metadataKnown: true };
      }
      if (command === 'set_api_key' || command === 'delete_api_key') {
        return undefined;
      }
      if (command === 'web_search') {
        return [
          {
            title: 'Claw Desktop Documentation',
            url: 'https://korealu.top/ai-agent-docs/',
            snippet: 'Multi-provider AI desktop client',
          },
        ];
      }
      return undefined;
    });
    useToolsStore.setState({ disabled: [...DEFAULT_DISABLED_TOOLS] });
    useSettingsStore.setState({
      webSearchProvider: 'duckduckgo',
      webSearchApiKey: '',
      webSearchBaseUrl: '',
      webSearchMaxResults: 5,
      webFetchEnabled: true,
    });
  });

  it('支持切换搜索引擎、密钥走安全存储、真实测试搜索以及与 tools.disabled 统一联动 web_fetch', async () => {
    render(<WebSearchPanel />);

    expect(screen.getByText(/DuckDuckGo 模式无需填写 API 密钥/)).toBeInTheDocument();

    // 切到 Tavily AI Search -> 保存密钥走 set_api_key(web_search_tavily)，不写明文 localStorage
    fireEvent.click(screen.getByRole('button', { name: /Tavily AI Search/ }));
    expect(useSettingsStore.getState().webSearchProvider).toBe('tavily');
    fireEvent.change(screen.getByLabelText('API 密钥'), {
      target: { value: 'tvly-secret-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存密钥' }));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_api_key', {
        provider: 'web_search_tavily',
        apiKey: 'tvly-secret-123',
      });
    });
    expect(useSettingsStore.getState().webSearchApiKey).toBe('');

    // 切到 SearXNG 自建 -> 显示 Base URL 输入框并支持测试搜索
    fireEvent.click(screen.getByRole('button', { name: /SearXNG 自建/ }));
    fireEvent.change(screen.getByLabelText('SearXNG 实例地址'), {
      target: { value: 'https://searx.local' },
    });
    expect(useSettingsStore.getState().webSearchBaseUrl).toBe('https://searx.local');

    // 修改最大结果数并点击「测试搜索」
    fireEvent.click(screen.getByRole('button', { name: '8 条' }));
    expect(useSettingsStore.getState().webSearchMaxResults).toBe(8);

    fireEvent.click(screen.getByRole('button', { name: '测试搜索' }));
    expect(await screen.findByTestId('web-search-test-ok')).toHaveTextContent(
      /搜索正常 · \d+ms · 返回 1 条结果/,
    );
    expect(mockedInvoke).toHaveBeenCalledWith('web_search', {
      query: 'Claw AI desktop client',
      maxResults: 8,
      provider: 'searxng',
      apiKey: undefined,
      baseUrl: 'https://searx.local',
    });

    // 关闭 web_fetch 同步写入 settings.webFetchEnabled 与 tools.disabled
    fireEvent.click(screen.getByLabelText('启用网页正文阅读器'));
    expect(useSettingsStore.getState().webFetchEnabled).toBe(false);
    expect(useToolsStore.getState().disabled).toContain('web_fetch');
  });
});

describe('DisplayGeneralPanel & ShortcutsPanel', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    mockedInvoke.mockResolvedValue(undefined);
    useSettingsStore.setState({
      theme: 'light',
      themePreset: 'cherry-green',
      customCss: '',
      fontSize: 'md',
      messageDensity: 'comfortable',
      sendShortcut: 'enter',
      closeToTray: true,
    });
  });

  it('支持切换 3 套主题预览卡、字号、密度、发送快捷键与最小化托盘 IPC 同步', () => {
    render(<DisplayGeneralPanel />);

    fireEvent.click(screen.getByRole('button', { name: /深色/ }));
    expect(useSettingsStore.getState().theme).toBe('dark');

    fireEvent.click(screen.getByRole('button', { name: '大' }));
    expect(useSettingsStore.getState().fontSize).toBe('lg');

    fireEvent.click(screen.getByRole('button', { name: '紧凑' }));
    expect(useSettingsStore.getState().messageDensity).toBe('compact');

    fireEvent.click(screen.getByRole('button', { name: /⌘\+Enter 发送/ }));
    expect(useSettingsStore.getState().sendShortcut).toBe('mod+enter');

    fireEvent.click(screen.getByLabelText('关闭主窗口最小化到托盘'));
    expect(useSettingsStore.getState().closeToTray).toBe(false);
    expect(mockedInvoke).toHaveBeenCalledWith('set_close_to_tray', {
      enabled: false,
    });
  });

  it('支持选择 6 套 Cherry Studio 主题配色预设与实时应用/恢复自定义 CSS', () => {
    render(<DisplayGeneralPanel />);

    // 默认选中 Cherry 翡翠绿并标有默认徽标
    const defaultSwatch = screen.getByRole('button', { name: /Cherry 翡翠绿/ });
    expect(defaultSwatch).toHaveAttribute('aria-pressed', 'true');
    expect(defaultSwatch).toHaveTextContent('默认');

    // 其余 5 套预设全部可见并可切换
    expect(screen.getByRole('button', { name: /樱桃绯红/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /极简石墨/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /工程钴蓝/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /暖陶橙/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /静谧紫/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /樱桃绯红/ }));
    expect(useSettingsStore.getState().themePreset).toBe('cherry-crimson');
    expect(screen.getByRole('button', { name: /樱桃绯红/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    fireEvent.click(screen.getByRole('button', { name: /极简石墨/ }));
    expect(useSettingsStore.getState().themePreset).toBe('graphite');

    // Cherry Studio 变量提示栏展示完整
    expect(screen.getByText('--color-primary')).toBeInTheDocument();
    expect(screen.getByText('--color-background')).toBeInTheDocument();
    expect(screen.getByText('body[theme-mode="dark"]')).toBeInTheDocument();

    // 输入自定义 CSS 并点击应用样式
    const cssInput = screen.getByLabelText('自定义 CSS');
    const customSnippet =
      'body[theme-mode="dark"] { --color-primary: #ff4d4f; }';
    fireEvent.change(cssInput, { target: { value: customSnippet } });
    fireEvent.click(screen.getByRole('button', { name: '应用样式' }));
    expect(useSettingsStore.getState().customCss).toBe(customSnippet);

    // 点击恢复默认清空编辑器与 store
    fireEvent.click(screen.getByRole('button', { name: '恢复默认' }));
    expect(useSettingsStore.getState().customCss).toBe('');
    expect(cssInput).toHaveValue('');
  });

  it('ShortcutsPanel 跟随当前发送快捷键动态展示按键说明', () => {
    useSettingsStore.setState({ sendShortcut: 'mod+enter' });
    render(<ShortcutsPanel />);

    expect(screen.getByText('全局导航与窗口')).toBeInTheDocument();
    expect(screen.getByText(/当前模式为 ⌘\+Enter 发送/)).toBeInTheDocument();
  });
});

describe('DataBackupPanel', () => {
  beforeEach(() => {
    resetCustomProvidersStoreForTest();
    resetMcpServersStoreForTest();
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_knowledge_bases') return [];
      if (command === 'list_memories') return [];
      if (command === 'list_custom_providers') return [];
      if (command === 'list_mcp_servers') return [];
      if (command === 'list_agent_profiles') return [];
      if (command === 'list_automations') return [];
      if (command === 'list_automation_runs') return [];
      if (command === 'create_custom_provider') {
        const input = (args as { input: CustomProviderInput }).input;
        return {
          id: 'custom:remapped_uuid',
          ...input,
          enabled: true,
          createdAt: 1,
          updatedAt: 1,
        };
      }
      if (command === 'update_custom_provider') {
        const { id, patch } = args as {
          id: string;
          patch: Record<string, unknown>;
        };
        return {
          id,
          name: 'Relay',
          protocol: 'openai-compatible',
          baseUrl: 'https://llm.quwork.cn',
          modelIds: ['qwen3.8-flash'],
          selectedModelId: 'qwen3.8-flash',
          supportsThinking: true,
          supportsTools: true,
          streamMode: 'auto',
          enabled: true,
          createdAt: 1,
          updatedAt: 2,
          ...patch,
        };
      }
      if (command === 'create_mcp_server') {
        const input = (args as { input: Record<string, unknown> }).input;
        return {
          id: 'mcp_restored',
          ...input,
          envKeys: [],
          status: {
            serverId: 'mcp_restored',
            phase: 'not_tested',
            supportsTools: false,
            toolCount: 0,
          },
          tools: [],
          createdAt: 1,
          updatedAt: 1,
        };
      }
      if (command === 'create_prompt_preset') {
        const input = (args as { input: { name: string; content: string } }).input;
        return {
          id: 'prompt_restored',
          name: input.name,
          content: input.content,
          builtin: 0,
          created_at: 1,
        };
      }
      return undefined;
    });
    useAgentsStore.setState({ profiles: [], hydrated: true });
    useAutomationsStore.setState({ tasks: [], runs: [], hydrated: true });
    useConversationsStore.setState({
      list: [
        {
          id: 'c1',
          title: 'Test',
          model: 'claude-sonnet-4-6',
          system_prompt: null,
          thinking_enabled: 0,
          thinking_budget: 10000,
          created_at: 1,
          updated_at: 1,
        },
      ],
      currentId: 'c1',
      loading: false,
    });
    useKnowledgeStore.setState({ knowledgeBases: [], hydrated: true });
    useMemoriesStore.setState({ memories: [], hydrated: true });
    usePromptsStore.setState({
      list: [{ id: 'p1', name: '通用助手', content: 'hi', builtin: 1, created_at: 1 }],
    });
    useSettingsStore.setState({
      theme: 'light',
      themePreset: 'cherry-green',
      customCss: '',
      defaultImageModel: 'gpt-image-1',
      defaultVideoModel: 'MiniMax-Hailuo-02',
      webSearchProvider: 'duckduckgo',
      webSearchMaxResults: 5,
      fontSize: 'md',
    });
  });

  it('展示实时数据统计并支持一键导出 JSON 备份与从 JSON 恢复偏好', async () => {
    const createObjectURL = vi.fn(() => 'blob:claw-backup');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL,
      revokeObjectURL,
    });

    render(<DataBackupPanel />);

    expect(screen.getByText('本地会话')).toBeInTheDocument();
    expect(screen.getByText('提示词预设')).toBeInTheDocument();

    // 导出 JSON
    fireEvent.click(screen.getByRole('button', { name: '导出 JSON 备份' }));
    await waitFor(() => {
      expect(createObjectURL).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(/已导出配置备份文件/)).toBeInTheDocument();

    // 导入 JSON 恢复设置（含 disabledProviders / providerHiddenModels / providerCustomModels 无损恢复）
    const backupJson = JSON.stringify({
      schemaVersion: 2,
      settings: {
        theme: 'dark',
        webSearchProvider: 'brave',
        webSearchMaxResults: 10,
        fontSize: 'lg',
        disabledProviders: ['minimaxi'],
        providerHiddenModels: { openai: ['gpt-4o-mini'] },
        providerCustomModels: { openai: ['gpt-5-pro'] },
      },
    });
    const file = new File([backupJson], 'backup.json', {
      type: 'application/json',
    });
    Object.defineProperty(file, 'text', {
      value: () => Promise.resolve(backupJson),
    });

    const fileInput = screen.getByLabelText('选择 JSON 备份文件');
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      const s = useSettingsStore.getState();
      expect(s.theme).toBe('dark');
      expect(s.webSearchProvider).toBe('brave');
      expect(s.webSearchMaxResults).toBe(10);
      expect(s.fontSize).toBe('lg');
      expect(s.disabledProviders).toEqual(['minimaxi']);
      expect(s.providerHiddenModels).toEqual({ openai: ['gpt-4o-mini'] });
      expect(s.providerCustomModels).toEqual({ openai: ['gpt-5-pro'] });
    });
    expect(await screen.findByText(/备份恢复成功/)).toBeInTheDocument();

    vi.unstubAllGlobals();
  });

  it('导出与导入 JSON 备份完整保留并恢复 themePreset、customCss、defaultImageModel 与 defaultVideoModel', async () => {
    let exportedBlob: Blob | null = null;
    const createObjectURL = vi.fn((blob: Blob) => {
      exportedBlob = blob;
      return 'blob:claw-backup-full';
    });
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL,
      revokeObjectURL,
    });

    const expectedCss = 'body[theme-mode="dark"] { --color-primary: #3b82f6; }';
    useSettingsStore.setState({
      themePreset: 'cobalt-blue',
      customCss: expectedCss,
      defaultImageModel: 'flux-pro-1.1',
      defaultVideoModel: 'sora-2',
    });

    render(<DataBackupPanel />);

    fireEvent.click(screen.getByRole('button', { name: '导出 JSON 备份' }));
    await waitFor(() => {
      expect(createObjectURL).toHaveBeenCalledTimes(1);
    });
    expect(exportedBlob).not.toBeNull();

    const exportedText = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(reader.error ?? new Error('Failed to read blob'));
      reader.readAsText(exportedBlob!);
    });
    const exportedPayload = JSON.parse(exportedText) as {
      settings: Record<string, unknown>;
    };
    expect(exportedPayload.settings.themePreset).toBe('cobalt-blue');
    expect(exportedPayload.settings.customCss).toBe(expectedCss);
    expect(exportedPayload.settings.defaultImageModel).toBe('flux-pro-1.1');
    expect(exportedPayload.settings.defaultVideoModel).toBe('sora-2');

    // 先将 store 改回其他值，再通过导入导出内容验证完整恢复
    useSettingsStore.setState({
      themePreset: 'cherry-green',
      customCss: '',
      defaultImageModel: 'gpt-image-1',
      defaultVideoModel: 'MiniMax-Hailuo-02',
    });

    const file = new File([exportedText], 'backup-full.json', {
      type: 'application/json',
    });
    Object.defineProperty(file, 'text', {
      value: () => Promise.resolve(exportedText),
    });

    const fileInput = screen.getByLabelText('选择 JSON 备份文件');
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      const s = useSettingsStore.getState();
      expect(s.themePreset).toBe('cobalt-blue');
      expect(s.customCss).toBe(expectedCss);
      expect(s.defaultImageModel).toBe('flux-pro-1.1');
      expect(s.defaultVideoModel).toBe('sora-2');
    });

    // 验证旧版备份缺失这些字段或包含非法值时保持向后兼容，不破坏现有设置
    const legacyBackup = JSON.stringify({
      schemaVersion: 2,
      settings: {
        theme: 'light',
        themePreset: 'invalid-preset',
        defaultImageModel: '   ',
        defaultVideoModel: '',
      },
    });
    const legacyFile = new File([legacyBackup], 'backup-legacy.json', {
      type: 'application/json',
    });
    Object.defineProperty(legacyFile, 'text', {
      value: () => Promise.resolve(legacyBackup),
    });
    fireEvent.change(fileInput, { target: { files: [legacyFile] } });

    await waitFor(() => {
      const s = useSettingsStore.getState();
      expect(s.themePreset).toBe('cobalt-blue');
      expect(s.customCss).toBe(expectedCss);
      expect(s.defaultImageModel).toBe('flux-pro-1.1');
      expect(s.defaultVideoModel).toBe('sora-2');
    });

    vi.unstubAllGlobals();
  });

  it('两阶段导入自动重映射旧 custom:* UUID 至新 UUID、还原 enabled 状态，并完整恢复 mcpServers 与 prompts', async () => {
    render(<DataBackupPanel />);

    const backupJson = JSON.stringify({
      schemaVersion: 2,
      settings: {
        theme: 'light',
        defaultModel: 'custom-model:old_uuid:qwen3.8-flash',
        quickModel: 'custom-model:old_uuid:qwen3.8-flash',
        translationModel: 'custom-model:old_uuid:qwen3.8-flash',
        disabledProviders: ['custom:old_uuid'],
      },
      customProviders: [
        {
          id: 'custom:old_uuid',
          name: 'Relay',
          protocol: 'openai-compatible',
          baseUrl: 'https://llm.quwork.cn',
          modelIds: ['qwen3.8-flash'],
          selectedModelId: 'qwen3.8-flash',
          supportsThinking: true,
          supportsTools: true,
          streamMode: 'auto',
          enabled: false,
        },
      ],
      mcpServers: [
        {
          name: 'Context7',
          transport: 'streamable-http',
          command: '',
          args: [],
          url: 'https://mcp.context7.com/mcp',
          enabled: true,
        },
      ],
      prompts: [
        { name: '通用助手', content: 'builtin', builtin: 1 },
        { name: '架构评审专家', content: '你是资深架构师', builtin: 0 },
      ],
    });

    const file = new File([backupJson], 'backup-two-phase.json', {
      type: 'application/json',
    });
    Object.defineProperty(file, 'text', {
      value: () => Promise.resolve(backupJson),
    });

    const fileInput = screen.getByLabelText('选择 JSON 备份文件');
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      const s = useSettingsStore.getState();
      expect(s.defaultModel).toBe('custom-model:remapped_uuid:qwen3.8-flash');
      expect(s.quickModel).toBe('custom-model:remapped_uuid:qwen3.8-flash');
      expect(s.translationModel).toBe('custom-model:remapped_uuid:qwen3.8-flash');
      expect(s.disabledProviders).toContain('custom:remapped_uuid');
    });

    // 还原 enabled: false、MCP 与自定义提示词
    expect(mockedInvoke).toHaveBeenCalledWith('update_custom_provider', {
      id: 'custom:remapped_uuid',
      patch: { enabled: false },
    });
    expect(mockedInvoke).toHaveBeenCalledWith(
      'create_mcp_server',
      expect.objectContaining({
        input: expect.objectContaining({
          name: 'Context7',
          transport: 'streamable-http',
          url: 'https://mcp.context7.com/mcp',
        }),
      }),
    );
    expect(mockedInvoke).toHaveBeenCalledWith('create_prompt_preset', {
      input: {
        name: '架构评审专家',
        content: '你是资深架构师',
        builtin: false,
      },
    });
    expect(await screen.findByText(/1 个自定义服务商.*1 个 MCP 服务.*1 条提示词/)).toBeInTheDocument();
  });
});
