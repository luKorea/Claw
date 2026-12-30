import { createElement } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OnboardingWizard } from '@/components/onboarding/OnboardingWizard';
import { DisplayGeneralPanel } from '@/components/settings/DisplayGeneralPanel';
import { SettingsWorkspace } from '@/components/settings/SettingsWorkspace';
import { ActivityRail } from '@/components/sidebar/ActivityRail';
import { TooltipProvider } from '@/components/ui/tooltip';
import {
  EN_US,
  ZH_CN,
  resolveLocale,
  translate,
  useI18n,
  type I18nKey,
} from '@/lib/i18n';
import * as tauriBridge from '@/lib/tauri-bridge';
import { applyDisplayPreferences, useSettingsStore } from '@/stores/settings';

vi.mock('@/components/settings/ModelProvidersPanel', () => ({
  ModelProvidersPanel: () => createElement('div', null, 'Providers Stage'),
}));

vi.mock('@/lib/network-proxy', () => ({
  syncNetworkProxyConfig: () => Promise.resolve(undefined),
  testNetworkProxy: () =>
    Promise.resolve({
      ok: true,
      statusCode: 200,
      latencyMs: 50,
      effectiveProxy: null,
      message: 'ok',
    }),
  detectOsSystemProxy: () => Promise.resolve(null),
}));

function extractPlaceholders(text: string): string[] {
  return Array.from(text.matchAll(/\{(\w+)\}/g), (m) => m[1]!).sort();
}

