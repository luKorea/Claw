import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useHotkeys } from 'react-hotkeys-hook';

import { ActivityRail } from '@/components/sidebar/ActivityRail';
import { Sidebar } from '@/components/sidebar/Sidebar';
import { ChatLayout } from '@/components/chat/ChatLayout';
import { UpdatePrompt } from '@/components/updater/UpdatePrompt';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Spinner } from '@/components/ui/spinner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useSettings } from '@/hooks/useSettings';
import { useConversations } from '@/hooks/useConversations';
import { useWorkstationBootstrap } from '@/hooks/useWorkstationBootstrap';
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
import type { AutomationTask } from '@/types/workstation';
import type { AvailableUpdate } from '@/lib/updater';

const WorkbenchCanvas = lazy(() =>
  import('@/components/canvas/WorkbenchCanvas').then((m) => ({
    default: m.WorkbenchCanvas,
  })),
);
const MediaStudioView = lazy(() =>
  import('@/components/media/MediaStudioView').then((m) => ({
    default: m.MediaStudioView,
  })),
);
const ArenaView = lazy(() =>
  import('@/components/arena/ArenaView').then((m) => ({
    default: m.ArenaView,
  })),
);
const MissionsView = lazy(() =>
  import('@/components/missions/MissionsView').then((m) => ({
    default: m.MissionsView,
  })),
);
const AgentsSkillsView = lazy(() =>
  import('@/components/studios/AgentsSkillsView').then((m) => ({
    default: m.AgentsSkillsView,
  })),
);
const KnowledgeView = lazy(() =>
  import('@/components/studios/KnowledgeView').then((m) => ({
    default: m.KnowledgeView,
  })),
);
const MemoryView = lazy(() =>
  import('@/components/studios/MemoryView').then((m) => ({
    default: m.MemoryView,
  })),
);
const AutomationsView = lazy(() =>
  import('@/components/studios/AutomationsView').then((m) => ({
    default: m.AutomationsView,
  })),
);
const ImBridgeView = lazy(() =>
  import('@/components/studios/ImBridgeView').then((m) => ({
    default: m.ImBridgeView,
  })),
);
const EcosystemHubView = lazy(() =>
  import('@/components/studios/EcosystemHubView').then((m) => ({
    default: m.EcosystemHubView,
  })),
);
const JarvisOverlay = lazy(() =>
  import('@/components/jarvis/JarvisOverlay').then((m) => ({
    default: m.JarvisOverlay,
  })),
);
const AnalyticsView = lazy(() =>
  import('@/components/studios/AnalyticsView').then((m) => ({
    default: m.AnalyticsView,
  })),
);
const SpotlightApp = lazy(() =>
  import('@/components/spotlight/SpotlightApp').then((m) => ({
    default: m.SpotlightApp,
  })),
);
const CommandPalette = lazy(() =>
  import('@/components/command/CommandPalette').then((m) => ({
    default: m.CommandPalette,
  })),
);
const OnboardingWizard = lazy(() =>
  import('@/components/onboarding/OnboardingWizard').then((m) => ({
    default: m.OnboardingWizard,
  })),
);
const SettingsWorkspace = lazy(() =>
  import('@/components/settings/SettingsWorkspace').then((m) => ({
    default: m.SettingsWorkspace,
  })),
);
const WhatsNewDialog = lazy(() =>
  import('@/components/updater/WhatsNewDialog').then((m) => ({
    default: m.WhatsNewDialog,
  })),
);
const ShortcutsOverlay = lazy(() =>
  import('@/components/command/ShortcutsOverlay').then((m) => ({
    default: m.ShortcutsOverlay,
  })),
);

// 与 WhatsNewDialog.tsx 保持同值，避免静态导入懒加载弹窗进入主入口分包
const OPEN_WHATS_NEW_EVENT = 'claw:open-whats-new';
const APP_RELEASE_VERSION = '4.0.0';

function LazyViewFallback({ transparent = false }: { transparent?: boolean }) {
  return (
    <div
      role="status"
      aria-label="正在加载视图"
      className={
        transparent
          ? 'flex h-full w-full min-h-0 flex-1 items-center justify-center bg-transparent text-muted-foreground'
          : 'flex h-full w-full min-h-0 flex-1 items-center justify-center bg-background text-muted-foreground'
      }
    >
      <Spinner size="md" className="text-muted-foreground/70" />
    </div>
  );
}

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
        s.messageDensity !== prev.messageDensity ||
        s.locale !== prev.locale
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
            <Suspense fallback={<LazyViewFallback transparent />}>
              <SpotlightApp />
            </Suspense>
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

