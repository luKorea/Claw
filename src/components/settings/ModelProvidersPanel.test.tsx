import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { ModelProvidersPanel } from '@/components/settings/ModelProvidersPanel';
import {
  inferModelEntry,
  inferModelModality,
} from '@/components/settings/providerCatalog';
import {
  resetCustomProvidersStoreForTest,
  useCustomProvidersStore,
  type CustomProvider,
  type CustomProviderInput,
} from '@/stores/customProviders';
import {
  resetProviderKeysStoreForTest,
  useProviderKeysStore,
} from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import { useModelsStore } from '@/stores/models';
import type { CustomProviderId } from '@/types/providers';

const mockedInvoke = vi.mocked(invoke);

function makeCustomProvider(
  input: CustomProviderInput,
  id: CustomProviderId = 'custom:siliconflow',
): CustomProvider {
  return {
    id,
    ...input,
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
  };
}

function setupDefaultMocks() {
  const configuredKeys = new Set<string>(['anthropic']);

  mockedInvoke.mockImplementation(async (command, args) => {
    if (command === 'list_api_key_statuses') {
      return {
        anthropic: {
          configured: configuredKeys.has('anthropic'),
          preview: configuredKeys.has('anthropic') ? 'sk-…1234' : null,
          metadataKnown: true,
        },
        openai: {
          configured: configuredKeys.has('openai'),
          preview: configuredKeys.has('openai') ? 'sk-…live' : null,
          metadataKnown: true,
        },
        deepseek: {
          configured: configuredKeys.has('deepseek'),
          preview: configuredKeys.has('deepseek') ? 'sk-…deep' : null,
          metadataKnown: true,
        },
        minimaxi: {
          configured: configuredKeys.has('minimaxi'),
          preview: configuredKeys.has('minimaxi') ? 'sk-cp-…mini' : null,
          metadataKnown: true,
        },
      };
    }
    if (command === 'get_api_key_status') {
      const provider = (args as { provider: string }).provider;
      const isConfigured = configuredKeys.has(provider);
      return {
        configured: isConfigured,
        preview: isConfigured ? 'sk-…1234' : null,
        metadataKnown: true,
      };
    }
    if (command === 'get_api_key') {
      return 'sk-test-saved-key';
    }
    if (command === 'set_api_key') {
      const provider = (args as { provider: string }).provider;
      configuredKeys.add(provider);
      return undefined;
    }
    if (command === 'list_custom_providers') {
      return [];
    }
    if (command === 'create_custom_provider') {
      const input = (args as { input: CustomProviderInput & { id?: CustomProviderId } })
        .input;
      return makeCustomProvider(input, input.id ?? 'custom:new_provider');
    }
    if (command === 'update_custom_provider') {
      const { id, patch } = args as {
        id: CustomProviderId;
        patch: Partial<CustomProviderInput> & { enabled?: boolean };
      };
      const current = useCustomProvidersStore
        .getState()
        .providers.find((p) => p.id === id);
      return current ? { ...current, ...patch, updatedAt: current.updatedAt + 1 } : null;
    }
    if (command === 'discover_local_models') {
      return [
        {
          runtime: 'ollama',
          baseUrl: 'http://127.0.0.1:11434/v1',
          available: true,
          models: ['qwen2.5-coder:14b', 'llama3.3:latest'],
        },
      ];
    }
    if (command === 'list_provider_models') {
      return ['gpt-5', 'gpt-4o', 'o3-mini'];
    }
    if (command === 'test_custom_provider_chat') {
      return {
        endpoint: 'https://api.anthropic.com/v1/messages',
        protocol: 'anthropic-compatible',
        streamMode: 'auto',
        hasText: true,
        hasThinking: false,
        preview: 'OK',
      };
    }
    return undefined;
  });
}

