import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { MediaStudioView } from '@/components/media/MediaStudioView';
import type * as MediaLib from '@/lib/media';
import {
  generateImage,
  generateVideo,
  resetBrowserMediaDemoStateForTest,
} from '@/lib/media';
import {
  handleBrowserFallbackInvoke,
  resetBrowserDemoState,
} from '@/lib/browser-fallback';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import {
  resetCustomProvidersStoreForTest,
  useCustomProvidersStore,
} from '@/stores/customProviders';
import { resetMediaStoreForTest, useMediaStore } from '@/stores/media';
import {
  resetProviderKeysStoreForTest,
  useProviderKeysStore,
} from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import {
  resetWorkstationStoreForTest,
  useWorkstationStore,
} from '@/stores/workstation';
import type { GenerateImageInput, GenerateVideoInput, MediaGeneration } from '@/types/media';

const mockedInvoke = vi.mocked(invoke);

const enrichPromptOverride = vi.hoisted(() => ({
  fn: null as
    | ((prompt: string, kind: 'image' | 'video') => Promise<{ prompt: string; usedLlm: boolean }>)
    | null,
}));

vi.mock('@/lib/media', async (importOriginal) => {
  const actual = await importOriginal<typeof MediaLib>();
  return {
    ...actual,
    enrichMediaPromptWithLlm: (prompt: string, kind: 'image' | 'video') => {
      if (enrichPromptOverride.fn) {
        return enrichPromptOverride.fn(prompt, kind);
      }
      if (typeof actual.enrichMediaPromptWithLlm === 'function') {
        return actual.enrichMediaPromptWithLlm(prompt, kind);
      }
      return Promise.resolve({
        prompt: prompt.trim()
          ? `${prompt.trim()}，电影级柔光棚拍布光`
          : '极简包豪斯建筑美术馆中庭，电影级柔光棚拍布光',
        usedLlm: false,
      });
    },
  };
});

const SAMPLE_IMAGE_DATA_URL =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI2NCIgaGVpZ2h0PSI2NCI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiBmaWxsPSIjMTBCOTgxIi8+PC9zdmc+';

const SAMPLE_IMAGE_2_DATA_URL =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI2NCIgaGVpZ2h0PSI2NCI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiBmaWxsPSIjMEY3NjZFIi8+PC9zdmc+';

function makeImageItem(overrides: Partial<MediaGeneration> = {}): MediaGeneration {
  return {
    id: 'img-1',
    kind: 'image',
    mode: 't2i',
    provider: 'openai',
    model: 'gpt-image-1',
    prompt: '包豪斯美术馆清晨光影建筑摄影',
    aspectRatio: '16:9',
    resolution: '2K',
    status: 'succeeded',
    progress: 100,
    outputUrls: [SAMPLE_IMAGE_DATA_URL, SAMPLE_IMAGE_2_DATA_URL],
    thumbnailUrl: SAMPLE_IMAGE_DATA_URL,
    createdAt: Date.now() - 120_000,
    updatedAt: Date.now() - 120_000,
    ...overrides,
  };
}

function makeVideoItem(overrides: Partial<MediaGeneration> = {}): MediaGeneration {
  return {
    id: 'vid-1',
    kind: 'video',
    mode: 't2v',
    provider: 'minimaxi',
    model: 'MiniMax-Hailuo-02',
    prompt: '黄昏东京高层玻璃幕墙云影流动',
    aspectRatio: '16:9',
    resolution: '1080p',
    durationSecs: 5,
    status: 'succeeded',
    progress: 100,
    outputUrls: ['https://cdn.example.com/demo-clip.mp4'],
    thumbnailUrl: SAMPLE_IMAGE_DATA_URL,
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now() - 60_000,
    ...overrides,
  };
}

