import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  CheckCircle2Icon,
  Code2Icon,
  CornerDownLeftIcon,
  GlobeIcon,
  LanguagesIcon,
  LaptopIcon,
  MonitorIcon,
  MoonIcon,
  PaletteIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  Rows3Icon,
  SparklesIcon,
  SunIcon,
  TypeIcon,
  XCircleIcon,
  ZapIcon,
} from 'lucide-react';

import { useI18n, type I18nKey } from '@/lib/i18n';
import {
  detectOsSystemProxy,
  syncNetworkProxyConfig,
  testNetworkProxy,
  type ProxyTestResult,
} from '@/lib/network-proxy';
import { useSettingsStore } from '@/stores/settings';
import { isTauriRuntime, isTestRuntime } from '@/lib/tauri-bridge';
import type {
  AppLocale,
  FontSizeScale,
  MessageDensity,
  NetworkProxyMode,
  SendShortcutMode,
  ThemePreset,
} from '@/types/workstation';
import { cn } from '@/lib/utils';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';

type ThemeOption = 'light' | 'dark' | 'system';

interface ThemePresetOption {
  id: ThemePreset;
  labelKey: I18nKey;
  descriptionKey: I18nKey;
  lightHex: string;
  darkHex: string;
  isDefault?: boolean;
}

const THEME_CARDS: ReadonlyArray<{
  id: ThemeOption;
  labelKey: I18nKey;
  descriptionKey: I18nKey;
  icon: typeof SunIcon;
}> = [
  {
    id: 'light',
    labelKey: 'display.themeLight',
    descriptionKey: 'display.themeLightDesc',
    icon: SunIcon,
  },
  {
    id: 'dark',
    labelKey: 'display.themeDark',
    descriptionKey: 'display.themeDarkDesc',
    icon: MoonIcon,
  },
  {
    id: 'system',
    labelKey: 'display.themeSystem',
    descriptionKey: 'display.themeSystemDesc',
    icon: MonitorIcon,
  },
];

const THEME_PRESET_OPTIONS: ReadonlyArray<ThemePresetOption> = [
  {
    id: 'cobalt-blue',
    labelKey: 'display.preset.cobaltBlue',
    descriptionKey: 'display.preset.cobaltBlueDesc',
    lightHex: '#044AE9',
    darkHex: '#3B82F6',
    isDefault: true,
  },
  {
    id: 'cherry-green',
    labelKey: 'display.preset.cherryGreen',
    descriptionKey: 'display.preset.cherryGreenDesc',
    lightHex: '#00B96B',
    darkHex: '#00B96B',
  },
  {
    id: 'cherry-crimson',
    labelKey: 'display.preset.cherryCrimson',
    descriptionKey: 'display.preset.cherryCrimsonDesc',
    lightHex: '#E11D48',
    darkHex: '#F43F5E',
  },
  {
    id: 'graphite',
    labelKey: 'display.preset.graphite',
    descriptionKey: 'display.preset.graphiteDesc',
    lightHex: '#1F1F1F',
    darkHex: '#E5E5E5',
  },
  {
    id: 'claude-amber',
    labelKey: 'display.preset.claudeAmber',
    descriptionKey: 'display.preset.claudeAmberDesc',
    lightHex: '#b8502f',
    darkHex: '#e07b58',
  },
  {
    id: 'violet',
    labelKey: 'display.preset.violet',
    descriptionKey: 'display.preset.violetDesc',
    lightHex: '#7C3AED',
    darkHex: '#8B5CF6',
  },
];

const LOCALE_OPTIONS: ReadonlyArray<{
  id: AppLocale;
  labelKey: I18nKey;
}> = [
  { id: 'system', labelKey: 'display.languageSystem' },
  { id: 'zh-CN', labelKey: 'display.languageZhCN' },
  { id: 'en-US', labelKey: 'display.languageEnUS' },
];

const CHERRY_CSS_HINTS = [
  '--color-primary',
  '--color-background',
  'body[theme-mode="dark"]',
] as const;

const FONT_SIZE_OPTIONS: ReadonlyArray<{
  id: FontSizeScale;
  labelKey: I18nKey;
  sampleKey: I18nKey;
  sampleClass: string;
}> = [
  {
    id: 'sm',
    labelKey: 'display.fontSm',
    sampleKey: 'display.fontSmSample',
    sampleClass: 'text-xs',
  },
  {
    id: 'md',
    labelKey: 'display.fontMd',
    sampleKey: 'display.fontMdSample',
    sampleClass: 'text-sm',
  },
  {
    id: 'lg',
    labelKey: 'display.fontLg',
    sampleKey: 'display.fontLgSample',
    sampleClass: 'text-base',
  },
];

