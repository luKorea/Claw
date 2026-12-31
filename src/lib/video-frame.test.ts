import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import {
  extractLastFrameFromVideoUrl,
  extractVideoLastFrameViaRust,
} from '@/lib/video-frame';

const mockedInvoke = vi.mocked(invoke);

const SAMPLE_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
const SAMPLE_SVG_DATA_URL = 'data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C/svg%3E';

describe('video-frame (Zero-Dep Last-Frame Extractor)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    setBrowserFallbackOverrideForTest(null);
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
    vi.restoreAllMocks();
  });

  it('直接透传 data:image/ 演示海报 Data URL 而不创建视频解码器', async () => {
    const result = await extractLastFrameFromVideoUrl(SAMPLE_SVG_DATA_URL);
    expect(result).toBe(SAMPLE_SVG_DATA_URL);
    expect(mockedInvoke).not.toHaveBeenCalled();
  });

  it('使用离屏 <video crossOrigin="anonymous" muted playsInline> + <canvas> 抽取尾帧 PNG Data URL', async () => {
    const drawImage = vi.fn();
    const toDataURL = vi.fn(() => SAMPLE_PNG_DATA_URL);

    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage })),
      toDataURL,
    } as unknown as HTMLCanvasElement;

    const listeners = new Map<string, Set<EventListener>>();
    let currentTimeVal = 0;
    const fakeVideo = {
      crossOrigin: '',
      muted: false,
      playsInline: false,
      preload: '',
      duration: 5.0,
      videoWidth: 1280,
      videoHeight: 720,
      readyState: 4,
      error: null,
      addEventListener: vi.fn((ev: string, fn: EventListener) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      }),
      removeEventListener: vi.fn((ev: string, fn: EventListener) => {
        listeners.get(ev)?.delete(fn);
      }),
      pause: vi.fn(),
      removeAttribute: vi.fn(),
      load: vi.fn(),
      get currentTime() {
        return currentTimeVal;
      },
      set currentTime(val: number) {
        currentTimeVal = val;
        queueMicrotask(() => {
          listeners.get('seeked')?.forEach((fn) => fn(new Event('seeked')));
        });
      },
      set src(_val: string) {
        queueMicrotask(() => {
          listeners
            .get('loadedmetadata')
            ?.forEach((fn) => fn(new Event('loadedmetadata')));
        });
      },
    } as unknown as HTMLVideoElement;

    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag === 'video') return fakeVideo;
      if (tag === 'canvas') return fakeCanvas;
      return origCreateElement(tag);
    }) as typeof document.createElement);

    const dataUrl = await extractLastFrameFromVideoUrl('https://cdn.example.com/clip.mp4');

    expect(dataUrl).toBe(SAMPLE_PNG_DATA_URL);
    expect(fakeVideo.crossOrigin).toBe('anonymous');
    expect(fakeVideo.muted).toBe(true);
    expect(fakeVideo.playsInline).toBe(true);
    expect(currentTimeVal).toBeCloseTo(4.92, 2);
    expect(fakeCanvas.width).toBe(1280);
    expect(fakeCanvas.height).toBe(720);
    expect(drawImage).toHaveBeenCalledWith(fakeVideo, 0, 0, 1280, 720);
    expect(toDataURL).toHaveBeenCalledWith('image/png');
    expect(mockedInvoke).not.toHaveBeenCalled();
  });

  it('Canvas 遭遇 CORS SecurityError 时自动降级调用 Rust extract_video_last_frame', async () => {
    mockedInvoke.mockResolvedValueOnce(SAMPLE_PNG_DATA_URL);

    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({
        drawImage: vi.fn(),
      })),
      toDataURL: vi.fn(() => {
        throw new Error('SecurityError: Tainted canvases may not be exported.');
      }),
    } as unknown as HTMLCanvasElement;

    const listeners = new Map<string, Set<EventListener>>();
    const fakeVideo = {
      crossOrigin: '',
      muted: false,
      playsInline: false,
      preload: '',
      duration: 5,
      videoWidth: 640,
      videoHeight: 360,
      readyState: 4,
      error: null,
      addEventListener: vi.fn((ev: string, fn: EventListener) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      }),
      removeEventListener: vi.fn(),
      pause: vi.fn(),
      removeAttribute: vi.fn(),
      load: vi.fn(),
      set currentTime(_val: number) {
        queueMicrotask(() => {
          listeners.get('seeked')?.forEach((fn) => fn(new Event('seeked')));
        });
      },
      set src(_val: string) {
        queueMicrotask(() => {
          listeners
            .get('loadedmetadata')
            ?.forEach((fn) => fn(new Event('loadedmetadata')));
        });
      },
    } as unknown as HTMLVideoElement;

    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag === 'video') return fakeVideo;
      if (tag === 'canvas') return fakeCanvas;
      return origCreateElement(tag);
    }) as typeof document.createElement);

    const result = await extractLastFrameFromVideoUrl('https://cors-blocked.example.com/a.mp4');

    expect(result).toBe(SAMPLE_PNG_DATA_URL);
    expect(mockedInvoke).toHaveBeenCalledWith('extract_video_last_frame', {
      source: 'https://cors-blocked.example.com/a.mp4',
    });
  });

  it('视频解码 error 事件触发时自动降级到 Rust extract_video_last_frame', async () => {
    mockedInvoke.mockResolvedValueOnce(SAMPLE_PNG_DATA_URL);

    const listeners = new Map<string, Set<EventListener>>();
    const fakeVideo = {
      crossOrigin: '',
      muted: false,
      playsInline: false,
      preload: '',
      duration: 0,
      videoWidth: 0,
      videoHeight: 0,
      readyState: 0,
      error: { code: 4 },
      addEventListener: vi.fn((ev: string, fn: EventListener) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      }),
      removeEventListener: vi.fn(),
      pause: vi.fn(),
      removeAttribute: vi.fn(),
      load: vi.fn(),
      set src(_val: string) {
        queueMicrotask(() => {
          listeners.get('error')?.forEach((fn) => fn(new Event('error')));
        });
      },
    } as unknown as HTMLVideoElement;

    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag === 'video') return fakeVideo;
      return origCreateElement(tag);
    }) as typeof document.createElement);

    const result = await extractLastFrameFromVideoUrl('https://broken.example.com/v.mp4');
    expect(result).toBe(SAMPLE_PNG_DATA_URL);
    expect(mockedInvoke).toHaveBeenCalledWith('extract_video_last_frame', {
      source: 'https://broken.example.com/v.mp4',
    });
  });

  it('空地址抛出清晰错误', async () => {
    await expect(extractLastFrameFromVideoUrl('   ')).rejects.toThrow('视频地址不能为空');
    await expect(extractVideoLastFrameViaRust('')).rejects.toThrow('视频地址为空');
  });
});
