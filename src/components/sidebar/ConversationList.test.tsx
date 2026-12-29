const { mockCancelActiveChatStream } = vi.hoisted(() => ({
  mockCancelActiveChatStream: vi.fn(),
}));

vi.mock('@/hooks/useConversations', () => ({
  useConversations: vi.fn(),
}));

vi.mock('@/hooks/useChat', () => ({
  cancelActiveChatStream: mockCancelActiveChatStream,
}));

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConversationList } from '@/components/sidebar/ConversationList';
import { useConversations } from '@/hooks/useConversations';
import { useChatStore } from '@/stores/chat';
import type { Conversation } from '@/types/conversation';

const mockedUseConversations = vi.mocked(useConversations);

function makeConversation(
  id: string,
  title: string,
  overrides: Partial<Conversation> = {},
): Conversation {
  return {
    id,
    title,
    model: 'MiniMax-M2.7',
    system_prompt: null,
    thinking_enabled: 0,
    thinking_budget: null,
    created_at: 0,
    updated_at: 0,
    ...overrides,
  };
}

describe('ConversationList', () => {
  const removeMany = vi.fn();

  beforeEach(() => {
    removeMany.mockReset();
    mockCancelActiveChatStream.mockReset();
    useChatStore.setState({ isStreaming: false });
    mockedUseConversations.mockReturnValue({
      list: [makeConversation('a', '会话 A'), makeConversation('b', '会话 B')],
      currentId: 'a',
      selectConversation: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      removeMany,
    } as unknown as ReturnType<typeof useConversations>);
  });

  it('选择多条会话后确认批量删除', async () => {
    render(<ConversationList />);

    fireEvent.click(screen.getByRole('button', { name: '选择' }));
    fireEvent.click(screen.getByText('会话 A'));
    fireEvent.click(screen.getByText('会话 B'));
    fireEvent.click(screen.getByRole('button', { name: '删除 2' }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('删除 2 个会话')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '删除' }));

    await waitFor(() => {
      expect(removeMany).toHaveBeenCalledWith(['a', 'b']);
    });
  });

  it('流式生成中禁用选择模式入口，确认切换其他会话时会先中止当前流', async () => {
    const selectConversation = vi.fn().mockResolvedValue(undefined);
    useChatStore.setState({ isStreaming: true });
    mockedUseConversations.mockReturnValue({
      list: [makeConversation('a', '会话 A'), makeConversation('b', '会话 B')],
      currentId: 'a',
      selectConversation,
      update: vi.fn(),
      remove: vi.fn(),
      removeMany,
    } as unknown as ReturnType<typeof useConversations>);
    render(<ConversationList />);

    expect(screen.getByRole('button', { name: '选择' })).toBeDisabled();

    fireEvent.click(screen.getByText('会话 B'));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '继续' }));

    await waitFor(() => {
      expect(mockCancelActiveChatStream).toHaveBeenCalledTimes(1);
      expect(selectConversation).toHaveBeenCalledWith('b');
    });
  });

  it('按 已置顶 / 今天 / 昨天 / 近 7 天 / 更早 分组展示会话', () => {
    const now = Date.now();
    const day = 86_400_000;

    mockedUseConversations.mockReturnValue({
      list: [
        makeConversation('p1', '核心架构决策', { pinned: 1, updated_at: now - day * 12 }),
        makeConversation('t1', '今日联调会话', { updated_at: now - 60_000 }),
        makeConversation('y1', '昨日代码评审', { updated_at: now - day }),
        makeConversation('w1', '本周需求梳理', { updated_at: now - day * 3 }),
        makeConversation('e1', '上月归档记录', { updated_at: now - day * 15 }),
      ],
      currentId: 't1',
      selectConversation: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      removeMany,
    } as unknown as ReturnType<typeof useConversations>);

    render(<ConversationList />);

    expect(screen.getByText('已置顶')).toBeInTheDocument();
    expect(screen.getByText('今天')).toBeInTheDocument();
    expect(screen.getByText('昨天')).toBeInTheDocument();
    expect(screen.getByText('近 7 天')).toBeInTheDocument();
    expect(screen.getByText('更早')).toBeInTheDocument();
    expect(screen.getByText('今日联调会话')).toHaveClass('min-w-0', 'flex-1', 'truncate');
  });
});