const DENSITY_OPTIONS: ReadonlyArray<{
  id: MessageDensity;
  labelKey: I18nKey;
  descriptionKey: I18nKey;
}> = [
  {
    id: 'compact',
    labelKey: 'display.densityCompact',
    descriptionKey: 'display.densityCompactDesc',
  },
  {
    id: 'comfortable',
    labelKey: 'display.densityComfortable',
    descriptionKey: 'display.densityComfortableDesc',
  },
];

const SEND_SHORTCUT_OPTIONS: ReadonlyArray<{
  id: SendShortcutMode;
  labelKey: I18nKey;
  keys: string[];
  newlineHintKey: I18nKey;
}> = [
  {
    id: 'enter',
    labelKey: 'display.sendEnter',
    keys: ['Enter'],
    newlineHintKey: 'display.sendEnterHint',
  },
  {
    id: 'mod+enter',
    labelKey: 'display.sendModEnter',
    keys: ['⌘', 'Enter'],
    newlineHintKey: 'display.sendModEnterHint',
  },
];

const NETWORK_PROXY_MODE_OPTIONS: ReadonlyArray<{
  id: NetworkProxyMode;
  labelKey: I18nKey;
}> = [
  { id: 'system', labelKey: 'display.proxySystem' },
  { id: 'custom', labelKey: 'display.proxyCustom' },
  { id: 'direct', labelKey: 'display.proxyDirect' },
];

type CssFeedbackKind = 'applied' | 'cleared' | 'reset' | null;