describe('MediaStudioView (2-Pane Studio Architecture + Capsule Composer)', () => {
  beforeEach(() => {
    localStorage.clear();
    mockedInvoke.mockReset();
    enrichPromptOverride.fn = null;
    resetMediaStoreForTest();
    resetCustomProvidersStoreForTest();
    resetProviderKeysStoreForTest();
    resetWorkstationStoreForTest();
    resetBrowserDemoState();
    resetBrowserMediaDemoStateForTest();
    setBrowserFallbackOverrideForTest(null);
    if (!HTMLElement.prototype.scrollIntoView) {
      HTMLElement.prototype.scrollIntoView = vi.fn();
    }
    if (!HTMLElement.prototype.hasPointerCapture) {
      HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
    }
    if (!HTMLElement.prototype.releasePointerCapture) {
      HTMLElement.prototype.releasePointerCapture = vi.fn();
    }
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    useSettingsStore.setState({
      defaultImageModel: 'gpt-image-1',
      defaultVideoModel: 'MiniMax-Hailuo-02',
      disabledProviders: [],
      providerCustomModels: {},
      providerHiddenModels: {},
      providerBaseUrlOverrides: {},
    });
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('双栏工作台：左侧 248px 历史侧栏置顶运行中任务、支持状态筛选、新建空白创作、折叠展开与默认模型入口', async () => {
    mockedInvoke.mockImplementation(async (command) => {
      if (command === 'list_media_generations') {
        return [
          makeImageItem({ id: 'img-ok', status: 'succeeded', prompt: '已完成图片作品' }),
          makeImageItem({
            id: 'img-run',
            status: 'running',
            progress: 40,
            prompt: '生成中图片任务',
            outputUrls: [],
          }),
          makeVideoItem({
            id: 'vid-run',
            status: 'running',
            progress: 30,
            prompt: '渲染中视频任务',
            outputUrls: [],
          }),
        ];
      }
      if (command === 'list_custom_providers') return [];
      return undefined;
    });

    render(<MediaStudioView />);

    const historyRail = screen.getByLabelText('生图历史列表');
    await waitFor(() => {
      expect(within(historyRail).getByText('已完成图片作品')).toBeInTheDocument();
      expect(within(historyRail).getByText('生成中图片任务')).toBeInTheDocument();
    });

    // 运行中图片自动置顶排在历史列表首位，且视频 Tab 显示运行中角标
    const cards = within(historyRail).getAllByRole('article');
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent('生成中图片任务');
    expect(screen.getByLabelText('有视频任务运行中')).toHaveTextContent('1');

    // 点击历史项切换到已完成图片作品
    fireEvent.click(within(historyRail).getByText('已完成图片作品'));
    expect(
      screen.getByRole('button', { name: '放大检视：已完成图片作品' }),
    ).toBeInTheDocument();

    // 点击「+ 新建创作」进入空白草稿画布并聚焦输入框
    fireEvent.click(within(historyRail).getByRole('button', { name: /新建创作/ }));
    expect(screen.getByText('新建图像创作')).toBeInTheDocument();
    expect(screen.getByText('建筑摄影')).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByLabelText('画面描述'));

    // 再次点击历史条目退出空白草稿模式
    fireEvent.click(within(historyRail).getByText('已完成图片作品'));
    expect(
      screen.getByRole('button', { name: '放大检视：已完成图片作品' }),
    ).toBeInTheDocument();

    // 状态筛选：仅看「已完成」与「生成中」
    fireEvent.click(within(historyRail).getByRole('button', { name: '已完成' }));
    expect(within(historyRail).getByText('已完成图片作品')).toBeInTheDocument();
    expect(within(historyRail).queryByText('生成中图片任务')).not.toBeInTheDocument();

    fireEvent.click(within(historyRail).getByRole('button', { name: '生成中' }));
    expect(within(historyRail).queryByText('已完成图片作品')).not.toBeInTheDocument();
    expect(within(historyRail).getByText('生成中图片任务')).toBeInTheDocument();

    // 侧栏收起与展开
    fireEvent.click(screen.getByRole('button', { name: '收起侧栏' }));
    await waitFor(() =>
      expect(screen.queryByLabelText('生图历史列表')).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('button', { name: '展开侧栏' }));
    expect(screen.getByLabelText('生图历史列表')).toBeInTheDocument();

    // 快捷跳转设置页默认模型
    fireEvent.click(screen.getByRole('button', { name: '默认模型' }));
    expect(useWorkstationStore.getState()).toMatchObject({
      activeNavView: 'settings',
      activeSettingsSection: 'default-model',
    });
  });

  it('底部居中胶囊创作器支持 Popover 参数胶囊（模型/比例/清晰度与数量）、内联反向词、AI 润色并提交 generate_image', async () => {
    let capturedInput: GenerateImageInput | null = null;

    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_media_generations') return [];
      if (command === 'list_custom_providers') return [];
      if (command === 'generate_image') {
        capturedInput = (args as { input: GenerateImageInput }).input;
        return makeImageItem({
          id: 'img-created',
          model: capturedInput.model,
          prompt: capturedInput.prompt,
          aspectRatio: capturedInput.aspectRatio,
          resolution: capturedInput.resolution,
          outputUrls: [SAMPLE_IMAGE_DATA_URL, SAMPLE_IMAGE_2_DATA_URL],
        });
      }
      return undefined;
    });

    render(<MediaStudioView />);
    await waitFor(() => expect(useMediaStore.getState().hydrated).toBe(true));

    // 1. 打开模型 Popover 选择 flux-pro-1.1
    fireEvent.click(screen.getByRole('button', { name: '选择生成模型' }));
    fireEvent.click(await screen.findByRole('button', { name: /flux-pro-1\.1/ }));
    expect((screen.getByLabelText('模型 ID') as HTMLInputElement).value).toBe(
      'flux-pro-1.1',
    );

    // 2. 打开画面比例 Popover 选择 4:3
    fireEvent.click(screen.getByRole('button', { name: '选择画面比例' }));
    fireEvent.click(await screen.findByRole('button', { name: '4:3' }));

    // 3. 打开清晰度与数量 Popover 选择 1K 与 2张
    fireEvent.click(screen.getByRole('button', { name: '清晰度与数量' }));
    fireEvent.click(await screen.findByRole('button', { name: '1K' }));
    fireEvent.click(screen.getByRole('button', { name: '2张' }));

    // 4. 点开反向词胶囊并输入内联反向提示词
    fireEvent.click(screen.getByRole('button', { name: '反向词' }));
    fireEvent.change(screen.getByLabelText('反向提示词'), {
      target: { value: '模糊, 水印' },
    });

    // 5. 输入描述并点击 AI 润色（异步调用 enrichMediaPromptWithLlm）
    const promptBox = screen.getByLabelText('画面描述') as HTMLTextAreaElement;
    fireEvent.change(promptBox, { target: { value: '极简玻璃建筑雕塑' } });
    fireEvent.click(screen.getByRole('button', { name: /AI 润色/ }));
    await waitFor(() => {
      expect(promptBox.value).toContain('电影级柔光棚拍布光');
    });

    // 6. 提交生成图片并在主画布及左侧历史侧栏呈现
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));

    await waitFor(() => {
      expect(capturedInput).not.toBeNull();
    });
    expect(capturedInput).toMatchObject({
      provider: 'openai',
      model: 'flux-pro-1.1',
      mode: 't2i',
      aspectRatio: '4:3',
      resolution: '1K',
      count: 2,
      negativePrompt: '模糊, 水印',
    });

    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    const historyCards = within(screen.getByLabelText('生图历史列表')).getAllByRole('article');
    expect(historyCards).toHaveLength(1);
    expect(historyCards[0]).toHaveTextContent('极简玻璃建筑雕塑');
  });

  it('支持「设为参考图」内联托盘 + 重绘强度滑块，以及「以此图生视频」首帧流转', async () => {
    let capturedImageInput: GenerateImageInput | null = null;
    let capturedVideoInput: GenerateVideoInput | null = null;

    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_media_generations') {
        return [makeImageItem({ id: 'img-seed', prompt: '极简工业设计音箱特写' })];
      }
      if (command === 'list_custom_providers') return [];
      if (command === 'generate_image') {
        capturedImageInput = (args as { input: GenerateImageInput }).input;
        return makeImageItem({
          id: 'img-i2i-out',
          mode: 'i2i',
          prompt: capturedImageInput.prompt,
          sourceImageUrl: capturedImageInput.sourceImageDataUrl,
        });
      }
      if (command === 'generate_video') {
        capturedVideoInput = (args as { input: GenerateVideoInput }).input;
        return makeVideoItem({
          id: 'vid-from-img',
          mode: 'i2v',
          prompt: capturedVideoInput.prompt,
          sourceImageUrl: capturedVideoInput.firstFrameDataUrl,
        });
      }
      return undefined;
    });

    render(<MediaStudioView />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '设为参考图' })).toBeInTheDocument(),
    );

    // 点击顶栏「设为参考图」自动在胶囊顶部展开 44x44 参考图托盘与重绘强度滑块
    fireEvent.click(screen.getByRole('button', { name: '设为参考图' }));
    expect(screen.getByAltText('参考图预览')).toHaveAttribute('src', SAMPLE_IMAGE_DATA_URL);

    const slider = screen.getByLabelText('重绘强度') as HTMLInputElement;
    fireEvent.change(slider, { target: { value: '0.8' } });

    fireEvent.change(screen.getByLabelText('画面描述'), {
      target: { value: '改为深空灰金属质感' },
    });
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));

    await waitFor(() => {
      expect(capturedImageInput).toMatchObject({
        mode: 'i2i',
        strength: 0.8,
        sourceImageDataUrl: SAMPLE_IMAGE_DATA_URL,
      });
    });

    // 点击「以此图生视频」流转到视频工作台并在胶囊首尾帧条显示「来自生图」
    fireEvent.click(screen.getByRole('button', { name: /以此图生视频/ }));

    await waitFor(() => {
      expect(useMediaStore.getState().activeTab).toBe('video');
      expect(screen.getByText('来自生图')).toBeInTheDocument();
      expect(screen.getByAltText('首帧参考图')).toHaveAttribute('src', SAMPLE_IMAGE_DATA_URL);
    });

    fireEvent.click(screen.getByRole('button', { name: '生成视频' }));
    await waitFor(() => {
      expect(capturedVideoInput).toMatchObject({
        mode: 'i2v',
        firstFrameDataUrl: SAMPLE_IMAGE_DATA_URL,
      });
    });
  });

  it('视频工作台支持运镜 Popover、主画布实时进度条与每 2 秒自动轮询至 100% 播放', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let pollStep = 0;
    let capturedVideoInput: GenerateVideoInput | null = null;

    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_media_generations') return [];
      if (command === 'list_custom_providers') return [];
      if (command === 'generate_video') {
        capturedVideoInput = (args as { input: GenerateVideoInput }).input;
        return makeVideoItem({
          id: 'vid-async',
          model: capturedVideoInput.model,
          prompt: capturedVideoInput.prompt,
          aspectRatio: capturedVideoInput.aspectRatio,
          resolution: capturedVideoInput.resolution,
          durationSecs: capturedVideoInput.durationSecs,
          status: 'running',
          progress: 25,
          outputUrls: [],
        });
      }
      if (command === 'poll_video_generation') {
        pollStep += 1;
        if (pollStep === 1) {
          return makeVideoItem({
            id: 'vid-async',
            status: 'running',
            progress: 65,
            outputUrls: [],
          });
        }
        return makeVideoItem({
          id: 'vid-async',
          status: 'succeeded',
          progress: 100,
          outputUrls: ['https://cdn.example.com/final.mp4'],
        });
      }
      return undefined;
    });

    useMediaStore.setState({ activeTab: 'video' });
    render(<MediaStudioView />);
    await waitFor(() => expect(useMediaStore.getState().hydrated).toBe(true));

    // 通过各 Popover 胶囊配置视频参数
    fireEvent.click(screen.getByRole('button', { name: '选择生成模型' }));
    fireEvent.click(await screen.findByRole('button', { name: /sora-2/ }));

    fireEvent.click(screen.getByRole('button', { name: '选择画面比例' }));
    fireEvent.click(await screen.findByRole('button', { name: '9:16' }));

    fireEvent.click(screen.getByRole('button', { name: '时长与清晰度' }));
    fireEvent.click(await screen.findByRole('button', { name: '8s' }));
    fireEvent.click(screen.getByRole('button', { name: '720p' }));

    fireEvent.click(screen.getByRole('button', { name: '选择运镜指令' }));
    fireEvent.click(await screen.findByRole('button', { name: '缓慢推近' }));

    fireEvent.change(screen.getByLabelText('分镜描述'), {
      target: { value: '海浪拍打黑色玄武岩海岸' },
    });
    fireEvent.click(screen.getByRole('button', { name: '生成视频' }));

    await waitFor(() => {
      expect(capturedVideoInput).toMatchObject({
        model: 'sora-2',
        mode: 't2v',
        aspectRatio: '9:16',
        durationSecs: 8,
        resolution: '720p',
        cameraMotion: '缓慢推近',
      });
      expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
      expect(screen.getByLabelText('有视频任务运行中')).toBeInTheDocument();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    await waitFor(() => {
      expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '65');
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
      const videoEl = document.querySelector('video');
      expect(videoEl).not.toBeNull();
      expect(videoEl?.getAttribute('src')).toBe('https://cdn.example.com/final.mp4');
    });
  });

  it('未修改模型前在模型 Popover 中手动切换内置服务商不会回弹，且返回 status=failed 时不显示矛盾的成功横幅', async () => {
    let capturedImageInput: GenerateImageInput | null = null;
    let capturedVideoInput: GenerateVideoInput | null = null;

    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_media_generations') return [];
      if (command === 'list_custom_providers') return [];
      if (command === 'generate_image') {
        capturedImageInput = (args as { input: GenerateImageInput }).input;
        return makeImageItem({
          id: 'img-fail',
          provider: capturedImageInput.provider,
          model: capturedImageInput.model,
          status: 'failed',
          progress: 0,
          outputUrls: [],
          thumbnailUrl: undefined,
          errorMessage: 'API Key 未配置或无生图权限',
        });
      }
      if (command === 'generate_video') {
        capturedVideoInput = (args as { input: GenerateVideoInput }).input;
        return makeVideoItem({
          id: 'vid-sync-ok',
          provider: capturedVideoInput.provider,
          model: capturedVideoInput.model,
          status: 'succeeded',
          progress: 100,
          outputUrls: ['https://cdn.example.com/instant.mp4'],
        });
      }
      return undefined;
    });

    render(<MediaStudioView />);
    await waitFor(() => expect(useMediaStore.getState().hydrated).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: '选择生成模型' }));
    const imageProviderTrigger = await screen.findByRole('combobox', { name: '服务商' });
    fireEvent.click(imageProviderTrigger);
    fireEvent.click(await screen.findByRole('option', { name: /MiniMax/ }));
    await waitFor(() => {
      expect(imageProviderTrigger).toHaveTextContent('MiniMax');
    });

    fireEvent.change(screen.getByLabelText('画面描述'), {
      target: { value: '测试失败状态提示' },
    });
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));

    await waitFor(() => {
      expect(capturedImageInput?.provider).toBe('minimaxi');
      expect(screen.getByRole('alert')).toHaveTextContent('API Key 未配置或无生图权限');
    });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /AI 生视频/ }));
    fireEvent.click(screen.getByRole('button', { name: '选择生成模型' }));
    const videoProviderTrigger = await screen.findByRole('combobox', { name: '服务商' });
    fireEvent.click(videoProviderTrigger);
    fireEvent.click(await screen.findByRole('option', { name: /OpenAI/ }));
    await waitFor(() => {
      expect(videoProviderTrigger).toHaveTextContent('OpenAI');
    });

    fireEvent.change(screen.getByLabelText('分镜描述'), {
      target: { value: '测试同步直出视频反馈' },
    });
    fireEvent.click(screen.getByRole('button', { name: '生成视频' }));

    await waitFor(() => {
      expect(capturedVideoInput?.provider).toBe('openai');
      expect(screen.getByRole('status')).toHaveTextContent('视频已渲染完成');
    });
  });

  it('支持主画布打开分屏 Lightbox、多图切换、缩放、下载、删除与「做同款」参数回填', async () => {
    const savedCalls: Array<{ urlOrData: string; suggestedName: string }> = [];
    const deletedIds: string[] = [];

    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_media_generations') {
        return [
          makeImageItem({
            id: 'img-box',
            model: 'flux-pro-1.1',
            prompt: '双图批次展示作品',
            negativePrompt: '低画质',
            aspectRatio: '3:4',
            resolution: '1K',
          }),
          makeVideoItem({
            id: 'vid-reuse',
            model: 'veo-3',
            mode: 't2v',
            prompt: '延时摄影云海翻涌 [运镜：环绕航拍]',
            aspectRatio: '9:16',
            resolution: '720p',
            durationSecs: 10,
          }),
        ];
      }
      if (command === 'list_custom_providers') return [];
      if (command === 'save_media_to_disk') {
        savedCalls.push(args as { urlOrData: string; suggestedName: string });
        return '/Users/demo/Downloads/claw-image.svg';
      }
      if (command === 'delete_media_generation') {
        deletedIds.push((args as { id: string }).id);
        return undefined;
      }
      return undefined;
    });

    render(<MediaStudioView />);
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /放大检视：双图批次展示作品/ }),
      ).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole('button', { name: /放大检视：双图批次展示作品/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('1 / 2')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: '切换到第 2 张' }));
    expect(within(dialog).getByText('2 / 2')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '放大画面' }));
    expect(within(dialog).getByRole('button', { name: '还原画面' })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: /下载保存/ }));
    await waitFor(() => {
      expect(savedCalls).toHaveLength(1);
      expect(savedCalls[0]?.urlOrData).toBe(SAMPLE_IMAGE_2_DATA_URL);
    });

    fireEvent.click(within(dialog).getByRole('button', { name: /做同款/ }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect((screen.getByLabelText('画面描述') as HTMLTextAreaElement).value).toBe(
      '双图批次展示作品',
    );
    expect((screen.getByLabelText('反向提示词') as HTMLInputElement).value).toBe('低画质');
    expect(screen.getByRole('button', { name: '选择生成模型' })).toHaveTextContent(
      'flux-pro-1.1',
    );

    // 重新打开 Lightbox，验证方向键切换变体 + 删除必须经过 ConfirmDialog 二次确认
    fireEvent.click(screen.getByRole('button', { name: /放大检视：双图批次展示作品/ }));
    const dialogAgain = await screen.findByRole('dialog');
    expect(within(dialogAgain).getByText('1 / 2')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(within(dialogAgain).getByText('2 / 2')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(within(dialogAgain).getByText('1 / 2')).toBeInTheDocument();

    fireEvent.click(within(dialogAgain).getByRole('button', { name: /删除该作品/ }));
    // 未确认前绝不直接删除
    expect(deletedIds).toEqual([]);
    const confirmHeading = await screen.findByText('确认删除图像作品？');
    const confirmDialog = confirmHeading.closest('[role="dialog"]') as HTMLElement;
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '删除' }));
    await waitFor(() => {
      expect(deletedIds).toEqual(['img-box']);
      expect(
        within(screen.getByLabelText('生图历史列表')).queryByRole('article'),
      ).not.toBeInTheDocument();
    });

    // 切至视频模式点击主画布「做同款」回填参数与运镜胶囊
    fireEvent.click(screen.getByRole('tab', { name: /AI 生视频/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: '做同款' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '做同款' }));
    expect((screen.getByLabelText('分镜描述') as HTMLTextAreaElement).value).toBe(
      '延时摄影云海翻涌 [运镜：环绕航拍]',
    );
    expect(screen.getByRole('button', { name: '选择生成模型' })).toHaveTextContent('veo-3');
    expect(screen.getByRole('button', { name: '选择运镜指令' })).toHaveTextContent(
      '运镜 · 环绕航拍',
    );
  });

  it('支持模型 Popover 内自定义中转站模型芯片、空态 3 张灵感卡片点击、⌘+Enter 快速提交与手动刷新视频进度', async () => {
    let capturedImageInput: GenerateImageInput | null = null;
    const polledIds: string[] = [];

    useCustomProvidersStore.setState({
      hydrated: true,
      providers: [
        {
          id: 'custom:quwork',
          name: 'QuWork',
          protocol: 'openai-compatible',
          baseUrl: 'https://llm.quwork.cn',
          modelIds: ['qwen3.8-flash', 'qwen-image-2.0', 'wan3.0-video'],
          selectedModelId: 'qwen3.8-flash',
          enabled: true,
          supportsThinking: true,
          supportsTools: true,
          streamMode: 'auto',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });

    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_media_generations') {
        return [
          makeVideoItem({
            id: 'vid-manual-poll',
            status: 'queued',
            progress: 10,
            outputUrls: [],
            prompt: '排队中的航拍短片',
          }),
        ];
      }
      if (command === 'list_custom_providers') return useCustomProvidersStore.getState().providers;
      if (command === 'generate_image') {
        capturedImageInput = (args as { input: GenerateImageInput }).input;
        return makeImageItem({
          id: 'img-hotkey',
          provider: capturedImageInput.provider,
          model: capturedImageInput.model,
          prompt: capturedImageInput.prompt,
        });
      }
      if (command === 'poll_video_generation') {
        const id = (args as { id: string }).id;
        polledIds.push(id);
        return makeVideoItem({
          id,
          status: 'running',
          progress: 55,
          outputUrls: [],
          prompt: '排队中的航拍短片',
        });
      }
      return undefined;
    });

    render(<MediaStudioView />);
    await waitFor(() => expect(useMediaStore.getState().hydrated).toBe(true));

    // 空态呈现 3 张灵感卡片
    expect(screen.getByText('建筑摄影')).toBeInTheDocument();
    expect(screen.getByText('工业设计')).toBeInTheDocument();
    expect(screen.getByText('现代海报')).toBeInTheDocument();

    // 在模型 Popover 中切换到自定义中转站 QuWork，自动露出 qwen-image-2.0 芯片
    fireEvent.click(screen.getByRole('button', { name: '选择生成模型' }));
    fireEvent.click(await screen.findByRole('combobox', { name: '服务商' }));
    fireEvent.click(await screen.findByRole('option', { name: /QuWork/ }));
    const customChip = await screen.findByRole('button', { name: 'qwen-image-2.0' });
    fireEvent.click(customChip);

    // 点击灵感卡片并用 ⌘+Enter 提交
    fireEvent.click(screen.getByRole('button', { name: /极简包豪斯建筑美术馆中庭/ }));
    const promptTextarea = screen.getByLabelText('画面描述') as HTMLTextAreaElement;
    fireEvent.keyDown(promptTextarea, { key: 'Enter', metaKey: true });

    await waitFor(() => {
      expect(capturedImageInput).toMatchObject({
        provider: 'custom:quwork',
        model: 'qwen-image-2.0',
        mode: 't2i',
      });
    });

    // 切至视频模式并手动刷新进度
    fireEvent.click(screen.getByRole('tab', { name: /AI 生视频/ }));
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '10');
    fireEvent.click(screen.getByRole('button', { name: '刷新任务进度' }));
    await waitFor(() => {
      expect(polledIds).toEqual(['vid-manual-poll']);
      expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '55');
    });
  });

  it('当默认生图/生视频模型属于已启用的自定义中转站时，自动路由服务商并在模型 Popover 内按模态过滤芯片', async () => {
    let capturedImageInput: GenerateImageInput | null = null;
    let capturedVideoInput: GenerateVideoInput | null = null;

    useSettingsStore.setState({
      defaultImageModel: 'qwen-image-2.0',
      defaultVideoModel: 'wan3.0-video',
    });

    const quworkProvider = {
      id: 'custom:quwork' as const,
      name: 'QuWork',
      protocol: 'openai-compatible' as const,
      baseUrl: 'https://llm.quwork.cn',
      modelIds: ['qwen3.8-flash', 'qwen-image-2.0', 'wan3.0-video'],
      selectedModelId: 'qwen3.8-flash',
      enabled: true,
      supportsThinking: true,
      supportsTools: true,
      streamMode: 'auto' as const,
      createdAt: 1,
      updatedAt: 1,
    };

    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_media_generations') return [];
      if (command === 'list_custom_providers') return [quworkProvider];
      if (command === 'generate_image') {
        capturedImageInput = (args as { input: GenerateImageInput }).input;
        return makeImageItem({
          id: 'img-auto-routed',
          provider: capturedImageInput.provider,
          model: capturedImageInput.model,
          prompt: capturedImageInput.prompt,
        });
      }
      if (command === 'generate_video') {
        capturedVideoInput = (args as { input: GenerateVideoInput }).input;
        return makeVideoItem({
          id: 'vid-auto-routed',
          provider: capturedVideoInput.provider,
          model: capturedVideoInput.model,
          prompt: capturedVideoInput.prompt,
        });
      }
      return undefined;
    });

    render(<MediaStudioView />);
    await waitFor(() => expect(useCustomProvidersStore.getState().hydrated).toBe(true));

    // 打开生图模型 Popover：服务商已自动路由至 QuWork，且仅展示生图模态芯片
    fireEvent.click(screen.getByRole('button', { name: '选择生成模型' }));
    const imageProviderTrigger = await screen.findByRole('combobox', { name: '服务商' });
    await waitFor(() => {
      expect(imageProviderTrigger).toHaveTextContent('QuWork');
    });
    expect(screen.getByRole('button', { name: 'qwen-image-2.0' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'qwen3.8-flash' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'wan3.0-video' })).not.toBeInTheDocument();

    // 关闭 Popover 并提交生图
    fireEvent.click(screen.getByRole('button', { name: '选择生成模型' }));
    fireEvent.change(screen.getByLabelText('画面描述'), {
      target: { value: '自动路由中转站生图验证' },
    });
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));

    await waitFor(() => {
      expect(capturedImageInput).toMatchObject({
        provider: 'custom:quwork',
        model: 'qwen-image-2.0',
      });
    });

    // 切至生视频标签页：打开模型 Popover 验证自动路由至 QuWork 且仅展示生视频模态芯片
    fireEvent.click(screen.getByRole('tab', { name: /AI 生视频/ }));
    fireEvent.click(screen.getByRole('button', { name: '选择生成模型' }));
    const videoProviderTrigger = await screen.findByRole('combobox', { name: '服务商' });
    await waitFor(() => {
      expect(videoProviderTrigger).toHaveTextContent('QuWork');
    });
    expect(screen.getByRole('button', { name: 'wan3.0-video' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'qwen-image-2.0' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'qwen3.8-flash' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '选择生成模型' }));
    fireEvent.change(screen.getByLabelText('分镜描述'), {
      target: { value: '自动路由中转站生视频验证' },
    });
    fireEvent.click(screen.getByRole('button', { name: '生成视频' }));

    await waitFor(() => {
      expect(capturedVideoInput).toMatchObject({
        provider: 'custom:quwork',
        model: 'wan3.0-video',
      });
    });
  });

  it('内置平台未配置密钥或已停用时，自动选中首个含对应模态模型的自定义服务商并同步模型；手动切至 custom:* 时若旧模型不匹配自动切换', async () => {
    const relayProvider = {
      id: 'custom:llm' as const,
      name: 'LLM 中转',
      protocol: 'openai-compatible' as const,
      baseUrl: 'https://llm.quwork.cn/v1',
      modelIds: [
        'deepseek-v4-pro',
        'qwen-image-2.0',
        'wan3.0-video',
        'viduq3-ad_reference2video',
      ],
      selectedModelId: 'deepseek-v4-pro',
      enabled: true,
      supportsThinking: true,
      supportsTools: true,
      streamMode: 'auto' as const,
      createdAt: 1,
      updatedAt: 1,
    };

    mockedInvoke.mockImplementation(async (command) => {
      if (command === 'list_media_generations') return [];
      if (command === 'list_custom_providers') return [relayProvider];
      if (command === 'list_api_key_statuses') {
        return {
          anthropic: { configured: false, preview: null, metadataKnown: true },
          openai: { configured: false, preview: null, metadataKnown: true },
          deepseek: { configured: false, preview: null, metadataKnown: true },
          minimaxi: { configured: false, preview: null, metadataKnown: true },
        };
      }
      return undefined;
    });

    // 1. 内置 openai / minimaxi 均未配置密钥时：自动选 custom:llm + qwen-image-2.0 / wan3.0-video
    const { unmount } = render(<MediaStudioView />);
    await waitFor(() => expect(useCustomProvidersStore.getState().hydrated).toBe(true));

    expect(screen.getByRole('button', { name: '选择生成模型' })).toHaveTextContent(
      'qwen-image-2.0',
    );
    fireEvent.click(screen.getByRole('tab', { name: /AI 生视频/ }));
    expect(screen.getByRole('button', { name: '选择生成模型' })).toHaveTextContent(
      'wan3.0-video',
    );
    unmount();

    // 2. 内置 minimaxi 已配置密钥（默认选中 minimaxi + MiniMax-Hailuo-02）时，手动切至 custom:llm 自动切换视频模型为 wan3.0-video
    resetMediaStoreForTest();
    resetProviderKeysStoreForTest();
    useProviderKeysStore.setState({
      initialized: true,
      keys: {
        ...useProviderKeysStore.getState().keys,
        minimaxi: {
          configured: true,
          preview: 'sk-…mini',
          metadataKnown: true,
          loading: false,
          saving: false,
          error: null,
        },
      },
    });
    useMediaStore.setState({ activeTab: 'video' });

    render(<MediaStudioView />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '选择生成模型' })).toHaveTextContent(
        'MiniMax-Hailuo-02',
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: '选择生成模型' }));
    fireEvent.click(await screen.findByRole('combobox', { name: '服务商' }));
    fireEvent.click(await screen.findByRole('option', { name: /LLM 中转/ }));

    await waitFor(() => {
      expect(
        (screen.getByLabelText('模型 ID') as HTMLInputElement).value,
      ).toBe('wan3.0-video');
    });
  });

  it('自定义中转站同步超过 12 个视频模型时完整展示不截断（不丢失 wan3.0-video 与 viduq3-ad_reference2video）', async () => {
    const manyVideoModels = [
      ...Array.from({ length: 13 }, (_, idx) => `kling-v2-clip-${idx + 1}`),
      'wan3.0-video',
      'viduq3-ad_reference2video',
    ];
    useCustomProvidersStore.setState({
      hydrated: true,
      providers: [
        {
          id: 'custom:many',
          name: 'FullRelay',
          protocol: 'openai-compatible',
          baseUrl: 'https://llm.quwork.cn/v1',
          modelIds: manyVideoModels,
          selectedModelId: 'kling-v2-clip-1',
          enabled: true,
          supportsThinking: false,
          supportsTools: false,
          streamMode: 'auto',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    useMediaStore.setState({ activeTab: 'video' });

    mockedInvoke.mockImplementation(async (command) => {
      if (command === 'list_media_generations') return [];
      if (command === 'list_custom_providers') {
        return useCustomProvidersStore.getState().providers;
      }
      return undefined;
    });

    render(<MediaStudioView />);
    await waitFor(() => expect(useMediaStore.getState().hydrated).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: '选择生成模型' }));
    expect(await screen.findByRole('button', { name: 'wan3.0-video' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'viduq3-ad_reference2video' }),
    ).toBeInTheDocument();
  });

  it('media.ts 自动注入 providerBaseUrlOverrides，并在浏览器回退视频接口遇到 500/400 时自动重试 /videos（402 不重试）', async () => {
    useSettingsStore.setState({
      providerBaseUrlOverrides: {
        openai: 'https://img-proxy.example.com/v1',
        minimaxi: 'https://vid-proxy.example.com/v1',
      },
    });

    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'generate_image') {
        return makeImageItem({
          id: 'img-override',
          provider: (args as { input: GenerateImageInput }).input.provider,
        });
      }
      if (command === 'generate_video') {
        return makeVideoItem({
          id: 'vid-override',
          provider: (args as { input: GenerateVideoInput }).input.provider,
        });
      }
      return undefined;
    });

    await generateImage({
      provider: 'openai',
      model: 'gpt-image-1',
      mode: 't2i',
      prompt: 'test override',
      aspectRatio: '1:1',
      resolution: '1K',
      count: 1,
    });
    expect(mockedInvoke).toHaveBeenCalledWith('generate_image', {
      input: expect.objectContaining({
        provider: 'openai',
        baseUrlOverride: 'https://img-proxy.example.com/v1',
      }),
    });

    await generateVideo({
      provider: 'minimaxi',
      model: 'MiniMax-Hailuo-02',
      mode: 't2v',
      prompt: 'test video override',
      aspectRatio: '16:9',
      resolution: '1080p',
      durationSecs: 5,
    });
    expect(mockedInvoke).toHaveBeenCalledWith('generate_video', {
      input: expect.objectContaining({
        provider: 'minimaxi',
        baseUrlOverride: 'https://vid-proxy.example.com/v1',
      }),
    });

    // Browser fallback: /video/generations 返回 HTTP 500 时自动重试 /videos 成功
    setBrowserFallbackOverrideForTest(true);
    await handleBrowserFallbackInvoke('create_custom_provider', {
      input: {
        id: 'custom:relay',
        name: 'Relay',
        protocol: 'openai-compatible',
        baseUrl: 'https://relay.test/v1',
        modelIds: ['wan3.0-video'],
        selectedModelId: 'wan3.0-video',
        supportsThinking: false,
        supportsTools: false,
        streamMode: 'auto',
      },
    });
    await handleBrowserFallbackInvoke('set_api_key', {
      provider: 'custom:relay',
      apiKey: 'sk-live-relay',
    });

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'route mismatch' } }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'task_fallback_ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    const retryOk = await generateVideo({
      provider: 'custom:relay',
      model: 'wan3.0-video',
      mode: 't2v',
      prompt: '海边日落',
      aspectRatio: '16:9',
      resolution: '1080p',
      durationSecs: 5,
    });
    expect(retryOk.status).toBe('running');
    expect(retryOk.remoteTaskId).toBe('task_fallback_ok');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('https://relay.test/v1/video/generations');
    expect(fetchSpy.mock.calls[1]?.[0]).toBe('https://relay.test/v1/videos');

    // 402 余额不足属于计费错误，不应盲目重试下一个端点
    fetchSpy.mockClear();
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'Insufficient Balance' } }), {
        status: 402,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const billingFail = await generateVideo({
      provider: 'custom:relay',
      model: 'wan3.0-video',
      mode: 't2v',
      prompt: '海边日落',
      aspectRatio: '16:9',
      resolution: '1080p',
      durationSecs: 5,
    });
    expect(billingFail.status).toBe('failed');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('AI 润色接入真实 LLM 展示 loading 与真实来源提示，且同步 providerCustomModels/providerHiddenModels 与删除服务商自动回退', async () => {
    let resolvePolish: ((v: { prompt: string; usedLlm: boolean }) => void) | null = null;
    enrichPromptOverride.fn = () =>
      new Promise((resolve) => {
        resolvePolish = resolve;
      });

    useCustomProvidersStore.setState({
      hydrated: true,
      providers: [
        {
          id: 'custom:quwork',
          name: 'QuWork',
          protocol: 'openai-compatible',
          baseUrl: 'https://llm.quwork.cn/v1',
          modelIds: ['qwen-image-2.0', 'seedream-legacy'],
          selectedModelId: 'qwen-image-2.0',
          enabled: true,
          supportsThinking: true,
          supportsTools: true,
          streamMode: 'auto',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    useSettingsStore.setState({
      providerCustomModels: { 'custom:quwork': ['flux-2-ultra-image'] },
      providerHiddenModels: { 'custom:quwork': ['seedream-legacy'] },
    });

    mockedInvoke.mockImplementation(async (command) => {
      if (command === 'list_media_generations') return [];
      if (command === 'list_custom_providers') {
        return useCustomProvidersStore.getState().providers;
      }
      return undefined;
    });

    render(<MediaStudioView />);
    await waitFor(() => expect(useMediaStore.getState().hydrated).toBe(true));

    // 1. 验证 providerCustomModels 露出 & providerHiddenModels 隐藏
    fireEvent.click(screen.getByRole('button', { name: '选择生成模型' }));
    expect(await screen.findByRole('button', { name: 'flux-2-ultra-image' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'seedream-legacy' })).not.toBeInTheDocument();

    // 手动点选 QuWork 令 imageProviderTouched = true，随后删除 QuWork 验证自动回退可用渠道
    fireEvent.click(screen.getByRole('button', { name: 'flux-2-ultra-image' }));
    fireEvent.click(screen.getByRole('button', { name: '选择生成模型' }));
    act(() => {
      useCustomProvidersStore.setState({ providers: [] });
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '选择生成模型' })).toHaveTextContent('gpt-image-1');
    });

    // 2. 点击 AI 润色验证 loading 态与 LLM 真实润色提示
    fireEvent.change(screen.getByLabelText('画面描述'), {
      target: { value: '极简陶艺工作室' },
    });
    fireEvent.click(screen.getByRole('button', { name: /AI 润色/ }));
    expect(screen.getByRole('button', { name: /AI 润色/ })).toBeDisabled();
    expect(screen.getByText('润色中…')).toBeInTheDocument();

    act(() => {
      resolvePolish?.({
        prompt: '自然侧窗光下的极简陶艺工作室，手工釉面质感，中画幅 50mm 镜头',
        usedLlm: true,
      });
    });

    await waitFor(() => {
      expect((screen.getByLabelText('画面描述') as HTMLTextAreaElement).value).toContain(
        '手工釉面质感',
      );
      expect(screen.getByRole('status')).toHaveTextContent('已由模型润色提示词');
    });
  });

  it('支持失败记录一键重试生成、视频轮询手动停止/恢复以及画布与历史栏删除二次确认', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let retryCount = 0;
    let pollCalls = 0;
    const deletedIds: string[] = [];

    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_media_generations') {
        return [
          makeImageItem({
            id: 'img-failed-1',
            status: 'failed',
            progress: 0,
            outputUrls: [],
            thumbnailUrl: undefined,
            prompt: '重试生图测试',
            errorMessage: '上游限流 429',
          }),
          makeVideoItem({
            id: 'vid-poll-ctrl',
            status: 'running',
            progress: 20,
            outputUrls: [],
            prompt: '可取消轮询的视频任务',
          }),
        ];
      }
      if (command === 'list_custom_providers') return [];
      if (command === 'generate_image') {
        retryCount += 1;
        const input = (args as { input: GenerateImageInput }).input;
        return makeImageItem({
          id: 'img-retried-ok',
          prompt: input.prompt,
          status: 'succeeded',
        });
      }
      if (command === 'poll_video_generation') {
        pollCalls += 1;
        return makeVideoItem({
          id: 'vid-poll-ctrl',
          status: 'running',
          progress: 20 + pollCalls * 10,
          outputUrls: [],
          prompt: '可取消轮询的视频任务',
        });
      }
      if (command === 'delete_media_generation') {
        deletedIds.push((args as { id: string }).id);
        return undefined;
      }
      return undefined;
    });

    render(<MediaStudioView />);
    await waitFor(() => expect(screen.getByText('上游限流 429')).toBeInTheDocument());

    // 1. 失败记录支持一键「重试生成」
    fireEvent.click(screen.getByRole('button', { name: '重试生成' }));
    await waitFor(() => {
      expect(retryCount).toBe(1);
      expect(screen.getByRole('status')).toHaveTextContent('重试成功');
    });

    // 2. 顶栏删除按钮触发 ConfirmDialog 二次确认
    fireEvent.click(screen.getByRole('button', { name: '删除作品' }));
    expect(deletedIds).toEqual([]);
    const confirmHeading = await screen.findByText('确认删除图像作品？');
    const confirmDialog = confirmHeading.closest('[role="dialog"]') as HTMLElement;
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '删除' }));
    await waitFor(() => {
      expect(deletedIds).toEqual(['img-retried-ok']);
    });

    // 3. 切到视频任务，测试手动停止轮询与恢复轮询
    fireEvent.click(screen.getByRole('tab', { name: /AI 生视频/ }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '停止自动轮询' })).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole('button', { name: '停止自动轮询' }));
    expect(screen.getByText('已暂停自动轮询')).toBeInTheDocument();
    const callsBeforeWait = pollCalls;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4500);
    });
    expect(pollCalls).toBe(callsBeforeWait);

    // 点击「恢复自动轮询」立即触发刷新
    fireEvent.click(screen.getByRole('button', { name: '恢复自动轮询' }));
    await waitFor(() => {
      expect(pollCalls).toBeGreaterThan(callsBeforeWait);
    });
  });

  it('Lightbox 在单图与多变体混合画廊中支持左右按钮及 ArrowLeft/ArrowRight 跨作品翻页、首尾边界禁用且缩放态无裁切', async () => {
    mockedInvoke.mockImplementation(async (command) => {
      if (command === 'list_media_generations') {
        return [
          makeImageItem({
            id: 'img-single-1',
            prompt: '画廊作品一（单图）',
            outputUrls: [SAMPLE_IMAGE_DATA_URL],
            thumbnailUrl: SAMPLE_IMAGE_DATA_URL,
          }),
          makeImageItem({
            id: 'img-multi-2',
            prompt: '画廊作品二（双变体）',
            outputUrls: [SAMPLE_IMAGE_DATA_URL, SAMPLE_IMAGE_2_DATA_URL],
            thumbnailUrl: SAMPLE_IMAGE_DATA_URL,
          }),
          makeImageItem({
            id: 'img-single-3',
            prompt: '画廊作品三（单图）',
            outputUrls: [SAMPLE_IMAGE_2_DATA_URL],
            thumbnailUrl: SAMPLE_IMAGE_2_DATA_URL,
          }),
        ];
      }
      if (command === 'list_custom_providers') return [];
      return undefined;
    });

    render(<MediaStudioView />);
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /放大检视：画廊作品一（单图）/ }),
      ).toBeInTheDocument(),
    );

    // 打开首张单图作品的灯箱：上一张边界禁用，下一张可用，显示「作品 1 / 3」
    fireEvent.click(screen.getByRole('button', { name: /放大检视：画廊作品一（单图）/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('作品 1 / 3')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '上一张' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '下一张' })).toBeEnabled();

    // 放大模式下校验可滚动视口无 scale-[1.55] 居中裁切，且仍可按 ArrowRight 切到下一项作品
    fireEvent.click(within(dialog).getByRole('button', { name: '放大画面' }));
    const viewport = within(dialog).getByTestId('lightbox-image-viewport');
    expect(viewport).toHaveClass('overflow-auto');
    expect(viewport).not.toHaveClass('items-center');

    // ArrowRight -> 进入作品二（第 1 变体），自动退出缩放
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => {
      expect(within(dialog).getByText('作品 2 / 3')).toBeInTheDocument();
      expect(within(dialog).getByText('1 / 2')).toBeInTheDocument();
    });
    expect(within(dialog).getByRole('button', { name: '上一张' })).toBeEnabled();

    // ArrowRight -> 切到作品二第 2 变体
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(within(dialog).getByText('2 / 2')).toBeInTheDocument();

    // 点击「下一张」按钮 -> 进入末尾作品三（单图），下一张边界禁用
    fireEvent.click(within(dialog).getByRole('button', { name: '下一张' }));
    await waitFor(() => {
      expect(within(dialog).getByText('作品 3 / 3')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: '下一张' })).toBeDisabled();
    });

    // 在末尾作品再按 ArrowRight 保持边界不越界
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(within(dialog).getByText('作品 3 / 3')).toBeInTheDocument();

    // ArrowLeft -> 回到作品二（第 2 变体）
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    await waitFor(() => {
      expect(within(dialog).getByText('作品 2 / 3')).toBeInTheDocument();
      expect(within(dialog).getByText('2 / 2')).toBeInTheDocument();
    });

    // ArrowLeft -> 作品二第 1 变体；再 ArrowLeft -> 作品一（首边界禁用）
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(within(dialog).getByText('1 / 2')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    await waitFor(() => {
      expect(within(dialog).getByText('作品 1 / 3')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: '上一张' })).toBeDisabled();
    });
  });
});