describe('ModelProvidersPanel', () => {
  beforeEach(() => {
    localStorage.clear();
    resetCustomProvidersStoreForTest();
    resetProviderKeysStoreForTest();
    useSettingsStore.setState({
      disabledProviders: [],
      providerHiddenModels: {},
      providerCustomModels: {},
      providerBaseUrlOverrides: {},
      defaultModel: 'claude-sonnet-4-6',
      defaultImageModel: 'gpt-image-1',
      defaultVideoModel: 'MiniMax-Hailuo-02',
    });
    useModelsStore.getState().reset('anthropic');
    useModelsStore.getState().reset('openai');
    useModelsStore.getState().reset('deepseek');
    useModelsStore.getState().reset('minimaxi');
    mockedInvoke.mockReset();
    setupDefaultMocks();
  });

  it('左侧展示统一模型服务列表（内置 + 本地探测）并支持切换右侧详情与实时端点预览', async () => {
    render(<ModelProvidersPanel />);

    // Anthropic 默认选中并显示 ON 徽章与 /v1/messages 预览
    expect(await screen.findByText('ON')).toBeInTheDocument();
    expect(screen.getByTestId('endpoint-preview')).toHaveTextContent(
      'https://api.anthropic.com/v1/messages',
    );

    // 切换到 OpenAI
    fireEvent.click(screen.getByRole('button', { name: /OpenAI/ }));
    expect(screen.getByTestId('endpoint-preview')).toHaveTextContent(
      'https://api.openai.com/v1/chat/completions',
    );

    // 修改镜像 Base URL 后实时更新端点预览
    fireEvent.change(screen.getByLabelText('OpenAI API 地址'), {
      target: { value: 'https://proxy.example.com/v1' },
    });
    expect(screen.getByTestId('endpoint-preview')).toHaveTextContent(
      'https://proxy.example.com/v1/chat/completions',
    );
    expect(useSettingsStore.getState().providerBaseUrlOverrides.openai).toBe(
      'https://proxy.example.com/v1',
    );
  });

  it('支持保存 API Key 并点击检测展示实时延迟通过徽章', async () => {
    render(<ModelProvidersPanel />);

    fireEvent.click(await screen.findByRole('button', { name: /OpenAI/ }));

    fireEvent.change(screen.getByLabelText('OpenAI API 密钥'), {
      target: { value: 'sk-proj-live-key' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_api_key', {
        provider: 'openai',
        apiKey: 'sk-proj-live-key',
      });
      expect(useProviderKeysStore.getState().keys.openai.configured).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: '检测' }));

    const okBadge = await screen.findByTestId('connectivity-ok-badge');
    expect(okBadge).toHaveTextContent(/✓ 连接正常 · \d+ms/);
  });

  it('支持通过「管理」弹窗按能力筛选并一键增删模型', async () => {
    render(<ModelProvidersPanel />);

    // 先移除一个 Anthropic 模型，再在管理弹窗中重新加入
    fireEvent.click(
      await screen.findByLabelText('移除模型 claude-haiku-4-5-20251001'),
    );
    expect(
      useSettingsStore.getState().providerHiddenModels.anthropic,
    ).toContain('claude-haiku-4-5-20251001');

    fireEvent.click(screen.getByRole('button', { name: '管理' }));
    const modal = await screen.findByTestId('manage-models-modal');

    // 点击「推理」筛选
    fireEvent.click(within(modal).getByRole('button', { name: '推理' }));
    expect(within(modal).getByText('Claude Opus 4.6')).toBeInTheDocument();
    expect(within(modal).queryByText('Claude Haiku 4.5')).not.toBeInTheDocument();

    // 搜索无结果时展示「重置筛选」按钮，一键清空搜索词并切回「全部」
    const searchInput = within(modal).getByPlaceholderText('搜索模型 ID 或系列名称…');
    fireEvent.change(searchInput, { target: { value: 'definitely-no-match' } });
    expect(within(modal).getByText('当前筛选条件下没有匹配的模型')).toBeInTheDocument();
    fireEvent.click(within(modal).getByRole('button', { name: '重置筛选' }));
    expect((searchInput as HTMLInputElement).value).toBe('');
    expect(within(modal).getByText('Claude Haiku 4.5')).toBeInTheDocument();

    // 点击绿色 + 恢复 claude-haiku-4-5-20251001
    fireEvent.click(
      within(modal).getByLabelText('添加模型 claude-haiku-4-5-20251001'),
    );

    expect(
      useSettingsStore.getState().providerHiddenModels.anthropic ?? [],
    ).not.toContain('claude-haiku-4-5-20251001');
  });

  it('支持点击底部「+ 添加」使用 Cherry Studio 快捷预设两步创建并自动选中服务商', async () => {
    render(<ModelProvidersPanel />);

    fireEvent.click(screen.getByRole('button', { name: '添加' }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.click(within(dialog).getByRole('button', { name: /硅基流动 SiliconFlow/ }));
    expect(
      (within(dialog).getByLabelText('API 地址 (Base URL)') as HTMLInputElement).value,
    ).toBe('https://api.siliconflow.cn/v1');

    fireEvent.click(within(dialog).getByRole('button', { name: '创建并配置' }));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'create_custom_provider',
        expect.objectContaining({
          input: expect.objectContaining({
            name: '硅基流动 SiliconFlow',
            baseUrl: 'https://api.siliconflow.cn/v1',
            protocol: 'openai-compatible',
          }),
        }),
      );
    });

    // 自动选中新创建的服务商
    expect(await screen.findByRole('heading', { name: '硅基流动 SiliconFlow' })).toBeInTheDocument();
  });

  it('自动探测 Ollama 本地运行时并支持一键启用本地服务', async () => {
    render(<ModelProvidersPanel />);

    expect(await screen.findByText('本地 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Ollama/ }));

    expect(await screen.findByText('qwen2.5-coder:14b')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '一键启用本地服务' }));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith(
        'create_custom_provider',
        expect.objectContaining({
          input: expect.objectContaining({
            name: 'Ollama 本地服务',
            baseUrl: 'http://127.0.0.1:11434/v1',
          }),
        }),
      );
    });
  });

  it('顶部总开关可停用与重新启用内置服务商', async () => {
    render(<ModelProvidersPanel />);

    const masterSwitch = await screen.findByLabelText('启用服务商 Anthropic');
    fireEvent.click(masterSwitch);
    expect(useSettingsStore.getState().disabledProviders).toContain('anthropic');

    fireEvent.click(masterSwitch);
    expect(useSettingsStore.getState().disabledProviders).not.toContain('anthropic');
  });

  it('自定义服务商占位模型 gpt-4o 返回无可用渠道时，点击检测自动拉取 /v1/models 并自愈同步真实可用模型', async () => {
    const rrzProvider = makeCustomProvider(
      {
        name: 'RRZ',
        protocol: 'anthropic-compatible',
        baseUrl: 'https://llm.quwork.cn',
        modelIds: ['gpt-4o'],
        selectedModelId: 'gpt-4o',
        supportsThinking: false,
        supportsTools: true,
        streamMode: 'auto',
      },
      'custom:rrz',
    );

    const prevImpl = mockedInvoke.getMockImplementation();
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_custom_providers') {
        return [rrzProvider];
      }
      if (command === 'get_api_key_status') {
        const provider = (args as { provider: string }).provider;
        if (provider === 'custom:rrz') {
          return { configured: true, preview: 'DS4...5828', metadataKnown: true };
        }
      }
      if (command === 'list_custom_provider_models') {
        return ['qwen-image-2.0', 'wan3.0-video', 'qwen3.8-flash', 'deepseek-v4-flash'];
      }
      if (command === 'test_custom_provider_chat') {
        const input = (args as { input: { model: string } }).input;
        if (input.model === 'gpt-4o') {
          throw new Error(
            'Custom provider chat HTTP 503 (https://llm.quwork.cn/v1/messages): {"error":{"code":"model_not_found","message":"分组 下模型 gpt-4o 无可用渠道（distributor）","type":"new_api_error"}}',
          );
        }
        if (input.model === 'qwen3.8-flash') {
          return {
            endpoint: 'https://llm.quwork.cn/v1/messages',
            protocol: 'anthropic-compatible',
            streamMode: 'auto',
            hasText: true,
            hasThinking: false,
            preview: 'OK',
          };
        }
      }
      return prevImpl ? prevImpl(command, args) : undefined;
    });

    render(<ModelProvidersPanel />);

    // 选中左侧自定义服务商 RRZ
    fireEvent.click(await screen.findByRole('button', { name: /RRZ/ }));
    expect(await screen.findByRole('heading', { name: 'RRZ' })).toBeInTheDocument();

    // 点击检测 -> 应自动拉取模型目录、跳过生图/生视频模型、用 qwen3.8-flash 探测通过并替换占位模型
    fireEvent.click(screen.getByRole('button', { name: '检测' }));

    const okBadge = await screen.findByTestId('connectivity-ok-badge');
    expect(okBadge).toHaveTextContent(/✓ 连接正常/);
    expect(okBadge).toHaveTextContent(/qwen3\.8-flash/);

    await waitFor(() => {
      const updated = useCustomProvidersStore
        .getState()
        .providers.find((p) => p.id === 'custom:rrz');
      expect(updated?.selectedModelId).toBe('qwen3.8-flash');
      expect(updated?.modelIds).toContain('qwen3.8-flash');
      expect(updated?.modelIds).not.toContain('gpt-4o');
    });

    // 支持对模型列表中的单个模型执行独立检测
    fireEvent.click(await screen.findByLabelText('检测模型 qwen3.8-flash'));
    await waitFor(() => {
      expect(screen.getAllByText(/✓ \d+ms/).length).toBeGreaterThanOrEqual(1);
    });
  });

  it('按模型模态展示生图/生视频/向量/语音徽章，隐藏非对话探测按钮并支持一键设为默认生图/生视频模型', async () => {
    const quworkProvider = makeCustomProvider(
      {
        name: 'QuWork',
        protocol: 'openai-compatible',
        baseUrl: 'https://llm.quwork.cn',
        modelIds: [
          'qwen-image-2.0',
          'wan3.0-video',
          'qwen3.8-flash',
          'text-embedding-3-large',
          'whisper-1',
        ],
        selectedModelId: 'qwen3.8-flash',
        supportsThinking: false,
        supportsTools: true,
        streamMode: 'auto',
      },
      'custom:quwork',
    );

    const prevImpl = mockedInvoke.getMockImplementation();
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_custom_providers') {
        return [quworkProvider];
      }
      if (command === 'get_api_key_status') {
        const provider = (args as { provider: string }).provider;
        if (provider === 'custom:quwork') {
          return { configured: true, preview: 'sk-…work', metadataKnown: true };
        }
      }
      if (command === 'list_custom_provider_models') {
        return quworkProvider.modelIds;
      }
      return prevImpl ? prevImpl(command, args) : undefined;
    });

    render(<ModelProvidersPanel />);

    fireEvent.click(await screen.findByRole('button', { name: /QuWork/ }));
    expect(await screen.findByRole('heading', { name: 'QuWork' })).toBeInTheDocument();

    // 1. qwen-image-2.0：展示「生图」，绝不展示「工具」或聊天探测按钮，点击「设为默认生图」更新 defaultImageModel
    const imageRow = await screen.findByTestId('model-row-qwen-image-2.0');
    expect(within(imageRow).getByText('生图')).toBeInTheDocument();
    expect(within(imageRow).queryByText('工具')).not.toBeInTheDocument();
    expect(within(imageRow).queryByLabelText('检测模型 qwen-image-2.0')).not.toBeInTheDocument();
    fireEvent.click(within(imageRow).getByRole('button', { name: '设为默认生图' }));
    expect(useSettingsStore.getState().defaultImageModel).toBe('qwen-image-2.0');
    expect(within(imageRow).getByText('默认生图')).toBeInTheDocument();

    // 2. wan3.0-video：展示「生视频」，绝不展示「工具」或聊天探测按钮，点击「设为默认生视频」更新 defaultVideoModel
    const videoRow = screen.getByTestId('model-row-wan3.0-video');
    expect(within(videoRow).getByText('生视频')).toBeInTheDocument();
    expect(within(videoRow).queryByText('工具')).not.toBeInTheDocument();
    expect(within(videoRow).queryByLabelText('检测模型 wan3.0-video')).not.toBeInTheDocument();
    fireEvent.click(within(videoRow).getByRole('button', { name: '设为默认生视频' }));
    expect(useSettingsStore.getState().defaultVideoModel).toBe('wan3.0-video');
    expect(within(videoRow).getByText('默认生视频')).toBeInTheDocument();

    // 3. 向量 & 语音模型：展示对应模态徽章，不展示聊天探测按钮或「设为默认」按钮
    const embedRow = screen.getByTestId('model-row-text-embedding-3-large');
    expect(within(embedRow).getByText('向量')).toBeInTheDocument();
    expect(within(embedRow).queryByText('工具')).not.toBeInTheDocument();
    expect(within(embedRow).queryByRole('button', { name: /设为默认/ })).not.toBeInTheDocument();

    const audioRow = screen.getByTestId('model-row-whisper-1');
    expect(within(audioRow).getByText('语音')).toBeInTheDocument();
    expect(within(audioRow).queryByText('工具')).not.toBeInTheDocument();
    expect(within(audioRow).queryByRole('button', { name: /设为默认/ })).not.toBeInTheDocument();

    // 4. 对话模型 qwen3.8-flash 仍保留「工具」与单模型探测能力
    const chatRow = screen.getByTestId('model-row-qwen3.8-flash');
    expect(within(chatRow).getByText('工具')).toBeInTheDocument();
    expect(within(chatRow).getByLabelText('检测模型 qwen3.8-flash')).toBeInTheDocument();
    expect(within(chatRow).getByRole('button', { name: '设为默认' })).toBeInTheDocument();

    // 5. Card 1 检测模型选择器自动过滤掉生图/生视频等非对话模型，默认选中 qwen3.8-flash
    const probeSelect = screen.getByRole('combobox', { name: '选择检测模型' });
    expect(probeSelect).toHaveTextContent('qwen3.8-flash');

    // 6. 管理弹窗支持「生图」「生视频」筛选芯片
    fireEvent.click(screen.getByRole('button', { name: '管理' }));
    const modal = await screen.findByTestId('manage-models-modal');
    fireEvent.click(within(modal).getByRole('button', { name: '生图' }));
    expect(within(modal).getByText('qwen-image-2.0')).toBeInTheDocument();
    expect(within(modal).queryByText('wan3.0-video')).not.toBeInTheDocument();
    expect(within(modal).queryByText('qwen3.8-flash')).not.toBeInTheDocument();

    fireEvent.click(within(modal).getByRole('button', { name: '生视频' }));
    expect(within(modal).getByText('wan3.0-video')).toBeInTheDocument();
    expect(within(modal).queryByText('qwen-image-2.0')).not.toBeInTheDocument();
  });

  it('inferModelModality 与 inferModelEntry 精准区分五大模态并屏蔽非对话模型的工具/推理/视觉标记', () => {
    const cases: Array<[string, ReturnType<typeof inferModelModality>]> = [
      ['sora-2', 'video'],
      ['veo-3', 'video'],
      ['kling-v2', 'video'],
      ['MiniMax-Hailuo-02', 'video'],
      ['wan3.0-video', 'video'],
      ['wan2.6-t2v', 'video'],
      ['wan2.1-i2v-14b', 'video'],
      ['runway-gen4', 'video'],
      ['luma-ray-2', 'video'],
      ['pika-2.0', 'video'],
      ['seedance-1.0', 'video'],
      ['vidu-2.0', 'video'],
      ['cogvideox-5b', 'video'],
      ['minimax-video-01', 'video'],
      ['qwen-image-2.0', 'image'],
      ['gpt-image-1', 'image'],
      ['dall-e-3', 'image'],
      ['flux-pro-1.1', 'image'],
      ['midjourney-v6', 'image'],
      ['ideogram-3.0', 'image'],
      ['recraft-v3', 'image'],
      ['seedream-3.0', 'image'],
      ['Kwai-Kolors/Kolors', 'image'],
      ['sdxl-turbo', 'image'],
      ['sd3.5-large', 'image'],
      ['stable-diffusion-3.5', 'image'],
      ['imagen-3', 'image'],
      ['image-01', 'image'],
      ['wanx-t2i-turbo', 'image'],
      ['qwen-i2i', 'image'],
      ['text-embedding-3-large', 'embedding'],
      ['BAAI/bge-m3', 'embedding'],
      ['intfloat/e5-large-v2', 'embedding'],
      ['bge-reranker-v2-m3', 'embedding'],
      ['tts-1-hd', 'audio'],
      ['whisper-1', 'audio'],
      ['speech-01-turbo', 'audio'],
      ['gpt-4o-audio-preview', 'audio'],
      ['music-01', 'audio'],
      ['suno-v4', 'audio'],
      ['udio-v1.5', 'audio'],
      ['gpt-4o-transcribe', 'audio'],
      ['qwen3.8-flash', 'chat'],
      ['deepseek-v4-flash', 'chat'],
      ['kimi-k2.5', 'chat'],
      ['qwen-vl-max', 'chat'],
      ['claude-sonnet-4-6', 'chat'],
      ['gpt-4o', 'chat'],
      ['gpt-5', 'chat'],
    ];

    for (const [modelId, expected] of cases) {
      expect(inferModelModality(modelId), modelId).toBe(expected);
      const entry = inferModelEntry(modelId, {
        supportsThinking: true,
        supportsTools: true,
      });
      expect(entry.modality, modelId).toBe(expected);
      if (expected !== 'chat') {
        expect(entry.supportsThinking, modelId).toBe(false);
        expect(entry.supportsVision, modelId).toBe(false);
        expect(entry.supportsTools, modelId).toBe(false);
      }
    }
  });

  it('内置平台填写镜像 Base URL 覆盖后，检测连接与拉取模型均走 list_custom_provider_models 而非官方硬编码地址', async () => {
    const prevImpl = mockedInvoke.getMockImplementation();
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_custom_provider_models') {
        return ['deepseek-v4-pro', 'deepseek-chat'];
      }
      return prevImpl ? prevImpl(command, args) : undefined;
    });

    render(<ModelProvidersPanel />);

    fireEvent.click(await screen.findByRole('button', { name: /DeepSeek/ }));
    fireEvent.change(screen.getByLabelText('DeepSeek API 地址'), {
      target: { value: 'https://relay.example.com/v1' },
    });
    fireEvent.change(screen.getByLabelText('DeepSeek API 密钥'), {
      target: { value: 'sk-relay-key' },
    });

    // 1. 点击检测 -> 必须走 list_custom_provider_models + 覆盖地址，绝不调用 list_provider_models
    fireEvent.click(screen.getByRole('button', { name: '检测' }));
    const okBadge = await screen.findByTestId('connectivity-ok-badge');
    expect(okBadge).toHaveTextContent('已获取 2 个模型');
    expect(mockedInvoke).toHaveBeenCalledWith('list_custom_provider_models', {
      input: {
        protocol: 'openai-compatible',
        baseUrl: 'https://relay.example.com/v1',
        apiKey: 'sk-relay-key',
      },
    });
    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'list_provider_models',
      expect.anything(),
    );

    // 2. 点击「获取模型」-> 同样走 list_custom_provider_models + 覆盖地址
    mockedInvoke.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '获取模型' }));
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('list_custom_provider_models', {
        input: {
          protocol: 'openai-compatible',
          baseUrl: 'https://relay.example.com/v1',
          apiKey: 'sk-relay-key',
        },
      });
    });
    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'list_provider_models',
      expect.anything(),
    );
  });

  it('带密钥新建自定义服务商时，若当前默认模型所属内置平台未配置或已停用，自动切换默认模型至新服务商', async () => {
    // 默认模型为 MiniMax-M2.7，而 minimaxi 未配置密钥
    useSettingsStore.setState({
      defaultModel: 'MiniMax-M2.7',
      disabledProviders: [],
    });

    render(<ModelProvidersPanel />);

    fireEvent.click(await screen.findByRole('button', { name: '添加' }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.click(within(dialog).getByRole('button', { name: /硅基流动 SiliconFlow/ }));
    fireEvent.change(within(dialog).getByLabelText(/API 密钥/), {
      target: { value: 'sk-sf-live' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建并配置' }));

    await waitFor(() => {
      expect(useSettingsStore.getState().defaultModel).toBe(
        'custom-model:new_provider:deepseek-ai%2FDeepSeek-V3',
      );
    });
  });

  it('自定义服务商保存密钥时若旧默认内置平台已停用则自动接管默认模型，且已就绪但非默认时提供「设为当前默认对话平台」一键入口', async () => {
    const llmProvider = makeCustomProvider(
      {
        name: 'LLM',
        protocol: 'openai-compatible',
        baseUrl: 'https://llm.quwork.cn/v1',
        modelIds: ['qwen-image-2.0', 'deepseek-v4-pro', 'qwen3.8-flash'],
        selectedModelId: 'deepseek-v4-pro',
        supportsThinking: true,
        supportsTools: true,
        streamMode: 'auto',
      },
      'custom:llm',
    );

    const prevImpl = mockedInvoke.getMockImplementation();
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_custom_providers') {
        return [llmProvider];
      }
      if (command === 'get_api_key_status') {
        const provider = (args as { provider: string }).provider;
        if (provider === 'custom:llm') {
          return { configured: true, preview: 'sk-…llm', metadataKnown: true };
        }
      }
      return prevImpl ? prevImpl(command, args) : undefined;
    });

    render(<ModelProvidersPanel />);

    // 1. 当前默认是已配置的 anthropic/claude-sonnet-4-6，选中自定义平台 LLM 后展示一键切换横幅
    fireEvent.click(await screen.findByRole('button', { name: /LLM/ }));
    const activateBar = await screen.findByTestId('activate-custom-default-bar');
    expect(activateBar).toHaveTextContent('deepseek-v4-pro');

    fireEvent.click(
      within(activateBar).getByRole('button', { name: '设为当前默认对话平台' }),
    );
    expect(useSettingsStore.getState().defaultModel).toBe(
      'custom-model:llm:deepseek-v4-pro',
    );
    await waitFor(() => {
      expect(
        screen.queryByTestId('activate-custom-default-bar'),
      ).not.toBeInTheDocument();
    });

    // 2. 将默认模型切回已停用的 anthropic，再次保存密钥时应自动切回自定义平台
    useSettingsStore.setState({
      defaultModel: 'claude-sonnet-4-6',
      disabledProviders: ['anthropic'],
    });
    fireEvent.change(screen.getByLabelText('LLM API 密钥'), {
      target: { value: 'sk-llm-rotated' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(useSettingsStore.getState().defaultModel).toBe(
        'custom-model:llm:deepseek-v4-pro',
      );
    });

    // 3. 若该自定义服务商出现在 disabledProviders 中，侧栏显示 OFF 且详情页隐藏「设为当前默认对话平台」横幅
    useSettingsStore.setState({
      defaultModel: 'claude-sonnet-4-6',
      disabledProviders: ['custom:llm'],
    });
    await waitFor(() => {
      const sidebar = screen.getByTestId('model-providers-panel').querySelector('aside');
      expect(sidebar).not.toBeNull();
      const llmBtn = within(sidebar!).getByRole('button', { name: /LLM/ });
      expect(llmBtn).toHaveTextContent('OFF');
      expect(llmBtn).not.toHaveTextContent('ON');
      expect(
        screen.queryByTestId('activate-custom-default-bar'),
      ).not.toBeInTheDocument();
      expect(screen.getByLabelText('启用服务商 LLM')).toHaveAttribute(
        'aria-checked',
        'false',
      );
    });
  });

  it('AddProviderModal 支持 API Key 显隐切换、默认思考/工具开关、字段级红字校验与一步测试连接拉取模型', async () => {
    const prevImpl = mockedInvoke.getMockImplementation();
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_custom_provider_models') {
        return ['qwen3.8-flash', 'deepseek-v4-pro'];
      }
      if (command === 'test_custom_provider_chat') {
        return {
          endpoint: 'https://llm.quwork.cn/v1/chat/completions',
          protocol: 'openai-compatible',
          streamMode: 'auto',
          hasText: true,
          hasThinking: true,
          preview: 'OK',
        };
      }
      return prevImpl ? prevImpl(command, args) : undefined;
    });

    render(<ModelProvidersPanel />);

    fireEvent.click(await screen.findByRole('button', { name: '添加' }));
    const dialog = await screen.findByRole('dialog');

    // 选择通用自定义服务商 -> 默认开启深度思考与工具调用，并展示即时校验红字而非静默禁用
    fireEvent.click(within(dialog).getByRole('button', { name: /自定义服务商/ }));
    expect(within(dialog).getByLabelText('支持深度思考')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(within(dialog).getByLabelText('支持工具调用')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(within(dialog).getByText(/请填写服务商名称/)).toBeInTheDocument();
    expect(within(dialog).getByText(/请填写 API 地址/)).toBeInTheDocument();

    // API Key 显隐切换按钮正常工作
    const keyInput = within(dialog).getByLabelText(/API 密钥/) as HTMLInputElement;
    expect(keyInput.type).toBe('password');
    fireEvent.click(within(dialog).getByLabelText('显示密钥'));
    expect(keyInput.type).toBe('text');

    // 填写中转站地址与 Key 并一键「测试连接并拉取模型」
    fireEvent.change(within(dialog).getByLabelText('服务商名称'), {
      target: { value: 'QuWork 中转' },
    });
    fireEvent.change(within(dialog).getByLabelText('API 地址 (Base URL)'), {
      target: { value: 'https://llm.quwork.cn' },
    });
    fireEvent.change(keyInput, { target: { value: 'sk-quwork-test' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '测试连接并拉取模型' }));

    expect(await within(dialog).findByText(/连接正常.*已拉取 2 个模型/)).toBeInTheDocument();
    expect(
      (within(dialog).getByLabelText(/初始模型列表/) as HTMLInputElement).value,
    ).toContain('qwen3.8-flash');
  });

  it('自定义服务商未配 Key 显示「未配 Key」而非 ON，编辑未保存提示离开确认，且搜索空状态与管理弹窗删最后模型弹窗内报错', async () => {
    const unconfiguredProvider = makeCustomProvider(
      {
        name: 'NoKeyRelay',
        protocol: 'openai-compatible',
        baseUrl: 'https://relay.example.com/v1',
        modelIds: ['qwen3.8-flash'],
        selectedModelId: 'qwen3.8-flash',
        supportsThinking: true,
        supportsTools: true,
        streamMode: 'auto',
      },
      'custom:nokey',
    );

    const prevImpl = mockedInvoke.getMockImplementation();
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_custom_providers') {
        return [unconfiguredProvider];
      }
      if (command === 'get_api_key_status') {
        const provider = (args as { provider: string }).provider;
        if (provider === 'custom:nokey') {
          return { configured: false, preview: null, metadataKnown: true };
        }
      }
      return prevImpl ? prevImpl(command, args) : undefined;
    });

    render(<ModelProvidersPanel />);

    // 侧栏显示「未配 Key」，绝不误显 ON
    const sidebar = screen.getByTestId('model-providers-panel').querySelector('aside')!;
    const nokeyBtn = await within(sidebar).findByRole('button', { name: /NoKeyRelay/ });
    expect(nokeyBtn).toHaveTextContent('未配 Key');
    expect(within(nokeyBtn).queryByText('ON')).not.toBeInTheDocument();

    fireEvent.click(nokeyBtn);
    expect(await screen.findByRole('heading', { name: 'NoKeyRelay' })).toBeInTheDocument();

    // 模型搜索无命中时展示空状态与「清空搜索」按钮
    fireEvent.change(screen.getByPlaceholderText('筛选模型…'), {
      target: { value: 'non-existent-model' },
    });
    expect(screen.getByText(/未找到匹配「non-existent-model」的模型/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '清空搜索' }));
    expect(screen.getByTestId('model-row-qwen3.8-flash')).toBeInTheDocument();

    // 管理弹窗移除最后一个模型时直接在弹窗内展示错误提示
    fireEvent.click(screen.getByRole('button', { name: '管理' }));
    const modal = await screen.findByTestId('manage-models-modal');
    fireEvent.click(within(modal).getByLabelText('移除模型 qwen3.8-flash'));
    expect(
      await within(modal).findByText('至少保留一个模型，无法移除最后一个模型'),
    ).toBeInTheDocument();
    // 关闭管理弹窗
    fireEvent.keyDown(modal, { key: 'Escape' });

    // 修改 Base URL 出现未保存提醒条，切换至 OpenAI 时弹出离开确认
    fireEvent.change(screen.getByLabelText('API Base URL'), {
      target: { value: 'https://relay-v2.example.com/v1' },
    });
    expect(screen.getByTestId('unsaved-provider-meta-banner')).toBeInTheDocument();

    fireEvent.click(within(sidebar).getByRole('button', { name: /OpenAI/ }));
    const leaveDialog = await screen.findByRole('dialog');
    expect(leaveDialog).toHaveTextContent('存在未保存的服务商配置修改');
    fireEvent.click(within(leaveDialog).getByRole('button', { name: '放弃修改并切换' }));
    expect(await screen.findByRole('heading', { name: 'OpenAI' })).toBeInTheDocument();
  });

  it('选中自定义服务商不会触发 getApiKeyStatus 无限重渲染循环（调用次数 <= 2），且点击「分享模板」展示无 Key 分享提示', async () => {
    const demoRelay = makeCustomProvider(
      {
        name: 'DemoRelay',
        protocol: 'openai-compatible',
        baseUrl: 'https://demo-relay.example.com/v1',
        modelIds: ['gpt-4o', 'deepseek-v4-pro'],
        selectedModelId: 'gpt-4o',
        supportsThinking: true,
        supportsTools: true,
        streamMode: 'auto',
      },
      'custom:demo_relay',
    );

    let keyStatusCallsForDemo = 0;
    const prevImpl = mockedInvoke.getMockImplementation();
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_custom_providers') {
        return [demoRelay];
      }
      if (command === 'get_api_key_status') {
        const provider = (args as { provider: string }).provider;
        if (provider === 'custom:demo_relay') {
          keyStatusCallsForDemo += 1;
          return { configured: true, preview: 'sk-…demo', metadataKnown: true };
        }
      }
      return prevImpl ? prevImpl(command, args) : undefined;
    });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(<ModelProvidersPanel />);

    // 点击选中自定义服务商 DemoRelay
    const sidebar = screen.getByTestId('model-providers-panel').querySelector('aside')!;
    fireEvent.click(await within(sidebar).findByRole('button', { name: /DemoRelay/ }));
    expect(
      await screen.findByRole('heading', { name: 'DemoRelay' }),
    ).toBeInTheDocument();

    // 充分刷新多个微任务与事件循环周期，确保无无限重渲染循环
    for (let i = 0; i < 6; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    expect(keyStatusCallsForDemo).toBeGreaterThanOrEqual(1);
    expect(keyStatusCallsForDemo).toBeLessThanOrEqual(2);

    // 点击「分享模板」展示无 Key 分享提示且复制无密钥分享码
    fireEvent.click(screen.getByRole('button', { name: '分享模板' }));
    expect(await screen.findByTestId('provider-share-toast')).toHaveTextContent(
      '已复制无 Key 分享码，好友粘贴后仅需填写自己的密钥',
    );
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(String(writeText.mock.calls[0]?.[0])).toMatch(/^claw-provider:\/\/v1\//);
    expect(keyStatusCallsForDemo).toBeLessThanOrEqual(2);
  });
});
