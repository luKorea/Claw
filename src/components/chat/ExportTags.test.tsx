const { mockCancelActiveChatStream } = vi.hoisted(() => ({
  mockCancelActiveChatStream: vi.fn(),
}));

vi.mock('@/hooks/useConversations', () => ({
  useConversations: vi.fn(),
}));

vi.mock('@/hooks/useModelSelection', () => ({
  useModelSelection: vi.fn(),
}));

vi.mock('@/hooks/useChat', () => ({
  useChat: vi.fn(() => ({
    compactConversation: vi.fn(),
    isStreaming: false,
  })),
  cancelActiveChatStream: mockCancelActiveChatStream,
}));

vi.mock('@/lib/file-export', () => ({
  saveTextFileWithDialog: vi.fn().mockResolvedValue(true),
}));

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatHeader } from '@/components/chat/ChatHeader';
import { ConversationList } from '@/components/sidebar/ConversationList';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useConversations } from '@/hooks/useConversations';
import { useModelSelection } from '@/hooks/useModelSelection';
import {
  OPEN_EXPORT_DIALOG_EVENT,
  dispatchOpenExportDialog,
} from '@/lib/conversation-export';
import { saveTextFileWithDialog } from '@/lib/file-export';
import { useChatStore } from '@/stores/chat';
import { useSettingsStore } from '@/stores/settings';
import { resetWorkstationStoreForTest } from '@/stores/workstation';
import type { ChatMessage } from '@/types/claude';
import type { Conversation } from '@/types/conversation';

const mockedUseConversations = vi.mocked(useConversations);
const mockedUseModelSelection = vi.mocked(useModelSelection);
const mockedSaveTextFileWithDialog = vi.mocked(saveTextFileWithDialog);

const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function mockCanvasForDialog() {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    const fakeCtx = {
      font: '14px sans-serif',
      textBaseline: 'top',
      fillStyle: '#ffffff',
      strokeStyle: '#e8e8e8',
      lineWidth: 1,
      scale: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      clip: vi.fn(),
      fillText: vi.fn(),
      measureText: (text: string) => ({ width: text.length * 8 }),
    };
    return fakeCtx as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    SAMPLE_PNG_DATA_URL,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => {
    cb(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
  });
}

function makeConversation(
  id: string,
  title: string,
  overrides: Partial<Conversation> = {},
): Conversation {
  return {
    id,
    title,
    model: 'claude-sonnet-4-6',
    system_prompt: null,
    thinking_enabled: 0,
    thinking_budget: null,
    approval_mode: 'ask',
    created_at: 100,
    updated_at: Date.now(),
    ...overrides,
  };
}

function makeMessages(): ChatMessage[] {
  return [
    {
      id: 'u1',
      parentId: null,
      role: 'user',
      content: [{ type: 'text', text: '介绍一下 Claw 的导出能力' }],
      createdAt: Date.UTC(2026, 5, 1, 10, 0),
    },
    {
      id: 'a1',
      parentId: 'u1',
      role: 'assistant',
      model: 'claude-sonnet-4-6',
      content: [
        { type: 'thinking', thinking: '梳理长图、Markdown 和独立网页三种格式。' },
        { type: 'text', text: '支持 2x 高清长图、Markdown 与离线单文件 HTML。' },
      ],
      createdAt: Date.UTC(2026, 5, 1, 10, 1),
    },
    {
      id: 'u2',
      parentId: 'a1',
      role: 'user',
      content: [{ type: 'text', text: '怎么处理 XSS？' }],
      createdAt: Date.UTC(2026, 5, 1, 10, 2),
    },
    {
      id: 'a2',
      parentId: 'u2',
      role: 'assistant',
      model: 'claude-sonnet-4-6',
      content: [
        { type: 'text', text: '所有用户输入都经过严格 `escapeHtml` 转义，如 <script>alert(1)</script>。' },
      ],
      createdAt: Date.UTC(2026, 5, 1, 10, 3),
    },
  ];
}

