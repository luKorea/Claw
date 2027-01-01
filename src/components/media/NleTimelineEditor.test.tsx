import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CastLibraryPanel } from '@/components/media/CastLibraryPanel';
import { NleTimelineEditor } from '@/components/media/NleTimelineEditor';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import { resetDirectorNleFallbackForTest } from '@/lib/v4/director-nle';
import { useDirectorNleStore } from '@/stores/v4Workstation';

describe('NleTimelineEditor & CastLibraryPanel (Pillar 4 Director 2.0)', () => {
  beforeEach(() => {
    resetDirectorNleFallbackForTest();
    useDirectorNleStore.setState({
      loading: false,
      rendering: false,
      error: null,
      casts: [],
      timeline: null,
      lastRenderResult: null,
      lipsyncJobs: [],
    });
    setBrowserFallbackOverrideForTest(true);
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
    vi.restoreAllMocks();
  });

  it('渲染 5 轨 NLE 时间轴、支持片段添加/变速/BGM 闪避、Canvas 花字预设切换与一键 FFmpeg 渲染', async () => {
    render(
      <NleTimelineEditor
        storyboardId="sb_nle_test"
        storyboardTitle="Claw 4.0 概念片"
        ffmpegAvailable
      />,
    );

    // 5 条轨道全部渲染
    await waitFor(() => {
      expect(screen.getByTestId('nle-track-video')).toBeInTheDocument();
      expect(screen.getByTestId('nle-track-broll')).toBeInTheDocument();
      expect(screen.getByTestId('nle-track-voiceover')).toBeInTheDocument();
      expect(screen.getByTestId('nle-track-bgm')).toBeInTheDocument();
      expect(screen.getByTestId('nle-track-caption')).toBeInTheDocument();
    });

    // Live <canvas> 花字预览区存在
    expect(screen.getByTestId('nle-caption-preview-canvas')).toBeInTheDocument();

    // 切换卡拉 OK 预设并展示进度滑块
    fireEvent.click(screen.getByRole('button', { name: /卡拉OK双色/ }));
    expect(screen.getByLabelText('卡拉 OK 高亮进度')).toBeInTheDocument();
    expect(useDirectorNleStore.getState().timeline?.captionStyle.preset).toBe('karaoke');

    // 预渲染透明 PNG 叠层帧
    fireEvent.click(screen.getByRole('button', { name: /预渲染 PNG 叠层帧/ }));
    expect(screen.getByRole('status')).toHaveTextContent('透明 PNG 花字叠层');

    // 切换片段倍速为 1.5x
    fireEvent.click(screen.getByRole('button', { name: '1.5x' }));
    expect(
      useDirectorNleStore.getState().timeline?.tracks[0]?.clips[0]?.speed,
    ).toBe(1.5);

    // 切换 BGM 自动闪避开关 & 调整 BGM 音量
    const duckSwitch = screen.getByLabelText('BGM 自动闪避');
    fireEvent.click(duckSwitch);
    expect(useDirectorNleStore.getState().timeline?.duckingEnabled).toBe(false);

    fireEvent.change(screen.getByLabelText('BGM 音量'), { target: { value: '45' } });
    expect(useDirectorNleStore.getState().timeline?.bgmVolume).toBeCloseTo(0.45, 2);

    // 新增视频片段
    const beforeClips =
      useDirectorNleStore.getState().timeline?.tracks[0]?.clips.length ?? 0;
    fireEvent.click(screen.getByRole('button', { name: /添加片段到 主视频轨/ }));
    expect(
      useDirectorNleStore.getState().timeline?.tracks[0]?.clips.length,
    ).toBe(beforeClips + 1);

    // 保存时间轴
    fireEvent.click(screen.getByRole('button', { name: /保存时间轴/ }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('已持久化保存');
    });

    // 一键 FFmpeg 多轨渲染
    fireEvent.click(screen.getByRole('button', { name: /一键 FFmpeg 多轨渲染/ }));
    await waitFor(() => {
      expect(screen.getByTestId('nle-render-result')).toHaveTextContent(
        'Canvas PNG 透明叠加',
      );
    });
  });

  it('支持角色定妆库增删改、一键注入分镜与可插拔唇形同步任务提交', async () => {
    const onInsert = vi.fn();
    render(
      <CastLibraryPanel
        onInsertCastIntoShot={onInsert}
        activeStoryboardTitle="星际咖啡馆"
      />,
    );

    // 初始种子角色渲染完成
    await waitFor(() => {
      expect(screen.getByTestId('cast-card-cast_lin_nova')).toBeInTheDocument();
    });

    // 快速注入分镜回调
    const insertBtns = screen.getAllByRole('button', { name: /插入分镜/ });
    fireEvent.click(insertBtns[0]!);
    expect(onInsert).toHaveBeenCalledTimes(1);
    expect(onInsert.mock.calls[0]?.[0]?.id).toBe('cast_lin_nova');

    // 新建角色（含参考图 URL 与风格种子）
    fireEvent.click(screen.getByRole('button', { name: /新建角色/ }));
    fireEvent.change(screen.getByLabelText('角色名称'), {
      target: { value: '苏晴 (Luna)' },
    });
    fireEvent.change(screen.getByLabelText('角色定位标签'), {
      target: { value: '反派 · 量子黑客' },
    });
    fireEvent.change(screen.getByLabelText('提示词定妆锚点 (Prompt Anchor)'), {
      target: { value: 'silver bob hair, obsidian trench coat, cybernetic visor' },
    });
    fireEvent.change(screen.getByLabelText('参考图 URL'), {
      target: { value: 'https://cdn.example.com/luna-front.png' },
    });
    fireEvent.click(screen.getByRole('button', { name: '添加 URL' }));
    fireEvent.click(screen.getByRole('button', { name: '保存角色卡' }));

    await waitFor(() => {
      expect(screen.getByText('苏晴 (Luna)')).toBeInTheDocument();
    });

    // 删除新建角色
    fireEvent.click(screen.getByRole('button', { name: '删除角色 苏晴 (Luna)' }));
    await waitFor(() => {
      expect(screen.queryByText('苏晴 (Luna)')).not.toBeInTheDocument();
    });

    // 提交唇形同步任务（切换 Wan 适配器）
    fireEvent.click(screen.getByRole('button', { name: /Wan 万相数字人/ }));
    fireEvent.change(screen.getByLabelText('人像照片 / 源视频 URL'), {
      target: { value: 'https://cdn.example.com/portrait.png' },
    });
    fireEvent.change(screen.getByLabelText('驱动对白音频 URL (.mp3 / .wav)'), {
      target: { value: 'https://cdn.example.com/dialogue.mp3' },
    });
    fireEvent.click(screen.getByRole('button', { name: /提交唇形同步任务/ }));

    await waitFor(() => {
      expect(useDirectorNleStore.getState().lipsyncJobs).toHaveLength(1);
      expect(screen.getByRole('status')).toHaveTextContent('唇形同步任务');
    });
  });
});
