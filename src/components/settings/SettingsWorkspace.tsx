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
  PlugIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
} from 'lucide-react';

import type { AvailableUpdate } from '@/lib/updater';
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
  label: string;
  description: string;
  icon: typeof LayersIcon;
  fullBleed?: boolean;
}

interface NavGroupDef {
  title: string;
  items: readonly NavItemDef[];
}

const SETTINGS_NAV_GROUPS: readonly NavGroupDef[] = [
  {
    title: '模型配置',
    items: [
      {
        id: 'providers',
        label: '模型服务',
        description: '管理内置、本地与自定义模型服务商及可用模型目录',
        icon: LayersIcon,
        fullBleed: true,
      },
      {
        id: 'default-model',
        label: '默认模型',
        description: '配置主力助手、快问命名、翻译模型与默认思考预算',
        icon: SlidersHorizontalIcon,
      },
    ],
  },
  {
    title: '工具与扩展',
    items: [
      {
        id: 'web-search',
        label: '网络搜索',
        description: '配置联网搜索引擎、检索条数与网页正文阅读器',
        icon: GlobeIcon,
      },
      {
        id: 'mcp',
        label: 'MCP 服务器',
        description: '管理本地 Stdio 与远程 Streamable HTTP / SSE 扩展协议',
        icon: PlugIcon,
        fullBleed: true,
      },
      {
        id: 'tools',
        label: '内置工具与安全',
        description: '设置默认审批策略与 13 项内置自主工具开关',
        icon: ShieldCheckIcon,
      },
    ],
  },
  {
    title: '常规与数据',
    items: [
      {
        id: 'display',
        label: '常规与显示',
        description: '调整界面主题、字体大小、消息密度与桌面端行为',
        icon: MonitorIcon,
      },
      {
        id: 'prompts',
        label: '提示词预设',
        description: '维护可复用的系统提示词模板',
        icon: MessageSquareTextIcon,
        fullBleed: true,
      },
      {
        id: 'shortcuts',
        label: '快捷键',
        description: '查看 Claw 桌面工作台全局快捷键一览',
        icon: KeyboardIcon,
      },
      {
        id: 'data',
        label: '数据与备份',
        description: '查看本机 SQLite 统计并执行配置 JSON 导出与恢复',
        icon: DatabaseIcon,
      },
      {
        id: 'about',
        label: '关于与更新',
        description: '查看客户端版本、检查更新与开源仓库',
        icon: InfoIcon,
      },
    ],
  },
];

const ALL_NAV_ITEMS: readonly NavItemDef[] = SETTINGS_NAV_GROUPS.flatMap(
  (group) => group.items,
);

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
  const activeItem =
    ALL_NAV_ITEMS.find((item) => item.id === activeSection) ?? ALL_NAV_ITEMS[0]!;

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
  }, [syncIndicator]);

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
      className="grid h-full min-h-0 flex-1 grid-cols-[216px_minmax(0,1fr)] overflow-hidden bg-background"
      data-testid="settings-layout"
    >
      {/* Left Settings Sidebar (216px, Cherry Studio Grouped Navigation) */}
      <aside className="flex min-h-0 flex-col border-r bg-surface-subtle/80 dark:bg-sidebar">
        <div className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3.5">
          <h2 className="text-sm font-semibold tracking-tight text-foreground">
            设置
          </h2>
          {onBack && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onBack}
              className="claw-press h-7 shrink-0 gap-1 whitespace-nowrap px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <ArrowLeftIcon className="size-3.5" />
              返回
            </Button>
          )}
        </div>

        <nav
          ref={navRef}
          aria-label="设置功能"
          className="min-h-0 flex-1 overflow-y-auto"
        >
          <div
            ref={navInnerRef}
            className="relative flex flex-col gap-5 px-2.5 py-3.5"
          >
            {indicator.ready && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-0 right-2.5 left-2.5 z-0 rounded-lg bg-accent shadow-2xs ring-1 ring-primary/20 transition-[transform,height,opacity] duration-160 ease-[cubic-bezier(0.16,1,0.3,1)]"
                style={{
                  height: `${indicator.height}px`,
                  transform: `translate3d(0, ${indicator.top}px, 0)`,
                }}
              >
                <span className="absolute top-1.5 bottom-1.5 left-1 w-0.5 rounded-full bg-primary" />
              </span>
            )}
            {SETTINGS_NAV_GROUPS.map((group) => (
              <div key={group.title} className="space-y-1">
                <div className="px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground/80">
                  {group.title}
                </div>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = item.id === activeItem.id;
                  return (
                    <button
                      key={item.id}
                      ref={(el) => {
                        itemRefs.current[item.id] = el;
                      }}
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onClick={() => onSectionChange(item.id)}
                      className={cn(
                        'claw-press relative z-10 flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors duration-160 ease-[cubic-bezier(0.16,1,0.3,1)]',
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
                      <span className="truncate">{item.label}</span>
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
            <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-border/70 px-5">
              <div className="flex min-w-0 items-baseline gap-2.5">
                <h3 className="shrink-0 text-sm font-semibold text-foreground">
                  {activeItem.label}
                </h3>
                <p className="min-w-0 truncate text-xs text-muted-foreground">
                  {activeItem.description}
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
            <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-border/70 px-5">
              <div className="flex min-w-0 items-baseline gap-2.5">
                <h3 className="shrink-0 text-sm font-semibold text-foreground">
                  {activeItem.label}
                </h3>
                <p className="min-w-0 truncate text-xs text-muted-foreground">
                  {activeItem.description}
                </p>
              </div>
            </header>
            <div
              className="min-h-0 flex-1 overflow-y-auto px-7 py-6"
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
