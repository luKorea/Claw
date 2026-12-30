import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from '@testing-library/react';

import {
  CUSTOM_CSS_STYLE_ID,
  applyDisplayPreferences,
  applyTheme,
  isModelKnown,
  useSettingsStore,
} from '@/stores/settings';
import {
  normalizeSettingsTab,
  resetWorkstationStoreForTest,
  useWorkstationStore,
} from '@/stores/workstation';
import { DEFAULT_THINKING_BUDGET } from '@/types/claude';
import { DEFAULT_MODEL_ID } from '@/types/providers';

const STORAGE_KEY = 'claw.settings.v2';
const LEGACY_KEY = 'claw.settings.v1';

describe('stores/settings', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove('dark', 'light');
    delete document.documentElement.dataset.fontSize;
    delete document.documentElement.dataset.density;
    delete document.documentElement.dataset.themePreset;
    document.body.removeAttribute('theme-mode');
    document.documentElement.removeAttribute('lang');
    document.getElementById(CUSTOM_CSS_STYLE_ID)?.remove();
    resetWorkstationStoreForTest();
    useSettingsStore.setState({
      theme: 'light',
      themePreset: 'cobalt-blue',
      customCss: '',
      locale: 'system',
      lastSeenVersion: '',
      defaultModel: DEFAULT_MODEL_ID,
      defaultImageModel: 'gpt-image-1',
      defaultVideoModel: 'MiniMax-Hailuo-02',
      defaultThinkingEnabled: false,
      defaultThinkingBudget: DEFAULT_THINKING_BUDGET,
      quickModel: '',
      translationModel: '',
      defaultApprovalMode: 'ask',
      disabledProviders: [],
      providerHiddenModels: {},
      providerCustomModels: {},
      providerBaseUrlOverrides: {},
      webSearchProvider: 'duckduckgo',
      webSearchApiKey: '',
      webSearchBaseUrl: '',
      webSearchMaxResults: 5,
      webFetchEnabled: true,
      fontSize: 'md',
      messageDensity: 'comfortable',
      sendShortcut: 'enter',
      closeToTray: true,
    });
  });

  describe('isModelKnown', () => {
    it('接受 ALL_MODELS 内的 id', () => {
      expect(isModelKnown('claude-opus-4-8')).toBe(true);
      expect(isModelKnown('MiniMax-M2.7')).toBe(true);
    });

    it('接受可反查 Provider 的动态模型 id', () => {
      expect(isModelKnown('deepseek-v4-flash')).toBe(true);
      expect(isModelKnown('deepseek-v4-pro')).toBe(true);
    });

    it('拒绝未知 id(不抛错)', () => {
      expect(isModelKnown('xxx')).toBe(false);
      expect(isModelKnown('')).toBe(false);
    });
  });

  describe('persist middleware', () => {
    it('新安装默认 light 与工程钴蓝默认主题偏好', () => {
      const s = useSettingsStore.getState();
      expect(s.theme).toBe('light');
      expect(s.themePreset).toBe('cobalt-blue');
      expect(s.customCss).toBe('');
      expect(s.locale).toBe('system');
      expect(s.lastSeenVersion).toBe('');
      expect(s.defaultImageModel).toBe('gpt-image-1');
      expect(s.defaultVideoModel).toBe('MiniMax-Hailuo-02');
      expect(s.quickModel).toBe('');
      expect(s.translationModel).toBe('');
      expect(s.defaultApprovalMode).toBe('ask');
      expect(s.disabledProviders).toEqual([]);
      expect(s.providerHiddenModels).toEqual({});
      expect(s.providerCustomModels).toEqual({});
      expect(s.providerBaseUrlOverrides).toEqual({});
      expect(s.webSearchProvider).toBe('duckduckgo');
      expect(s.webSearchMaxResults).toBe(5);
      expect(s.webFetchEnabled).toBe(true);
      expect(s.fontSize).toBe('md');
      expect(s.messageDensity).toBe('comfortable');
      expect(s.sendShortcut).toBe('enter');
      expect(s.closeToTray).toBe(true);
    });

    it('v2 有值时,rehydrate 后迁移到 v3 并强制 light 且补齐新字段默认值', async () => {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          state: {
            theme: 'dark',
            defaultModel: 'claude-sonnet-4-6',
            defaultThinkingEnabled: true,
            defaultThinkingBudget: 8_000,
          },
          version: 2,
        }),
      );
      await act(async () => {
        await useSettingsStore.persist.rehydrate();
      });
      const s = useSettingsStore.getState();
      expect(s.theme).toBe('light');
      expect(s.defaultModel).toBe('claude-sonnet-4-6');
      expect(s.defaultThinkingEnabled).toBe(true);
      expect(s.defaultThinkingBudget).toBe(8_000);
      expect(s.webSearchProvider).toBe('duckduckgo');
      expect(s.fontSize).toBe('md');
      expect(s.disabledProviders).toEqual([]);
      expect(s.defaultImageModel).toBe('gpt-image-1');
      expect(s.defaultVideoModel).toBe('MiniMax-Hailuo-02');
      expect(s.themePreset).toBe('cobalt-blue');
      expect(s.customCss).toBe('');
    });

    it('v3 → v4 迁移保留所有 v3 设置并补齐 themePreset 与 customCss 默认值', async () => {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          state: {
            theme: 'dark',
            defaultModel: 'claude-sonnet-4-6',
            fontSize: 'lg',
            messageDensity: 'compact',
            sendShortcut: 'mod+enter',
            closeToTray: false,
          },
          version: 3,
        }),
      );
      await act(async () => {
        await useSettingsStore.persist.rehydrate();
      });
      const s = useSettingsStore.getState();
      expect(s.theme).toBe('dark');
      expect(s.defaultModel).toBe('claude-sonnet-4-6');
      expect(s.fontSize).toBe('lg');
      expect(s.messageDensity).toBe('compact');
      expect(s.sendShortcut).toBe('mod+enter');
      expect(s.closeToTray).toBe(false);
      expect(s.themePreset).toBe('cobalt-blue');
      expect(s.customCss).toBe('');
    });

    it('v4 rehydrate 校验非法 themePreset 与 customCss，并保留合法值', async () => {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          state: {
            theme: 'dark',
            themePreset: 'not-a-real-preset',
            customCss: 12345,
          },
          version: 4,
        }),
      );
      await act(async () => {
        await useSettingsStore.persist.rehydrate();
      });
      expect(useSettingsStore.getState().themePreset).toBe('cobalt-blue');
      expect(useSettingsStore.getState().customCss).toBe('');

      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          state: {
            theme: 'dark',
            themePreset: 'violet',
            customCss: ':root { --color-primary: #7c3aed; }',
          },
          version: 4,
        }),
      );
      await act(async () => {
        await useSettingsStore.persist.rehydrate();
      });
      expect(useSettingsStore.getState().themePreset).toBe('violet');
      expect(useSettingsStore.getState().customCss).toBe(
        ':root { --color-primary: #7c3aed; }',
      );
    });

    it('v5 → v6 迁移保留已有设置并补齐 locale / lastSeenVersion 默认值，同时校验非法 locale', async () => {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          state: {
            theme: 'dark',
            themePreset: 'cobalt-blue',
            onboardingCompleted: true,
          },
          version: 5,
        }),
      );
      await act(async () => {
        await useSettingsStore.persist.rehydrate();
      });
      expect(useSettingsStore.getState().theme).toBe('dark');
      expect(useSettingsStore.getState().onboardingCompleted).toBe(true);
      expect(useSettingsStore.getState().locale).toBe('system');
      expect(useSettingsStore.getState().lastSeenVersion).toBe('');

      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          state: {
            locale: 'fr-FR',
            lastSeenVersion: 42,
          },
          version: 6,
        }),
      );
      await act(async () => {
        await useSettingsStore.persist.rehydrate();
      });
      expect(useSettingsStore.getState().locale).toBe('system');
      expect(useSettingsStore.getState().lastSeenVersion).toBe('');

      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          state: {
            locale: 'en-US',
            lastSeenVersion: '2.2.0',
          },
          version: 6,
        }),
      );
      await act(async () => {
        await useSettingsStore.persist.rehydrate();
      });
      expect(useSettingsStore.getState().locale).toBe('en-US');
      expect(useSettingsStore.getState().lastSeenVersion).toBe('2.2.0');
    });

    it('v1 → v3 迁移:rehydrate 时读 v1 key、强制 light 并删 v1', async () => {
      localStorage.setItem(
        LEGACY_KEY,
        JSON.stringify({
          theme: 'system',
          defaultModel: 'gpt-5',
          defaultThinkingEnabled: false,
          defaultThinkingBudget: 4_000,
        }),
      );
      await act(async () => {
        await useSettingsStore.persist.rehydrate();
      });
      const s = useSettingsStore.getState();
      expect(s.theme).toBe('light');
      expect(s.defaultModel).toBe('gpt-5');
      // 迁移后 v1 应被删除
      expect(localStorage.getItem(LEGACY_KEY)).toBeNull();
    });

    it('persisted 非法 modelId fallback 到 DEFAULT_MODEL_ID', async () => {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          state: { defaultModel: 'unknown-model-xyz', theme: 'dark' },
          version: 3,
        }),
      );
      await act(async () => {
        await useSettingsStore.persist.rehydrate();
      });
      expect(useSettingsStore.getState().defaultModel).toBe(DEFAULT_MODEL_ID);
      expect(useSettingsStore.getState().theme).toBe('dark');
    });

    it('persisted 动态模型 id 与新扩展偏好字段 rehydrate 后保留', async () => {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          state: {
            defaultModel: 'deepseek-v4-pro',
            defaultImageModel: 'flux-pro-1.1',
            defaultVideoModel: 'sora-2',
            theme: 'dark',
            quickModel: 'gpt-5-mini',
            translationModel: 'deepseek-chat',
            defaultApprovalMode: 'workspace-auto',
            disabledProviders: ['openai'],
            providerHiddenModels: { anthropic: ['claude-haiku-4-5-20251001'] },
            providerCustomModels: { anthropic: ['claude-custom-preview'] },
            providerBaseUrlOverrides: { openai: 'https://mirror.example.com/v1' },
            webSearchProvider: 'tavily',
            webSearchApiKey: 'tvly-key',
            webSearchBaseUrl: 'https://search.local',
            webSearchMaxResults: 8,
            webFetchEnabled: false,
            fontSize: 'lg',
            messageDensity: 'compact',
            sendShortcut: 'mod+enter',
            closeToTray: false,
          },
          version: 3,
        }),
      );
      await act(async () => {
        await useSettingsStore.persist.rehydrate();
      });
      const s = useSettingsStore.getState();
      expect(s.defaultModel).toBe('deepseek-v4-pro');
      expect(s.defaultImageModel).toBe('flux-pro-1.1');
      expect(s.defaultVideoModel).toBe('sora-2');
      expect(s.quickModel).toBe('gpt-5-mini');
      expect(s.translationModel).toBe('deepseek-chat');
      expect(s.defaultApprovalMode).toBe('workspace-auto');
      expect(s.disabledProviders).toEqual(['openai']);
      expect(s.providerHiddenModels).toEqual({
        anthropic: ['claude-haiku-4-5-20251001'],
      });
      expect(s.providerCustomModels).toEqual({
        anthropic: ['claude-custom-preview'],
      });
      expect(s.providerBaseUrlOverrides).toEqual({
        openai: 'https://mirror.example.com/v1',
      });
      expect(s.webSearchProvider).toBe('tavily');
      expect(s.webSearchApiKey).toBe('tvly-key');
      expect(s.webSearchBaseUrl).toBe('https://search.local');
      expect(s.webSearchMaxResults).toBe(8);
      expect(s.webFetchEnabled).toBe(false);
      expect(s.fontSize).toBe('lg');
      expect(s.messageDensity).toBe('compact');
      expect(s.sendShortcut).toBe('mod+enter');
      expect(s.closeToTray).toBe(false);
    });
  });

  describe('setters', () => {
    it('setDefaultModel 接受合法 id', () => {
      useSettingsStore.getState().setDefaultModel('claude-sonnet-4-6');
      expect(useSettingsStore.getState().defaultModel).toBe('claude-sonnet-4-6');
    });

    it('setDefaultModel 接受动态模型 id', () => {
      useSettingsStore.getState().setDefaultModel('deepseek-v4-flash');
      expect(useSettingsStore.getState().defaultModel).toBe('deepseek-v4-flash');
    });

    it('setDefaultModel 持久化到 localStorage', async () => {
      useSettingsStore.getState().setDefaultModel('claude-haiku-4-5-20251001');
      // persist 中间件写入是同步的
      const raw = localStorage.getItem(STORAGE_KEY);
      expect(raw).not.toBeNull();
      const persisted = JSON.parse(raw ?? '{}');
      // zustand persist 写入格式:{ state, version }
      const inner = persisted.state ?? persisted;
      expect(inner.defaultModel).toBe('claude-haiku-4-5-20251001');
    });

    it('setDefaultModel 拒绝未知 id(静默,不更新不抛错)', () => {
      const before = useSettingsStore.getState().defaultModel;
      useSettingsStore.getState().setDefaultModel('xxx');
      expect(useSettingsStore.getState().defaultModel).toBe(before);
    });

    it('setDefaultThinkingEnabled / setDefaultThinkingBudget 持久化', () => {
      useSettingsStore.getState().setDefaultThinkingEnabled(true);
      useSettingsStore.getState().setDefaultThinkingBudget(16_000);
      const raw = localStorage.getItem(STORAGE_KEY);
      expect(raw).not.toBeNull();
      const persisted = JSON.parse(raw ?? '{}');
      const inner = persisted.state ?? persisted;
      expect(inner.defaultThinkingEnabled).toBe(true);
      expect(inner.defaultThinkingBudget).toBe(16_000);
    });

    it('模型服务开关、隐藏模型、追加自定义模型与镜像地址覆盖', () => {
      const store = useSettingsStore.getState();

      store.toggleProviderEnabled('openai', false);
      store.toggleProviderEnabled('openai', false);
      expect(useSettingsStore.getState().disabledProviders).toEqual(['openai']);
      store.toggleProviderEnabled('openai', true);
      expect(useSettingsStore.getState().disabledProviders).toEqual([]);

      store.toggleProviderModel('openai', 'gpt-4o', false);
      expect(useSettingsStore.getState().providerHiddenModels.openai).toEqual([
        'gpt-4o',
      ]);
      store.toggleProviderModel('openai', 'gpt-4o', true);
      expect(useSettingsStore.getState().providerHiddenModels.openai).toEqual([]);

      store.toggleProviderModel('openai', 'my-proxy-model', false);
      store.addProviderCustomModel('openai', 'my-proxy-model');
      expect(useSettingsStore.getState().providerCustomModels.openai).toEqual([
        'my-proxy-model',
      ]);
      // 追加时自动解除隐藏
      expect(useSettingsStore.getState().providerHiddenModels.openai).toEqual([]);
      // 同步允许设为默认模型
      useSettingsStore.getState().setDefaultModel('my-proxy-model');
      expect(useSettingsStore.getState().defaultModel).toBe('my-proxy-model');

      useSettingsStore.getState().removeProviderCustomModel('openai', 'my-proxy-model');
      expect(useSettingsStore.getState().providerCustomModels.openai).toEqual([]);

      useSettingsStore
        .getState()
        .setProviderBaseUrlOverride('openai', ' https://proxy.example.com/v1 ');
      expect(useSettingsStore.getState().providerBaseUrlOverrides).toEqual({
        openai: 'https://proxy.example.com/v1',
      });
      useSettingsStore.getState().setProviderBaseUrlOverride('openai', '   ');
      expect(useSettingsStore.getState().providerBaseUrlOverrides).toEqual({});
    });

    it('快问/翻译模型、审批模式、网络搜索与显示常规偏好均可持久化', () => {
      const s = useSettingsStore.getState();
      s.setQuickModel('gpt-5-mini');
      s.setTranslationModel('deepseek-chat');
      s.setDefaultApprovalMode('read-only');
      s.setWebSearchProvider('searxng');
      s.setWebSearchApiKey('secret-key');
      s.setWebSearchBaseUrl('https://searx.local');
      s.setWebSearchMaxResults(10);
      s.setWebFetchEnabled(false);
      s.setFontSize('sm');
      s.setMessageDensity('compact');
      s.setSendShortcut('mod+enter');
      s.setCloseToTray(false);

      const next = useSettingsStore.getState();
      expect(next.quickModel).toBe('gpt-5-mini');
      expect(next.translationModel).toBe('deepseek-chat');
      expect(next.defaultApprovalMode).toBe('read-only');
      expect(next.webSearchProvider).toBe('searxng');
      expect(next.webSearchApiKey).toBe('secret-key');
      expect(next.webSearchBaseUrl).toBe('https://searx.local');
      expect(next.webSearchMaxResults).toBe(10);
      expect(next.webFetchEnabled).toBe(false);
      expect(next.fontSize).toBe('sm');
      expect(next.messageDensity).toBe('compact');
      expect(next.sendShortcut).toBe('mod+enter');
      expect(next.closeToTray).toBe(false);

      // maxResults 越界裁剪
      next.setWebSearchMaxResults(0);
      expect(useSettingsStore.getState().webSearchMaxResults).toBe(1);
      next.setWebSearchMaxResults(99);
      expect(useSettingsStore.getState().webSearchMaxResults).toBe(20);
    });

    it('setDefaultImageModel / setDefaultVideoModel 支持任意模型 ID 与空值回退默认值', () => {
      const s = useSettingsStore.getState();
      s.setDefaultImageModel('  flux-pro-1.1  ');
      s.setDefaultVideoModel('  veo-3  ');

      expect(useSettingsStore.getState().defaultImageModel).toBe('flux-pro-1.1');
      expect(useSettingsStore.getState().defaultVideoModel).toBe('veo-3');

      const raw = localStorage.getItem(STORAGE_KEY);
      expect(raw).not.toBeNull();
      const persisted = JSON.parse(raw ?? '{}');
      const inner = persisted.state ?? persisted;
      expect(inner.defaultImageModel).toBe('flux-pro-1.1');
      expect(inner.defaultVideoModel).toBe('veo-3');

      s.setDefaultImageModel('   ');
      s.setDefaultVideoModel('');
      expect(useSettingsStore.getState().defaultImageModel).toBe('gpt-image-1');
      expect(useSettingsStore.getState().defaultVideoModel).toBe('MiniMax-Hailuo-02');
    });

    it('setThemePreset 与 setCustomCss 校验并持久化到 localStorage', () => {
      const s = useSettingsStore.getState();
      s.setThemePreset('cherry-crimson');
      s.setCustomCss('body[theme-mode="dark"] { --chat-background: #101010; }');

      expect(useSettingsStore.getState().themePreset).toBe('cherry-crimson');
      expect(useSettingsStore.getState().customCss).toBe(
        'body[theme-mode="dark"] { --chat-background: #101010; }',
      );

      // 非法 preset 静默忽略
      useSettingsStore
        .getState()
        .setThemePreset('invalid-preset' as never);
      expect(useSettingsStore.getState().themePreset).toBe('cherry-crimson');

      const raw = localStorage.getItem(STORAGE_KEY);
      expect(raw).not.toBeNull();
      const persisted = JSON.parse(raw ?? '{}');
      const inner = persisted.state ?? persisted;
      expect(inner.themePreset).toBe('cherry-crimson');
      expect(inner.customCss).toBe(
        'body[theme-mode="dark"] { --chat-background: #101010; }',
      );
    });

    it('setLocale 校验非法值并持久化，setLastSeenVersion 裁剪并持久化', () => {
      const s = useSettingsStore.getState();
      s.setLocale('en-US');
      s.setLastSeenVersion(' 2.2.0 ');

      expect(useSettingsStore.getState().locale).toBe('en-US');
      expect(useSettingsStore.getState().lastSeenVersion).toBe('2.2.0');

      useSettingsStore.getState().setLocale('invalid-locale' as never);
      expect(useSettingsStore.getState().locale).toBe('en-US');

      const raw = localStorage.getItem(STORAGE_KEY);
      expect(raw).not.toBeNull();
      const persisted = JSON.parse(raw ?? '{}');
      const inner = persisted.state ?? persisted;
      expect(inner.locale).toBe('en-US');
      expect(inner.lastSeenVersion).toBe('2.2.0');
    });
  });

  describe('applyTheme & applyDisplayPreferences', () => {
    it('light 移除 dark,加 light class 并同步 body[theme-mode="light"]', () => {
      document.documentElement.classList.add('dark');
      applyTheme('light');
      expect(document.documentElement.classList.contains('dark')).toBe(false);
      expect(document.documentElement.classList.contains('light')).toBe(true);
      expect(document.body.getAttribute('theme-mode')).toBe('light');
    });

    it('dark 移除 light,加 dark class 并同步 body[theme-mode="dark"]', () => {
      document.documentElement.classList.add('light');
      applyTheme('dark');
      expect(document.documentElement.classList.contains('light')).toBe(false);
      expect(document.documentElement.classList.contains('dark')).toBe(true);
      expect(document.body.getAttribute('theme-mode')).toBe('dark');
    });

    it('system 跟随 prefers-color-scheme 并同步 body[theme-mode]', () => {
      const mockMatchMedia = (matches: boolean) => {
        Object.defineProperty(window, 'matchMedia', {
          writable: true,
          value: vi.fn().mockImplementation((query: string) => ({
            matches,
            media: query,
            onchange: null,
            addListener: vi.fn(),
            removeListener: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            dispatchEvent: vi.fn(),
          })),
        });
      };

      mockMatchMedia(false);
      applyTheme('system');
      expect(document.documentElement.classList.contains('light')).toBe(true);
      expect(document.body.getAttribute('theme-mode')).toBe('light');

      mockMatchMedia(true);
      applyTheme('system');
      expect(document.documentElement.classList.contains('dark')).toBe(true);
      expect(document.body.getAttribute('theme-mode')).toBe('dark');
    });

    it('applyDisplayPreferences 同步写入 data-theme-preset、customCss style 标签、data-font-size、data-density 与主题 class', () => {
      applyDisplayPreferences({
        theme: 'dark',
        themePreset: 'claude-amber',
        customCss: ':root { --color-primary: #c96442; }',
        locale: 'en-US',
        fontSize: 'lg',
        messageDensity: 'compact',
      });
      expect(document.documentElement.classList.contains('dark')).toBe(true);
      expect(document.body.getAttribute('theme-mode')).toBe('dark');
      expect(document.documentElement.lang).toBe('en-US');
      expect(document.documentElement.getAttribute('data-theme-preset')).toBe(
        'claude-amber',
      );
      expect(document.documentElement.getAttribute('data-font-size')).toBe('lg');
      expect(document.documentElement.getAttribute('data-density')).toBe('compact');

      const styleEl = document.getElementById(CUSTOM_CSS_STYLE_ID);
      expect(styleEl).not.toBeNull();
      expect(styleEl?.tagName).toBe('STYLE');
      expect(styleEl?.textContent).toBe(':root { --color-primary: #c96442; }');

      // 原地更新 customCss，不重复注入 style 标签
      applyDisplayPreferences({
        themePreset: 'graphite',
        customCss: 'body[theme-mode="dark"] { --chat-background: #111; }',
        fontSize: 'md',
        messageDensity: 'comfortable',
      });
      expect(document.querySelectorAll(`#${CUSTOM_CSS_STYLE_ID}`)).toHaveLength(1);
      expect(document.documentElement.getAttribute('data-theme-preset')).toBe(
        'graphite',
      );
      expect(document.getElementById(CUSTOM_CSS_STYLE_ID)?.textContent).toBe(
        'body[theme-mode="dark"] { --chat-background: #111; }',
      );

      // 清空 customCss 时移除 style 标签
      applyDisplayPreferences({
        customCss: '   ',
        fontSize: 'md',
        messageDensity: 'comfortable',
      });
      expect(document.getElementById(CUSTOM_CSS_STYLE_ID)).toBeNull();
    });
  });

  describe('workstation full-page settings routing', () => {
    it('normalizeSettingsTab 兼容旧版 apikey / models 别名', () => {
      expect(normalizeSettingsTab(undefined)).toBe('providers');
      expect(normalizeSettingsTab('apikey')).toBe('providers');
      expect(normalizeSettingsTab('models')).toBe('default-model');
      expect(normalizeSettingsTab('mcp')).toBe('mcp');
    });

    it('openSettings 记录 previousNavView、规范化页签，并在 closeSettings 回到原视图', () => {
      const ws = useWorkstationStore.getState();
      ws.setActiveNavView('arena');
      ws.openSettings('apikey');

      expect(useWorkstationStore.getState()).toMatchObject({
        activeNavView: 'settings',
        activeSettingsSection: 'providers',
        previousNavView: 'arena',
      });

      // 已在设置页内切换 tab 不覆盖 previousNavView
      useWorkstationStore.getState().openSettings('models');
      expect(useWorkstationStore.getState()).toMatchObject({
        activeNavView: 'settings',
        activeSettingsSection: 'default-model',
        previousNavView: 'arena',
      });

      useWorkstationStore.getState().setActiveSettingsSection('web-search');
      expect(useWorkstationStore.getState().activeSettingsSection).toBe('web-search');

      useWorkstationStore.getState().closeSettings();
      expect(useWorkstationStore.getState().activeNavView).toBe('arena');
    });
  });
});