describe('lib/i18n', () => {
  const originalLanguage = Object.getOwnPropertyDescriptor(
    window.navigator,
    'language',
  );
  const originalWebdriver = Object.getOwnPropertyDescriptor(
    window.navigator,
    'webdriver',
  );

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('lang');
    useSettingsStore.setState({
      locale: 'system',
      lastSeenVersion: '',
      theme: 'light',
      themePreset: 'cobalt-blue',
      fontSize: 'md',
      messageDensity: 'comfortable',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalLanguage) {
      Object.defineProperty(window.navigator, 'language', originalLanguage);
    }
    if (originalWebdriver) {
      Object.defineProperty(window.navigator, 'webdriver', originalWebdriver);
    } else {
      delete (window.navigator as { webdriver?: boolean }).webdriver;
    }
  });

  describe('dictionary parity', () => {
    it('ZH_CN 与 EN_US 拥有 100% 相同的键集合且所有值非空', () => {
      const zhKeys = Object.keys(ZH_CN).sort();
      const enKeys = Object.keys(EN_US).sort();

      expect(zhKeys.length).toBeGreaterThan(80);
      expect(enKeys).toEqual(zhKeys);

      for (const key of zhKeys as I18nKey[]) {
        expect(
          ZH_CN[key].trim().length,
          `ZH_CN[${key}] should not be empty`,
        ).toBeGreaterThan(0);
        expect(
          EN_US[key].trim().length,
          `EN_US[${key}] should not be empty`,
        ).toBeGreaterThan(0);
      }
    });

    it('所有插值占位符 {var} 在 ZH_CN 与 EN_US 间 100% 对齐', () => {
      for (const key of Object.keys(ZH_CN) as I18nKey[]) {
        expect(
          extractPlaceholders(EN_US[key]),
          `Placeholder mismatch on key "${key}"`,
        ).toEqual(extractPlaceholders(ZH_CN[key]));
      }
    });
  });

  describe('translate & interpolation', () => {
    it('按语言返回译文并正确替换 {name} 占位符', () => {
      expect(translate('zh-CN', 'rail.pendingApprovals', { count: 3 })).toBe(
        '3 项待审批',
      );
      expect(translate('en-US', 'rail.pendingApprovals', { count: 3 })).toBe(
        '3 pending approvals',
      );
      expect(
        translate('en-US', 'display.proxyOkWithAddr', {
          latencyMs: 120,
          proxy: 'http://127.0.0.1:7897',
        }),
      ).toBe('✓ Connected · 120ms (Proxy: http://127.0.0.1:7897)');
    });

    it('缺失变量保留原占位符，且不被原型链属性污染', () => {
      expect(translate('en-US', 'rail.pendingApprovals', {})).toBe(
        '{count} pending approvals',
      );
      expect(
        translate('zh-CN', 'onboarding.connectedPrefix', { toString: 'bad' }),
      ).toBe('已接入 {provider}');
    });
  });

  describe('resolveLocale', () => {
    it('显式 zh-CN 与 en-US 原样返回', () => {
      expect(resolveLocale('zh-CN')).toBe('zh-CN');
      expect(resolveLocale('en-US')).toBe('en-US');
    });

    it('system 在测试运行时默认回落为 zh-CN（即使 navigator.language 为 en-US）', () => {
      Object.defineProperty(window.navigator, 'language', {
        value: 'en-US',
        configurable: true,
      });
      expect(resolveLocale('system')).toBe('zh-CN');
    });

    it('system 在非测试运行时按 navigator.language 识别 zh / en / fallback', () => {
      vi.spyOn(tauriBridge, 'isTestRuntime').mockReturnValue(false);
      Object.defineProperty(window.navigator, 'webdriver', {
        value: false,
        configurable: true,
      });

      const setLang = (lang: string) => {
        Object.defineProperty(window.navigator, 'language', {
          value: lang,
          configurable: true,
        });
      };

      setLang('en-US');
      expect(resolveLocale('system')).toBe('en-US');

      setLang('en-GB');
      expect(resolveLocale('system')).toBe('en-US');

      setLang('zh-CN');
      expect(resolveLocale('system')).toBe('zh-CN');

      setLang('zh-TW');
      expect(resolveLocale('system')).toBe('zh-CN');

      setLang('ja-JP');
      expect(resolveLocale('system')).toBe('zh-CN');
    });

    it('system 在 Playwright webdriver 自动化浏览器中默认保持 zh-CN，显式 en-US 仍生效', () => {
      vi.spyOn(tauriBridge, 'isTestRuntime').mockReturnValue(false);
      Object.defineProperty(window.navigator, 'language', {
        value: 'en-US',
        configurable: true,
      });
      Object.defineProperty(window.navigator, 'webdriver', {
        value: true,
        configurable: true,
      });

      expect(resolveLocale('system')).toBe('zh-CN');
      expect(resolveLocale('en-US')).toBe('en-US');
    });
  });

  describe('DOM html[lang] synchronization', () => {
    it('applyDisplayPreferences 同步写入 document.documentElement.lang', () => {
      applyDisplayPreferences({
        locale: 'en-US',
        fontSize: 'md',
        messageDensity: 'comfortable',
      });
      expect(document.documentElement.lang).toBe('en-US');

      applyDisplayPreferences({
        locale: 'zh-CN',
        fontSize: 'md',
        messageDensity: 'comfortable',
      });
      expect(document.documentElement.lang).toBe('zh-CN');

      applyDisplayPreferences({
        fontSize: 'md',
        messageDensity: 'comfortable',
      });
      expect(document.documentElement.lang).toBe('zh-CN');
    });
  });

  describe('useI18n & bilingual UI integration', () => {
    function HookProbe() {
      const { locale, resolvedLocale, t, setLocale } = useI18n();
      return createElement(
        'div',
        null,
        createElement('span', { 'data-testid': 'probe-locale' }, locale),
        createElement('span', { 'data-testid': 'probe-resolved' }, resolvedLocale),
        createElement('span', { 'data-testid': 'probe-text' }, t('settings.title')),
        createElement(
          'button',
          { type: 'button', onClick: () => setLocale('en-US') },
          'to-en',
        ),
      );
    }

    it('useI18n 响应 store 语言变更', () => {
      render(createElement(HookProbe));
      expect(screen.getByTestId('probe-locale')).toHaveTextContent('system');
      expect(screen.getByTestId('probe-resolved')).toHaveTextContent('zh-CN');
      expect(screen.getByTestId('probe-text')).toHaveTextContent('设置');

      fireEvent.click(screen.getByRole('button', { name: 'to-en' }));
      expect(screen.getByTestId('probe-locale')).toHaveTextContent('en-US');
      expect(screen.getByTestId('probe-resolved')).toHaveTextContent('en-US');
      expect(screen.getByTestId('probe-text')).toHaveTextContent('Settings');
    });

    it('切换 en-US 后 ActivityRail 与 SettingsWorkspace 全部渲染英文标签', () => {
      useSettingsStore.setState({ locale: 'en-US' });

      render(
        createElement(
          TooltipProvider,
          null,
          createElement(ActivityRail, {
            sidebarCollapsed: false,
            onToggleSidebar: () => {},
            onOpenSettings: () => {},
          }),
          createElement(SettingsWorkspace, {
            activeSection: 'providers',
            onSectionChange: () => {},
            onBack: () => {},
          }),
        ),
      );

      expect(screen.getByRole('button', { name: 'Chat' })).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Media Studio' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Multi-Model Arena' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Agents & Skills' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Knowledge Base' }),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Memory' })).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Automations' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Analytics' }),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Search' })).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Spotlight' }),
      ).toBeInTheDocument();

      expect(
        screen.getByRole('heading', { name: 'Settings' }),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
      expect(screen.getByText('Models')).toBeInTheDocument();
      expect(screen.getByText('Tools & Extensions')).toBeInTheDocument();
      expect(screen.getByText('General & Data')).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'General & Display' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'About & Updates' }),
      ).toBeInTheDocument();
    });

    it('DisplayGeneralPanel 语言选择器可实时切换 简体中文 / English / 跟随系统', () => {
      render(createElement(DisplayGeneralPanel));

      const langCard = screen.getByTestId('language-selector-card');
      expect(within(langCard).getByText('语言 / Language')).toBeInTheDocument();
      expect(
        screen.getByRole('heading', { name: '界面主题' }),
      ).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('locale-option-en-US'));
      expect(useSettingsStore.getState().locale).toBe('en-US');
      expect(
        screen.getByRole('heading', { name: 'Appearance' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('heading', { name: 'Accent Color' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('heading', { name: 'Font Size' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('heading', { name: 'Message Density' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('heading', { name: 'Network & Global Proxy' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Re-open Onboarding' }),
      ).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('locale-option-zh-CN'));
      expect(useSettingsStore.getState().locale).toBe('zh-CN');
      expect(
        screen.getByRole('heading', { name: '界面主题' }),
      ).toBeInTheDocument();
    });

    it('OnboardingWizard 右上角 中 / EN 胶囊可即时切换双语文案', () => {
      render(
        createElement(OnboardingWizard, {
          onComplete: () => {},
          onSkip: () => {},
          onRestoreFromBackup: () => {},
        }),
      );

      expect(
        screen.getByRole('heading', { name: '欢迎使用 Claw' }),
      ).toBeInTheDocument();

      const toggle = screen.getByTestId('onboarding-locale-toggle');
      fireEvent.click(within(toggle).getByRole('button', { name: 'EN' }));

      expect(useSettingsStore.getState().locale).toBe('en-US');
      expect(
        screen.getByRole('heading', { name: 'Welcome to Claw' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('tab', { name: /Official Direct API/ }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Skip for Now, Explore First' }),
      ).toBeInTheDocument();

      act(() => {
        fireEvent.click(within(toggle).getByRole('button', { name: '中' }));
      });
      expect(useSettingsStore.getState().locale).toBe('zh-CN');
      expect(
        screen.getByRole('heading', { name: '欢迎使用 Claw' }),
      ).toBeInTheDocument();
    });
  });
});
