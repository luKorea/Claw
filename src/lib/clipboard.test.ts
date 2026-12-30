import { invoke } from '@tauri-apps/api/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  classifyClipboardText,
  detectPromptAspectRatio,
  fetchImageUrlAsDataUrl,
  inferExtensionForLanguage,
  inspectPasteEvent,
  readSmartClipboard,
} from '@/lib/clipboard';
import { enrichMediaPromptWithLlm } from '@/lib/media';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import { resetMediaStoreForTest, useMediaStore } from '@/stores/media';

const mockedInvoke = vi.mocked(invoke);

function setTauriInternals(enabled: boolean): void {
  const win = window as unknown as { __TAURI_INTERNALS__?: Record<string, unknown> };
  if (enabled) {
    win.__TAURI_INTERNALS__ = {};
  } else {
    delete win.__TAURI_INTERNALS__;
  }
}

describe('lib/clipboard', () => {
  const originalClipboard = navigator.clipboard;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockedInvoke.mockReset();
    setTauriInternals(false);
    setBrowserFallbackOverrideForTest(null);
    resetMediaStoreForTest();
  });

  afterEach(() => {
    setTauriInternals(false);
    setBrowserFallbackOverrideForTest(null);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: originalClipboard,
    });
    globalThis.fetch = originalFetch;
  });

  describe('classifyClipboardText', () => {
    it('returns empty for null, undefined, and whitespace-only strings', () => {
      for (const input of [null, undefined, '', '   \n\t  ']) {
        expect(classifyClipboardText(input)).toEqual({
          kind: 'empty',
          text: null,
          urls: [],
          isImageUrl: false,
          lineCount: 0,
          charCount: 0,
        });
      }
    });

    it('detects single web URL, multiple URLs, and image URLs by extension or query hint', () => {
      const web = classifyClipboardText('https://korealu.top/ai-agent-docs/');
      expect(web.kind).toBe('url');
      expect(web.urls).toEqual(['https://korealu.top/ai-agent-docs/']);
      expect(web.isImageUrl).toBe(false);

      const multi = classifyClipboardText(
        'https://example.com/a\nhttps://example.com/b',
      );
      expect(multi.kind).toBe('url');
      expect(multi.urls).toEqual(['https://example.com/a', 'https://example.com/b']);
      expect(multi.isImageUrl).toBe(false);

      const png = classifyClipboardText('https://cdn.example.com/shots/cover.webp?v=3');
      expect(png.kind).toBe('url');
      expect(png.isImageUrl).toBe(true);

      const queryHint = classifyClipboardText(
        'https://img.example.com/render?id=42&format=png',
      );
      expect(queryHint.kind).toBe('url');
      expect(queryHint.isImageUrl).toBe(true);
    });

    it('detects code snippets across ts, tsx, json, python, sql, html, css, bash, rust, and go', () => {
      expect(
        classifyClipboardText('{"model":"gpt-5","temperature":0.2}'),
      ).toMatchObject({ kind: 'code', detectedLanguage: 'json' });

      expect(
        classifyClipboardText('export interface User {\n  id: string;\n  name: string;\n}'),
      ).toMatchObject({ kind: 'code', detectedLanguage: 'ts' });

      expect(
        classifyClipboardText(
          "import { Button } from './ui';\nexport function Card() {\n  return <Button>Run</Button>;\n}",
        ),
      ).toMatchObject({ kind: 'code', detectedLanguage: 'tsx' });

      expect(
        classifyClipboardText('def calc_total(items: list[int]) -> int:\n    return sum(items)'),
      ).toMatchObject({ kind: 'code', detectedLanguage: 'python' });

      expect(
        classifyClipboardText('SELECT id, title FROM conversations WHERE pinned = 1;'),
      ).toMatchObject({ kind: 'code', detectedLanguage: 'sql' });

      expect(
        classifyClipboardText('<section class="hero"><h1>Claw</h1></section>'),
      ).toMatchObject({ kind: 'code', detectedLanguage: 'html' });

      expect(
        classifyClipboardText('.panel {\n  display: flex;\n  gap: 12px;\n}'),
      ).toMatchObject({ kind: 'code', detectedLanguage: 'css' });

      expect(
        classifyClipboardText('#!/usr/bin/env bash\nset -euo pipefail\necho "ok"'),
      ).toMatchObject({ kind: 'code', detectedLanguage: 'bash' });

      expect(
        classifyClipboardText('pub fn sum(a: u32, b: u32) -> u32 {\n    a + b\n}'),
      ).toMatchObject({ kind: 'code', detectedLanguage: 'rust' });

      expect(
        classifyClipboardText('package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("hi")\n}'),
      ).toMatchObject({ kind: 'code', detectedLanguage: 'go' });
    });

    it('detects long-text by character count >= 320 or line count >= 8 and short text otherwise', () => {
      const short = classifyClipboardText('请把这张图优化成电影感暗调建筑摄影风格');
      expect(short.kind).toBe('text');
      expect(short.detectedLanguage).toBeUndefined();

      const longByChars = classifyClipboardText('这是一段很长的需求说明文档内容。'.repeat(25));
      expect(longByChars.kind).toBe('long-text');
      expect(longByChars.charCount).toBeGreaterThanOrEqual(320);

      const longByLines = classifyClipboardText(
        Array.from({ length: 8 }, (_, idx) => `第 ${idx + 1} 条待办事项`).join('\n'),
      );
      expect(longByLines.kind).toBe('long-text');
      expect(longByLines.lineCount).toBe(8);
    });
  });

  describe('readSmartClipboard', () => {
    it('invokes read_clipboard_content in Tauri and prioritizes files > image > text', async () => {
      setTauriInternals(true);

      // 1) Non-image file takes priority as kind: 'files'
      mockedInvoke.mockResolvedValueOnce({
        image: null,
        files: [
          {
            path: '/Users/demo/spec.pdf',
            name: 'spec.pdf',
            kind: 'pdf',
            sizeBytes: 12000,
          },
        ],
        text: 'spec.pdf',
      });
      const filesSnap = await readSmartClipboard();
      expect(mockedInvoke).toHaveBeenCalledWith('read_clipboard_content');
      expect(filesSnap.kind).toBe('files');
      expect(filesSnap.files).toHaveLength(1);
      expect(filesSnap.files[0]?.kind).toBe('pdf');

      // 2) Single image file with loaded image takes kind: 'image' and keeps accompanying text
      mockedInvoke.mockResolvedValueOnce({
        image: {
          dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
          mimeType: 'image/png',
          width: 1280,
          height: 720,
          sizeBytes: 4096,
          sourceName: 'shot.png',
        },
        files: [
          {
            path: '/Users/demo/shot.png',
            name: 'shot.png',
            kind: 'image',
            sizeBytes: 4096,
          },
        ],
        text: 'shot.png',
      });
      const imgSnap = await readSmartClipboard();
      expect(imgSnap.kind).toBe('image');
      expect(imgSnap.image?.width).toBe(1280);
      expect(imgSnap.text).toBe('shot.png');

      // 3) Multiple image files take kind: 'files'
      mockedInvoke.mockResolvedValueOnce({
        image: null,
        files: [
          { path: '/Users/demo/1.png', name: '1.png', kind: 'image', sizeBytes: 100 },
          { path: '/Users/demo/2.png', name: '2.png', kind: 'image', sizeBytes: 200 },
        ],
        text: null,
      });
      const multiImgSnap = await readSmartClipboard();
      expect(multiImgSnap.kind).toBe('files');
      expect(multiImgSnap.files).toHaveLength(2);
    });

    it('reads image and text via browser navigator.clipboard.read and degrades cleanly on denial', async () => {
      const pngBlob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], {
        type: 'image/png',
      });
      const textBlob = new Blob(['https://example.com/ref.png'], { type: 'text/plain' });
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          read: vi.fn().mockResolvedValue([
            {
              types: ['image/png', 'text/plain'],
              getType: vi.fn(async (type: string) =>
                type === 'image/png' ? pngBlob : textBlob,
              ),
            },
          ]),
          readText: vi.fn(),
        },
      });

      const snap = await readSmartClipboard();
      expect(snap.kind).toBe('image');
      expect(snap.image?.mimeType).toBe('image/png');
      expect(snap.image?.dataUrl).toMatch(/^data:image\/png;base64,/);
      expect(snap.text).toBe('https://example.com/ref.png');

      // Permission denied -> falls back gracefully to empty without throwing
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          read: vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError')),
          readText: vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError')),
        },
      });
      const deniedSnap = await readSmartClipboard();
      expect(deniedSnap.kind).toBe('empty');
      expect(deniedSnap.image).toBeNull();
      expect(deniedSnap.text).toBeNull();
    });

    it('falls back to navigator.clipboard.readText when read() is unavailable', async () => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          readText: vi.fn().mockResolvedValue('https://example.com/photo.jpg'),
        },
      });
      const snap = await readSmartClipboard();
      expect(snap.kind).toBe('url');
      expect(snap.isImageUrl).toBe(true);
      expect(snap.urls).toEqual(['https://example.com/photo.jpg']);
    });
  });

  describe('fetchImageUrlAsDataUrl', () => {
    it('routes through Tauri IPC in desktop runtime', async () => {
      setTauriInternals(true);
      const expected = {
        dataUrl: 'data:image/png;base64,AAAA',
        mimeType: 'image/png',
        width: 512,
        height: 512,
        sizeBytes: 3,
        sourceName: 'poster.png',
      };
      mockedInvoke.mockResolvedValueOnce(expected);

      const res = await fetchImageUrlAsDataUrl('https://cdn.example.com/poster.png');
      expect(mockedInvoke).toHaveBeenCalledWith('fetch_image_url_as_data_url', {
        url: 'https://cdn.example.com/poster.png',
      });
      expect(res).toEqual(expected);
    });

    it('fetches blob and converts to dataUrl in browser mode', async () => {
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const pngBlob = new Blob([pngBytes], { type: 'image/png' });
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        blob: async () => pngBlob,
      } as unknown as Response);

      const res = await fetchImageUrlAsDataUrl('https://cdn.example.com/hero.png');
      expect(res.mimeType).toBe('image/png');
      expect(res.sourceName).toBe('hero.png');
      expect(res.sizeBytes).toBe(pngBytes.length);
      expect(res.dataUrl).toMatch(/^data:image\/png;base64,/);
    });

    it('rejects non-http protocols', async () => {
      await expect(fetchImageUrlAsDataUrl('file:///etc/passwd')).rejects.toThrow(/http/);
    });
  });

  describe('inspectPasteEvent', () => {
    it('extracts images, non-image files, text, and classified snapshot cleanly', () => {
      const imgFile = new File([new Uint8Array([1, 2, 3])], 'clip.png', { type: 'image/png' });
      const pdfFile = new File(['%PDF'], 'brief.pdf', { type: 'application/pdf' });

      const event = {
        clipboardData: {
          items: [
            { kind: 'file', getAsFile: () => imgFile },
            { kind: 'file', getAsFile: () => pdfFile },
          ],
          files: [imgFile, pdfFile],
          getData: (type: string) => (type === 'text/plain' ? '说明文本' : ''),
        } as unknown as DataTransfer,
      };

      const res = inspectPasteEvent(event);
      expect(res.images).toHaveLength(1);
      expect(res.images[0]?.name).toBe('clip.png');
      expect(res.files).toHaveLength(1);
      expect(res.files[0]?.name).toBe('brief.pdf');
      expect(res.text).toBe('说明文本');
      expect(res.snapshot.kind).toBe('files');
      expect(res.snapshot.files.map((f) => f.kind)).toEqual(['pdf', 'image']);
    });

    it('classifies pure URL paste events without files', () => {
      const event = {
        clipboardData: {
          items: [],
          files: [],
          getData: () => 'https://cdn.example.com/banner.jpg',
        } as unknown as DataTransfer,
      };
      const res = inspectPasteEvent(event);
      expect(res.images).toHaveLength(0);
      expect(res.files).toHaveLength(0);
      expect(res.snapshot.kind).toBe('url');
      expect(res.snapshot.isImageUrl).toBe(true);
    });
  });

  describe('detectPromptAspectRatio & inferExtensionForLanguage', () => {
    it('detects ASCII and fullwidth aspect ratios present in allowedRatios', () => {
      const allowed = ['1:1', '16:9', '9:16', '4:3', '3:4', '21:9'] as const;
      expect(detectPromptAspectRatio('宽银幕电影海报 16:9 建筑摄影', allowed)).toBe('16:9');
      expect(detectPromptAspectRatio('竖版手机壁纸9：16光影质感', allowed)).toBe('9:16');
      expect(detectPromptAspectRatio('超宽银幕 21:9 雨夜街景', allowed)).toBe('21:9');
      expect(detectPromptAspectRatio('下午 16:00 会议纪要', allowed)).toBeNull();
      expect(detectPromptAspectRatio('编号 116:90 不应误判', allowed)).toBeNull();
      expect(detectPromptAspectRatio('竖版 3:4 镜头', ['16:9', '9:16', '1:1'])).toBeNull();
    });

    it('maps detected language names to file extensions with txt fallback', () => {
      expect(inferExtensionForLanguage('ts')).toBe('ts');
      expect(inferExtensionForLanguage('tsx')).toBe('tsx');
      expect(inferExtensionForLanguage('json')).toBe('json');
      expect(inferExtensionForLanguage('python')).toBe('py');
      expect(inferExtensionForLanguage('rust')).toBe('rs');
      expect(inferExtensionForLanguage('bash')).toBe('sh');
      expect(inferExtensionForLanguage(undefined)).toBe('txt');
      expect(inferExtensionForLanguage('unknown-lang')).toBe('txt');
    });
  });

  describe('media store handoffImageToImage & media prompt polish styles', () => {
    it('hands off image to Image Studio reference slot and clears it cleanly', () => {
      useMediaStore.getState().setActiveTab('video');
      useMediaStore.getState().handoffImageToImage('data:image/png;base64,AAAA', '参考光影重绘');

      expect(useMediaStore.getState().activeTab).toBe('image');
      expect(useMediaStore.getState().handoffImageReference).toEqual({
        url: 'data:image/png;base64,AAAA',
        prompt: '参考光影重绘',
      });

      useMediaStore.getState().clearImageHandoff();
      expect(useMediaStore.getState().handoffImageReference).toBeNull();
    });

    it('tailors local fallback polish output for each MediaPolishStyle while keeping 2-arg compatibility', async () => {
      setBrowserFallbackOverrideForTest(true);

      const defaultRes = await enrichMediaPromptWithLlm('极简玻璃茶杯', 'image');
      expect(defaultRes.usedLlm).toBe(false);
      expect(defaultRes.prompt).toContain('极简玻璃茶杯');
      expect(defaultRes.prompt).toContain('电影级柔光棚拍布光');

      const cinematic = await enrichMediaPromptWithLlm('极简玻璃茶杯', 'image', 'cinematic');
      expect(cinematic.prompt).toContain('35mm 变形宽银幕');

      const commercial = await enrichMediaPromptWithLlm('极简玻璃茶杯', 'image', 'commercial');
      expect(commercial.prompt).toContain('商业广告棚拍');

      const concept = await enrichMediaPromptWithLlm('悬浮岛屿', 'video', 'concept');
      expect(concept.prompt).toContain('史诗级概念艺术');

      const concise = await enrichMediaPromptWithLlm(
        '极简玻璃茶杯，极简玻璃茶杯，，   柔光棚拍\n干净构图',
        'image',
        'concise',
      );
      expect(concise.prompt).toBe('极简玻璃茶杯，柔光棚拍，干净构图');
    });
  });
});
