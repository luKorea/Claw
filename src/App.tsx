import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { useHotkeys } from 'react-hotkeys-hook';

import { ActivityRail } from '@/components/sidebar/ActivityRail';
import { Sidebar } from '@/components/sidebar/Sidebar';
import { ChatLayout } from '@/components/chat/ChatLayout';
import { WorkbenchCanvas } from '@/components/canvas/WorkbenchCanvas';
import { MediaStudioView } from '@/components/media/MediaStudioView';
import { ArenaView } from '@/components/arena/ArenaView';
import { AgentsSkillsView } from '@/components/studios/AgentsSkillsView';
import { KnowledgeView } from '@/components/studios/KnowledgeView';
import { MemoryView } from '@/components/studios/MemoryView';
import { AutomationsView } from '@/components/studios/AutomationsView';
import { AnalyticsView } from '@/components/studios/AnalyticsView';
import { SpotlightApp } from '@/components/spotlight/SpotlightApp';
import { CommandPalette } from '@/components/command/CommandPalette';
import { OnboardingWizard } from '@/components/onboarding/OnboardingWizard';
import { SettingsWorkspace } from '@/components/settings/SettingsWorkspace';
import { UpdatePrompt } from '@/components/updater/UpdatePrompt';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useSettings } from '@/hooks/useSettings';
import { useConversations } from '@/hooks/useConversations';
import { useWorkstationBootstrap } from '@/hooks/useWorkstationBootstrap';
import { executeAutomationTask } from '@/lib/automation-runner';
import { runCloudSyncIfEnabled } from '@/lib/cloud-sync';
import { resolveRuntimeTarget } from '@/lib/model-routing';
import { syncNetworkProxyConfig } from '@/lib/network-proxy';
import { isTauriRuntime } from '@/lib/tauri-bridge';
import { setCloseToTray } from '@/lib/workstation';
import { useCustomProvidersStore } from '@/stores/customProviders';
import {
  applyDisplayPreferences,
  applyTheme,
  useSettingsStore,
} from '@/stores/settings';
import { useWorkstationStore } from '@/stores/workstation';
import { ALL_PROVIDER_IDS } from '@/types/providers';
import type { AvailableUpdate } from '@/lib/updater';

const COMPACT_THREE_PANE_BREAKPOINT = 1080;
const MIN_REAL_VIEWPORT_WIDTH = 320;

function isSpotlightWindowMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('mode') === 'spotlight';
  } catch {
    return false;
  }
}

function isCompactThreePaneViewport(): boolean {
  if (typeof window === 'undefined') return false;
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.userAgent === 'string' &&
    navigator.userAgent.toLowerCase().includes('jsdom')
  ) {
    return false;
  }
  return (
    window.innerWidth >= MIN_REAL_VIEWPORT_WIDTH &&
    window.innerWidth < COMPACT_THREE_PANE_BREAKPOINT
  );
}

