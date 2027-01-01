import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import {
  DEFAULT_NLE_CAPTION_STYLE,
  NLE_CAPTION_PRESETS,
  createDefaultNleTimeline,
  deleteCastProfile,
  generateTimelineCaptionFrames,
  getNleTimeline,
  listCastProfiles,
  renderCaptionOverlayPng,
  renderNleTimeline,
  resetDirectorNleFallbackForTest,
  saveNleTimeline,
  submitLipsyncJob,
  upsertCastProfile,
} from '@/lib/v4/director-nle';

const mockedInvoke = vi.mocked(invoke);

describe('lib/v4/director-nle', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    resetDirectorNleFallbackForTest();
    setBrowserFallbackOverrideForTest(null);
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
  });

  it('纯 Canvas 2D 透明 PNG 字幕帧生成器兼容 glow/box/karaoke/minimal 与无 2D 上下文环境', () => {
    for (const preset of ['glow', 'box', 'karaoke', 'minimal'] as const) {
      const res = renderCaptionOverlayPng('Claw v4.0 导演台测试', NLE_CAPTION_PRESETS[preset], {
        width: 1280,
        height: 720,
        karaokeProgress: 0.5,
      });
      expect(res.pngDataUrl.startsWith('data:image/png;base64,')).toBe(true);
      expect(res.width).toBe(1280);
      expect(res.height).toBe(720);
    }

    const tl = createDefaultNleTimeline('sb_test');
    const frames = generateTimelineCaptionFrames(tl);
    expect(frames).toHaveLength(2);
    expect(frames[0]?.pngDataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('浏览器降级模式下支持 Cast Bible CRUD、NLE 时间轴保存/渲染与唇形同步校验', async () => {
    setBrowserFallbackOverrideForTest(true);

    const initialCasts = await listCastProfiles();
    expect(initialCasts.length).toBeGreaterThanOrEqual(2);

    const savedCast = await upsertCastProfile({
      name: '苏晴 (Su Qing)',
      roleTag: '解说员',
      promptAnchor: 'Studio portrait, crisp lighting',
      referenceImages: ['https://example.com/ref1.png'],
      voiceId: 'zh_female_clear',
      voiceModel: 'speech-02-hd',
      styleSeed: 123456,
    });
    expect(savedCast.name).toBe('苏晴 (Su Qing)');
    expect(await deleteCastProfile(savedCast.id)).toBe(true);

    const tl = await getNleTimeline('sb_01');
    expect(tl.tracks).toHaveLength(5);
    tl.duckingEnabled = true;
    tl.captionStyle = { ...DEFAULT_NLE_CAPTION_STYLE, preset: 'karaoke' };
    const persisted = await saveNleTimeline(tl);
    expect(persisted.captionStyle.preset).toBe('karaoke');

    const rendered = await renderNleTimeline({ timeline: persisted });
    expect(rendered.ok).toBe(true);
    expect(rendered.subtitleMode).toBe('png_overlay');
    expect(rendered.ffmpegCommandPreview).toContain('sidechaincompress');

    const job = await submitLipsyncJob({
      provider: 'kling',
      portraitUrl: 'https://example.com/portrait.png',
      audioUrl: 'https://example.com/voice.mp3',
      castId: 'cast_lin_nova',
    });
    expect(job.status).toBe('completed');

    await expect(
      submitLipsyncJob({
        provider: 'custom',
        portraitUrl: 'file:///etc/passwd',
        audioUrl: 'https://example.com/voice.mp3',
      }),
    ).rejects.toThrow();
  });

  it('Tauri IPC 模式正确映射 media/nle_timeline.rs DTO 字段', async () => {
    setBrowserFallbackOverrideForTest(false);

    mockedInvoke.mockResolvedValueOnce({
      outputPath: '/tmp/out.mp4',
      durationSecs: 12.5,
      captionMode: 'canvas_png',
    });
    const tl = createDefaultNleTimeline('sb_ipc');
    const res = await renderNleTimeline({ timeline: tl });
    expect(res).toMatchObject({
      ok: true,
      exportPath: '/tmp/out.mp4',
      durationSec: 12.5,
      subtitleMode: 'png_overlay',
    });
    expect(mockedInvoke).toHaveBeenCalledWith(
      'render_nle_timeline',
      expect.objectContaining({
        input: expect.objectContaining({
          storyboardId: 'sb_ipc',
          duckingEnabled: true,
          burnSubtitles: true,
        }),
      }),
    );
  });
});
