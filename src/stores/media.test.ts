import { invoke } from '@tauri-apps/api/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetBrowserMediaDemoStateForTest } from '@/lib/media';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import { resetMediaStoreForTest, useMediaStore } from '@/stores/media';
import type { MediaGeneration } from '@/types/media';
import { PRESET_IMAGE_MODELS, PRESET_VIDEO_MODELS } from '@/types/media';

const mockedInvoke = vi.mocked(invoke);

function makeSampleGeneration(overrides: Partial<MediaGeneration> = {}): MediaGeneration {
  return {
    id: 'media_1',
    kind: 'image',
    mode: 't2i',
    provider: 'openai',
    model: 'gpt-image-1',
    prompt: '极简建筑中庭天光摄影',
    aspectRatio: '16:9',
    resolution: '2K',
    status: 'succeeded',
    progress: 100,
    outputUrls: ['data:image/png;base64,iVBORw0KGgo='],
    thumbnailUrl: 'data:image/png;base64,iVBORw0KGgo=',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe('useMediaStore', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    setBrowserFallbackOverrideForTest(null);
    resetBrowserMediaDemoStateForTest();
    resetMediaStoreForTest();
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
    resetBrowserMediaDemoStateForTest();
  });

  it('exports the curated image and video preset model catalogs', () => {
    expect(PRESET_IMAGE_MODELS.map((m) => m.id)).toEqual([
      'gpt-image-1',
      'flux-pro-1.1',
      'image-01',
      'gemini-3-pro-image-preview',
      'dall-e-3',
    ]);
    expect(PRESET_VIDEO_MODELS.map((m) => m.id)).toEqual([
      'MiniMax-Hailuo-02',
      'sora-2',
      'veo-3',
      'wan2.6-t2v',
      'kling-v2',
    ]);
  });

  it('hydrates generations from Tauri IPC and updates state', async () => {
    const seeded = [
      makeSampleGeneration({ id: 'm_img' }),
      makeSampleGeneration({ id: 'm_vid', kind: 'video', mode: 't2v', model: 'MiniMax-Hailuo-02' }),
    ];
    mockedInvoke.mockResolvedValueOnce(seeded);

    const result = await useMediaStore.getState().hydrate();

    expect(mockedInvoke).toHaveBeenCalledWith('list_media_generations');
    expect(result).toHaveLength(2);
    expect(useMediaStore.getState().hydrated).toBe(true);
    expect(useMediaStore.getState().loading).toBe(false);
    expect(useMediaStore.getState().items.map((i) => i.id)).toEqual(['m_img', 'm_vid']);
  });

  it('creates an image via Tauri IPC and prepends it as selected', async () => {
    const created = makeSampleGeneration({ id: 'm_new_img', prompt: '包豪斯几何海报' });
    mockedInvoke.mockResolvedValueOnce(created);

    const input = {
      provider: 'openai',
      model: 'gpt-image-1',
      mode: 't2i' as const,
      prompt: '包豪斯几何海报',
      aspectRatio: '1:1',
      resolution: '2K',
      count: 1,
    };

    const res = await useMediaStore.getState().createImage(input);

    expect(mockedInvoke).toHaveBeenCalledWith('generate_image', { input });
    expect(res.id).toBe('m_new_img');
    expect(useMediaStore.getState().items[0]?.id).toBe('m_new_img');
    expect(useMediaStore.getState().selectedItemId).toBe('m_new_img');
    expect(useMediaStore.getState().error).toBeNull();
  });

  it('records provider error message when generation persists as failed', async () => {
    const failed = makeSampleGeneration({
      id: 'm_failed',
      status: 'failed',
      progress: 0,
      outputUrls: [],
      errorMessage: '未配置 openai 的 API Key',
    });
    mockedInvoke.mockResolvedValueOnce(failed);

    await useMediaStore.getState().createImage({
      provider: 'openai',
      model: 'gpt-image-1',
      mode: 't2i',
      prompt: 'test',
      aspectRatio: '1:1',
      resolution: '1K',
      count: 1,
    });

    expect(useMediaStore.getState().items[0]?.status).toBe('failed');
    expect(useMediaStore.getState().error).toBe('未配置 openai 的 API Key');
  });

  it('submits video task, polls until succeeded, deletes item, and saves to disk via IPC', async () => {
    const running = makeSampleGeneration({
      id: 'v_1',
      kind: 'video',
      mode: 'i2v',
      provider: 'minimaxi',
      model: 'MiniMax-Hailuo-02',
      status: 'running',
      progress: 15,
      remoteTaskId: 'task_abc',
      outputUrls: [],
    });
    const done = {
      ...running,
      status: 'succeeded' as const,
      progress: 100,
      outputUrls: ['https://cdn.example.com/v1.mp4'],
    };

    mockedInvoke
      .mockResolvedValueOnce(running)
      .mockResolvedValueOnce(done)
      .mockResolvedValueOnce('/Users/demo/Downloads/clip.mp4')
      .mockResolvedValueOnce(undefined);

    const videoInput = {
      provider: 'minimaxi',
      model: 'MiniMax-Hailuo-02',
      mode: 'i2v' as const,
      prompt: '缓慢推近镜头',
      aspectRatio: '16:9',
      resolution: '1080p',
      durationSecs: 5,
      firstFrameDataUrl: 'data:image/png;base64,AAAA',
    };

    await useMediaStore.getState().createVideo(videoInput);
    expect(mockedInvoke).toHaveBeenCalledWith('generate_video', { input: videoInput });
    expect(useMediaStore.getState().items[0]?.progress).toBe(15);

    const polled = await useMediaStore.getState().pollVideo('v_1');
    expect(mockedInvoke).toHaveBeenCalledWith('poll_video_generation', { id: 'v_1' });
    expect(polled.status).toBe('succeeded');
    expect(useMediaStore.getState().items[0]?.outputUrls).toEqual(['https://cdn.example.com/v1.mp4']);

    const savedPath = await useMediaStore
      .getState()
      .saveToDisk('https://cdn.example.com/v1.mp4', 'clip.mp4');
    expect(mockedInvoke).toHaveBeenCalledWith('save_media_to_disk', {
      urlOrData: 'https://cdn.example.com/v1.mp4',
      suggestedName: 'clip.mp4',
    });
    expect(savedPath).toBe('/Users/demo/Downloads/clip.mp4');

    await useMediaStore.getState().removeItem('v_1');
    expect(mockedInvoke).toHaveBeenCalledWith('delete_media_generation', { id: 'v_1' });
    expect(useMediaStore.getState().items).toHaveLength(0);
    expect(useMediaStore.getState().selectedItemId).toBeNull();
  });

  it('hands off an image to Video Studio as first frame and clears handoff', () => {
    const store = useMediaStore.getState();
    expect(store.activeTab).toBe('image');

    store.handoffImageToVideo('data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E', '雨夜霓虹镜头');
    expect(useMediaStore.getState().activeTab).toBe('video');
    expect(useMediaStore.getState().handoffFirstFrame).toEqual({
      url: 'data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E',
      prompt: '雨夜霓虹镜头',
    });

    useMediaStore.getState().clearHandoff();
    expect(useMediaStore.getState().handoffFirstFrame).toBeNull();

    useMediaStore.getState().setActiveTab('image');
    useMediaStore.getState().setSelectedItemId('item_x');
    expect(useMediaStore.getState().activeTab).toBe('image');
    expect(useMediaStore.getState().selectedItemId).toBe('item_x');
  });

  describe('Browser Preview stateful demo mode', () => {
    beforeEach(() => {
      setBrowserFallbackOverrideForTest(true);
    });

    it('seeds 4 crisp SVG images and 2 video demo records without calling Tauri invoke', async () => {
      const items = await useMediaStore.getState().hydrate();

      expect(mockedInvoke).not.toHaveBeenCalled();
      expect(items).toHaveLength(6);
      const images = items.filter((i) => i.kind === 'image');
      const videos = items.filter((i) => i.kind === 'video');
      expect(images).toHaveLength(4);
      expect(videos).toHaveLength(2);
      for (const img of images) {
        expect(img.outputUrls[0]).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
      }
      for (const vid of videos) {
        expect(vid.status).toBe('succeeded');
        expect(vid.thumbnailUrl).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
      }
    });

    it('generates multi-count SVG images and advances demo video polling 25% -> 65% -> 100%', async () => {
      await useMediaStore.getState().hydrate();

      const generatedImg = await useMediaStore.getState().createImage({
        provider: 'openai',
        model: 'gpt-image-1',
        mode: 't2i',
        prompt: '赛博透明水晶建筑',
        aspectRatio: '21:9',
        resolution: '2K',
        count: 2,
      });

      expect(generatedImg.status).toBe('succeeded');
      expect(generatedImg.outputUrls).toHaveLength(2);
      expect(generatedImg.outputUrls[0]).toContain('1680');
      expect(generatedImg.outputUrls[0]).not.toBe(generatedImg.outputUrls[1]);

      const startedVid = await useMediaStore.getState().createVideo({
        provider: 'minimaxi',
        model: 'MiniMax-Hailuo-02',
        mode: 't2v',
        prompt: '环绕航拍极简建筑',
        aspectRatio: '16:9',
        resolution: '1080p',
        durationSecs: 5,
        cameraMotion: '环绕航拍',
      });

      expect(startedVid.status).toBe('running');
      expect(startedVid.progress).toBe(25);
      expect(startedVid.outputUrls).toHaveLength(0);

      const midVid = await useMediaStore.getState().pollVideo(startedVid.id);
      expect(midVid.status).toBe('running');
      expect(midVid.progress).toBe(65);

      const finalVid = await useMediaStore.getState().pollVideo(startedVid.id);
      expect(finalVid.status).toBe('succeeded');
      expect(finalVid.progress).toBe(100);
      expect(finalVid.outputUrls).toHaveLength(1);

      const clickSpy = vi
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(() => {});
      const saved = await useMediaStore
        .getState()
        .saveToDisk(generatedImg.outputUrls[0]!, 'studio-export');
      expect(saved).toBe('Downloads/studio-export.svg');
      expect(clickSpy).toHaveBeenCalledTimes(1);
      clickSpy.mockRestore();

      await useMediaStore.getState().removeItem(startedVid.id);
      expect(useMediaStore.getState().items.some((i) => i.id === startedVid.id)).toBe(false);
    });
  });
});