export default function App() {
  const theme = useSettingsStore((s) => s.theme);
  const closeToTray = useSettingsStore((s) => s.closeToTray);
  const networkProxyMode = useSettingsStore((s) => s.networkProxyMode);
  const networkProxyUrl = useSettingsStore((s) => s.networkProxyUrl);
  const networkNoProxy = useSettingsStore((s) => s.networkNoProxy);

  // 桌面端启动与变更时同步“关闭主窗口最小化到托盘”策略到 Rust 窗口监听
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void setCloseToTray(closeToTray).catch(() => {});
  }, [closeToTray]);

  // 桌面端启动与变更时同步全局网络代理配置至 Rust reqwest 统一客户端
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void syncNetworkProxyConfig({
      mode: networkProxyMode,
      customUrl: networkProxyUrl,
      noProxy: networkNoProxy,
    }).catch(() => {});
  }, [networkProxyMode, networkProxyUrl, networkNoProxy]);

  // 首次启动先应用当前主题、配色预设、自定义 CSS、字号与消息密度，再订阅后续变化；避免旧 class / data 属性残留。
  useEffect(() => {
    applyDisplayPreferences(useSettingsStore.getState());
    return useSettingsStore.subscribe((s, prev) => {
      if (
        s.theme !== prev.theme ||
        s.themePreset !== prev.themePreset ||
        s.customCss !== prev.customCss ||
        s.fontSize !== prev.fontSize ||
        s.messageDensity !== prev.messageDensity
      ) {
        applyDisplayPreferences(s);
      }
    });
  }, []);

  // 跟随系统主题时监听 prefers-color-scheme 变化，实时同步明暗外观
  useEffect(() => {
    if (
      theme !== 'system' ||
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return;
    }
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleSystemThemeChange = () => {
      applyTheme('system');
    };
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleSystemThemeChange);
      return () =>
        mediaQuery.removeEventListener('change', handleSystemThemeChange);
    }
    if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(handleSystemThemeChange);
      return () => mediaQuery.removeListener(handleSystemThemeChange);
    }
    return undefined;
  }, [theme]);

  const spotlightMode = isSpotlightWindowMode();

  useLayoutEffect(() => {
    if (typeof document === 'undefined') return undefined;
    if (spotlightMode) {
      document.documentElement.dataset.spotlightWindow = 'true';
      return () => {
        delete document.documentElement.dataset.spotlightWindow;
      };
    }
    delete document.documentElement.dataset.spotlightWindow;
    return undefined;
  }, [spotlightMode]);

  if (spotlightMode) {
    return (
      <ErrorBoundary>
        <TooltipProvider delayDuration={200}>
          <div
            data-testid="spotlight-standalone"
            className="flex h-full w-full items-center justify-center bg-transparent p-2"
          >
            <SpotlightApp />
          </div>
        </TooltipProvider>
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <TooltipProvider delayDuration={200}>
        <WorkstationShell />
      </TooltipProvider>
    </ErrorBoundary>
  );
}

