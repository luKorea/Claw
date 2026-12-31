import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import {
  buildStoryboardScriptMarkdown,
  buildStoryboardSrt,
  deleteStoryboard,
  detectFfmpegStatus,
  exportStoryboardBundle,
  formatSrtTimestamp,
  getFfmpegInstallCommand,
  getStoryboardDetail,
  listStoryboards,
  resetLocalStoryboardStorageForTest,
  stitchStoryboardVideo,
  upsertStoryboard,
  upsertStoryboardShots,
  type Storyboard,
  type StoryboardShot,
} from '@/lib/storyboard';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';

const mockedInvoke = vi.mocked(invoke);

function makeBoard(overrides: Partial<Storyboard> = {}): Storyboard {
  return {
    id: 'sb-1',
    title: '极简桌面宣传片',
    concept: '清晨阳光照进工作室',
    targetDurationSecs: 15,
    aspectRatio: '16:9',
    resolution: '1080p',
    styleAnchorImageUrl: null,
    videoProvider: 'minimaxi',
    videoModel: 'MiniMax-Hailuo-02',
    voiceoverEnabled: true,
    subtitleEnabled: true,
    transition: 'fade',
    finalVideoPath: null,
    status: 'draft',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeShot(overrides: Partial<StoryboardShot> = {}): StoryboardShot {
  return {
    id: 'shot-1',
    storyboardId: 'sb-1',
    seq: 0,
    prompt: '清晨阳光穿过落地窗',
    cameraMotion: '缓慢推近',
    narrationText: '清晨第一缕光唤醒桌面。',
    durationSecs: 5,
    firstFrameUrl: null,
    lastFrameUrl: null,
    mediaGenerationId: null,
    videoUrl: 'https://cdn.example.com/shot-1.mp4',
    audioPath: null,
    status: 'succeeded',
    errorMessage: null,
    ...overrides,
  };
}

describe('storyboard lib (IPC, Local Fallback, SRT & Bundle Export)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetLocalStoryboardStorageForTest();
    mockedInvoke.mockReset();
    setBrowserFallbackOverrideForTest(null);
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
    vi.restoreAllMocks();
  });

  it('formatSrtTimestamp 与 buildStoryboardSrt 生成准确累计时间轴 SRT 字幕', () => {
    expect(formatSrtTimestamp(0)).toBe('00:00:00,000');
    expect(formatSrtTimestamp(5.5)).toBe('00:00:05,500');
    expect(formatSrtTimestamp(3661.25)).toBe('01:01:01,250');

    const srt = buildStoryboardSrt([
      makeShot({ id: 's2', seq: 1, durationSecs: 8, narrationText: '第二镜旁白' }),
      makeShot({ id: 's1', seq: 0, durationSecs: 5, narrationText: '第一镜旁白' }),
      makeShot({ id: 's3', seq: 2, durationSecs: 5, narrationText: '   ' }),
      makeShot({ id: 's4', seq: 3, durationSecs: 10, narrationText: '第四镜收尾' }),
    ]);

    expect(srt).toBe(
      [
        '1\n00:00:00,000 --> 00:00:05,000\n第一镜旁白',
        '2\n00:00:05,000 --> 00:00:13,000\n第二镜旁白',
        '3\n00:00:18,000 --> 00:00:28,000\n第四镜收尾',
      ].join('\n\n') + '\n',
    );
  });

  it('buildStoryboardScriptMarkdown 输出完整脚本元信息与有序分镜', () => {
    const md = buildStoryboardScriptMarkdown(makeBoard(), [
      makeShot({ seq: 0, prompt: '开场广角', narrationText: '旁白一', durationSecs: 5 }),
      makeShot({ id: 'shot-2', seq: 1, prompt: '特写推镜', narrationText: '旁白二', durationSecs: 10 }),
    ]);
    expect(md).toContain('# 极简桌面宣传片');
    expect(md).toContain('15s / 15s');
    expect(md).toContain('Shot 1（0s – 5s · 5s）');
    expect(md).toContain('Shot 2（5s – 15s · 10s）');
    expect(md).toContain('旁白二');
  });

  it('getFfmpegInstallCommand 按平台返回正确安装命令', () => {
    expect(getFfmpegInstallCommand('MacIntel').command).toBe('brew install ffmpeg');
    expect(getFfmpegInstallCommand('Win32').command).toBe('winget install Gyan.FFmpeg');
    expect(getFfmpegInstallCommand('Linux x86_64').command).toBe('sudo apt install ffmpeg');
  });

  it('Tauri IPC 模式透传所有 Storyboard 与 FFmpeg 命令及严格 camelCase 参数', async () => {
    mockedInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'list_storyboards') return [makeBoard()];
      if (cmd === 'get_storyboard_detail') {
        return { storyboard: makeBoard(), shots: [makeShot()] };
      }
      if (cmd === 'upsert_storyboard') return makeBoard();
      if (cmd === 'upsert_storyboard_shots') return [makeShot()];
      if (cmd === 'detect_ffmpeg_status') {
        return {
          available: true,
          ffmpegPath: '/opt/homebrew/bin/ffmpeg',
          ffprobePath: '/opt/homebrew/bin/ffprobe',
          version: '7.1',
          installHint: '',
        };
      }
      if (cmd === 'stitch_storyboard_video') {
        return {
          outputPath: '/tmp/final.mp4',
          srtPath: '/tmp/final.srt',
          durationSecs: 15,
          shotCount: 3,
          fileSizeBytes: 204800,
          width: 1920,
          height: 1080,
          transition: 'fade',
          hasAudio: false,
          hasSubtitles: true,
        };
      }
      return undefined;
    });

    expect(await listStoryboards()).toHaveLength(1);
    expect(mockedInvoke).toHaveBeenCalledWith('list_storyboards');

    const detail = await getStoryboardDetail('sb-1');
    expect(detail?.shots).toHaveLength(1);
    expect(mockedInvoke).toHaveBeenCalledWith('get_storyboard_detail', { id: 'sb-1' });

    await upsertStoryboard(makeBoard());
    expect(mockedInvoke).toHaveBeenCalledWith(
      'upsert_storyboard',
      expect.objectContaining({ input: expect.objectContaining({ id: 'sb-1' }) }),
    );

    await upsertStoryboardShots('sb-1', [makeShot()]);
    expect(mockedInvoke).toHaveBeenCalledWith('upsert_storyboard_shots', {
      storyboardId: 'sb-1',
      shots: [expect.objectContaining({ id: 'shot-1', seq: 0 })],
      replaceExisting: true,
    });

    await deleteStoryboard('sb-1');
    expect(mockedInvoke).toHaveBeenCalledWith('delete_storyboard', { id: 'sb-1' });

    const ffmpeg = await detectFfmpegStatus();
    expect(ffmpeg.available).toBe(true);
    expect(ffmpeg.version).toBe('7.1');

    const stitched = await stitchStoryboardVideo({
      title: '极简桌面宣传片',
      aspectRatio: '16:9',
      resolution: '1080p',
      transition: 'fade',
      burnSubtitles: true,
      shots: [{ videoSource: 'https://cdn.example.com/s1.mp4', durationSecs: 5 }],
    });
    expect(stitched.outputPath).toBe('/tmp/final.mp4');
    expect(mockedInvoke).toHaveBeenCalledWith(
      'stitch_storyboard_video',
      expect.objectContaining({
        input: expect.objectContaining({
          burnSubtitles: true,
          shots: [{ videoSource: 'https://cdn.example.com/s1.mp4', durationSecs: 5 }],
        }),
      }),
    );
  });

  it('浏览器预览降级模式支持 localStorage 完整 CRUD 与素材包导出', async () => {
    setBrowserFallbackOverrideForTest(true);

    const seeded = await listStoryboards();
    expect(seeded.length).toBeGreaterThanOrEqual(1);

    const created = await upsertStoryboard({
      title: '本地演示长片',
      concept: '未来海滨城市日落',
      targetDurationSecs: 25,
      aspectRatio: '16:9',
      resolution: '1080p',
      videoProvider: 'minimaxi',
      videoModel: 'MiniMax-Hailuo-02',
      voiceoverEnabled: true,
      subtitleEnabled: true,
      transition: 'fade',
      status: 'draft',
    });

    await upsertStoryboardShots(created.id, [
      makeShot({ id: 's-local-1', storyboardId: created.id, seq: 0 }),
    ]);

    const detail = await getStoryboardDetail(created.id);
    expect(detail?.storyboard.title).toBe('本地演示长片');
    expect(detail?.shots).toHaveLength(1);

    const ffmpeg = await detectFfmpegStatus();
    expect(ffmpeg.available).toBe(false);

    if (!URL.createObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', {
        value: vi.fn(() => 'blob:mock-url'),
        configurable: true,
      });
    }
    if (!URL.revokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', {
        value: vi.fn(),
        configurable: true,
      });
    }
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const bundle = await exportStoryboardBundle(created, detail!.shots);
    expect(bundle.scriptExported).toBe(true);
    expect(bundle.srtExported).toBe(true);
    expect(bundle.exportedClips).toHaveLength(1);

    await deleteStoryboard(created.id);
    expect(await getStoryboardDetail(created.id)).toBeNull();
  });
});
