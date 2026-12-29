import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ActivityRail } from '@/components/sidebar/ActivityRail';
import { Sidebar } from '@/components/sidebar/Sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useConversations } from '@/hooks/useConversations';
import { useChatStore } from '@/stores/chat';
import { useSettingsStore } from '@/stores/settings';
import {
  resetWorkspacesStoreForTest,
  useWorkspacesStore,
} from '@/stores/workspaces';
import {
  resetWorkstationStoreForTest,
  useWorkstationStore,
} from '@/stores/workstation';

vi.mock('@/hooks/useConversations', () => ({
  useConversations: vi.fn(),
}));

vi.mock('@/components/sidebar/ConversationList', () => ({
  ConversationList: () => <div data-testid="conversation-list" />,
}));

const mockedUseConversations = vi.mocked(useConversations);

function renderSidebar(onCollapse?: () => void) {
  return render(
    <TooltipProvider>
      <Sidebar onCollapse={onCollapse} />
    </TooltipProvider>,
  );
}

describe('Sidebar', () => {
  const createNew = vi.fn();

  beforeEach(() => {
    createNew.mockReset();
    resetWorkstationStoreForTest();
    resetWorkspacesStoreForTest();
    useChatStore.setState({ isStreaming: false, error: null });
    useSettingsStore.setState({
      theme: 'light',
      defaultModel: 'MiniMax-M2.7',
      defaultThinkingEnabled: false,
      defaultThinkingBudget: 4_000,
    });
    mockedUseConversations.mockReturnValue({
      current: null,
      createNew,
      update: vi.fn(),
    } as unknown as ReturnType<typeof useConversations>);
  });

  it('侧边栏零重复 Chrome：不渲染重复品牌头、底部主题/设置栏和旧模型卡片', () => {
    renderSidebar();

    expect(screen.getByTestId('workspace-switcher')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /新建对话/ })).toBeInTheDocument();
    expect(screen.getByTestId('conversation-list')).toBeInTheDocument();

    expect(screen.queryByAltText('Claw')).not.toBeInTheDocument();
    expect(screen.queryByText('Workstation 2.0')).not.toBeInTheDocument();
    expect(screen.queryByText('当前模型')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '设置' })).not.toBeInTheDocument();
  });

  it('点击新建对话携带当前激活工作区创建会话，支持折叠按钮回调', async () => {
    const onCollapse = vi.fn();
    useWorkspacesStore.setState({
      workspaces: [
        {
          id: 'ws-1',
          name: 'Claw Repo',
          rootPath: '/repo/claw',
          approvalMode: 'ask',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      activeWorkspaceId: 'ws-1',
    });

    renderSidebar(onCollapse);

    expect(screen.getByTestId('workspace-switcher')).toHaveTextContent('Claw Repo');

    fireEvent.click(screen.getByRole('button', { name: /新建对话/ }));
    await waitFor(() => {
      expect(createNew).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        agentProfileId: null,
      });
    });

    fireEvent.click(screen.getByRole('button', { name: '收起侧栏' }));
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });

  it('流式中确认新建对话会中断当前回复并创建新会话', async () => {
    useChatStore.setState({ isStreaming: true });
    renderSidebar();

    fireEvent.click(screen.getByRole('button', { name: /新建对话/ }));
    fireEvent.click(await screen.findByRole('button', { name: '继续' }));

    await waitFor(() => {
      expect(createNew).toHaveBeenCalledTimes(1);
      expect(useChatStore.getState().isStreaming).toBe(false);
    });
  });
});

describe('ActivityRail', () => {
  beforeEach(() => {
    resetWorkstationStoreForTest();
  });

  it('承载唯一品牌 Logo、视觉创作导航及设置入口', () => {
    const onOpenSettings = vi.fn();
    const { rerender } = render(
      <TooltipProvider>
        <ActivityRail
          sidebarCollapsed={false}
          onToggleSidebar={() => {}}
          onOpenSettings={onOpenSettings}
        />
      </TooltipProvider>,
    );

    expect(screen.getByAltText('Claw')).toHaveAttribute(
      'src',
      '/brand/final/claw-ui-mark.svg',
    );

    // 视觉创作位于对话工作台正下方
    const navButtons = screen
      .getByTestId('activity-rail')
      .querySelectorAll('button[data-nav-view]');
    const orderedViews = Array.from(navButtons).map((el) =>
      el.getAttribute('data-nav-view'),
    );
    expect(orderedViews.slice(0, 3)).toEqual(['chat', 'media', 'arena']);

    fireEvent.click(screen.getByRole('button', { name: '视觉创作' }));
    expect(useWorkstationStore.getState().activeNavView).toBe('media');

    const settingsButton = screen.getByRole('button', { name: '打开设置' });
    expect(settingsButton).not.toHaveAttribute('aria-current', 'page');

    fireEvent.click(settingsButton);
    expect(onOpenSettings).toHaveBeenCalledWith('providers');

    act(() => {
      useWorkstationStore.setState({ activeNavView: 'settings' });
    });
    rerender(
      <TooltipProvider>
        <ActivityRail
          sidebarCollapsed={false}
          onToggleSidebar={() => {}}
          onOpenSettings={onOpenSettings}
        />
      </TooltipProvider>,
    );

    expect(screen.getByRole('button', { name: '打开设置' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('theme 为 system 且当前系统生效深色时，主题按钮单击直接切到浅色而非点两次', () => {
    document.documentElement.classList.add('dark');
    useSettingsStore.setState({ theme: 'system' });

    render(
      <TooltipProvider>
        <ActivityRail
          sidebarCollapsed={false}
          onToggleSidebar={() => {}}
          onOpenSettings={() => {}}
        />
      </TooltipProvider>,
    );

    const toggleBtn = screen.getByRole('button', { name: '切换到浅色主题' });
    fireEvent.click(toggleBtn);
    expect(useSettingsStore.getState().theme).toBe('light');

    document.documentElement.classList.remove('dark');
  });
});
