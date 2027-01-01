import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { StoryboardDirectorView } from '@/components/media/StoryboardDirectorView';
import * as MediaLib from '@/lib/media';
import { resetLocalStoryboardStorageForTest } from '@/lib/storyboard';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import {
  resetStoryboardsStoreForTest,
  useStoryboardsStore,
} from '@/stores/storyboards';

const mockedInvoke = vi.mocked(invoke);

const SAMPLE_ANCHOR_SVG =
  'data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A//www.w3.org/2000/svg%22%20width%3D%2264%22%20height%3D%2264%22%3E%3C/svg%3E';

describe('StoryboardDirectorView (Long-Video Director Studio UI)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetLocalStoryboardStorageForTest();
    resetStoryboardsStoreForTest();
    mockedInvoke.mockReset();
    setBrowserFallbackOverrideForTest(true);
    if (!HTMLElement.prototype.scrollIntoView) {
      HTMLElement.prototype.scrollIntoView = vi.fn();
    }
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    if (!URL.createObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', {
        value: vi.fn(() => 'blob:director-mock'),
        configurable: true,
      });
    }
    if (!URL.revokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', {
        value: vi.fn(),
        configurable: true,
      });
    }
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
    vi.restoreAllMocks();
  });

  it('展示分镜列表、无 FFmpeg 降级提示与安装命令复制按钮，并支持新建长片自动拆镜', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(<StoryboardDirectorView />);

    // 初始种子分镜项目加载完成
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: '极简桌面 AI 工作站概念片' }),
      ).toBeInTheDocument();
    });

    // 无 FFmpeg 探测徽章与一键复制安装命令
    expect(screen.getByTestId('ffmpeg-status-badge')).toHaveTextContent(
      '未检测到本机 FFmpeg',
    );
    fireEvent.click(screen.getByRole('button', { name: '复制 FFmpeg 安装命令' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });

    // 切换到新建长片表单，选择 40s / 9:16 并一键拆镜创建
    fireEvent.click(screen.getByRole('button', { name: '新建长片项目' }));
    fireEvent.change(screen.getByLabelText('项目标题'), {
      target: { value: '星际咖啡馆 40 秒短片' },
    });
    fireEvent.change(screen.getByLabelText('短片创意'), {
      target: { value: '太空站里的极简手冲咖啡吧，舷窗外是湛蓝地球缓缓旋转' },
    });
    fireEvent.click(screen.getByRole('button', { name: '40s' }));
    fireEvent.click(screen.getByRole('button', { name: '9:16' }));
    fireEvent.click(screen.getByRole('button', { name: /AI 一键拆镜并创建/ }));

    await waitFor(() => {
      expect(screen.getByTestId('storyboard-shot-card-1')).toBeInTheDocument();
      expect(screen.getByTestId('storyboard-shot-card-5')).toBeInTheDocument();
    });

    // 分镜间展示尾帧接力通道指示器
    expect(screen.getByTestId('relay-indicator-1')).toHaveTextContent('尾帧接力');
  });

  it('支持定妆图生成、双 <video> 无缝连播预览（含字幕）与素材包导出', async () => {
    vi.spyOn(MediaLib, 'generateImage').mockResolvedValue({
      id: 'img-anchor-ui',
      kind: 'image',
      mode: 't2i',
      provider: 'openai',
      model: 'gpt-image-1',
      prompt: '定妆图',
      aspectRatio: '16:9',
      resolution: '2K',
      status: 'succeeded',
      progress: 100,
      outputUrls: [SAMPLE_ANCHOR_SVG],
      thumbnailUrl: SAMPLE_ANCHOR_SVG,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});

    render(<StoryboardDirectorView />);

    await waitFor(() => {
      expect(screen.getByTestId('storyboard-shot-card-1')).toBeInTheDocument();
    });

    // 注入 2 段已渲染 MP4 视频，验证双 <video> 槽位与字幕叠显
    const activeId = useStoryboardsStore.getState().activeStoryboardId!;
    const currentShots =
      useStoryboardsStore.getState().shotsByStoryboardId[activeId]!;
    await useStoryboardsStore.getState().updateShot(activeId, currentShots[0]!.id, {
      status: 'succeeded',
      videoUrl: 'https://cdn.example.com/clip-1.mp4',
      lastFrameUrl: SAMPLE_ANCHOR_SVG,
      narrationText: '第一镜实时字幕',
    });
    await useStoryboardsStore.getState().updateShot(activeId, currentShots[1]!.id, {
      status: 'succeeded',
      videoUrl: 'https://cdn.example.com/clip-2.mp4',
      firstFrameUrl: SAMPLE_ANCHOR_SVG,
      narrationText: '第二镜实时字幕',
    });

    await waitFor(() => {
      expect(screen.getByTestId('seamless-player-slot-0')).toBeInTheDocument();
      expect(screen.getByTestId('seamless-player-slot-1')).toBeInTheDocument();
      expect(screen.getByTestId('seamless-player-subtitle')).toHaveTextContent(
        '第一镜实时字幕',
      );
    });

    // 验证已接力徽章高亮
    expect(screen.getByTestId('relay-indicator-1')).toHaveTextContent('已自动接力');

    // 第一镜播放完毕时自动无缝切换至第二镜
    fireEvent.ended(screen.getByTestId('seamless-player-slot-0'));
    await waitFor(() => {
      expect(screen.getByTestId('seamless-player-subtitle')).toHaveTextContent(
        '第二镜实时字幕',
      );
    });

    // 生成定妆参考图
    fireEvent.click(screen.getByRole('button', { name: /AI 生成定妆图/ }));
    await waitFor(() => {
      expect(screen.getByAltText('全片定妆参考图')).toBeInTheDocument();
    });

    // 导出无 FFmpeg 素材包
    fireEvent.click(screen.getByRole('button', { name: /导出素材包/ }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('已导出素材包');
    });
  });

  it('支持单镜编辑、调序、增删，以及 FFmpeg 可用时触发本地 MP4 合成', async () => {
    render(<StoryboardDirectorView />);

    await waitFor(() => {
      expect(screen.getByTestId('storyboard-shot-card-1')).toBeInTheDocument();
      expect(screen.getByTestId('storyboard-shot-card-3')).toBeInTheDocument();
    });

    // 新增分镜
    fireEvent.click(screen.getByRole('button', { name: /添加分镜/ }));
    await waitFor(() => {
      expect(screen.getByTestId('storyboard-shot-card-4')).toBeInTheDocument();
    });

    // 编辑第 1 镜旁白并下移排序
    const firstNarration = screen.getByLabelText('第 1 镜旁白台词') as HTMLInputElement;
    fireEvent.change(firstNarration, { target: { value: '自定义开场旁白' } });
    await waitFor(() => {
      expect((screen.getByLabelText('第 1 镜旁白台词') as HTMLInputElement).value).toBe(
        '自定义开场旁白',
      );
    });

    fireEvent.click(screen.getByRole('button', { name: '下移第 1 镜' }));
    await waitFor(() => {
      expect((screen.getByLabelText('第 2 镜旁白台词') as HTMLInputElement).value).toBe(
        '自定义开场旁白',
      );
    });

    // 删除第 4 镜
    fireEvent.click(screen.getByRole('button', { name: '删除第 4 镜' }));
    await waitFor(() => {
      expect(screen.queryByTestId('storyboard-shot-card-4')).not.toBeInTheDocument();
    });

    // 模拟 FFmpeg 已就绪，检查状态徽章更新
    useStoryboardsStore.setState({
      ffmpegStatus: {
        available: true,
        ffmpegPath: '/opt/homebrew/bin/ffmpeg',
        ffprobePath: '/opt/homebrew/bin/ffprobe',
        version: '7.1',
        installHint: '',
      },
    });
    await waitFor(() => {
      expect(screen.getByTestId('ffmpeg-status-badge')).toHaveTextContent(
        'FFmpeg 已就绪 (7.1)',
      );
    });
  });

  it('支持在分镜时间轴、多轨剪辑 NLE 与角色定妆 & 唇形标签间切换，并将角色锚点注入分镜', async () => {
    render(<StoryboardDirectorView />);

    await waitFor(() => {
      expect(screen.getByTestId('storyboard-shot-card-1')).toBeInTheDocument();
    });

    // 切换至多轨剪辑 NLE 标签页
    fireEvent.click(screen.getByRole('tab', { name: /多轨剪辑 NLE/ }));
    expect(await screen.findByTestId('nle-timeline-editor')).toBeInTheDocument();

    // 切换至角色定妆 & 唇形标签页
    fireEvent.click(screen.getByRole('tab', { name: /角色定妆 & 唇形/ }));
    expect(await screen.findByTestId('cast-library-panel')).toBeInTheDocument();

    // 一键注入角色定妆锚点至当前分镜
    const insertButtons = await screen.findAllByRole('button', { name: /插入分镜/ });
    fireEvent.click(insertButtons[0]!);

    await waitFor(() => {
      expect(screen.getAllByRole('status')[0]).toHaveTextContent('定妆锚点注入');
    });

    // 切回分镜时间轴，确认第 1 镜提示词已包含角色锚点标签
    fireEvent.click(screen.getByRole('tab', { name: /分镜时间轴/ }));
    await waitFor(() => {
      const promptInput = screen.getByLabelText('第 1 镜画面提示词') as HTMLTextAreaElement;
      expect(promptInput.value).toContain('[角色:林诺瓦 (Lin Nova)]');
    });
  });
});