describe('ExportShareDialog, ChatHeader tags & ConversationList tag filters', () => {
  const updateConv = vi.fn().mockResolvedValue(undefined);
  const selectConversation = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    resetWorkstationStoreForTest();
    useChatStore.getState().clear();
    updateConv.mockClear();
    selectConversation.mockClear();
    mockedSaveTextFileWithDialog.mockClear();
    mockCanvasForDialog();

    useSettingsStore.setState({
      theme: 'light',
      defaultModel: 'claude-sonnet-4-6',
    });

    useChatStore.setState({
      conversationId: 'c1',
      messages: makeMessages(),
      allMessages: makeMessages(),
      isStreaming: false,
    });

    mockedUseModelSelection.mockReturnValue({
      grouped: {},
      flat: [],
      configuredProviders: new Set(['anthropic']),
      hasAvailableModels: true,
      firstModelId: 'claude-sonnet-4-6',
      isModelAvailable: () => true,
      getModelLabel: () => 'Claude Sonnet 4.6',
      requestedModelId: 'claude-sonnet-4-6',
      selectedModelId: 'claude-sonnet-4-6',
      selectedLabel: 'Claude Sonnet 4.6',
      invalidModelId: null,
      selectModel: vi.fn(),
    } as unknown as ReturnType<typeof useModelSelection>);

    mockedUseConversations.mockReturnValue({
      list: [makeConversation('c1', '多格式导出联调', { tags: JSON.stringify(['开发']) })],
      currentId: 'c1',
      current: makeConversation('c1', '多格式导出联调', { tags: JSON.stringify(['开发']) }),
      loading: false,
      refresh: vi.fn(),
      selectConversation,
      createNew: vi.fn(),
      update: updateConv,
      remove: vi.fn(),
      removeMany: vi.fn(),
    } as unknown as ReturnType<typeof useConversations>);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ChatHeader 支持预设标签 1-click 切换与自定义标签回车添加，立即持久化', async () => {
    render(
      <TooltipProvider>
        <ChatHeader />
      </TooltipProvider>,
    );

    const trigger = screen.getByTestId('chat-tags-trigger');
    expect(trigger).toHaveTextContent('1');
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole('button', { name: '架构' }));
    await waitFor(() => {
      expect(updateConv).toHaveBeenCalledWith({
        id: 'c1',
        tags: JSON.stringify(['开发', '架构']),
      });
    });

    const customInput = screen.getByLabelText('输入自定义标签');
    fireEvent.change(customInput, { target: { value: '发布清单' } });
    fireEvent.keyDown(customInput, { key: 'Enter' });

    await waitFor(() => {
      expect(updateConv).toHaveBeenCalledWith({
        id: 'c1',
        tags: JSON.stringify(['开发', '发布清单']),
      });
    });
  });

  it('ChatHeader 点击导出按钮打开 ExportShareDialog，支持长图/Markdown/HTML 实时预览、思考开关、主题切换与保存', async () => {
    render(
      <TooltipProvider>
        <ChatHeader />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByTestId('chat-export-trigger'));

    const dialog = await screen.findByTestId('export-share-dialog');
    expect(within(dialog).getByTestId('export-scope-badge')).toHaveTextContent(
      '整个会话 (4 条消息)',
    );

    const imgPreview = await within(dialog).findByTestId('export-png-preview');
    expect(imgPreview).toHaveAttribute('src', SAMPLE_PNG_DATA_URL);

    // 切换到 Markdown 格式并开启「包含思考过程」
    fireEvent.mouseDown(within(dialog).getByTestId('export-tab-markdown'));
    fireEvent.click(within(dialog).getByTestId('export-tab-markdown'));
    const mdPreview = await within(dialog).findByTestId('export-markdown-preview');
    expect(mdPreview).toHaveTextContent('# 多格式导出联调');
    expect(mdPreview).not.toHaveTextContent('深度思考');

    fireEvent.click(within(dialog).getByTestId('export-include-thinking-toggle'));
    expect(within(dialog).getByTestId('export-markdown-preview')).toHaveTextContent(
      '<summary>深度思考</summary>',
    );

    // 点击「导出保存」触发文件保存
    fireEvent.click(within(dialog).getByTestId('export-save-button'));
    await waitFor(() => {
      expect(mockedSaveTextFileWithDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultPath: expect.stringMatching(/\.md$/),
          content: expect.stringContaining('# 多格式导出联调'),
        }),
      );
    });

    // 切换到独立网页 (.html)，切换深色卡片主题并验证 XSS 转义
    fireEvent.mouseDown(within(dialog).getByTestId('export-tab-html'));
    fireEvent.click(within(dialog).getByTestId('export-tab-html'));
    fireEvent.click(within(dialog).getByTestId('export-theme-dark'));

    const htmlPreview = await within(dialog).findByTestId('export-html-preview');
    expect(htmlPreview).toHaveTextContent('data-theme="dark"');
    expect(htmlPreview).toHaveTextContent('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('监听 claw:open-export-dialog 自定义事件，打开单条精选问答模式分享图弹窗', async () => {
    render(
      <TooltipProvider>
        <ChatHeader />
      </TooltipProvider>,
    );

    act(() => {
      dispatchOpenExportDialog({ messageId: 'a2', defaultFormat: 'image' });
    });

    const dialog = await screen.findByTestId('export-share-dialog');
    expect(within(dialog).getByTestId('export-scope-badge')).toHaveTextContent(
      '单条精选问答',
    );
    await within(dialog).findByTestId('export-png-preview');

    // 切到 Markdown 校验确实只包含 u2/a2 问答对
    fireEvent.mouseDown(within(dialog).getByTestId('export-tab-markdown'));
    fireEvent.click(within(dialog).getByTestId('export-tab-markdown'));
    const mdPreview = await within(dialog).findByTestId('export-markdown-preview');
    expect(mdPreview).toHaveTextContent('怎么处理 XSS？');
    expect(mdPreview).not.toHaveTextContent('介绍一下 Claw 的导出能力');

    // 切回长图模式并点击「复制图片」（未提供 ClipboardItem 时展示友好降级提示）
    const originalClipboardItem = (globalThis as Record<string, unknown>).ClipboardItem;
    delete (globalThis as Record<string, unknown>).ClipboardItem;
    fireEvent.mouseDown(within(dialog).getByTestId('export-tab-image'));
    fireEvent.click(within(dialog).getByTestId('export-tab-image'));
    await within(dialog).findByTestId('export-png-preview');
    fireEvent.click(within(dialog).getByTestId('export-copy-button'));
    expect(
      await within(dialog).findByTestId('export-status-message'),
    ).toHaveTextContent('导出保存');
    if (originalClipboardItem !== undefined) {
      (globalThis as Record<string, unknown>).ClipboardItem = originalClipboardItem;
    }
  });

  it('ConversationList 展示侧栏水平标签筛选栏、行内最多 2 个标签徽章，并支持标签+关键词联合筛选', () => {
    mockedUseConversations.mockReturnValue({
      list: [
        makeConversation('c1', '支付网关架构评审', {
          tags: JSON.stringify(['架构', '开发', '待跟进']),
        }),
        makeConversation('c2', '产品发布文案打磨', {
          tags: JSON.stringify(['写作', '产品']),
        }),
        makeConversation('c3', '零散随手记', { tags: null }),
      ],
      currentId: 'c1',
      current: null,
      loading: false,
      refresh: vi.fn(),
      selectConversation,
      createNew: vi.fn(),
      update: updateConv,
      remove: vi.fn(),
      removeMany: vi.fn(),
    } as unknown as ReturnType<typeof useConversations>);

    render(<ConversationList />);

    const filterBar = screen.getByTestId('sidebar-tag-filter');
    expect(filterBar).toHaveClass('flex-wrap');
    expect(filterBar).not.toHaveClass('overflow-x-auto');
    expect(screen.queryByTestId('sidebar-tag-filter-toggle')).not.toBeInTheDocument();
    expect(filterBar).toHaveTextContent('全部');
    expect(filterBar).toHaveTextContent('架构');
    expect(filterBar).toHaveTextContent('写作');

    // c1 有 3 个标签：仅渲染 2 个 chip + "+1" 提示
    expect(screen.getByText('+1')).toBeInTheDocument();

    // 点击「写作」标签仅保留匹配会话
    fireEvent.click(within(filterBar).getByRole('button', { name: /写作/ }));
    expect(screen.getByText('产品发布文案打磨')).toBeInTheDocument();
    expect(screen.queryByText('支付网关架构评审')).not.toBeInTheDocument();
    expect(screen.queryByText('零散随手记')).not.toBeInTheDocument();

    // 切回「全部」后用关键词搜索标签名同样可命中
    fireEvent.click(within(filterBar).getByRole('button', { name: /全部/ }));
    fireEvent.change(screen.getByLabelText('筛选会话'), {
      target: { value: '待跟进' },
    });
    expect(screen.getByText('支付网关架构评审')).toBeInTheDocument();
    expect(screen.queryByText('产品发布文案打磨')).not.toBeInTheDocument();
  });

  it('ConversationList 超过 8 个标签时采用紧凑换行并提供展开/收起按钮', () => {
    mockedUseConversations.mockReturnValue({
      list: [
        makeConversation('c1', '全栈架构', {
          tags: JSON.stringify(['开发', '架构', '写作', '调研', '产品', '待跟进']),
        }),
        makeConversation('c2', '扩展专题', {
          tags: JSON.stringify(['性能', '安全', '运维', '设计']),
        }),
      ],
      currentId: 'c1',
      current: null,
      loading: false,
      refresh: vi.fn(),
      selectConversation,
      createNew: vi.fn(),
      update: updateConv,
      remove: vi.fn(),
      removeMany: vi.fn(),
    } as unknown as ReturnType<typeof useConversations>);

    render(<ConversationList />);

    const filterBar = screen.getByTestId('sidebar-tag-filter');
    const toggleBtn = within(filterBar).getByTestId('sidebar-tag-filter-toggle');
    expect(toggleBtn).toHaveTextContent('+2 更多');
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');

    // 默认展示前 8 个标签，点击展开后全部 10 个标签可见且可收起
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveTextContent('收起');
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    expect(filterBar).toHaveTextContent('设计');
    expect(filterBar).toHaveTextContent('运维');

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveTextContent('+2 更多');
  });

  it('ConversationList 下拉菜单「导出 / 分享」先选中会话再广播 claw:open-export-dialog 事件', async () => {
    const receivedEvents: CustomEvent[] = [];
    const listener = (ev: Event) => {
      receivedEvents.push(ev as CustomEvent);
    };
    window.addEventListener(OPEN_EXPORT_DIALOG_EVENT, listener);

    mockedUseConversations.mockReturnValue({
      list: [
        makeConversation('c1', '当前会话', { tags: JSON.stringify(['开发']) }),
        makeConversation('c2', '历史会话', { tags: JSON.stringify(['调研']) }),
      ],
      currentId: 'c1',
      current: null,
      loading: false,
      refresh: vi.fn(),
      selectConversation,
      createNew: vi.fn(),
      update: updateConv,
      remove: vi.fn(),
      removeMany: vi.fn(),
    } as unknown as ReturnType<typeof useConversations>);

    render(<ConversationList />);

    // Radix DropdownMenuTrigger 在 jsdom 中支持键盘 Enter 稳定展开菜单
    const moreBtn = screen.getByRole('button', { name: '更多操作 历史会话' });
    fireEvent.keyDown(moreBtn, { key: 'Enter' });

    expect(await screen.findByRole('menuitem', { name: /管理标签/ })).toBeInTheDocument();
    const exportMenuItem = await screen.findByRole('menuitem', { name: /导出 \/ 分享/ });
    fireEvent.click(exportMenuItem);

    await waitFor(() => {
      expect(selectConversation).toHaveBeenCalledWith('c2');
      expect(receivedEvents).toHaveLength(1);
    });

    window.removeEventListener(OPEN_EXPORT_DIALOG_EVENT, listener);
  });
});
