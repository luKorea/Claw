import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import {
  BROWSER_TOOLS,
  BROWSER_TOOL_NAMES,
  browserClick,
  browserClose,
  browserDetectRuntime,
  browserExtract,
  browserNavigate,
  browserScreenshot,
  browserScroll,
  browserSnapshot,
  browserType,
  executeBrowserTool,
  getBrowserAgentSettings,
  getBrowserToolRisk,
  isBrowserToolName,
  onBrowserScreenshot,
  resetBrowserFallbackSessionForTest,
  saveBrowserAgentSettings,
  validateBrowserNavigationUrl,
} from '@/lib/agi/browser-tools';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';

const mockedInvoke = vi.mocked(invoke);

describe('lib/agi/browser-tools', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    localStorage.clear();
    resetBrowserFallbackSessionForTest();
    setBrowserFallbackOverrideForTest(null);
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
  });

  describe('validateBrowserNavigationUrl (SSRF & protocol guard)', () => {
    it('放行合法公网 http/https URL', () => {
      const res = validateBrowserNavigationUrl('https://example.com/docs?q=1');
      expect(res.allowed).toBe(true);
      expect(res.normalizedUrl).toBe('https://example.com/docs?q=1');
    });

    it('拦截 file://、javascript:、data:、chrome:// 等危险协议', () => {
      for (const bad of [
        'file:///etc/passwd',
        'javascript:alert(1)',
        'data:text/html,<h1>x</h1>',
        'chrome://settings',
      ]) {
        const res = validateBrowserNavigationUrl(bad);
        expect(res.allowed).toBe(false);
        expect(res.reason).toContain('危险协议');
      }
    });

    it('永久拦截云元数据与私有内网地址', () => {
      for (const bad of [
        'http://169.254.169.254/latest/meta-data/',
        'http://metadata.google.internal/computeMetadata/v1/',
        'http://10.0.0.5:8080/admin',
        'http://192.168.1.1/',
        'http://172.16.0.10/',
        'http://service.internal/',
      ]) {
        const res = validateBrowserNavigationUrl(bad, { allowLocalhost: true });
        expect(res.allowed).toBe(false);
      }
    });

    it('localhost / 127.0.0.1 默认拦截，开启 allowLocalhost 后放行', () => {
      expect(validateBrowserNavigationUrl('http://localhost:3000').allowed).toBe(false);
      expect(validateBrowserNavigationUrl('http://127.0.0.1:5173').allowed).toBe(false);
      expect(
        validateBrowserNavigationUrl('http://localhost:3000', { allowLocalhost: true }).allowed,
      ).toBe(true);
      expect(
        validateBrowserNavigationUrl('http://127.0.0.1:5173', { allowLocalhost: true }).allowed,
      ).toBe(true);
    });
  });

  describe('Tauri CDP command wrappers', () => {
    it('browserDetectRuntime 透传 customPath 并归一化返回值', async () => {
      mockedInvoke.mockResolvedValueOnce({
        available: true,
        browserName: 'Google Chrome',
        executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        source: 'detected',
      });

      const status = await browserDetectRuntime('/custom/chrome');
      expect(mockedInvoke).toHaveBeenCalledWith('browser_detect_runtime', {
        customPath: '/custom/chrome',
      });
      expect(status.available).toBe(true);
      expect(status.browserName).toBe('Google Chrome');
    });

    it('browserNavigate / snapshot / click / type / scroll / screenshot / extract / close 精确映射 Rust 参数', async () => {
      mockedInvoke.mockResolvedValueOnce({
        sessionId: 'cdp_1',
        url: 'https://example.com/',
        title: 'Example',
        headless: true,
        browserName: 'Chrome',
      });
      const nav = await browserNavigate({ url: 'https://example.com' });
      expect(nav.ok).toBe(true);
      expect(mockedInvoke).toHaveBeenLastCalledWith('browser_navigate', {
        input: expect.objectContaining({
          url: 'https://example.com/',
          headless: true,
          allowLocalhost: false,
        }),
      });

      mockedInvoke.mockResolvedValueOnce({
        sessionId: 'cdp_1',
        url: 'https://example.com/',
        title: 'Example',
        elements: [{ refId: 'e1', tag: 'button', text: 'Go', disabled: false }],
        textSummary: 'Hello',
        formattedIndex: '[e1] button "Go"',
      });
      const snap = await browserSnapshot();
      expect(snap.elements[0]?.ref).toBe('e1');
      expect(mockedInvoke).toHaveBeenLastCalledWith('browser_snapshot', { input: null });

      mockedInvoke.mockResolvedValueOnce({
        sessionId: 'cdp_1',
        ok: true,
        url: 'https://example.com/',
        title: 'Example',
        message: 'clicked',
      });
      await browserClick({ refOrSelector: 'e1' });
      expect(mockedInvoke).toHaveBeenLastCalledWith('browser_click', {
        input: { target: 'e1' },
      });

      mockedInvoke.mockResolvedValueOnce({
        sessionId: 'cdp_1',
        ok: true,
        url: 'https://example.com/',
        title: 'Example',
        message: 'typed',
      });
      await browserType({ refOrSelector: 'e2', text: 'claw', submit: true });
      expect(mockedInvoke).toHaveBeenLastCalledWith('browser_type', {
        input: { target: 'e2', text: 'claw', submit: true, clear: true },
      });

      mockedInvoke.mockResolvedValueOnce({
        sessionId: 'cdp_1',
        ok: true,
        url: 'https://example.com/',
        title: 'Example',
        message: 'scrolled',
      });
      await browserScroll({ direction: 'down', amount: 400 });
      expect(mockedInvoke).toHaveBeenLastCalledWith('browser_scroll', {
        input: { direction: 'down', amount: 400 },
      });

      mockedInvoke.mockResolvedValueOnce({
        sessionId: 'cdp_1',
        url: 'https://example.com/',
        title: 'Example',
        headless: true,
        dataUrl: 'data:image/png;base64,AAA',
        base64Png: 'AAA',
        timestampMs: 12345,
      });
      const frame = await browserScreenshot({ fullPage: true });
      expect(frame.imageDataUrl).toBe('data:image/png;base64,AAA');
      expect(frame.capturedAt).toBe(12345);

      mockedInvoke.mockResolvedValueOnce({
        sessionId: 'cdp_1',
        url: 'https://example.com/',
        title: 'Example',
        text: 'Body text',
        truncated: false,
      });
      const ext = await browserExtract({ selector: 'main', maxChars: 2000 });
      expect(ext.extractedText).toBe('Body text');

      mockedInvoke.mockResolvedValueOnce(true);
      const closed = await browserClose();
      expect(closed).toEqual({ closed: true });
    });
  });

  describe('Browser fallback simulator & settings', () => {
    it('在纯浏览器降级模式下完整跑通导航、快照、截屏事件推送与关闭', async () => {
      setBrowserFallbackOverrideForTest(true);
      const frames: string[] = [];
      const unlisten = await onBrowserScreenshot((frame) => {
        frames.push(frame.imageDataUrl);
      });

      const nav = await executeBrowserTool('browser_navigate', {
        url: 'https://docs.claw.dev',
      });
      expect(nav.ok).toBe(true);
      expect(frames.length).toBeGreaterThanOrEqual(1);

      const snap = await executeBrowserTool('browser_snapshot', {});
      expect(snap.ok).toBe(true);
      expect(JSON.parse(snap.content).elements.length).toBeGreaterThan(0);

      const shot = await executeBrowserTool('browser_screenshot', { full_page: false });
      expect(shot.ok).toBe(true);
      expect(frames.length).toBeGreaterThanOrEqual(2);

      const close = await executeBrowserTool('browser_close', {});
      expect(close.ok).toBe(true);
      expect(JSON.parse(close.content).closed).toBe(true);

      unlisten();
    });

    it('持久化读写 BrowserAgentSettings 并在导航时应用 allowLocalhost', () => {
      expect(getBrowserAgentSettings()).toEqual({
        executablePath: '',
        allowLocalhost: false,
        defaultHeadless: true,
      });
      saveBrowserAgentSettings({
        executablePath: '/usr/bin/chromium',
        allowLocalhost: true,
      });
      expect(getBrowserAgentSettings()).toEqual({
        executablePath: '/usr/bin/chromium',
        allowLocalhost: true,
        defaultHeadless: true,
      });
    });

    it('正确声明 8 个统一浏览器工具与风险等级', () => {
      expect(BROWSER_TOOLS).toHaveLength(8);
      expect(BROWSER_TOOLS.map((t) => t.name)).toEqual([...BROWSER_TOOL_NAMES]);
      expect(isBrowserToolName('browser_navigate')).toBe(true);
      expect(isBrowserToolName('read_file')).toBe(false);
      expect(getBrowserToolRisk('browser_click')).toBe('medium');
      expect(getBrowserToolRisk('browser_type')).toBe('medium');
      expect(getBrowserToolRisk('browser_snapshot')).toBe('low');
    });
  });
});