function hexToRgba(hex: string, alpha: number): string {
  const cleaned = hex.replace('#', '');
  const r = Number.parseInt(cleaned.slice(0, 2), 16);
  const g = Number.parseInt(cleaned.slice(2, 4), 16);
  const b = Number.parseInt(cleaned.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getPresetOption(preset: ThemePreset): ThemePresetOption {
  return (
    THEME_PRESET_OPTIONS.find((item) => item.id === preset) ??
    THEME_PRESET_OPTIONS[0]
  );
}

function ThemeWireframe({
  mode,
  preset,
}: {
  mode: ThemeOption;
  preset: ThemePreset;
}) {
  const activePreset = getPresetOption(preset);
  const lightAccent = activePreset.lightHex;
  const darkAccent = activePreset.darkHex;

  if (mode === 'system') {
    return (
      <div className="relative h-20 w-full overflow-hidden rounded-lg border border-border bg-[#FFFFFF]">
        <div className="grid h-full grid-cols-2">
          {/* Neutral Cherry Studio Light half (#F3F3F3 / #FFFFFF) */}
          <div className="flex bg-[#FFFFFF] p-1.5">
            <div className="mr-1.5 flex w-4 shrink-0 flex-col gap-1 rounded-sm bg-[#F3F3F3] p-0.5 ring-1 ring-[#EAEAEA]">
              <div
                className="h-1.5 w-full rounded-full"
                style={{ backgroundColor: lightAccent }}
              />
              <div className="h-1 w-2.5 rounded-full bg-[#D4D4D4]" />
            </div>
            <div className="flex-1 space-y-1.5 pt-0.5">
              <div className="h-2 w-10 rounded-full bg-[#E5E5E5]" />
              <div className="h-4 rounded bg-[#F7F7F7] ring-1 ring-[#EAEAEA]" />
              <div
                className="h-3 w-4/5 rounded"
                style={{ backgroundColor: hexToRgba(lightAccent, 0.16) }}
              />
            </div>
          </div>
          {/* Neutral Cherry Studio Dark half (#121212 / #181818 / #202020) */}
          <div className="flex bg-[#181818] p-1.5">
            <div className="mr-1.5 flex w-4 shrink-0 flex-col gap-1 rounded-sm bg-[#121212] p-0.5 ring-1 ring-white/8">
              <div
                className="h-1.5 w-full rounded-full"
                style={{ backgroundColor: darkAccent }}
              />
              <div className="h-1 w-2.5 rounded-full bg-white/20" />
            </div>
            <div className="flex-1 space-y-1.5 pt-0.5">
              <div className="h-2 w-10 rounded-full bg-white/15" />
              <div className="h-4 rounded bg-[#202020] ring-1 ring-white/10" />
              <div
                className="h-3 w-4/5 rounded"
                style={{ backgroundColor: hexToRgba(darkAccent, 0.24) }}
              />
            </div>
          </div>
        </div>
      </div>
    );
  }

  const isDark = mode === 'dark';
  const accentHex = isDark ? darkAccent : lightAccent;
  const bubbleTint = hexToRgba(accentHex, isDark ? 0.22 : 0.14);

  return (
    <div
      className={cn(
        'flex h-20 w-full overflow-hidden rounded-lg border p-1.5',
        isDark
          ? 'border-white/10 bg-[#181818]'
          : 'border-[#E8E8E8] bg-[#FFFFFF]',
      )}
    >
      {/* Left rail (#F3F3F3 light / #121212 dark) */}
      <div
        className={cn(
          'mr-1.5 flex w-3.5 shrink-0 flex-col items-center gap-1.5 rounded-sm py-1.5',
          isDark
            ? 'bg-[#121212] ring-1 ring-white/6'
            : 'bg-[#F3F3F3] ring-1 ring-[#EAEAEA]',
        )}
      >
        <div
          className="h-1.5 w-1.5 rounded-full"
          style={{ backgroundColor: accentHex }}
        />
        <div
          className={cn(
            'h-1.5 w-1.5 rounded-full',
            isDark ? 'bg-white/25' : 'bg-[#BFBFBF]',
          )}
        />
        <div
          className={cn(
            'h-1.5 w-1.5 rounded-full',
            isDark ? 'bg-white/15' : 'bg-[#D9D9D9]',
          )}
        />
      </div>

      {/* Topic list column (#F7F7F7 light / #1C1C1C dark) */}
      <div
        className={cn(
          'mr-2 flex w-6 shrink-0 flex-col gap-1.5 rounded-sm p-1',
          isDark
            ? 'bg-[#1C1C1C] ring-1 ring-white/6'
            : 'bg-[#F7F7F7] ring-1 ring-[#EAEAEA]',
        )}
      >
        <div
          className="h-1.5 w-full rounded-full"
          style={{ backgroundColor: accentHex }}
        />
        <div
          className={cn(
            'h-1.5 w-4 rounded-full',
            isDark ? 'bg-white/20' : 'bg-[#D4D4D4]',
          )}
        />
        <div
          className={cn(
            'h-1.5 w-3.5 rounded-full',
            isDark ? 'bg-white/12' : 'bg-[#E5E5E5]',
          )}
        />
      </div>

      {/* Main chat canvas (#FFFFFF light / #181818 & #202020 dark) */}
      <div className="flex flex-1 flex-col justify-between">
        <div className="space-y-1.5">
          <div
            className="ml-auto h-3 w-3/5 rounded-md"
            style={{ backgroundColor: bubbleTint }}
          />
          <div
            className={cn(
              'h-5 w-4/5 rounded-md',
              isDark
                ? 'bg-[#202020] ring-1 ring-white/8'
                : 'bg-[#F7F7F7] ring-1 ring-[#EAEAEA]',
            )}
          />
        </div>
        <div
          className={cn(
            'flex h-2.5 w-full items-center justify-end rounded-full px-1',
            isDark
              ? 'bg-[#202020] ring-1 ring-white/8'
              : 'bg-[#F3F3F3] ring-1 ring-[#E8E8E8]',
          )}
        >
          <div
            className="h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: accentHex }}
          />
        </div>
      </div>
    </div>
  );
}

export function DisplayGeneralPanel() {
  const { locale, resolvedLocale, t, setLocale } = useI18n();
  const theme = useSettingsStore((s) => s.theme);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const themePreset = useSettingsStore((s) => s.themePreset);
  const setThemePreset = useSettingsStore((s) => s.setThemePreset);
  const customCss = useSettingsStore((s) => s.customCss);
  const setCustomCss = useSettingsStore((s) => s.setCustomCss);
  const fontSize = useSettingsStore((s) => s.fontSize);
  const setFontSize = useSettingsStore((s) => s.setFontSize);
  const messageDensity = useSettingsStore((s) => s.messageDensity);
  const setMessageDensity = useSettingsStore((s) => s.setMessageDensity);
  const sendShortcut = useSettingsStore((s) => s.sendShortcut);
  const setSendShortcut = useSettingsStore((s) => s.setSendShortcut);
  const closeToTray = useSettingsStore((s) => s.closeToTray);
  const setCloseToTray = useSettingsStore((s) => s.setCloseToTray);
  const networkProxyMode = useSettingsStore((s) => s.networkProxyMode);
  const networkProxyUrl = useSettingsStore((s) => s.networkProxyUrl);
  const networkNoProxy = useSettingsStore((s) => s.networkNoProxy);
  const setNetworkProxyMode = useSettingsStore((s) => s.setNetworkProxyMode);
  const setNetworkProxyUrl = useSettingsStore((s) => s.setNetworkProxyUrl);
  const setNetworkNoProxy = useSettingsStore((s) => s.setNetworkNoProxy);

  const [cssDraft, setCssDraft] = useState(customCss);
  const [cssFeedback, setCssFeedback] = useState<CssFeedbackKind>(null);
  const [detectedSystemProxy, setDetectedSystemProxy] = useState<string | null>(
    null,
  );
  const [detectingSystemProxy, setDetectingSystemProxy] = useState(false);
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTestResult, setProxyTestResult] = useState<ProxyTestResult | null>(
    null,
  );

  useEffect(() => {
    setCssDraft(customCss);
  }, [customCss]);

  const refreshSystemProxy = () => {
    setDetectingSystemProxy(true);
    void detectOsSystemProxy()
      .then((addr) => {
        setDetectedSystemProxy(
          typeof addr === 'string' && addr.trim() ? addr.trim() : null,
        );
      })
      .catch(() => {
        setDetectedSystemProxy(null);
      })
      .finally(() => {
        setDetectingSystemProxy(false);
      });
  };

  useEffect(() => {
    if (networkProxyMode !== 'system') return;
    let active = true;
    setDetectingSystemProxy(true);
    void detectOsSystemProxy()
      .then((addr) => {
        if (!active) return;
        setDetectedSystemProxy(
          typeof addr === 'string' && addr.trim() ? addr.trim() : null,
        );
      })
      .catch(() => {
        if (!active) return;
        setDetectedSystemProxy(null);
      })
      .finally(() => {
        if (active) setDetectingSystemProxy(false);
      });
    return () => {
      active = false;
    };
  }, [networkProxyMode]);

  const handleProxyModeChange = (mode: NetworkProxyMode) => {
    setNetworkProxyMode(mode);
    setProxyTestResult(null);
    if (isTauriRuntime()) {
      void syncNetworkProxyConfig({
        mode,
        customUrl: networkProxyUrl,
        noProxy: networkNoProxy,
      }).catch(() => {});
    }
  };

  const handleTestNetworkProxy = async () => {
    setTestingProxy(true);
    setProxyTestResult(null);
    try {
      const result = await testNetworkProxy({
        mode: networkProxyMode,
        customUrl: networkProxyUrl,
        noProxy: networkNoProxy,
      });
      setProxyTestResult(result);
    } catch (err) {
      setProxyTestResult({
        ok: false,
        statusCode: null,
        latencyMs: 0,
        effectiveProxy: null,
        message: err instanceof Error ? err.message : t('display.proxyFailFallback'),
      });
    } finally {
      setTestingProxy(false);
    }
  };

  const activeLocaleIndex = Math.max(
    0,
    LOCALE_OPTIONS.findIndex((item) => item.id === locale),
  );
  const activeProxyIndex = Math.max(
    0,
    NETWORK_PROXY_MODE_OPTIONS.findIndex((item) => item.id === networkProxyMode),
  );

  const hasUnsavedCss = cssDraft !== customCss;
  const activeFontIndex = Math.max(
    0,
    FONT_SIZE_OPTIONS.findIndex((item) => item.id === fontSize),
  );
  const activeDensityIndex = Math.max(
    0,
    DENSITY_OPTIONS.findIndex((item) => item.id === messageDensity),
  );

  const handleApplyCustomCss = () => {
    setCustomCss(cssDraft);
    setCssFeedback(cssDraft.trim() ? 'applied' : 'cleared');
  };

  const handleResetCustomCss = () => {
    setCssDraft('');
    setCustomCss('');
    setCssFeedback('reset');
  };

  const cssFeedbackText =
    cssFeedback === 'applied'
      ? t('display.customCssApplied')
      : cssFeedback === 'cleared'
        ? t('display.customCssCleared')
        : cssFeedback === 'reset'
          ? t('display.customCssResetDone')
          : t('display.customCssDefaultNote');

  const activeFontOption = FONT_SIZE_OPTIONS.find((item) => item.id === fontSize);
  const activeDensityOption = DENSITY_OPTIONS.find(
    (item) => item.id === messageDensity,
  );

  const handleCloseToTrayChange = (enabled: boolean) => {
    setCloseToTray(enabled);
    if (isTauriRuntime() || isTestRuntime()) {
      void invoke('set_close_to_tray', { enabled }).catch(() => undefined);
    }
  };

  return (
    <div className="@container space-y-6">
      {/* Theme Visual Preview Cards */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <MonitorIcon className="size-4 text-primary" />
          <h4 className="text-sm font-semibold">{t('display.themeTitle')}</h4>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {THEME_CARDS.map((card) => {
            const Icon = card.icon;
            const selected = theme === card.id;
            return (
              <button
                key={card.id}
                type="button"
                aria-pressed={selected}
                onClick={() => setTheme(card.id)}
                className={cn(
                  'claw-press group flex flex-col gap-2.5 rounded-xl border p-3 text-left transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  selected
                    ? 'border-primary bg-primary/5 shadow-xs ring-1 ring-primary/20'
                    : 'border-border bg-card hover:-translate-y-0.5 hover:border-primary/40 hover:bg-muted/25 hover:shadow-2xs',
                )}
              >
                <ThemeWireframe mode={card.id} preset={themePreset} />
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Icon
                      className={cn(
                        'size-3.5 transition-colors duration-200',
                        selected
                          ? 'text-primary'
                          : 'text-muted-foreground group-hover:text-foreground',
                      )}
                    />
                    <span className="text-xs font-semibold text-foreground">
                      {t(card.labelKey)}
                    </span>
                  </div>
                  <span
                    aria-hidden="true"
                    className={cn(
                      'inline-flex shrink-0 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                      selected
                        ? 'scale-100 opacity-100'
                        : 'pointer-events-none scale-50 opacity-0',
                    )}
                  >
                    <CheckCircle2Icon className="size-4 text-primary" />
                  </span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {t(card.descriptionKey)}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Theme Accent Swatches */}
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <PaletteIcon className="size-4 text-primary" />
            <h4 className="text-sm font-semibold">{t('display.accentTitle')}</h4>
          </div>
          <span className="text-[11px] text-muted-foreground">
            Theme Accent
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2.5 @[620px]:grid-cols-3">
          {THEME_PRESET_OPTIONS.map((preset) => {
            const selected = themePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={selected}
                onClick={() => setThemePreset(preset.id)}
                className={cn(
                  'claw-press group flex items-start gap-2.5 rounded-lg border p-2.5 text-left transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  selected
                    ? 'border-primary bg-primary/6 shadow-2xs ring-1 ring-primary/20'
                    : 'border-border bg-background hover:border-primary/40 hover:bg-muted/40',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'mt-0.5 size-4 shrink-0 rounded-full ring-1 ring-black/15 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] dark:ring-white/20',
                    selected ? 'scale-110' : 'group-hover:scale-105',
                  )}
                  style={{
                    background:
                      preset.lightHex === preset.darkHex
                        ? preset.lightHex
                        : `linear-gradient(135deg, ${preset.lightHex} 50%, ${preset.darkHex} 50%)`,
                  }}
                />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-xs font-semibold text-foreground">
                        {t(preset.labelKey)}
                      </span>
                      {preset.isDefault && (
                        <span className="shrink-0 rounded bg-accent px-1.5 py-0.5 text-[10px] font-medium leading-none text-accent-foreground">
                          {t('display.defaultBadge')}
                        </span>
                      )}
                    </div>
                    <span
                      aria-hidden="true"
                      className={cn(
                        'inline-flex shrink-0 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                        selected
                          ? 'scale-100 opacity-100'
                          : 'pointer-events-none scale-50 opacity-0',
                      )}
                    >
                      <CheckCircle2Icon className="size-3.5 text-primary" />
                    </span>
                  </div>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {t(preset.descriptionKey)}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Language Selector */}
      <section
        data-testid="language-selector-card"
        className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <LanguagesIcon className="size-4 text-primary" />
            <h4 className="text-sm font-semibold">{t('display.languageTitle')}</h4>
          </div>
          <span className="rounded bg-surface-subtle px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            {resolvedLocale}
          </span>
        </div>

        <div className="relative grid grid-cols-3 rounded-xl border bg-surface-subtle/80 p-1">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-0.5rem)/3)] rounded-lg border border-primary/25 bg-background shadow-2xs ring-1 ring-primary/15 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
            style={{ transform: `translateX(${activeLocaleIndex * 100}%)` }}
          />
          {LOCALE_OPTIONS.map((option) => {
            const selected = locale === option.id;
            return (
              <button
                key={option.id}
                type="button"
                data-testid={`locale-option-${option.id}`}
                aria-pressed={selected}
                onClick={() => setLocale(option.id)}
                className={cn(
                  'claw-press relative z-10 rounded-lg px-2 py-2 text-center text-xs font-semibold transition-colors duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  selected
                    ? 'text-primary'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {t(option.labelKey)}
              </button>
            );
          })}
        </div>
        <p className="text-[11px] text-muted-foreground">
          {t('display.languageHint', { resolved: resolvedLocale })}
        </p>
      </section>

      {/* Typography & Message Density */}
      <div className="grid gap-4 sm:grid-cols-2">
        <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
          <div className="flex items-center gap-2">
            <TypeIcon className="size-4 text-primary" />
            <h4 className="text-sm font-semibold">{t('display.fontSizeTitle')}</h4>
          </div>

          <div className="relative grid grid-cols-3 rounded-xl border bg-surface-subtle/80 p-1">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-0.5rem)/3)] rounded-lg border border-primary/25 bg-background shadow-2xs ring-1 ring-primary/15 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
              style={{ transform: `translateX(${activeFontIndex * 100}%)` }}
            />
            {FONT_SIZE_OPTIONS.map((option) => {
              const selected = fontSize === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setFontSize(option.id)}
                  className={cn(
                    'claw-press relative z-10 flex flex-col items-center justify-center rounded-lg py-2 transition-colors duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                    selected
                      ? 'text-primary'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <span className={cn('font-semibold', option.sampleClass)}>
                    {t(option.labelKey)}
                  </span>
                </button>
              );
            })}
          </div>
          <p key={fontSize} className="claw-panel-enter text-[11px] text-muted-foreground">
            {activeFontOption ? t(activeFontOption.sampleKey) : ''}
          </p>
        </section>

        <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
          <div className="flex items-center gap-2">
            <Rows3Icon className="size-4 text-primary" />
            <h4 className="text-sm font-semibold">{t('display.densityTitle')}</h4>
          </div>

          <div className="relative grid grid-cols-2 rounded-xl border bg-surface-subtle/80 p-1">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-0.5rem)/2)] rounded-lg border border-primary/25 bg-background shadow-2xs ring-1 ring-primary/15 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
              style={{ transform: `translateX(${activeDensityIndex * 100}%)` }}
            />
            {DENSITY_OPTIONS.map((option) => {
              const selected = messageDensity === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setMessageDensity(option.id)}
                  className={cn(
                    'claw-press relative z-10 rounded-lg px-3 py-2 text-center transition-colors duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                    selected
                      ? 'text-primary'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <div className="text-xs font-semibold">{t(option.labelKey)}</div>
                </button>
              );
            })}
          </div>
          <p
            key={messageDensity}
            className="claw-panel-enter text-[11px] text-muted-foreground"
          >
            {activeDensityOption ? t(activeDensityOption.descriptionKey) : ''}
          </p>
        </section>
      </div>

      {/* Send Shortcut */}
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex items-center gap-2">
          <CornerDownLeftIcon className="size-4 text-primary" />
          <h4 className="text-sm font-semibold">
            {t('display.sendShortcutTitle')}
          </h4>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          {SEND_SHORTCUT_OPTIONS.map((option) => {
            const selected = sendShortcut === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={selected}
                onClick={() => setSendShortcut(option.id)}
                className={cn(
                  'claw-press flex flex-col items-start gap-1.5 rounded-lg border p-3 text-left transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  selected
                    ? 'border-primary bg-primary/8 shadow-2xs ring-1 ring-primary/20'
                    : 'border-border bg-background hover:border-primary/35 hover:bg-muted/40',
                )}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    {t(option.labelKey)}
                  </span>
                  <span className="flex items-center gap-1">
                    {option.keys.map((key) => (
                      <kbd key={key} className="kbd-chip">
                        {key}
                      </kbd>
                    ))}
                  </span>
                </div>
                <span className="text-[11px] text-muted-foreground">
                  {t(option.newlineHintKey)}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Network & Global Proxy */}
      <section
        data-testid="network-proxy-card"
        className="space-y-3.5 rounded-xl border bg-card p-4 shadow-2xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GlobeIcon className="size-4 text-primary" />
            <h4 className="text-sm font-semibold">{t('display.proxyTitle')}</h4>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 shrink-0 gap-1.5 text-xs"
            disabled={testingProxy}
            onClick={() => void handleTestNetworkProxy()}
          >
            {testingProxy ? <Spinner size="sm" /> : <PlayIcon className="size-3" />}
            {t('display.proxyTest')}
          </Button>
        </div>

        <div className="relative grid grid-cols-3 rounded-xl border bg-surface-subtle/80 p-1">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-0.5rem)/3)] rounded-lg border border-primary/25 bg-background shadow-2xs ring-1 ring-primary/15 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
            style={{ transform: `translateX(${activeProxyIndex * 100}%)` }}
          />
          {NETWORK_PROXY_MODE_OPTIONS.map((option) => {
            const selected = networkProxyMode === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={selected}
                onClick={() => handleProxyModeChange(option.id)}
                className={cn(
                  'claw-press relative z-10 rounded-lg px-2 py-2 text-center text-xs font-semibold transition-colors duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  selected
                    ? 'text-primary'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {t(option.labelKey)}
              </button>
            );
          })}
        </div>

        {networkProxyMode === 'system' && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-surface-subtle/60 px-3 py-2 text-xs">
            <span className="text-muted-foreground">
              {detectingSystemProxy ? (
                t('display.proxyDetecting')
              ) : detectedSystemProxy ? (
                <>
                  {t('display.proxyDetected')}
                  <code className="rounded bg-background px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                    {detectedSystemProxy}
                  </code>
                </>
              ) : (
                t('display.proxyNone')
              )}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
              disabled={detectingSystemProxy}
              onClick={refreshSystemProxy}
            >
              <RefreshCwIcon
                className={cn('size-3', detectingSystemProxy && 'animate-spin')}
              />
              {t('display.proxyRedetect')}
            </Button>
          </div>
        )}

        {networkProxyMode === 'custom' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="network-proxy-url" className="text-xs">
                {t('display.proxyUrlLabel')}
              </Label>
              <Input
                id="network-proxy-url"
                aria-label={t('display.proxyUrlAria')}
                value={networkProxyUrl}
                placeholder="http://127.0.0.1:7897"
                autoComplete="off"
                spellCheck={false}
                className="h-8 font-mono text-xs"
                onChange={(e) => {
                  setNetworkProxyUrl(e.target.value);
                  setProxyTestResult(null);
                }}
                onBlur={() => {
                  if (isTauriRuntime()) {
                    void syncNetworkProxyConfig({
                      mode: networkProxyMode,
                      customUrl: networkProxyUrl,
                      noProxy: networkNoProxy,
                    }).catch(() => {});
                  }
                }}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="network-no-proxy" className="text-xs">
                {t('display.proxyNoProxyLabel')}
              </Label>
              <Input
                id="network-no-proxy"
                aria-label={t('display.proxyNoProxyLabel')}
                value={networkNoProxy}
                placeholder="localhost,127.0.0.1,korealu.top"
                autoComplete="off"
                spellCheck={false}
                className="h-8 font-mono text-xs"
                onChange={(e) => {
                  setNetworkNoProxy(e.target.value);
                  setProxyTestResult(null);
                }}
                onBlur={() => {
                  if (isTauriRuntime()) {
                    void syncNetworkProxyConfig({
                      mode: networkProxyMode,
                      customUrl: networkProxyUrl,
                      noProxy: networkNoProxy,
                    }).catch(() => {});
                  }
                }}
              />
            </div>
          </div>
        )}

        {proxyTestResult && (
          <div
            role={proxyTestResult.ok ? 'status' : 'alert'}
            data-testid="network-proxy-test-result"
            className={cn(
              'claw-panel-enter flex items-start gap-2 rounded-lg border px-3 py-2 text-xs',
              proxyTestResult.ok
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300',
            )}
          >
            {proxyTestResult.ok ? (
              <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0" />
            ) : (
              <XCircleIcon className="mt-0.5 size-3.5 shrink-0" />
            )}
            <span className="break-all">
              {proxyTestResult.ok
                ? proxyTestResult.effectiveProxy
                  ? t('display.proxyOkWithAddr', {
                      latencyMs: proxyTestResult.latencyMs,
                      proxy: proxyTestResult.effectiveProxy,
                    })
                  : t('display.proxyOk', {
                      latencyMs: proxyTestResult.latencyMs,
                    })
                : proxyTestResult.message || t('display.proxyFailFallback')}
            </span>
          </div>
        )}

        <p className="text-[11px] text-muted-foreground">
          {t('display.proxyScopeNote')}
        </p>
      </section>

      {/* Desktop Behavior */}
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex items-center gap-2">
          <LaptopIcon className="size-4 text-primary" />
          <h4 className="text-sm font-semibold">{t('display.desktopTitle')}</h4>
        </div>

        <div className="flex items-center justify-between gap-4 rounded-lg border bg-surface-subtle/60 px-3.5 py-3">
          <div className="space-y-0.5">
            <Label htmlFor="close-to-tray-switch" className="text-xs font-semibold">
              {t('display.closeToTray')}
            </Label>
            <p className="text-[11px] text-muted-foreground">
              {t('display.closeToTrayDesc')}
            </p>
          </div>
          <Switch
            id="close-to-tray-switch"
            aria-label={t('display.closeToTray')}
            checked={closeToTray}
            onCheckedChange={handleCloseToTrayChange}
          />
        </div>

        <div className="flex items-center justify-between gap-4 rounded-lg border border-dashed bg-surface-subtle/40 px-3.5 py-2.5">
          <div className="flex items-center gap-2.5">
            <ZapIcon className="size-4 shrink-0 text-amber-500" />
            <div>
              <p className="text-xs font-medium text-foreground">
                {t('display.spotlightTitle')}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {t('display.spotlightDesc')}
              </p>
            </div>
          </div>
          <span className="flex shrink-0 items-center gap-1">
            <kbd className="kbd-chip">⌥</kbd>
            <span className="text-[10px] text-muted-foreground">+</span>
            <kbd className="kbd-chip">Space</kbd>
          </span>
        </div>

        <div className="flex items-center justify-between gap-4 rounded-lg border bg-surface-subtle/40 px-3.5 py-2.5">
          <div className="flex items-center gap-2.5">
            <SparklesIcon className="size-4 shrink-0 text-primary" />
            <div>
              <p className="text-xs font-medium text-foreground">
                {t('display.onboardingTitle')}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {t('display.onboardingDesc')}
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="reopen-onboarding-btn"
            className="h-7 shrink-0 text-xs"
            onClick={() => {
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('claw:open-onboarding'));
              }
            }}
          >
            {t('display.reopenOnboarding')}
          </Button>
        </div>
      </section>

      {/* Custom CSS (Cherry Studio Compatible) */}
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Code2Icon className="size-4 text-primary" />
            <h4 className="text-sm font-semibold">
              {t('display.customCssTitle')}
            </h4>
            <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-medium text-accent-foreground">
              {t('display.customCssBadge')}
            </span>
          </div>
          <span className="text-[11px] text-muted-foreground">
            {hasUnsavedCss
              ? t('display.customCssUnsaved')
              : customCss.trim()
                ? t('display.customCssActive')
                : t('display.customCssInactive')}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border bg-surface-subtle/60 px-3 py-2 text-[11px] text-muted-foreground">
          <span>{t('display.customCssHints')}</span>
          {CHERRY_CSS_HINTS.map((hint) => (
            <code
              key={hint}
              className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-foreground"
            >
              {hint}
            </code>
          ))}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="custom-css-editor" className="sr-only">
            {t('display.customCssSrLabel')}
          </Label>
          <textarea
            id="custom-css-editor"
            aria-label={t('display.customCssTitle')}
            rows={6}
            spellCheck={false}
            value={cssDraft}
            onChange={(e) => {
              setCssDraft(e.target.value);
              if (cssFeedback) setCssFeedback(null);
            }}
            placeholder={t('display.customCssPlaceholder')}
            className="w-full resize-y rounded-lg border border-input bg-surface-subtle/50 px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground" role="status">
            {cssFeedbackText}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={customCss === '' && cssDraft === ''}
              onClick={handleResetCustomCss}
            >
              <RotateCcwIcon className="size-3.5" />
              {t('display.customCssReset')}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleApplyCustomCss}
            >
              {t('display.customCssApply')}
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
