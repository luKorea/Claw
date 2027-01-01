import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BarChart3Icon,
  BookOpenIcon,
  BotIcon,
  BrainCircuitIcon,
  ClockIcon,
  Columns3Icon,
  ImagePlayIcon,
  MessageSquareIcon,
  MoonIcon,
  OrbitIcon,
  PanelLeftIcon,
  PlugIcon,
  RadioIcon,
  SearchIcon,
  SettingsIcon,
  SmartphoneIcon,
  SunIcon,
  ZapIcon,
} from 'lucide-react';

import { useApprovalsStore } from '@/stores/approvals';
import { useSettingsStore } from '@/stores/settings';
import { useWorkstationStore } from '@/stores/workstation';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { SettingsTab, WorkstationNavView } from '@/types/workstation';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';

interface ActivityRailProps {
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  jarvisOpen?: boolean;
  onToggleJarvis?: () => void;
}

interface NavItem {
  id: WorkstationNavView;
  labelKey: I18nKey;
  tooltipKey?: I18nKey;
  shortcut?: string;
  icon: typeof MessageSquareIcon;
  match?: (view: WorkstationNavView) => boolean;
}

const NAV_ITEMS: readonly NavItem[] = [
  {
    id: 'chat',
    labelKey: 'rail.chat',
    tooltipKey: 'rail.chat',
    icon: MessageSquareIcon,
  },
  {
    id: 'media',
    labelKey: 'rail.media',
    tooltipKey: 'rail.mediaTooltip',
    icon: ImagePlayIcon,
  },
  {
    id: 'arena',
    labelKey: 'rail.arena',
    tooltipKey: 'rail.arenaTooltip',
    icon: Columns3Icon,
  },
  {
    id: 'missions',
    labelKey: 'rail.missions',
    tooltipKey: 'rail.missionsTooltip',
    icon: OrbitIcon,
  },
  {
    id: 'agents',
    labelKey: 'rail.agents',
    icon: BotIcon,
    match: (view) => view === 'agents' || view === 'skills',
  },
  {
    id: 'knowledge',
    labelKey: 'rail.knowledge',
    icon: BookOpenIcon,
  },
  {
    id: 'memories',
    labelKey: 'rail.memories',
    icon: BrainCircuitIcon,
  },
  {
    id: 'automations',
    labelKey: 'rail.automations',
    icon: ClockIcon,
  },
  {
    id: 'im-bridge',
    labelKey: 'rail.imBridge',
    tooltipKey: 'rail.imBridgeTooltip',
    icon: SmartphoneIcon,
  },
  {
    id: 'ecosystem',
    labelKey: 'rail.ecosystem',
    tooltipKey: 'rail.ecosystemTooltip',
    icon: PlugIcon,
  },
  {
    id: 'analytics',
    labelKey: 'rail.analytics',
    icon: BarChart3Icon,
  },
];

const BRAND_ICON_SRC = '/brand/final/claw-ui-mark.svg';
const RAIL_BUTTON_SIZE_PX = 36;
const RAIL_BUTTON_GAP_PX = 4;

/**
 * 左侧 56px 工作台主导航轨道（Activity Rail）
 *
 * 唯一承载品牌标识、核心工作区导航、全局命令 (⌘K)、快问浮窗、主题切换与设置入口，
 * 避免与会话侧栏产生任何重复 Chrome。
 */
