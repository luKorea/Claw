import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { DefaultModelsPanel } from '@/components/settings/DefaultModelsPanel';
import { WebSearchPanel } from '@/components/settings/WebSearchPanel';
import { DisplayGeneralPanel } from '@/components/settings/DisplayGeneralPanel';
import { DataBackupPanel } from '@/components/settings/DataBackupPanel';
import { ShortcutsPanel } from '@/components/settings/ShortcutsPanel';
import { useSettingsStore } from '@/stores/settings';
import { useConversationsStore } from '@/stores/conversations';
import { useKnowledgeStore } from '@/stores/knowledge';
import { useMemoriesStore } from '@/stores/memories';
import { usePromptsStore } from '@/stores/prompts';
import { resetCustomProvidersStoreForTest } from '@/stores/customProviders';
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

    fireEvent.change(screen.getByLabelText('自定义默认生图模型 ID'), {
      target: { value: 'flux-pro-1.1' },
    });
    expect(useSettingsStore.getState().defaultImageModel).toBe('flux-pro-1.1');

    fireEvent.change(screen.getByLabelText('自定义默认生视频模型 ID'), {
      target: { value: 'sora-2' },
    });
    expect(useSettingsStore.getState().defaultVideoModel).toBe('sora-2');

    fireEvent.click(screen.getByLabelText('默认启用思考模式'));
    expect(useSettingsStore.getState().defaultThinkingEnabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /16k/ }));
    expect(useSettingsStore.getState().defaultThinkingBudget).toBe(16384);

    fireEvent.change(screen.getByLabelText('默认思考预算 (tokens)'), {
      target: { value: '24576' },
    });
    expect(useSettingsStore.getState().defaultThinkingBudget).toBe(24576);
  });
});

describe('WebSearchPanel', () => {
  beforeEach(() => {
    useSettingsStore.setState({
      webSearchProvider: 'duckduckgo',
      webSearchApiKey: '',
      webSearchBaseUrl: '',
      webSearchMaxResults: 5,
      webFetchEnabled: true,
    });
  });

  it('支持切换搜索引擎、按需显示凭证或地址，以及调整结果数和网页阅读器', () => {
    render(<WebSearchPanel />);

    expect(screen.getByText(/DuckDuckGo 模式无需填写 API 密钥/)).toBeInTheDocument();

    // 切到 Tavily AI Search -> 显示 API Key 输入框
    fireEvent.click(screen.getByRole('button', { name: /Tavily AI Search/ }));
    expect(useSettingsStore.getState().webSearchProvider).toBe('tavily');
    fireEvent.change(screen.getByLabelText('API 密钥'), {
      target: { value: 'tvly-secret-123' },
    });
    expect(useSettingsStore.getState().webSearchApiKey).toBe('tvly-secret-123');

    // 切到 SearXNG 自建 -> 显示 Base URL 输入框
    fireEvent.click(screen.getByRole('button', { name: /SearXNG 自建/ }));
    fireEvent.change(screen.getByLabelText('SearXNG 实例地址'), {
      target: { value: 'https://searx.local' },
    });
    expect(useSettingsStore.getState().webSearchBaseUrl).toBe('https://searx.local');

    // 修改最大结果数 & 关闭 web_fetch
    fireEvent.click(screen.getByRole('button', { name: '8 条' }));
    expect(useSettingsStore.getState().webSearchMaxResults).toBe(8);

    fireEvent.click(screen.getByLabelText('启用网页正文阅读器'));
    expect(useSettingsStore.getState().webFetchEnabled).toBe(false);
  });
});

describe('DisplayGeneralPanel & ShortcutsPanel', () => {
  beforeEach(() => {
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

  it('支持切换 3 套主题预览卡、字号、密度、发送快捷键与最小化托盘', () => {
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
    mockedInvoke.mockImplementation(async (command) => {
      if (command === 'list_knowledge_bases') return [];
      if (command === 'list_memories') return [];
      if (command === 'list_custom_providers') return [];
      if (command === 'list_mcp_servers') return [];
      return undefined;
    });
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
    expect(createObjectURL).toHaveBeenCalledTimes(1);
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
    expect(createObjectURL).toHaveBeenCalledTimes(1);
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
});