async function runAutomationTaskLazy(task: AutomationTask) {
  const { executeAutomationTask } = await import('@/lib/automation-runner');
  return executeAutomationTask(task);
}

function WorkstationShell() {
  useWorkstationBootstrap({ onExecuteAutomation: runAutomationTaskLazy });

  const [promptedUpdate, setPromptedUpdate] = useState<AvailableUpdate | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () =>
      isCompactThreePaneViewport() &&
      useWorkstationStore.getState().rightCanvasOpen,
  );
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [jarvisOpen, setJarvisOpen] = useState(false);
  const whatsNewAutoOpenedRef = useRef(false);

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
  const lastSeenVersion = useSettingsStore((s) => s.lastSeenVersion);
  const setLastSeenVersion = useSettingsStore((s) => s.setLastSeenVersion);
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
  const commandPaletteOpen = useWorkstationStore((s) => s.commandPaletteOpen);
  const toggleCommandPalette = useWorkstationStore((s) => s.toggleCommandPalette);
  const rightCanvasOpen = useWorkstationStore((s) => s.rightCanvasOpen);
  const setRightCanvasOpen = useWorkstationStore((s) => s.setRightCanvasOpen);
  const toggleRightCanvas = useWorkstationStore((s) => s.toggleRightCanvas);
  const spotlightPreviewOpen = useWorkstationStore((s) => s.spotlightPreviewOpen);
  const setSpotlightPreviewOpen = useWorkstationStore(
    (s) => s.setSpotlightPreviewOpen,
  );

  // 延迟挂载重量级抽屉与弹窗：首次打开后再拉取对应分包，之后保留挂载以维持关闭动效与内部状态。
  const [rightCanvasMounted, setRightCanvasMounted] = useState(rightCanvasOpen);
  if (rightCanvasOpen && !rightCanvasMounted) {
    setRightCanvasMounted(true);
  }
  const [commandPaletteMounted, setCommandPaletteMounted] =
    useState(commandPaletteOpen);
  if (commandPaletteOpen && !commandPaletteMounted) {
    setCommandPaletteMounted(true);
  }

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

  // 允许从设置或其他入口重新唤起首次引导向导、更新日志与 Jarvis 实时看屏语音面板
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleOpenOnboarding = () => setOnboardingOpen(true);
    const handleOpenWhatsNew = () => setWhatsNewOpen(true);
    const handleOpenJarvis = () => setJarvisOpen(true);
    const handleToggleJarvis = () => setJarvisOpen((prev) => !prev);
    window.addEventListener('claw:open-onboarding', handleOpenOnboarding);
    window.addEventListener(OPEN_WHATS_NEW_EVENT, handleOpenWhatsNew);
    window.addEventListener('claw:open-jarvis', handleOpenJarvis);
    window.addEventListener('claw:toggle-jarvis', handleToggleJarvis);
    return () => {
      window.removeEventListener('claw:open-onboarding', handleOpenOnboarding);
      window.removeEventListener(OPEN_WHATS_NEW_EVENT, handleOpenWhatsNew);
      window.removeEventListener('claw:open-jarvis', handleOpenJarvis);
      window.removeEventListener('claw:toggle-jarvis', handleToggleJarvis);
    };
  }, []);

  // 仅在老版本真实升级到新版本且无首次引导遮挡时自动弹出更新亮点（全新安装或测试默认 lastSeenVersion='' 绝不打扰）
  const keyStatesReady = ALL_PROVIDER_IDS.every(
    (provider) => !keys[provider].loading,
  );
  const onboardingCheckReady = keyStatesReady && customProvidersHydrated;
  const hasAnyConfiguredProvider =
    ALL_PROVIDER_IDS.some((provider) => keys[provider].configured) ||
    customProviders.length > 0;
  const willTriggerOnboarding =
    onboardingCheckReady &&
    !onboardingCompleted &&
    !hasAnyConfiguredProvider &&
    !resolveRuntimeTarget(defaultModel, configuredProviders)?.conversationModel;

  useEffect(() => {
    if (whatsNewAutoOpenedRef.current) return;
    if (!onboardingCheckReady || onboardingOpen || willTriggerOnboarding) return;
    if (Boolean(lastSeenVersion) && lastSeenVersion !== APP_RELEASE_VERSION) {
      whatsNewAutoOpenedRef.current = true;
      setWhatsNewOpen(true);
    }
  }, [lastSeenVersion, onboardingCheckReady, onboardingOpen, willTriggerOnboarding]);

  const handleWhatsNewOpenChange = useCallback(
    (nextOpen: boolean) => {
      setWhatsNewOpen(nextOpen);
      if (!nextOpen) {
        setLastSeenVersion(APP_RELEASE_VERSION);
      }
    },
    [setLastSeenVersion],
  );

  // 桌面端启用多设备端到端加密云同步时，启动即温和触发一次同步并按配置周期自动同步
  useEffect(() => {
    if (!cloudSyncEnabled || !isTauriRuntime()) return undefined;
    const triggerSync = () => {
      void import('@/lib/cloud-sync')
        .then(({ runCloudSyncIfEnabled }) => runCloudSyncIfEnabled())
        .catch(() => {});
    };
    triggerSync();
    const intervalMs = Math.max(1, cloudSyncAutoIntervalMins || 15) * 60_000;
    const timer = window.setInterval(triggerSync, intervalMs);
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

  useHotkeys(
    'mod+/',
    (e) => {
      e.preventDefault();
      setShortcutsOpen((prev) => !prev);
    },
    { enableOnFormTags: true },
    [],
  );

  useHotkeys(
    'mod+shift+j',
    (e) => {
      e.preventDefault();
      setJarvisOpen((prev) => !prev);
    },
    { enableOnFormTags: true },
    [],
  );

  useHotkeys(
    'mod+shift+escape',
    (e) => {
      e.preventDefault();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('claw:jarvis-kill-switch'));
      }
      void import('@/lib/v4/computer-use')
        .then(({ desktopEmergencyStop }) =>
          desktopEmergencyStop(true, 'Global hotkey (Cmd/Ctrl+Shift+Esc)'),
        )
        .catch(() => {});
    },
    { enableOnFormTags: true },
    [],
  );

  return (
    <div className="flex h-full w-full max-w-full min-w-0 overflow-hidden bg-background text-foreground">
      <ActivityRail
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={handleToggleSidebar}
        onOpenSettings={openSettings}
        jarvisOpen={jarvisOpen}
        onToggleJarvis={() => setJarvisOpen((prev) => !prev)}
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
              {rightCanvasMounted && (
                <Suspense fallback={null}>
                  <WorkbenchCanvas />
                </Suspense>
              )}
            </>
          ) : (
            <Suspense fallback={<LazyViewFallback />}>
              {activeNavView === 'media' ? (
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
              ) : activeNavView === 'missions' ? (
                <MissionsView />
              ) : activeNavView === 'agents' || activeNavView === 'skills' ? (
                <AgentsSkillsView />
              ) : activeNavView === 'knowledge' ? (
                <KnowledgeView />
              ) : activeNavView === 'memories' ? (
                <MemoryView />
              ) : activeNavView === 'automations' ? (
                <AutomationsView />
              ) : activeNavView === 'im-bridge' ? (
                <ImBridgeView />
              ) : activeNavView === 'ecosystem' ? (
                <EcosystemHubView />
              ) : (
                <AnalyticsView />
              )}
            </Suspense>
          )}
        </div>
      </div>

      {commandPaletteMounted && (
        <Suspense fallback={null}>
          <CommandPalette onOpenSettings={openSettings} />
        </Suspense>
      )}

      {onboardingOpen && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}

      {spotlightPreviewOpen && (
        <Suspense fallback={null}>
          <SpotlightApp onClose={() => setSpotlightPreviewOpen(false)} />
        </Suspense>
      )}

      {whatsNewOpen && (
        <Suspense fallback={null}>
          <WhatsNewDialog
            open={whatsNewOpen}
            onOpenChange={handleWhatsNewOpenChange}
          />
        </Suspense>
      )}

      {shortcutsOpen && (
        <Suspense fallback={null}>
          <ShortcutsOverlay
            open={shortcutsOpen}
            onOpenChange={setShortcutsOpen}
          />
        </Suspense>
      )}

      {jarvisOpen && (
        <Suspense fallback={null}>
          <JarvisOverlay
            open={jarvisOpen}
            onClose={() => setJarvisOpen(false)}
          />
        </Suspense>
      )}

      <UpdatePrompt
        externalUpdate={promptedUpdate}
        onExternalUpdateConsumed={() => setPromptedUpdate(null)}
      />
    </div>
  );
}
