import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeftIcon,
  DatabaseIcon,
  GlobeIcon,
  InfoIcon,
  KeyboardIcon,
  LayersIcon,
  MessageSquareTextIcon,
  MonitorIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PlugIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
} from 'lucide-react';

import type { AvailableUpdate } from '@/lib/updater';
import { useI18n, type I18nKey } from '@/lib/i18n';
import type { SettingsSection } from '@/types/workstation';
import { cn } from '@/lib/utils';

import { Button } from '@/components/ui/button';
import { ModelProvidersPanel } from '@/components/settings/ModelProvidersPanel';
import { DefaultModelsPanel } from '@/components/settings/DefaultModelsPanel';
import { WebSearchPanel } from '@/components/settings/WebSearchPanel';
import { McpServersTab } from '@/components/settings/McpServersTab';
import { ToolsTab } from '@/components/settings/ToolsTab';
import { DisplayGeneralPanel } from '@/components/settings/DisplayGeneralPanel';
import { PromptsTab } from '@/components/settings/PromptsTab';
import { ShortcutsPanel } from '@/components/settings/ShortcutsPanel';
import { DataBackupPanel } from '@/components/settings/DataBackupPanel';
import { AboutTab } from '@/components/settings/AboutTab';
import { normalizeSettingsSection } from '@/components/settings/providerCatalog';

// eslint-disable-next-line react-refresh/only-export-components
export { normalizeSettingsSection };

interface NavItemDef {
  id: SettingsSection;
  labelKey: I18nKey;
  descriptionKey: I18nKey;
  icon: typeof LayersIcon;
  fullBleed?: boolean;
}

interface NavGroupDef {
  id: string;
  titleKey: I18nKey;
  items: readonly NavItemDef[];
}

const SETTINGS_NAV_GROUPS: readonly NavGroupDef[] = [
  {
    id: 'models',
    titleKey: 'settings.group.models',
    items: [
      {
        id: 'providers',
        labelKey: 'settings.section.providers',
        descriptionKey: 'settings.section.providersDesc',
        icon: LayersIcon,
        fullBleed: true,
      },
      {
        id: 'default-model',
        labelKey: 'settings.section.defaultModel',
        descriptionKey: 'settings.section.defaultModelDesc',
        icon: SlidersHorizontalIcon,
      },
    ],
  },
  {
    id: 'tools',
    titleKey: 'settings.group.tools',
    items: [
      {
        id: 'web-search',
        labelKey: 'settings.section.webSearch',
        descriptionKey: 'settings.section.webSearchDesc',
        icon: GlobeIcon,
      },
      {
        id: 'mcp',
        labelKey: 'settings.section.mcp',
        descriptionKey: 'settings.section.mcpDesc',
        icon: PlugIcon,
        fullBleed: true,
      },
      {
        id: 'tools',
        labelKey: 'settings.section.tools',
        descriptionKey: 'settings.section.toolsDesc',
        icon: ShieldCheckIcon,
      },
    ],
  },
  {
    id: 'general',
    titleKey: 'settings.group.general',
    items: [
      {
        id: 'display',
        labelKey: 'settings.section.display',
        descriptionKey: 'settings.section.displayDesc',
        icon: MonitorIcon,
      },
      {
        id: 'prompts',
        labelKey: 'settings.section.prompts',
        descriptionKey: 'settings.section.promptsDesc',
        icon: MessageSquareTextIcon,
        fullBleed: true,
      },
      {
        id: 'shortcuts',
        labelKey: 'settings.section.shortcuts',
        descriptionKey: 'settings.section.shortcutsDesc',
        icon: KeyboardIcon,
      },
      {
        id: 'data',
        labelKey: 'settings.section.data',
        descriptionKey: 'settings.section.dataDesc',
        icon: DatabaseIcon,
      },
      {
        id: 'about',
        labelKey: 'settings.section.about',
        descriptionKey: 'settings.section.aboutDesc',
        icon: InfoIcon,
      },
    ],
  },
];

const ALL_NAV_ITEMS: readonly NavItemDef[] = SETTINGS_NAV_GROUPS.flatMap(
  (group) => group.items,
);

/** 当设置工作区自身宽度低于 760px（例如 800px 窄窗除去 56px 左侧栏）时默认收起为图标轨。 */
const AUTO_COMPACT_THRESHOLD_PX = 760;

export interface SettingsWorkspaceProps {
  activeSection: SettingsSection;
  onSectionChange: (section: SettingsSection) => void;
  onUpdateAvailable?: (update: AvailableUpdate) => void;
  onBack?: () => void;
}

