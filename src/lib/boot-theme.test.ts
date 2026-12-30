import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInThisContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PROJECT_ROOT = resolve(process.cwd());
const BOOT_THEME_PATH = resolve(PROJECT_ROOT, 'public/boot-theme.js');
const INDEX_HTML_PATH = resolve(PROJECT_ROOT, 'index.html');
const TAURI_CONF_PATH = resolve(PROJECT_ROOT, 'src-tauri/tauri.conf.json');

const bootThemeScript = readFileSync(BOOT_THEME_PATH, 'utf8');
const indexHtml = readFileSync(INDEX_HTML_PATH, 'utf8');

interface AssetProtocolScopeObject {
  allow?: unknown;
  deny?: unknown;
  requireLiteralLeadingDot?: unknown;
}

interface TauriConfigShape {
  app?: {
    security?: {
      csp?: string;
      assetProtocol?: {
        enable?: boolean;
        scope?: AssetProtocolScopeObject | unknown[];
      };
    };
  };
}

function runBootThemeScript(): void {
  runInThisContext(bootThemeScript, { filename: BOOT_THEME_PATH });
}

function resetRootAndLocation(): void {
  const root = document.documentElement;
  root.classList.remove('dark', 'light');
  delete root.dataset.themePreset;
  delete root.dataset.fontSize;
  delete root.dataset.density;
  delete root.dataset.spotlightWindow;
  localStorage.clear();
  window.history.replaceState({}, '', '/');
}

function parseCspDirectives(csp: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const rawPart of csp.split(';')) {
    const trimmed = rawPart.trim();
    if (!trimmed) continue;
    const [name, ...sources] = trimmed.split(/\s+/);
    if (name) {
      directives.set(name.toLowerCase(), sources);
    }
  }
  return directives;
}

