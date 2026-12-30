import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  CheckCircle2Icon,
  Code2Icon,
  CornerDownLeftIcon,
  GlobeIcon,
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

import {
  detectOsSystemProxy,
  syncNetworkProxyConfig,
  testNetworkProxy,
  type ProxyTestResult,
} from '@/lib/network-proxy';
import { useSettingsStore } from '@/stores/settings';
import { isTauriRuntime, isTestRuntime } from '@/lib/tauri-bridge';
import type {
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
  label: string;
  description: string;
  lightHex: string;
  darkHex: string;
  isDefault?: boolean;
}

const THEME_CARDS: ReadonlyArray<{
  id: ThemeOption;
  label: string;
  description: string;
  icon: typeof SunIcon;
}> = [
  {
    id: 'light',
    label: '浅色',
    description: '纯粹中性纸感日间阅读界面',
    icon: SunIcon,
  },
  {
    id: 'dark',
    label: '深色',
    description: '纯粹炭黑石墨低眩光暗色环境',
    icon: MoonIcon,
  },
  {
    id: 'system',
    label: '跟随系统',
    description: '自动同步操作系统明暗外观',
    icon: MonitorIcon,
  },
];

const THEME_PRESET_OPTIONS: ReadonlyArray<ThemePresetOption> = [
  {
    id: 'cobalt-blue',
    label: '工程钴蓝',
    description: '沉稳钴蓝控制台',
    lightHex: '#044AE9',
    darkHex: '#3B82F6',
    isDefault: true,
  },
  {
    id: 'cherry-green',
    label: 'Cherry 翡翠绿',
    description: 'Cherry 标品翡翠绿',
    lightHex: '#00B96B',
    darkHex: '#00B96B',
  },
  {
    id: 'cherry-crimson',
    label: '樱桃绯红',
    description: '高辨识樱桃强调色',
    lightHex: '#E11D48',
    darkHex: '#F43F5E',
  },
  {
    id: 'graphite',
    label: '极简石墨',
    description: '黑白单色克制排版',
    lightHex: '#1F1F1F',
    darkHex: '#E5E5E5',
  },
  {
    id: 'claude-amber',
    label: '暖陶橙',
    description: '温润暖陶阅读氛围',
    lightHex: '#b8502f',
    darkHex: '#e07b58',
  },
  {
    id: 'violet',
    label: '静谧紫',
    description: '柔和暮紫高对比聚焦',
    lightHex: '#7C3AED',
    darkHex: '#8B5CF6',
  },
];

const CHERRY_CSS_HINTS = [
  '--color-primary',
  '--color-background',
  'body[theme-mode="dark"]',
] as const;

const CUSTOM_CSS_PLACEHOLDER = `/* 支持直接粘贴 Cherry Studio 社区自定义 CSS 片段 */
:root {
  --color-primary: #044ae9;
}

body[theme-mode="dark"] {
  --color-background: #141414;
}`;

const FONT_SIZE_OPTIONS: ReadonlyArray<{
  id: FontSizeScale;
  label: string;
  sample: string;
  sampleClass: string;
}> = [
  { id: 'sm', label: '小', sample: '15px 紧凑信息流', sampleClass: 'text-xs' },
  { id: 'md', label: '标准', sample: '16px 默认推荐', sampleClass: 'text-sm' },
  { id: 'lg', label: '大', sample: '18px 舒适长文阅读', sampleClass: 'text-base' },
];

const DENSITY_OPTIONS: ReadonlyArray<{
  id: MessageDensity;
  label: string;
  description: string;
}> = [
  {
    id: 'compact',
    label: '紧凑',
    description: '缩小消息间距，同屏容纳更多上下文与代码块。',
  },
  {
    id: 'comfortable',
    label: '舒适',
    description: '留白均衡舒展，适合深度对话与长文阅读。',
  },
];

const SEND_SHORTCUT_OPTIONS: ReadonlyArray<{
  id: SendShortcutMode;
  label: string;
  keys: string[];
  newlineHint: string;
}> = [
  {
    id: 'enter',
    label: 'Enter 发送',
    keys: ['Enter'],
    newlineHint: 'Shift + Enter 换行',
  },
  {
    id: 'mod+enter',
    label: '⌘+Enter 发送',
    keys: ['⌘', 'Enter'],
    newlineHint: 'Enter 直接换行，适合多段提示词编辑',
  },
];