export function SettingsWorkspace({
  activeSection,
  onSectionChange,
  onUpdateAvailable,
  onBack,
}: SettingsWorkspaceProps) {
  const { t } = useI18n();
  const activeItem =
    ALL_NAV_ITEMS.find((item) => item.id === activeSection) ?? ALL_NAV_ITEMS[0]!;

  const layoutRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(0);
  const [userCollapsedOverride, setUserCollapsedOverride] = useState<boolean | null>(
    null,
  );

  useEffect(() => {
    const el = layoutRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const width = Math.round(el.getBoundingClientRect().width);
      if (width > 0) {
        setContainerWidth(width);
      }
    };
    measure();
    const observer = new ResizeObserver(() => measure());
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const isAutoCompact =
    containerWidth > 0 && containerWidth < AUTO_COMPACT_THRESHOLD_PX;
  const isCollapsed = userCollapsedOverride ?? isAutoCompact;

  const navRef = useRef<HTMLElement | null>(null);
  const navInnerRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Partial<Record<SettingsSection, HTMLButtonElement | null>>>({});
  const [indicator, setIndicator] = useState<{
    top: number;
    height: number;
    ready: boolean;
  }>({ top: 0, height: 0, ready: false });

  const syncIndicator = useCallback(() => {
    const navEl = navRef.current;
    const activeBtn = itemRefs.current[activeItem.id];
    if (!navEl || !activeBtn) {
      return;
    }
    const btnRect = activeBtn.getBoundingClientRect();
    const navRect = navEl.getBoundingClientRect();
    const height = activeBtn.offsetHeight || btnRect.height;
    if (height <= 0) {
      return;
    }
    const top = Math.round(btnRect.top - navRect.top + navEl.scrollTop);
    setIndicator({
      top,
      height,
      ready: true,
    });
  }, [activeItem.id]);

  useLayoutEffect(() => {
    syncIndicator();
  }, [syncIndicator, isCollapsed, containerWidth]);

  useEffect(() => {
    const navEl = navRef.current;
    const innerEl = navInnerRef.current;
    if (!navEl || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      syncIndicator();
    });
    observer.observe(navEl);
    if (innerEl) observer.observe(innerEl);
    return () => observer.disconnect();
  }, [syncIndicator]);

  const renderSection = () => {
    switch (activeItem.id) {
      case 'providers':
        return <ModelProvidersPanel />;
      case 'default-model':
        return (
          <DefaultModelsPanel
            onNavigateToProviders={() => onSectionChange('providers')}
          />
        );
      case 'web-search':
        return <WebSearchPanel />;
      case 'mcp':
        return <McpServersTab />;
      case 'tools':
        return <ToolsTab />;
      case 'display':
        return <DisplayGeneralPanel />;
      case 'prompts':
        return <PromptsTab />;
      case 'shortcuts':
        return <ShortcutsPanel />;
      case 'data':
        return <DataBackupPanel />;
      case 'about':
        return <AboutTab onUpdateAvailable={onUpdateAvailable} />;
    }
  };

  return (
    <div
      ref={layoutRef}
      className="@container flex h-full min-h-0 flex-1 overflow-hidden bg-background"
      data-testid="settings-layout"
    >
      {/* Left Settings Sidebar: 展开态在宽屏稳占 216px、中窄屏 176px，收起态为严格 56px icon-only 轨 */}
      <aside
        data-collapsed={isCollapsed ? 'true' : 'false'}
        onTransitionEnd={syncIndicator}
        className={cn(
          'flex h-full min-h-0 shrink-0 flex-col overflow-hidden border-r bg-surface-subtle/80 transition-[width] duration-200 dark:bg-sidebar',
          isCollapsed
            ? 'w-14 min-w-14'
            : 'w-[176px] min-w-[176px] @[920px]:w-[216px] @[920px]:min-w-[216px]',
        )}
      >
        <div
          className={cn(
            'flex h-[52px] shrink-0 items-center border-b border-border/70',
            isCollapsed ? 'justify-center px-1.5' : 'justify-between gap-1.5 px-3',
          )}
        >
          <h2
            className={cn(
              'whitespace-nowrap text-sm font-semibold tracking-tight text-foreground',
              isCollapsed && 'sr-only',
            )}
          >
            {t('settings.title')}
          </h2>
          <div className="flex shrink-0 items-center gap-1">
            {onBack && !isCollapsed && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onBack}
                title={t('settings.back')}
                className="claw-press h-7 shrink-0 gap-1 whitespace-nowrap px-2 text-xs text-muted-foreground hover:text-foreground"
              >
                <ArrowLeftIcon className="size-3.5" />
                <span>{t('settings.back')}</span>
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t(
                isCollapsed ? 'settings.expandNav' : 'settings.collapseNav',
              )}
              title={t(
                isCollapsed ? 'settings.expandNav' : 'settings.collapseNav',
              )}
              onClick={() => setUserCollapsedOverride(!isCollapsed)}
              className="claw-press size-7 shrink-0 text-muted-foreground hover:text-foreground"
            >
              {isCollapsed ? (
                <PanelLeftOpenIcon className="size-3.5" />
              ) : (
                <PanelLeftCloseIcon className="size-3.5" />
              )}
            </Button>
          </div>
        </div>

        {onBack && isCollapsed && (
          <div className="flex shrink-0 justify-center border-b border-border/50 py-1.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={onBack}
              title={t('settings.back')}
              className="claw-press size-8 text-muted-foreground hover:text-foreground"
            >
              <ArrowLeftIcon className="size-3.5" />
              <span className="sr-only">{t('settings.back')}</span>
            </Button>
          </div>
        )}

        <nav
          ref={navRef}
          aria-label={t('settings.navAria')}
          className="min-h-0 flex-1 overflow-y-auto"
        >
          <div
            ref={navInnerRef}
            className={cn(
              'relative flex flex-col py-3.5',
              isCollapsed ? 'gap-2 px-1.5' : 'gap-5 px-2.5',
            )}
          >
            {indicator.ready && (
              <span
                aria-hidden="true"
                className={cn(
                  'pointer-events-none absolute top-0 z-0 rounded-lg bg-accent shadow-2xs ring-1 ring-primary/20 transition-[transform,height,opacity] duration-160 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  isCollapsed ? 'right-1.5 left-1.5' : 'right-2.5 left-2.5',
                )}
                style={{
                  height: `${indicator.height}px`,
                  transform: `translate3d(0, ${indicator.top}px, 0)`,
                }}
              >
                <span className="absolute top-1.5 bottom-1.5 left-1 w-0.5 rounded-full bg-primary" />
              </span>
            )}
            {SETTINGS_NAV_GROUPS.map((group) => (
              <div key={group.id} className="space-y-1">
                <div
                  className={cn(
                    'whitespace-nowrap px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground/80',
                    isCollapsed && 'sr-only',
                  )}
                >
                  {t(group.titleKey)}
                </div>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = item.id === activeItem.id;
                  const label = t(item.labelKey);
                  return (
                    <button
                      key={item.id}
                      ref={(el) => {
                        itemRefs.current[item.id] = el;
                      }}
                      type="button"
                      title={label}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => onSectionChange(item.id)}
                      className={cn(
                        'claw-press relative z-10 flex w-full items-center rounded-lg py-2 text-left text-[13px] transition-colors duration-160 ease-[cubic-bezier(0.16,1,0.3,1)]',
                        isCollapsed
                          ? 'justify-center px-0'
                          : 'justify-start gap-2.5 px-2.5',
                        active
                          ? cn(
                              'font-medium text-accent-foreground',
                              !indicator.ready &&
                                'bg-accent shadow-2xs ring-1 ring-primary/20',
                            )
                          : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground',
                      )}
                    >
                      {!indicator.ready && active && (
                        <span
                          aria-hidden="true"
                          className="absolute top-1.5 bottom-1.5 left-1 w-0.5 rounded-full bg-primary"
                        />
                      )}
                      <Icon
                        className="size-4 shrink-0 transition-transform duration-160 ease-[cubic-bezier(0.16,1,0.3,1)]"
                        strokeWidth={active ? 2.1 : 1.75}
                      />
                      <span
                        className={cn(
                          'truncate whitespace-nowrap',
                          isCollapsed && 'sr-only',
                        )}
                      >
                        {label}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </nav>
      </aside>

      {/* Right Stage */}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        {activeItem.fullBleed ? (
          <div
            key={activeItem.id}
            className="claw-panel-enter flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-border/70 px-4 @[740px]:px-5">
              <div className="flex min-w-0 items-baseline gap-2.5">
                <h3 className="shrink-0 text-sm font-semibold text-foreground">
                  {t(activeItem.labelKey)}
                </h3>
                <p className="min-w-0 truncate text-xs text-muted-foreground">
                  {t(activeItem.descriptionKey)}
                </p>
              </div>
            </header>
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {renderSection()}
            </div>
          </div>
        ) : (
          <div
            key={activeItem.id}
            className="claw-panel-enter flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-border/70 px-4 @[740px]:px-5">
              <div className="flex min-w-0 items-baseline gap-2.5">
                <h3 className="shrink-0 text-sm font-semibold text-foreground">
                  {t(activeItem.labelKey)}
                </h3>
                <p className="min-w-0 truncate text-xs text-muted-foreground">
                  {t(activeItem.descriptionKey)}
                </p>
              </div>
            </header>
            <div
              className="min-h-0 flex-1 overflow-y-auto px-4 py-5 @[640px]:px-6 @[880px]:px-7 @[880px]:py-6"
              data-testid="settings-content-scroll"
            >
              <div className="mx-auto max-w-3xl">{renderSection()}</div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
