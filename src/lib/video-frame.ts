/**
 * 零依赖视频尾帧抽取工具（Claw v3.0 长视频导演台）
 *
 * 1. 优先使用离屏 `<video crossOrigin="anonymous" muted playsInline>` seek 至片尾前 0.08s，
 *    通过离屏 `<canvas>` 导出 `image/png` Data URL（零体积开销、毫秒级完成）。
 * 2. 若输入本身已是 `data:image/...`（如浏览器演示模式下的动态海报），直接返回以保证端到端畅通。
 * 3. 若遇远端 CORS 污染画布（SecurityError）、浏览器不支持该编码或加载超时，
 *    自动平滑降级调用 Rust 后端 `extract_video_last_frame`（FFmpeg `-sseof -0.1 -frames:v 1`）。
 */

import { shouldUseBrowserFallback, tauriInvoke } from '@/lib/tauri-bridge';

export interface ExtractLastFrameOptions {
  /** 浏览器离屏解码超时时间（毫秒），默认 12000ms。 */
  timeoutMs?: number;
  /** 距离片尾的回退偏移（秒），默认 0.08s，避免最后一帧黑屏。 */
  tailOffsetSecs?: number;
  /** 禁用 Rust 兜底（仅用于特殊单测或纯客户端调用）。 */
  disableRustFallback?: boolean;
}

const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_TAIL_OFFSET_SECS = 0.08;

/** 调用 Rust 后端 FFmpeg 兜底抽取视频尾帧，返回 `data:image/png;base64,...`。 */
export async function extractVideoLastFrameViaRust(source: string): Promise<string> {
  const trimmed = source.trim();
  if (!trimmed) {
    throw new Error('视频地址为空，无法抽取尾帧');
  }
  const result = await tauriInvoke<string | { dataUrl?: string; frameDataUrl?: string }>(
    'extract_video_last_frame',
    { source: trimmed },
  );
  if (typeof result === 'string' && result.trim()) {
    return result.trim();
  }
  if (result && typeof result === 'object') {
    const candidate = result.dataUrl ?? result.frameDataUrl;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  throw new Error('后端尾帧抽取未返回有效的图像数据');
}

function captureFrameFromVideoElement(video: HTMLVideoElement): string {
  const width = video.videoWidth > 0 ? video.videoWidth : 1280;
  const height = video.videoHeight > 0 ? video.videoHeight : 720;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法初始化 Canvas 2D 上下文');
  }
  ctx.drawImage(video, 0, 0, width, height);
  const dataUrl = canvas.toDataURL('image/png');
  if (!dataUrl || !dataUrl.startsWith('data:image/')) {
    throw new Error('Canvas 导出尾帧 Data URL 失败');
  }
  return dataUrl;
}

function extractLastFrameInBrowser(
  url: string,
  timeoutMs: number,
  tailOffsetSecs: number,
): Promise<string> {
  if (typeof document === 'undefined') {
    return Promise.reject(new Error('当前运行环境缺少 DOM，无法执行前端视频解码'));
  }

  return new Promise<string>((resolve, reject) => {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';

    let settled = false;
    let seekTriggered = false;

    const cleanup = () => {
      video.removeEventListener('loadedmetadata', handleLoadedMetadata);
      video.removeEventListener('loadeddata', handleLoadedMetadata);
      video.removeEventListener('seeked', handleSeeked);
      video.removeEventListener('error', handleError);
      window.clearTimeout(timer);
      try {
        video.pause();
        video.removeAttribute('src');
        if (typeof video.load === 'function') {
          video.load();
        }
      } catch {
        // ignore media element cleanup quirks in jsdom/WebView
      }
    };

    const finishResolve = (dataUrl: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(dataUrl);
    };

    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const handleSeeked = () => {
      if (settled) return;
      try {
        const dataUrl = captureFrameFromVideoElement(video);
        finishResolve(dataUrl);
      } catch (err) {
        finishReject(err);
      }
    };

    const handleLoadedMetadata = () => {
      if (settled || seekTriggered) return;
      seekTriggered = true;
      const duration = video.duration;
      const targetTime =
        Number.isFinite(duration) && duration > 0
          ? Math.max(0, duration - tailOffsetSecs)
          : 0;

      if (targetTime <= 0 && video.readyState >= 2) {
        handleSeeked();
        return;
      }

      try {
        video.currentTime = targetTime;
      } catch (err) {
        finishReject(err);
      }
    };

    const handleError = () => {
      const code = video.error?.code;
      finishReject(
        new Error(
          code ? `浏览器视频解码失败 (code=${code})` : '浏览器视频加载或解码失败',
        ),
      );
    };

    const timer = window.setTimeout(() => {
      finishReject(new Error(`浏览器抽取视频尾帧超时 (${timeoutMs}ms)`));
    }, timeoutMs);

    video.addEventListener('loadedmetadata', handleLoadedMetadata);
    video.addEventListener('loadeddata', handleLoadedMetadata);
    video.addEventListener('seeked', handleSeeked);
    video.addEventListener('error', handleError);
    video.src = url;
  });
}

/**
 * 从视频 URL 提取尾帧并返回 PNG Data URL（`data:image/png;base64,...`）。
 *
 * - 若 URL 本身为 `data:image/...`（演示海报/图片帧），直接返回；
 * - 优先使用离屏 `<video>` + `<canvas>` 零依赖抽取；
 * - 遇 CORS 限制或解码失败时，自动降级至 Rust `extract_video_last_frame`。
 */
export async function extractLastFrameFromVideoUrl(
  url: string,
  options?: ExtractLastFrameOptions,
): Promise<string> {
  const trimmed = url.trim();
  if (!trimmed) {
    throw new Error('视频地址不能为空');
  }

  // 浏览器演示模式生成的占位视频为 SVG/PNG 图像 Data URL，直接复用作为接力首帧
  if (trimmed.startsWith('data:image/')) {
    return trimmed;
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const tailOffsetSecs = options?.tailOffsetSecs ?? DEFAULT_TAIL_OFFSET_SECS;

  try {
    return await extractLastFrameInBrowser(trimmed, timeoutMs, tailOffsetSecs);
  } catch (browserErr) {
    if (options?.disableRustFallback || shouldUseBrowserFallback()) {
      throw browserErr instanceof Error
        ? browserErr
        : new Error(String(browserErr));
    }

    try {
      return await extractVideoLastFrameViaRust(trimmed);
    } catch (rustErr) {
      const browserMsg =
        browserErr instanceof Error ? browserErr.message : String(browserErr);
      const rustMsg = rustErr instanceof Error ? rustErr.message : String(rustErr);
      throw new Error(`尾帧抽取失败：前端解码(${browserMsg})，FFmpeg 兜底(${rustMsg})`);
    }
  }
}