const NETWORK_PROXY_MODE_OPTIONS: ReadonlyArray<{
  id: NetworkProxyMode;
  label: string;
}> = [
  { id: 'system', label: '跟随系统代理' },
  { id: 'custom', label: '自定义代理' },
  { id: 'direct', label: '直连不走代理' },
];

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
  const [cssFeedback, setCssFeedback] = useState<string | null>(null);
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
        message: err instanceof Error ? err.message : '代理连通性测试失败',
      });
    } finally {
      setTestingProxy(false);
    }
  };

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
    setCssFeedback(cssDraft.trim() ? '已应用自定义样式' : '已清空自定义样式');
  };

  const handleResetCustomCss = () => {
    setCssDraft('');
    setCustomCss('');
    setCssFeedback('已恢复默认样式');
  };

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
          <h4 className="text-sm font-semibold">界面主题</h4>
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
                      {card.label}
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
                  {card.description}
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
            <h4 className="text-sm font-semibold">主题配色</h4>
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
                        {preset.label}
                      </span>
                      {preset.isDefault && (
                        <span className="shrink-0 rounded bg-accent px-1.5 py-0.5 text-[10px] font-medium leading-none text-accent-foreground">
                          默认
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
                    {preset.description}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Typography & Message Density */}
      <div className="grid gap-4 sm:grid-cols-2">
        <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
          <div className="flex items-center gap-2">
            <TypeIcon className="size-4 text-primary" />
            <h4 className="text-sm font-semibold">字体大小</h4>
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
                    {option.label}
                  </span>
                </button>
              );
            })}
          </div>
          <p key={fontSize} className="claw-panel-enter text-[11px] text-muted-foreground">
            {FONT_SIZE_OPTIONS.find((item) => item.id === fontSize)?.sample}
          </p>
        </section>

        <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
          <div className="flex items-center gap-2">
            <Rows3Icon className="size-4 text-primary" />
            <h4 className="text-sm font-semibold">消息密度</h4>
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
                  <div className="text-xs font-semibold">{option.label}</div>
                </button>
              );
            })}
          </div>
          <p
            key={messageDensity}
            className="claw-panel-enter text-[11px] text-muted-foreground"
          >
            {DENSITY_OPTIONS.find((item) => item.id === messageDensity)?.description}
          </p>
        </section>
      </div>

      {/* Send Shortcut */}
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex items-center gap-2">
          <CornerDownLeftIcon className="size-4 text-primary" />
          <h4 className="text-sm font-semibold">发送消息快捷键</h4>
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
                    {option.label}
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
                  {option.newlineHint}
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
            <h4 className="text-sm font-semibold">网络与全局代理</h4>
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
            测试连通性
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
                {option.label}
              </button>
            );
          })}
        </div>

        {networkProxyMode === 'system' && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-surface-subtle/60 px-3 py-2 text-xs">
            <span className="text-muted-foreground">
              {detectingSystemProxy ? (
                '正在检测操作系统代理设置…'
              ) : detectedSystemProxy ? (
                <>
                  已检测到系统代理：
                  <code className="rounded bg-background px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                    {detectedSystemProxy}
                  </code>
                </>
              ) : (
                '当前未检测到系统代理'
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
              重新检测
            </Button>
          </div>
        )}

        {networkProxyMode === 'custom' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="network-proxy-url" className="text-xs">
                代理地址 (HTTP / HTTPS)
              </Label>
              <Input
                id="network-proxy-url"
                aria-label="自定义代理地址"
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
                不走代理域名 (NO_PROXY)
              </Label>
              <Input
                id="network-no-proxy"
                aria-label="不走代理域名 (NO_PROXY)"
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
                ? `✓ 连通正常 · ${proxyTestResult.latencyMs}ms${
                    proxyTestResult.effectiveProxy
                      ? `（代理：${proxyTestResult.effectiveProxy}）`
                      : ''
                  }`
                : proxyTestResult.message || '代理连通性测试失败'}
            </span>
          </div>
        )}

        <p className="text-[11px] text-muted-foreground">
          统一作用于对话、生图/生视频、模型拉取、联网搜索、远程 MCP、语音与云同步。
        </p>
      </section>

      {/* Desktop Behavior */}
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex items-center gap-2">
          <LaptopIcon className="size-4 text-primary" />
          <h4 className="text-sm font-semibold">桌面端行为</h4>
        </div>

        <div className="flex items-center justify-between gap-4 rounded-lg border bg-surface-subtle/60 px-3.5 py-3">
          <div className="space-y-0.5">
            <Label htmlFor="close-to-tray-switch" className="text-xs font-semibold">
              关闭主窗口最小化到托盘
            </Label>
            <p className="text-[11px] text-muted-foreground">
              保持后台定时自动化与全局快问浮窗随时待命，点击系统托盘图标即可秒速恢复。
            </p>
          </div>
          <Switch
            id="close-to-tray-switch"
            aria-label="关闭主窗口最小化到托盘"
            checked={closeToTray}
            onCheckedChange={handleCloseToTrayChange}
          />
        </div>

        <div className="flex items-center justify-between gap-4 rounded-lg border border-dashed bg-surface-subtle/40 px-3.5 py-2.5">
          <div className="flex items-center gap-2.5">
            <ZapIcon className="size-4 shrink-0 text-amber-500" />
            <div>
              <p className="text-xs font-medium text-foreground">
                全局快问浮窗 (Spotlight)
              </p>
              <p className="text-[11px] text-muted-foreground">
                在任意桌面应用中随时呼出快问、翻译与划词改写窗口。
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
                首次启动引导向导
              </p>
              <p className="text-[11px] text-muted-foreground">
                随时重新打开 2 步 BYOK 配置向导：扫描本地 Ollama、导入无 Key 分享码或快速接入官方服务商。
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
            重新打开首次引导
          </Button>
        </div>
      </section>

      {/* Custom CSS (Cherry Studio Compatible) */}
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Code2Icon className="size-4 text-primary" />
            <h4 className="text-sm font-semibold">自定义 CSS</h4>
            <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-medium text-accent-foreground">
              Cherry Studio 兼容
            </span>
          </div>
          <span className="text-[11px] text-muted-foreground">
            {hasUnsavedCss
              ? '有未应用的更改'
              : customCss.trim()
                ? '已生效'
                : '未启用'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border bg-surface-subtle/60 px-3 py-2 text-[11px] text-muted-foreground">
          <span>可用变量与选择器：</span>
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
            自定义 CSS (Cherry Studio 兼容)
          </Label>
          <textarea
            id="custom-css-editor"
            aria-label="自定义 CSS"
            rows={6}
            spellCheck={false}
            value={cssDraft}
            onChange={(e) => {
              setCssDraft(e.target.value);
              if (cssFeedback) setCssFeedback(null);
            }}
            placeholder={CUSTOM_CSS_PLACEHOLDER}
            className="w-full resize-y rounded-lg border border-input bg-surface-subtle/50 px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground" role="status">
            {cssFeedback ?? '实时注入至页面头部，刷新或重启后自动保持。'}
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
              恢复默认
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleApplyCustomCss}
            >
              应用样式
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
