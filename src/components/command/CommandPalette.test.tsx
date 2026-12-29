import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as WorkstationLib from '@/lib/workstation';

vi.mock('@/hooks/useConversations', () => ({
  useConversations: vi.fn(),
}));

vi.mock('@/hooks/useChat', () => ({
  useChat: vi.fn(),
  cancelActiveChatStream: vi.fn(),
}));

vi.mock('@/lib/workstation', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkstationLib>();
  return {
    ...actual,
    searchMessages: vi.fn(),
  };
});

import { CommandPalette } from '@/components/command/CommandPalette';
import { cancelActiveChatStream, useChat } from '@/hooks/useChat';
import { useConversations } from '@/hooks/useConversations';
import { searchMessages } from '@/lib/workstation';
import { useChatStore } from '@/stores/chat';
import { useSettingsStore } from '@/stores/settings';
import { resetAgentsStoreForTest, useAgentsStore } from '@/stores/agents';
import {
  resetKnowledgeStoreForTest,
  useKnowledgeStore,
} from '@/stores/knowledge';
import { resetMediaStoreForTest, useMediaStore } from '@/stores/media';
import { resetSkillsStoreForTest, useSkillsStore } from '@/stores/skills';
import {
  resetWorkspacesStoreForTest,
  useWorkspacesStore,
} from '@/stores/workspaces';
import {
  resetWorkstationStoreForTest,
  useWorkstationStore,
} from '@/stores/workstation';

const mockedUseConversations = vi.mocked(useConversations);
const mockedUseChat = vi.mocked(useChat);
const mockedCancelActiveChatStream = vi.mocked(cancelActiveChatStream);
const mockedSearchMessages = vi.mocked(searchMessages);