export function ActivityRail({
  sidebarCollapsed,
  onToggleSidebar,
  onOpenSettings,
  jarvisOpen = false,
  onToggleJarvis,
}: ActivityRailProps) {
  const activeNavView = useWorkstationStore((s) => s.activeNavView);
  const setActiveNavView = useWorkstationStore((s) => s.setActiveNavView);
  const setCommandPaletteOpen = useWorkstationStore((s) => s.setCommandPaletteOpen);
  const spotlightPreviewOpen = useWorkstationStore((s) => s.spotlightPreviewOpen);
  const setSpotlightPreviewOpen = useWorkstationStore((s) => s.setSpotlightPreviewOpen);
  const pendingApprovalCount = useApprovalsStore((s) => s.pending.length);
  const [runningMissionCount, setRunningMissionCount] = useState<number>(() => {
    if (typeof window === 'undefined') return 0;
    const raw = (window as unknown as { __CLAW_RUNNING_MISSIONS__?: unknown })
      .__CLAW_RUNNING_MISSIONS__;
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0;
  });
  const theme = useSettingsStore((s) => s.theme);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const { t } = useI18n();

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleRunningCount = (event: Event) => {
      const detail = (event as CustomEvent<{ count?: unknown }>).detail;
      const count =
        typeof detail?.count === 'number' && Number.isFinite(detail.count)
          ? Math.max(0, Math.floor(detail.count))
          : 0;
      setRunningMissionCount(count);
    };
    window.addEventListener('claw:missions-running-count', handleRunningCount);
    return () => {
      window.removeEventListener('claw:missions-running-count', handleRunningCount);
    };
  }, []);
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => {
    if (typeof document !== 'undefined' && document.documentElement.classList.contains('dark')) {
      return true;
    }
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return false;
  });

  useEffect(() => {
    if (theme !== 'system') return;
    const sync = () => {
      const domDark =
        typeof document !== 'undefined' &&
        document.documentElement.classList.contains('dark');
      const mediaDark =
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
          ? window.matchMedia('(prefers-color-scheme: dark)').matches
          : false;
      setSystemPrefersDark(domDark || mediaDark);
    };
    sync();

    const mq =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    if (mq && typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', sync);
    }

    let observer: MutationObserver | null = null;
    if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(sync);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class'],
      });
    }

    return () => {
      if (mq && typeof mq.removeEventListener === 'function') {
        mq.removeEventListener('change', sync);
      }
      observer?.disconnect();
    };
  }, [theme]);

  const isEffectiveDark =
    theme === 'dark' ? true : theme === 'light' ? false : systemPrefersDark;
  const settingsActive = activeNavView === 'settings';

  const navGroupRef = useRef<HTMLDivElement | null>(null);
  const activeNavIndex = NAV_ITEMS.findIndex((item) =>
    item.match ? item.match(activeNavView) : activeNavView === item.id,
  );
  const hasActivePrimaryNav = activeNavIndex >= 0;

  const [indicatorPos, setIndicatorPos] = useState<{ top: number; height: number }>(() => ({
    top: Math.max(0, activeNavIndex) * (RAIL_BUTTON_SIZE_PX + RAIL_BUTTON_GAP_PX),
    height: RAIL_BUTTON_SIZE_PX,
  }));
  const [indicatorReady, setIndicatorReady] = useState(false);

  const measureNavIndicator = useCallback(() => {
    if (activeNavIndex < 0) return;

    const fallbackTop = activeNavIndex * (RAIL_BUTTON_SIZE_PX + RAIL_BUTTON_GAP_PX);
    const groupEl = navGroupRef.current;
    const activeItem = NAV_ITEMS[activeNavIndex];
    const activeBtn =
      groupEl && activeItem
        ? groupEl.querySelector<HTMLButtonElement>(
            `button[data-nav-view="${activeItem.id}"]`,
          )
        : null;

    const measuredTop =
      activeBtn && activeBtn.offsetHeight > 0 ? activeBtn.offsetTop : fallbackTop;
    const measuredHeight =
      activeBtn && activeBtn.offsetHeight > 0
        ? activeBtn.offsetHeight
        : RAIL_BUTTON_SIZE_PX;

    setIndicatorPos((prev) =>
      prev.top === measuredTop && prev.height === measuredHeight
        ? prev
        : { top: measuredTop, height: measuredHeight },
    );
  }, [activeNavIndex]);

  useLayoutEffect(() => {
    measureNavIndicator();

    const rafId =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(() => setIndicatorReady(true))
        : null;

    const groupEl = navGroupRef.current;
    let resizeObserver: ResizeObserver | null = null;
    if (groupEl && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        measureNavIndicator();
      });
      resizeObserver.observe(groupEl);
    }

    return () => {
      if (rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafId);
      }
      resizeObserver?.disconnect();
    };
  }, [measureNavIndicator]);

  return (
    <nav
      aria-label={t('rail.navLabel')}
      data-testid="activity-rail"
      className="flex h-full w-14 shrink-0 flex-col items-center border-r border-border/80 bg-rail py-2.5 text-rail-foreground select-none"
    >
      {/* Claw 品牌入口（唯一品牌标识位） */}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={t('rail.brandAria')}
            onClick={() => {
              if (activeNavView !== 'chat') {
                setActiveNavView('chat');
              } else if (sidebarCollapsed) {
                onToggleSidebar();
              }
            }}
            className={cn(
              'claw-press group/brand mb-3 flex size-9 items-center justify-center rounded-xl border',
              'border-border bg-background shadow-2xs hover:border-primary/40 dark:border-white/12 dark:bg-surface-elevated',
            )}
          >
            <img
              src={BRAND_ICON_SRC}
              alt="Claw"
              className="size-6 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] select-none group-hover/brand:scale-[1.04]"
              draggable={false}
            />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={16}>
          {t('rail.brandTooltip')}
        </TooltipContent>
      </Tooltip>

      {/* 主视图切换 */}
      <div className="flex flex-1 flex-col items-center gap-1">
        <div
          ref={navGroupRef}
          className="relative flex flex-col items-center gap-1"
        >
          {/* 测量驱动的垂直滑动高亮胶囊 + 左侧强调指示条 */}
          <span
            aria-hidden="true"
            data-slot="rail-active-indicator"
            style={{
              transform: `translate3d(0, ${indicatorPos.top}px, 0)`,
              height: `${indicatorPos.height}px`,
            }}
            className={cn(
              'pointer-events-none absolute top-0 left-0 z-0 w-9 rounded-lg bg-background shadow-2xs ring-1 ring-border dark:bg-white/[0.09] dark:ring-white/12',
              indicatorReady &&
                'transition-[transform,opacity] duration-220 ease-[cubic-bezier(0.16,1,0.3,1)]',
              hasActivePrimaryNav ? 'opacity-100' : 'opacity-0',
            )}
          >
            <span className="bg-primary absolute top-2 -left-[10px] h-5 w-[3px] rounded-r-full" />
          </span>

          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = item.match
              ? item.match(activeNavView)
              : activeNavView === item.id;
            const showPendingDot = item.id === 'chat' && pendingApprovalCount > 0;
            const showRunningMissionDot =
              item.id === 'missions' && runningMissionCount > 0;
            const label = t(item.labelKey);
            const tooltipText = t(item.tooltipKey ?? item.labelKey);

            return (
              <Tooltip key={item.id}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={label}
                    aria-current={active ? 'page' : undefined}
                    data-nav-view={item.id}
                    onClick={() => setActiveNavView(item.id)}
                    className={cn(
                      'claw-press group/nav relative z-10 flex size-9 items-center justify-center rounded-lg',
                      active
                        ? 'text-accent-foreground'
                        : 'text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground dark:hover:bg-white/[0.08]',
                    )}
                  >
                    <Icon
                      className="size-[18px] transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/nav:scale-[1.05]"
                      strokeWidth={active ? 2.1 : 1.8}
                    />
                    {showPendingDot && (
                      <span
                        aria-label={t('rail.pendingApprovals', {
                          count: pendingApprovalCount,
                        })}
                        className="absolute top-1.5 right-1.5 size-2 rounded-full bg-amber-500 ring-2 ring-rail"
                      />
                    )}
                    {showRunningMissionDot && (
                      <span
                        data-testid="missions-running-dot"
                        aria-label={t('rail.runningMissions', {
                          count: runningMissionCount,
                        })}
                        className="absolute top-1.5 right-1.5 size-2 animate-pulse rounded-full bg-emerald-500 ring-2 ring-rail"
                      />
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={16} className="flex items-center gap-2">
                  <span>{tooltipText}</span>
                  {item.shortcut && <kbd className="kbd-chip">{item.shortcut}</kbd>}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>

        {activeNavView === 'chat' && sidebarCollapsed && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t('rail.expandSidebar')}
                onClick={onToggleSidebar}
                className="claw-panel-enter claw-press mt-1 flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground dark:hover:bg-white/[0.08]"
              >
                <PanelLeftIcon className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={16}>
              {t('rail.expandSidebarTooltip')}
            </TooltipContent>
          </Tooltip>
        )}
      </div>

      {/* 底部全局工具（独占 ⌘K / Spotlight / Jarvis / 主题 / 设置） */}
      <div className="mt-2 flex flex-col items-center gap-1 border-t border-border/70 pt-2.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={t('rail.jarvis')}
              aria-pressed={jarvisOpen}
              data-testid="rail-jarvis-toggle"
              onClick={() => {
                if (onToggleJarvis) {
                  onToggleJarvis();
                } else if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('claw:toggle-jarvis'));
                }
              }}
              className={cn(
                'claw-press group/tool flex size-9 items-center justify-center rounded-lg',
                jarvisOpen
                  ? 'bg-primary/15 text-primary ring-1 ring-primary/30 dark:bg-primary/22 dark:text-primary dark:ring-primary/40'
                  : 'text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground dark:hover:bg-white/[0.08]',
              )}
            >
              <RadioIcon
                className={cn(
                  'size-[18px] transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/tool:scale-[1.05]',
                  jarvisOpen && 'animate-pulse',
                )}
              />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={16}>
            {t('rail.jarvisTooltip')}
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={t('rail.search')}
              onClick={() => setCommandPaletteOpen(true)}
              className="claw-press group/tool flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground dark:hover:bg-white/[0.08]"
            >
              <SearchIcon className="size-[18px] transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/tool:scale-[1.05]" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={16}>
            {t('rail.searchTooltip')}
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={t('rail.spotlight')}
              onClick={() => setSpotlightPreviewOpen(!spotlightPreviewOpen)}
              className={cn(
                'claw-press group/tool flex size-9 items-center justify-center rounded-lg',
                spotlightPreviewOpen
                  ? 'bg-primary/12 text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18 dark:text-accent-foreground dark:ring-primary/30'
                  : 'text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground dark:hover:bg-white/[0.08]',
              )}
            >
              <ZapIcon className="size-[18px] transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/tool:scale-[1.05]" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={16}>
            {t('rail.spotlightTooltip')}
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={t(
                isEffectiveDark ? 'rail.switchToLight' : 'rail.switchToDark',
              )}
              onClick={() => setTheme(isEffectiveDark ? 'light' : 'dark')}
              className="claw-press flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground dark:hover:bg-white/[0.08]"
            >
              <span className="relative flex size-[18px] items-center justify-center">
                <SunIcon
                  aria-hidden="true"
                  className={cn(
                    'absolute size-[18px] transition-all duration-240 ease-[cubic-bezier(0.34,1.28,0.64,1)]',
                    isEffectiveDark
                      ? 'scale-0 -rotate-90 opacity-0'
                      : 'scale-100 rotate-0 opacity-100',
                  )}
                />
                <MoonIcon
                  aria-hidden="true"
                  className={cn(
                    'absolute size-[18px] transition-all duration-240 ease-[cubic-bezier(0.34,1.28,0.64,1)]',
                    isEffectiveDark
                      ? 'scale-100 rotate-0 opacity-100'
                      : 'scale-0 rotate-90 opacity-0',
                  )}
                />
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={16}>
            {t(
              isEffectiveDark
                ? 'rail.switchToLightTooltip'
                : 'rail.switchToDarkTooltip',
            )}
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={t('rail.settings')}
              aria-current={settingsActive ? 'page' : undefined}
              data-nav-view="settings"
              onClick={() => onOpenSettings('providers')}
              className={cn(
                'claw-press group/settings relative flex size-9 items-center justify-center rounded-lg',
                settingsActive
                  ? 'bg-background text-accent-foreground shadow-2xs ring-1 ring-border dark:bg-white/[0.09] dark:text-accent-foreground dark:ring-white/12'
                  : 'text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground dark:hover:bg-white/[0.08]',
              )}
            >
              {settingsActive && (
                <span
                  aria-hidden="true"
                  className="bg-primary absolute top-2 -left-[10px] h-5 w-[3px] rounded-r-full"
                />
              )}
              <SettingsIcon
                className="size-[18px] transition-transform duration-240 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/settings:rotate-45"
                strokeWidth={settingsActive ? 2.1 : 1.8}
              />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={16}>
            {t('rail.settingsTooltip')}
          </TooltipContent>
        </Tooltip>
      </div>
    </nav>
  );
}
