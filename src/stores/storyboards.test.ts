import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import * as MediaLib from '@/lib/media';
import * as VideoFrameLib from '@/lib/video-frame';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import { resetLocalStoryboardStorageForTest } from '@/lib/storyboard';
import {
  resetProviderKeysStoreForTest,
  useProviderKeysStore,
} from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import {
  buildDeterministicFallbackShots,
  buildVideoContinuationPrompt,
  parseStoryboardPlanJson,
  resetStoryboardsStoreForTest,
  useStoryboardsStore,
} from '@/stores/storyboards';
import type { MediaGeneration } from '@/types/media';

const mockedInvoke = vi.mocked(invoke);

const ANCHOR_PNG = 'data:image/png;base64,ANCHORFRAME';
const LAST_FRAME_1 = 'data:image/png;base64,SHOT1LASTFRAME';
const LAST_FRAME_2 = 'data:image/png;base64,SHOT2LASTFRAME';

describe('storyboards store (Director Pipeline & Last-Frame Relay)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetLocalStoryboardStorageForTest();
    resetStoryboardsStoreForTest();
    resetProviderKeysStoreForTest();
    mockedInvoke.mockReset();
    setBrowserFallbackOverrideForTest(true);
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
    vi.restoreAllMocks();
  });

  it('parseStoryboardPlanJson 支持纯数组、Markdown 围栏和 { shots } 包装，并规范化时长', () => {
    const fenced = '```json\n[{"prompt":"开场镜头","cameraMotion":"缓慢推近","narrationText":"欢迎","durationSecs":6}]\n```';
    const parsed = parseStoryboardPlanJson(fenced, 25);
    expect(parsed).toEqual([
      {
        prompt: '开场镜头',
        cameraMotion: '缓慢推近',
        narrationText: '欢迎',
        durationSecs: 5,
      },
    ]);

    const wrapped = JSON.stringify({
      shots: [
        { visual_prompt: '第二镜', camera_motion: '环绕航拍', narration: '推进', duration: 14 },
      ],
    });
    const parsedWrapped = parseStoryboardPlanJson(wrapped, 40);
    expect(parsedWrapped).toEqual([
      {
        prompt: '第二镜',
        cameraMotion: '环绕航拍',
        narrationText: '推进',
        durationSecs: 15,
      },
    ]);

    expect(parseStoryboardPlanJson('not json at all', 25)).toBeNull();
  });

  it('buildDeterministicFallbackShots 针对 15s/25s/40s/60s 生成合理分镜数与总时长', () => {
    const s15 = buildDeterministicFallbackShots('极简手表广告', 15);
    expect(s15).toHaveLength(3);
    expect(s15.reduce((a, b) => a + b.durationSecs, 0)).toBe(15);

    const s40 = buildDeterministicFallbackShots('极简手表广告', 40);
    expect(s40).toHaveLength(5);
    expect(s40.reduce((a, b) => a + b.durationSecs, 0)).toBe(40);

    const s60 = buildDeterministicFallbackShots('极简手表广告', 60);
    expect(s60).toHaveLength(6);
    expect(s60.reduce((a, b) => a + b.durationSecs, 0)).toBe(60);

    expect(buildVideoContinuationPrompt('雨夜霓虹街道')).toContain('承接上一镜尾帧');
  });

  it('全链路编排：创建项目 -> 生成定妆锚点 -> 尾帧接力串行渲染 -> 单镜编辑/调序/删除', async () => {
    const generateImageSpy = vi
      .spyOn(MediaLib, 'generateImage')
      .mockResolvedValue({
        id: 'img-anchor-1',
        kind: 'image',
        mode: 't2i',
        provider: 'openai',
        model: 'gpt-image-1',
        prompt: '定妆图',
        aspectRatio: '16:9',
        resolution: '2K',
        status: 'succeeded',
        progress: 100,
        outputUrls: [ANCHOR_PNG],
        thumbnailUrl: ANCHOR_PNG,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

    let videoSeq = 0;
    const generateVideoCalls: Array<{ firstFrameDataUrl?: string; mode: string }> = [];
    vi.spyOn(MediaLib, 'generateVideo').mockImplementation(async (input) => {
      videoSeq += 1;
      generateVideoCalls.push({
        firstFrameDataUrl: input.firstFrameDataUrl,
        mode: input.mode,
      });
      const rec: MediaGeneration = {
        id: `vid-seq-${videoSeq}`,
        kind: 'video',
        mode: input.mode,
        provider: input.provider,
        model: input.model,
        prompt: input.prompt,
        aspectRatio: input.aspectRatio,
        resolution: input.resolution,
        durationSecs: input.durationSecs,
        status: 'running',
        progress: 30,
        outputUrls: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      return rec;
    });

    vi.spyOn(MediaLib, 'pollVideoGeneration').mockImplementation(async (id) => ({
      id,
      kind: 'video',
      mode: 'i2v',
      provider: 'minimaxi',
      model: 'MiniMax-Hailuo-02',
      prompt: 'done',
      aspectRatio: '16:9',
      resolution: '1080p',
      durationSecs: 5,
      status: 'succeeded',
      progress: 100,
      outputUrls: [`https://cdn.example.com/${id}.mp4`],
      thumbnailUrl: ANCHOR_PNG,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }));

    vi.spyOn(VideoFrameLib, 'extractLastFrameFromVideoUrl').mockImplementation(
      async (url) => {
        if (url.includes('vid-seq-1')) return LAST_FRAME_1;
        if (url.includes('vid-seq-2')) return LAST_FRAME_2;
        return 'data:image/png;base64,SHOT3LASTFRAME';
      },
    );

    const store = useStoryboardsStore.getState();
    const detail = await store.createStoryboard({
      title: '咖啡品牌短片',
      concept: '清晨咖啡萃取特写与极简厨房光影',
      targetDurationSecs: 15,
      aspectRatio: '16:9',
      resolution: '1080p',
      autoPlan: true,
    });

    expect(detail.shots).toHaveLength(3);

    // 生成定妆图并自动注入第 1 镜首帧
    const anchor = await useStoryboardsStore
      .getState()
      .generateStyleAnchor(detail.storyboard.id);
    expect(anchor).toBe(ANCHOR_PNG);
    expect(generateImageSpy).toHaveBeenCalledTimes(1);
    expect(
      useStoryboardsStore.getState().shotsByStoryboardId[detail.storyboard.id]?.[0]
        ?.firstFrameUrl,
    ).toBe(ANCHOR_PNG);

    // 执行尾帧接力串行渲染
    const rendered = await useStoryboardsStore
      .getState()
      .renderStoryboardSequence(detail.storyboard.id, { pollIntervalMs: 0 });

    expect(rendered.storyboard.status).toBe('completed');
    expect(rendered.shots.every((s) => s.status === 'succeeded')).toBe(true);

    // 验证首帧接力链：Shot1 <- Anchor, Shot2 <- Shot1 LastFrame, Shot3 <- Shot2 LastFrame
    expect(generateVideoCalls).toEqual([
      { mode: 'i2v', firstFrameDataUrl: ANCHOR_PNG },
      { mode: 'i2v', firstFrameDataUrl: LAST_FRAME_1 },
      { mode: 'i2v', firstFrameDataUrl: LAST_FRAME_2 },
    ]);

    // 验证单镜编辑、调序与删除
    const firstId = rendered.shots[0]!.id;
    const secondId = rendered.shots[1]!.id;
    await useStoryboardsStore
      .getState()
      .updateShot(detail.storyboard.id, firstId, { durationSecs: 10 });
    expect(
      useStoryboardsStore.getState().shotsByStoryboardId[detail.storyboard.id]?.[0]
        ?.durationSecs,
    ).toBe(10);

    await useStoryboardsStore
      .getState()
      .reorderShot(detail.storyboard.id, 0, 1);
    const reordered =
      useStoryboardsStore.getState().shotsByStoryboardId[detail.storyboard.id]!;
    expect(reordered[0]!.id).toBe(secondId);
    expect(reordered[1]!.id).toBe(firstId);

    await useStoryboardsStore
      .getState()
      .deleteShot(detail.storyboard.id, firstId);
    expect(
      useStoryboardsStore.getState().shotsByStoryboardId[detail.storyboard.id],
    ).toHaveLength(2);
  });

  it('stitchStoryboard 调用 Rust stitch_storyboard_video 并落盘 finalVideoPath', async () => {
    setBrowserFallbackOverrideForTest(false);

    const board = {
      id: 'sb-stitch-1',
      title: '成片合成测试',
      concept: '测试',
      targetDurationSecs: 15,
      aspectRatio: '16:9',
      resolution: '1080p',
      styleAnchorImageUrl: null,
      videoProvider: 'minimaxi',
      videoModel: 'MiniMax-Hailuo-02',
      voiceoverEnabled: false,
      subtitleEnabled: true,
      transition: 'fade' as const,
      finalVideoPath: null,
      status: 'draft' as const,
      createdAt: 1000,
      updatedAt: 1000,
    };

    useStoryboardsStore.setState({
      storyboards: [board],
      shotsByStoryboardId: {
        'sb-stitch-1': [
          {
            id: 'sh-1',
            storyboardId: 'sb-stitch-1',
            seq: 0,
            prompt: '镜1',
            cameraMotion: null,
            narrationText: '第一句字幕',
            durationSecs: 5,
            firstFrameUrl: null,
            lastFrameUrl: null,
            mediaGenerationId: null,
            videoUrl: 'https://cdn.example.com/1.mp4',
            audioPath: null,
            status: 'succeeded',
            errorMessage: null,
          },
        ],
      },
      activeStoryboardId: 'sb-stitch-1',
    });

    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'upsert_storyboard') {
        return (args as { input: typeof board }).input;
      }
      if (cmd === 'stitch_storyboard_video') {
        return {
          outputPath: '/Users/demo/Downloads/stitched.mp4',
          srtPath: '/Users/demo/Downloads/stitched.srt',
          durationSecs: 5,
          shotCount: 1,
          fileSizeBytes: 512000,
          width: 1920,
          height: 1080,
          transition: 'fade',
          hasAudio: false,
          hasSubtitles: true,
        };
      }
      return undefined;
    });

    const res = await useStoryboardsStore
      .getState()
      .stitchStoryboard('sb-stitch-1');

    expect(res.outputPath).toBe('/Users/demo/Downloads/stitched.mp4');
    expect(mockedInvoke).toHaveBeenCalledWith('stitch_storyboard_video', {
      input: {
        title: '成片合成测试',
        aspectRatio: '16:9',
        resolution: '1080p',
        transition: 'fade',
        burnSubtitles: true,
        shots: [
          {
            videoSource: 'https://cdn.example.com/1.mp4',
            durationSecs: 5,
            narrationText: '第一句字幕',
            audioSource: null,
          },
        ],
      },
    });
    expect(useStoryboardsStore.getState().storyboards[0]?.finalVideoPath).toBe(
      '/Users/demo/Downloads/stitched.mp4',
    );
  });

  it('stitchStoryboard 在开启 voiceoverEnabled 时逐镜调用 synthesize_speech 并透传 audioDataUrl 作为 audioSource', async () => {
    setBrowserFallbackOverrideForTest(false);

    useSettingsStore.setState({
      disabledProviders: [],
      voiceTtsModel: 'tts-1',
      voiceTtsVoice: 'nova',
      voiceTtsSpeed: 1.1,
    });
    useProviderKeysStore.setState({
      initialized: true,
      keys: {
        ...useProviderKeysStore.getState().keys,
        openai: {
          ...useProviderKeysStore.getState().keys.openai,
          configured: true,
          preview: 'sk-***',
          metadataKnown: true,
        },
      },
    });

    const board = {
      id: 'sb-tts-1',
      title: '配音合成测试',
      concept: '带旁白的品牌短片',
      targetDurationSecs: 10,
      aspectRatio: '16:9',
      resolution: '1080p',
      styleAnchorImageUrl: null,
      videoProvider: 'minimaxi',
      videoModel: 'MiniMax-Hailuo-02',
      voiceoverEnabled: true,
      subtitleEnabled: true,
      transition: 'fade' as const,
      finalVideoPath: null,
      status: 'draft' as const,
      createdAt: 1000,
      updatedAt: 1000,
    };

    useStoryboardsStore.setState({
      storyboards: [board],
      shotsByStoryboardId: {
        'sb-tts-1': [
          {
            id: 'sh-tts-1',
            storyboardId: 'sb-tts-1',
            seq: 0,
            prompt: '镜 1',
            cameraMotion: null,
            narrationText: '清晨阳光照进工作室。',
            durationSecs: 5,
            firstFrameUrl: null,
            lastFrameUrl: null,
            mediaGenerationId: null,
            videoUrl: 'https://cdn.example.com/tts-1.mp4',
            audioPath: null,
            status: 'succeeded',
            errorMessage: null,
          },
          {
            id: 'sh-tts-2',
            storyboardId: 'sb-tts-1',
            seq: 1,
            prompt: '镜 2',
            cameraMotion: null,
            narrationText: '   ',
            durationSecs: 5,
            firstFrameUrl: null,
            lastFrameUrl: null,
            mediaGenerationId: null,
            videoUrl: 'https://cdn.example.com/tts-2.mp4',
            audioPath: null,
            status: 'succeeded',
            errorMessage: null,
          },
        ],
      },
      activeStoryboardId: 'sb-tts-1',
    });

    const SYNTH_DATA_URL = 'data:audio/mpeg;base64,SUQzBAAAAAA=';

    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'get_api_key') return 'sk-live-openai-tts';
      if (cmd === 'synthesize_speech') {
        return {
          audioDataUrl: SYNTH_DATA_URL,
          mimeType: 'audio/mpeg',
          sizeBytes: 128,
        };
      }
      if (cmd === 'upsert_storyboard') {
        return (args as { input: typeof board }).input;
      }
      if (cmd === 'stitch_storyboard_video') {
        return {
          outputPath: '/Users/demo/Downloads/stitched-voice.mp4',
          srtPath: '/Users/demo/Downloads/stitched-voice.srt',
          durationSecs: 10,
          shotCount: 2,
          fileSizeBytes: 1024000,
          width: 1920,
          height: 1080,
          transition: 'fade',
          hasAudio: true,
          hasSubtitles: true,
        };
      }
      return undefined;
    });

    const res = await useStoryboardsStore.getState().stitchStoryboard('sb-tts-1');
    expect(res.outputPath).toBe('/Users/demo/Downloads/stitched-voice.mp4');

    expect(mockedInvoke).toHaveBeenCalledWith('synthesize_speech', {
      input: expect.objectContaining({
        apiKey: 'sk-live-openai-tts',
        model: 'tts-1',
        text: '清晨阳光照进工作室。',
        voice: 'nova',
        speed: 1.1,
        responseFormat: 'mp3',
      }),
    });

    expect(mockedInvoke).toHaveBeenCalledWith('stitch_storyboard_video', {
      input: {
        title: '配音合成测试',
        aspectRatio: '16:9',
        resolution: '1080p',
        transition: 'fade',
        burnSubtitles: true,
        shots: [
          {
            videoSource: 'https://cdn.example.com/tts-1.mp4',
            durationSecs: 5,
            narrationText: '清晨阳光照进工作室。',
            audioSource: SYNTH_DATA_URL,
          },
          {
            videoSource: 'https://cdn.example.com/tts-2.mp4',
            durationSecs: 5,
            narrationText: '   ',
            audioSource: null,
          },
        ],
      },
    });
  });
});