describe('CommandPalette (⌘+K)', () => {
  const selectConversation = vi.fn();
  const createNew = vi.fn();
  const updateConv = vi.fn();
  const onOpenSettings = vi.fn();

  beforeEach(() => {
    resetWorkstationStoreForTest();
    resetWorkspacesStoreForTest();
    resetAgentsStoreForTest();
    resetSkillsStoreForTest();
    resetKnowledgeStoreForTest();
    resetMediaStoreForTest();
    selectConversation.mockReset();
    createNew.mockReset();
    updateConv.mockReset();
    onOpenSettings.mockReset();
    mockedCancelActiveChatStream.mockReset();
    useChatStore.setState({ isStreaming: false });
    useSettingsStore.setState({ theme: 'light' });
    document.documentElement.classList.remove('dark');
    mockedSearchMessages.mockReset();
    mockedSearchMessages.mockResolvedValue([]);

    mockedUseConversations.mockReturnValue({
      list: [
        {
          id: 'conv-1',
          title: 'Claw 架构重构讨论',
          model: 'claude-sonnet-4-6',
          system_prompt: null,
          thinking_enabled: 0,
          thinking_budget: null,
          pinned: 1,
          created_at: 100,
          updated_at: 200,
        },
      ],
      current: null,
      currentId: null,
      selectConversation,
      createNew,
      update: updateConv,
    } as never);

    mockedUseChat.mockReturnValue({
      compactConversation: vi.fn(),
      isStreaming: false,
      error: null,
    } as never);

    useWorkspacesStore.setState({
      workspaces: [
        {
          id: 'ws-1',
          name: 'claw-client',
          rootPath: '/Users/dev/claw-client',
          approvalMode: 'ask',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      activeWorkspaceId: 'ws-1',
    });

    useAgentsStore.setState({
      profiles: [
        {
          id: 'agent-1',
          name: '架构审查专家',
          avatar: 'A',
          description: '审查系统边界与性能风险',
          systemPrompt: '你是架构专家',
          enabledTools: ['read_file'],
          mcpServerIds: [],
          skillNames: [],
          kbIds: [],
          builtin: true,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });

    useSkillsStore.setState({
      skills: [
        {
          id: 'sk-1',
          name: 'react-perf',
          description: 'React 性能审查指南',
          source: 'workspace',
          path: '/skills/react-perf/SKILL.md',
          updatedAt: 1,
        },
      ],
    });

    useKnowledgeStore.setState({
      knowledgeBases: [
        {
          id: 'kb-1',
          name: '前端工程手册',
          description: '内部规范',
          documentCount: 4,
          chunkCount: 32,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
  });

  it('打开面板后展示快速操作（含 AI 生图与生视频）、会话、工作区、Agent、Skills 与知识库分组', () => {
    useWorkstationStore.setState({ commandPaletteOpen: true });
    render(<CommandPalette onOpenSettings={onOpenSettings} />);

    expect(screen.getByTestId('command-palette')).toBeInTheDocument();
    expect(screen.getByText('新建对话')).toBeInTheDocument();
    expect(screen.getByText('打开 AI 生图工坊')).toBeInTheDocument();
    expect(screen.getByText('打开 AI 生视频工坊')).toBeInTheDocument();
    expect(screen.getByText('Claw 架构重构讨论')).toBeInTheDocument();
    expect(screen.getByText('claw-client')).toBeInTheDocument();
    expect(screen.getByText('架构审查专家')).toBeInTheDocument();
    expect(screen.getByText('/skill:react-perf')).toBeInTheDocument();
    expect(screen.getByText('前端工程手册')).toBeInTheDocument();
  });

  it('输入查询后防抖调用 searchMessages 并点击命中项跳转会话', async () => {
    mockedSearchMessages.mockResolvedValue([
      {
        messageId: 'msg-99',
        conversationId: 'conv-1',
        conversationTitle: 'Claw 架构重构讨论',
        role: 'assistant',
        snippet: '通过 Zustand selector 避免重渲',
        createdAt: 300,
      },
    ]);

    useWorkstationStore.setState({ commandPaletteOpen: true });
    render(<CommandPalette onOpenSettings={onOpenSettings} />);

    const input = screen.getByPlaceholderText(/搜索历史消息/);
    fireEvent.change(input, { target: { value: 'Zustand' } });

    await waitFor(() => {
      expect(mockedSearchMessages).toHaveBeenCalledWith('Zustand', 8);
    });

    const hitText = await screen.findByText('通过 Zustand selector 避免重渲');
    fireEvent.click(hitText);

    await waitFor(() => {
      expect(selectConversation).toHaveBeenCalledWith('conv-1');
      expect(useWorkstationStore.getState().commandPaletteOpen).toBe(false);
    });
  });

  it('支持键盘方向键与回车执行快捷命令及 AI 视觉工坊跳转', () => {
    useWorkstationStore.setState({ commandPaletteOpen: true });
    render(<CommandPalette onOpenSettings={onOpenSettings} />);

    const input = screen.getByPlaceholderText(/搜索历史消息/);
    fireEvent.change(input, { target: { value: 'AI 生视频' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(useWorkstationStore.getState().activeNavView).toBe('media');
    expect(useMediaStore.getState().activeTab).toBe('video');
    expect(useWorkstationStore.getState().commandPaletteOpen).toBe(false);

    // 重新打开并触发 AI 生图工坊
    act(() => {
      useWorkstationStore.setState({ commandPaletteOpen: true });
    });
    const reopenInput = screen.getByPlaceholderText(/搜索历史消息/);
    fireEvent.change(reopenInput, { target: { value: 'AI 生图' } });
    fireEvent.keyDown(reopenInput, { key: 'Enter' });

    expect(useWorkstationStore.getState().activeNavView).toBe('media');
    expect(useMediaStore.getState().activeTab).toBe('image');
  });

  it('流式期通过命令面板切换会话会先调用 cancelActiveChatStream，且 system 深色主题可一键切浅色', async () => {
    useChatStore.setState({ isStreaming: true });
    document.documentElement.classList.add('dark');
    useSettingsStore.setState({ theme: 'system' });
    useWorkstationStore.setState({ commandPaletteOpen: true });

    render(<CommandPalette onOpenSettings={onOpenSettings} />);

    // 切会话先中止流
    fireEvent.click(screen.getByText('Claw 架构重构讨论'));
    await waitFor(() => {
      expect(mockedCancelActiveChatStream).toHaveBeenCalledTimes(1);
      expect(selectConversation).toHaveBeenCalledWith('conv-1');
    });

    // 重开命令面板切换主题
    act(() => {
      useWorkstationStore.setState({ commandPaletteOpen: true });
    });
    const input = screen.getByPlaceholderText(/搜索历史消息/);
    fireEvent.change(input, { target: { value: '主题' } });
    fireEvent.click(screen.getByText('切换到浅色主题'));
    expect(useSettingsStore.getState().theme).toBe('light');

    document.documentElement.classList.remove('dark');
  });
});