describe('boot-theme.js 启动主题与 WebView CSP 安全回归', () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    resetRootAndLocation();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    resetRootAndLocation();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
    vi.restoreAllMocks();
  });

  describe('public/boot-theme.js 运行时行为', () => {
    it('无本地存储时默认应用 light + cobalt-blue 且不设置额外属性', () => {
      runBootThemeScript();

      const root = document.documentElement;
      expect(root.classList.contains('light')).toBe(true);
      expect(root.classList.contains('dark')).toBe(false);
      expect(root.dataset.themePreset).toBe('cobalt-blue');
      expect(root.dataset.fontSize).toBeUndefined();
      expect(root.dataset.density).toBeUndefined();
      expect(root.dataset.spotlightWindow).toBeUndefined();
    });

    it('读取 claw.settings.v2 中的持久化主题、预设、字号与消息密度', () => {
      document.documentElement.classList.add('light');
      localStorage.setItem(
        'claw.settings.v2',
        JSON.stringify({
          state: {
            theme: 'dark',
            themePreset: 'cherry-green',
            fontSize: 'lg',
            messageDensity: 'compact',
          },
          version: 4,
        }),
      );

      runBootThemeScript();

      const root = document.documentElement;
      expect(root.classList.contains('dark')).toBe(true);
      expect(root.classList.contains('light')).toBe(false);
      expect(root.dataset.themePreset).toBe('cherry-green');
      expect(root.dataset.fontSize).toBe('lg');
      expect(root.dataset.density).toBe('compact');
    });

    it('支持所有合法主题预设并兼容旧版 claw-settings 平铺格式', () => {
      const presets = [
        'cherry-green',
        'cherry-crimson',
        'graphite',
        'cobalt-blue',
        'claude-amber',
        'violet',
      ] as const;

      for (const preset of presets) {
        resetRootAndLocation();
        localStorage.setItem(
          'claw-settings',
          JSON.stringify({
            theme: 'light',
            themePreset: preset,
            fontSize: 'sm',
            messageDensity: 'comfortable',
          }),
        );

        runBootThemeScript();

        expect(document.documentElement.dataset.themePreset).toBe(preset);
        expect(document.documentElement.dataset.fontSize).toBe('sm');
        expect(document.documentElement.dataset.density).toBe('comfortable');
      }
    });

    it('theme=system 时根据 matchMedia(prefers-color-scheme: dark) 解析暗/亮色', () => {
      localStorage.setItem(
        'claw.settings.v2',
        JSON.stringify({ state: { theme: 'system', themePreset: 'violet' } }),
      );

      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: vi.fn().mockReturnValue({ matches: true }),
      });
      runBootThemeScript();
      expect(document.documentElement.classList.contains('dark')).toBe(true);
      expect(document.documentElement.classList.contains('light')).toBe(false);
      expect(document.documentElement.dataset.themePreset).toBe('violet');

      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: vi.fn().mockReturnValue({ matches: false }),
      });
      runBootThemeScript();
      expect(document.documentElement.classList.contains('light')).toBe(true);
      expect(document.documentElement.classList.contains('dark')).toBe(false);
    });

    it('URL 包含 mode=spotlight 时标记 data-spotlight-window="true"', () => {
      window.history.replaceState({}, '', '/?mode=spotlight');
      localStorage.setItem(
        'claw.settings.v2',
        JSON.stringify({ state: { theme: 'dark', themePreset: 'graphite' } }),
      );

      runBootThemeScript();

      const root = document.documentElement;
      expect(root.dataset.spotlightWindow).toBe('true');
      expect(root.classList.contains('dark')).toBe(true);
      expect(root.dataset.themePreset).toBe('graphite');
    });

    it('非法主题预设（含原型链属性名）与非法字号/密度安全回退', () => {
      for (const badPreset of ['unknown-theme', 'toString', 'constructor', '__proto__']) {
        resetRootAndLocation();
        localStorage.setItem(
          'claw.settings.v2',
          JSON.stringify({
            state: {
              theme: 'invalid',
              themePreset: badPreset,
              fontSize: 'xl',
              messageDensity: 'dense',
            },
          }),
        );

        runBootThemeScript();

        const root = document.documentElement;
        expect(root.classList.contains('light')).toBe(true);
        expect(root.classList.contains('dark')).toBe(false);
        expect(root.dataset.themePreset).toBe('cobalt-blue');
        expect(root.dataset.fontSize).toBeUndefined();
        expect(root.dataset.density).toBeUndefined();
      }
    });

    it('localStorage 为损坏 JSON 时不抛异常并安全回退到 light + cobalt-blue', () => {
      document.documentElement.classList.add('dark');
      localStorage.setItem('claw.settings.v2', '{malformed-json');

      expect(() => runBootThemeScript()).not.toThrow();
      expect(document.documentElement.classList.contains('light')).toBe(true);
      expect(document.documentElement.classList.contains('dark')).toBe(false);
      expect(document.documentElement.dataset.themePreset).toBe('cobalt-blue');
    });

    it('localStorage 读取抛异常时不中断启动并回退到 light + cobalt-blue', () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('Blocked storage', 'SecurityError');
      });

      expect(() => runBootThemeScript()).not.toThrow();
      expect(document.documentElement.classList.contains('light')).toBe(true);
      expect(document.documentElement.dataset.themePreset).toBe('cobalt-blue');
    });
  });

  describe('index.html 外置脚本与零内联脚本约束', () => {
    it('在 <head> 中同步引入 /boot-theme.js，且无任何内联可执行 <script> 内容', () => {
      const headMatch = indexHtml.match(/<head[^>]*>([\s\S]*?)<\/head>/i);
      expect(headMatch).not.toBeNull();
      expect(headMatch?.[1]).toContain('<script src="/boot-theme.js"></script>');

      const scriptMatches = Array.from(
        indexHtml.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi),
      );
      expect(scriptMatches.length).toBeGreaterThanOrEqual(2);

      for (const [, attrs, body] of scriptMatches) {
        expect(attrs, 'every <script> in index.html must load an external src').toMatch(
          /\bsrc\s*=\s*["'][^"']+["']/i,
        );
        expect(body.trim(), 'index.html must contain zero inline <script> body').toBe('');
      }

      expect(indexHtml).not.toMatch(/\son[a-z]+\s*=/i);
    });
  });

  describe('src-tauri/tauri.conf.json CSP 与 assetProtocol.scope 收敛约束', () => {
    const tauriConf = JSON.parse(readFileSync(TAURI_CONF_PATH, 'utf8')) as TauriConfigShape;

    it('script-src 不包含 unsafe-inline / unsafe-eval，并保留必要策略指令', () => {
      const csp = tauriConf.app?.security?.csp;
      expect(typeof csp).toBe('string');

      const directives = parseCspDirectives(csp ?? '');
      const scriptSrc = directives.get('script-src') ?? [];
      expect(scriptSrc).toContain("'self'");
      expect(scriptSrc).toContain('blob:');
      expect(scriptSrc).not.toContain("'unsafe-inline'");
      expect(scriptSrc).not.toContain("'unsafe-eval'");

      const styleSrc = directives.get('style-src') ?? [];
      expect(styleSrc).toContain("'self'");
      expect(styleSrc).toContain("'unsafe-inline'");
      expect(styleSrc).toContain('https://fonts.googleapis.com');

      for (const requiredDirective of [
        'default-src',
        'connect-src',
        'img-src',
        'media-src',
        'font-src',
        'worker-src',
        'frame-src',
      ]) {
        expect(
          directives.has(requiredDirective),
          `missing CSP directive ${requiredDirective}`,
        ).toBe(true);
      }
    });

    it('assetProtocol.scope 禁止全盘通配符 **，仅白名单合法基础目录，并显式 deny 主密钥与数据库文件', () => {
      const assetProtocol = tauriConf.app?.security?.assetProtocol;
      expect(assetProtocol?.enable).toBe(true);
      expect(assetProtocol?.scope).toBeTruthy();
      expect(Array.isArray(assetProtocol?.scope)).toBe(false);

      const scope = assetProtocol?.scope as AssetProtocolScopeObject;
      expect(Array.isArray(scope.allow)).toBe(true);
      expect(Array.isArray(scope.deny)).toBe(true);
      expect(scope.requireLiteralLeadingDot).toBe(true);

      const allow = scope.allow as string[];
      expect(allow.length).toBeGreaterThan(0);
      expect(allow).not.toContain('**');
      expect(allow).not.toContain('*');
      expect(allow).not.toContain('/');
      expect(allow).not.toContain('$HOME/**');

      const allowedPrefixes = new Set([
        '$APPDATA',
        '$APPCONFIG',
        '$APPCACHE',
        '$APPLOCALDATA',
        '$DOWNLOAD',
        '$PICTURE',
        '$VIDEO',
        '$AUDIO',
        '$DOCUMENT',
        '$DESKTOP',
        '$TEMP',
      ]);

      for (const entry of allow) {
        expect(typeof entry).toBe('string');
        const [prefix, rest] = entry.split('/', 2);
        expect(
          allowedPrefixes.has(prefix ?? ''),
          `unexpected assetProtocol.scope.allow prefix: ${entry}`,
        ).toBe(true);
        expect(rest, `scope.allow entry should constrain subtree: ${entry}`).toBeTruthy();
      }

      const deny = scope.deny as string[];
      for (const requiredDeny of [
        '$APPDATA/claw.master.key',
        '$APPDATA/.claw.master.key.*',
        '$APPDATA/claw.db',
        '$APPDATA/claw.db-wal',
        '$APPDATA/claw.db-shm',
        '$APPDATA/claw.db-journal',
      ]) {
        expect(deny, `missing assetProtocol.scope.deny rule: ${requiredDeny}`).toContain(
          requiredDeny,
        );
      }
    });
  });
});