function WorkstationShell() {
  useWorkstationBootstrap({ onExecuteAutomation: executeAutomationTask });

  const [promptedUpdate, setPromptedUpdate] = useState<AvailableUpdate | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () =>
      isCompactThreePaneViewport() &&
      useWorkstationStore.getState().rightCanvasOpen,
  );
  const [onboardingOpen, setOnboardingOpen] = useState(false);

  const { settings, keys, configuredProviders } = useSettings();
  const conv = useConversations();
  const customProviders = useCustomProvidersStore((s) => s.providers);
  const customProvidersHydrated = useCustomProvidersStore((s) => s.hydrated);
  const hydrateCustomProviders = useCustomProvidersStore((s) => s.hydrate);
  const disabledProviders = useSettingsStore((s) => s.disabledProviders);
  const providerCustomModels = useSettingsStore((s) => s.providerCustomModels);
  const providerHiddenModels = useSettingsStore((s) => s.providerHiddenModels);
  const onboardingCompleted = useSettingsStore((s) => s.onboardingCompleted);
  const setOnboardingCompleted = useSettingsStore((s) => s.setOnboardingCompleted);
  const cloudSyncEnabled = useSettingsStore((s) => s.cloudSyncEnabled);
  const cloudSyncAutoIntervalMins = useSettingsStore(
    (s) => s.cloudSyncAutoIntervalMins,
  );

  const activeNavView = useWorkstationStore((s) => s.activeNavView);
  const activeSettingsSection = useWorkstationStore((s) => s.activeSettingsSection);
  const setActiveNavView = useWorkstationStore((s) => s.setActiveNavView);
  const setActiveSettingsSection = useWorkstationStore(
    (s) => s.setActiveSettingsSection,
  );
  const openSettings = useWorkstationStore((s) => s.openSettings);
  const closeSettings = useWorkstationStore((s) => s.closeSettings);
  const toggleCommandPalette = useWorkstationStore((s) => s.toggleCommandPalette);
  const rightCanvasOpen = useWorkstationStore((s) => s.rightCanvasOpen);
  const setRightCanvasOpen = useWorkstationStore((s) => s.setRightCanvasOpen);
  const toggleRightCanvas = useWorkstationStore((s) => s.toggleRightCanvas);
  const spotlightPreviewOpen = useWorkstationStore((s) => s.spotlightPreviewOpen);
  const setSpotlightPreviewOpen = useWorkstationStore(
    (s) => s.setSpotlightPreviewOpen,
  );

  // 紧凑视口 (< 1080px) 防挤压互斥：打开右侧 WorkbenchCanvas 时自动收起左侧会话栏，反之展开会话栏时自动让出右侧空间。
  useEffect(() => {
    if (!rightCanvasOpen) return;
    if (isCompactThreePaneViewport()) {
      setSidebarCollapsed(true);
    }
  }, [rightCanvasOpen]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleResize = () => {
      if (
        isCompactThreePaneViewport() &&
        useWorkstationStore.getState().rightCanvasOpen
      ) {
        setSidebarCollapsed(true);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const handleExpandSidebar = useCallback(() => {
    if (isCompactThreePaneViewport() && rightCanvasOpen) {
      setRightCanvasOpen(false);
    }
    setSidebarCollapsed(false);
  }, [rightCanvasOpen, setRightCanvasOpen]);

  const handleToggleSidebar = useCallback(() => {
    if (sidebarCollapsed) {
      if (isCompactThreePaneViewport() && rightCanvasOpen) {
        setRightCanvasOpen(false);
      }
      setSidebarCollapsed(false);
      return;
    }
    setSidebarCollapsed(true);
  }, [rightCanvasOpen, setRightCanvasOpen, sidebarCollapsed]);

  const defaultModel = settings.defaultModel;
  const setDefaultModel = settings.setDefaultModel;

  useEffect(() => {
    if (!customProvidersHydrated) void hydrateCustomProviders();
  }, [customProvidersHydrated, hydrateCustomProviders]);

  // 允许从设置或其他入口重新唤起首次引导向导
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleOpenOnboarding = () => setOnboardingOpen(true);
    window.addEventListener('claw:open-onboarding', handleOpenOnboarding);
    return () =>
      window.removeEventListener('claw:open-onboarding', handleOpenOnboarding);
  }, []);

  // 桌面端启用多设备端到端加密云同步时，启动即温和触发一次同步并按配置周期自动同步
  useEffect(() => {
    if (!cloudSyncEnabled || !isTauriRuntime()) return undefined;
    void runCloudSyncIfEnabled().catch(() => {});
    const intervalMs = Math.max(1, cloudSyncAutoIntervalMins || 15) * 60_000;
    const timer = window.setInterval(() => {
      void runCloudSyncIfEnabled().catch(() => {});
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [cloudSyncEnabled, cloudSyncAutoIntervalMins]);

  // 启动与配置变化时：
  // 1) 若默认 provider 未配置 Key 或已被禁用，自动切到可用的静态或自定义模型；
  // 2) 仅当确实 0 个已配置服务商且未完成引导时，展示 2 步首次启动引导向导；
  //    老用户（已有配置）或浏览器演示模式已解析出可用模型时绝不弹出引导打扰。
  useEffect(() => {
    const keyStatesReady = ALL_PROVIDER_IDS.every(
      (provider) => !keys[provider].loading,
    );
    if (!keyStatesReady || !customProvidersHydrated) return;

    const resolvedTarget = resolveRuntimeTarget(defaultModel, configuredProviders);
    const resolvedModel = resolvedTarget?.conversationModel ?? null;
    const hasAnyConfiguredProvider =
      ALL_PROVIDER_IDS.some((provider) => keys[provider].configured) ||
      customProviders.length > 0;

    if (resolvedModel) {
      if (resolvedModel !== defaultModel) {
        setDefaultModel(resolvedModel);
      }
      if (!onboardingOpen && !onboardingCompleted) {
        setOnboardingCompleted(true);
      }
      return;
    }

    if (!hasAnyConfiguredProvider && !onboardingCompleted && !onboardingOpen) {
      setOnboardingOpen(true);
    }
  }, [
    configuredProviders,
    customProviders,
    customProvidersHydrated,
    defaultModel,
    disabledProviders,
    keys,
    onboardingCompleted,
    onboardingOpen,
    providerCustomModels,
    providerHiddenModels,
    setDefaultModel,
    setOnboardingCompleted,
  ]);

  // 全局工作台快捷键
  useHotkeys(
    'mod+k',
    (e) => {
      e.preventDefault();
      toggleCommandPalette();
    },
    { enableOnFormTags: true },
    [toggleCommandPalette],
  );

  useHotkeys(
    'mod+n',
    async (e) => {
      e.preventDefault();
      setActiveNavView('chat');
      if (conv) await conv.createNew();
    },
    [conv, setActiveNavView],
  );

  useHotkeys(
    'mod+,',
    (e) => {
      e.preventDefault();
      openSettings('providers');
    },
    { enableOnFormTags: true },
    [openSettings],
  );

  useHotkeys(
    'mod+shift+t',
    async (e) => {
      e.preventDefault();
      if (!conv.current) return;
      await conv.update({
        id: conv.current.id,
        thinking_enabled: !conv.current.thinking_enabled,
      });
    },
    [conv],
  );

  useHotkeys(
    'mod+shift+l',
    (e) => {
      e.preventDefault();
      setActiveNavView('chat');
      toggleRightCanvas();
    },
    { enableOnFormTags: true },
    [setActiveNavView, toggleRightCanvas],
  );

  useHotkeys(
    'mod+shift+p',
    (e) => {
      e.preventDefault();
      setSpotlightPreviewOpen(!useWorkstationStore.getState().spotlightPreviewOpen);
    },
    { enableOnFormTags: true },
    [setSpotlightPreviewOpen],
  );

  useHotkeys(
    'mod+b',
    (e) => {
      e.preventDefault();
      handleToggleSidebar();
    },
    [handleToggleSidebar],
  );

  return (
    <div className="flex h-full w-full max-w-full min-w-0 overflow-hidden bg-background text-foreground">
      <ActivityRail
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={handleToggleSidebar}
        onOpenSettings={openSettings}
      />

      {activeNavView === 'chat' && (
        <div
          data-slot="chat-sidebar-shell"
          aria-hidden={sidebarCollapsed || undefined}
          inert={sidebarCollapsed || undefined}
          className={
            sidebarCollapsed
              ? 'pointer-events-none h-full w-0 shrink-0 overflow-hidden opacity-0 transition-[width,opacity] duration-220 ease-[cubic-bezier(0.16,1,0.3,1)]'
              : 'h-full w-[248px] shrink-0 overflow-hidden opacity-100 transition-[width,opacity] duration-220 ease-[cubic-bezier(0.16,1,0.3,1)]'
          }
        >
          <Sidebar onCollapse={() => setSidebarCollapsed(true)} />
        </div>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <div
          key={activeNavView === 'skills' ? 'agents' : activeNavView}
          className="claw-view-enter flex min-h-0 min-w-0 flex-1 overflow-hidden"
        >
          {activeNavView === 'chat' ? (
            <>
              <ChatLayout
                sidebarCollapsed={sidebarCollapsed}
                onExpandSidebar={handleExpandSidebar}
              />
              <WorkbenchCanvas />
            </>
          ) : activeNavView === 'media' ? (
            <MediaStudioView />
          ) : activeNavView === 'settings' ? (
            <SettingsWorkspace
              activeSection={activeSettingsSection}
              onSectionChange={setActiveSettingsSection}
              onUpdateAvailable={setPromptedUpdate}
              onBack={closeSettings}
            />
          ) : activeNavView === 'arena' ? (
            <ArenaView />
          ) : activeNavView === 'agents' || activeNavView === 'skills' ? (
            <AgentsSkillsView />
          ) : activeNavView === 'knowledge' ? (
            <KnowledgeView />
          ) : activeNavView === 'memories' ? (
            <MemoryView />
          ) : activeNavView === 'automations' ? (
            <AutomationsView />
          ) : (
            <AnalyticsView />
          )}
        </div>
      </div>

      <CommandPalette onOpenSettings={openSettings} />

      {onboardingOpen && (
        <OnboardingWizard
          onComplete={() => {
            setOnboardingCompleted(true);
            setOnboardingOpen(false);
          }}
          onSkip={() => {
            setOnboardingCompleted(true);
            setOnboardingOpen(false);
          }}
          onRestoreFromBackup={() => {
            setOnboardingCompleted(true);
            setOnboardingOpen(false);
            openSettings('data');
          }}
        />
      )}

      {spotlightPreviewOpen && (
        <SpotlightApp onClose={() => setSpotlightPreviewOpen(false)} />
      )}

      <UpdatePrompt
        externalUpdate={promptedUpdate}
        onExternalUpdateConsumed={() => setPromptedUpdate(null)}
      />
    </div>
  );
}
