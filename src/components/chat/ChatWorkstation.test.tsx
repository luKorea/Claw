import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as TauriBridge from '@/lib/tauri-bridge';

vi.mock('@/hooks/useChat', () => ({
  useChat: vi.fn(),
  cancelActiveChatStream: vi.fn(),
}));

vi.mock('@/hooks/useConversations', () => ({
  useConversations: vi.fn(),
}));

vi.mock('@/hooks/usePrompts', () => ({
  usePrompts: vi.fn(() => ({ list: [], refresh: vi.fn() })),
}));

vi.mock('@/lib/tauri-bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof TauriBridge>();
  return {
    ...actual,
    isTauriRuntime: () => false,
    tauriInvoke: vi.fn(),
  };
});

import { ChatHeader } from '@/components/chat/ChatHeader';
import { MessageInput } from '@/components/chat/MessageInput';
import { MessageItem } from '@/components/chat/MessageItem';
import { MessageList } from '@/components/chat/MessageList';
import { ToolApprovalCard } from '@/components/chat/ToolApprovalCard';
import { ConversationList } from '@/components/sidebar/ConversationList';
import { WorkspaceSwitcher } from '@/components/sidebar/WorkspaceSwitcher';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useChat } from '@/hooks/useChat';
import { useConversations } from '@/hooks/useConversations';
import { tauriInvoke } from '@/lib/tauri-bridge';
import { resetAgentsStoreForTest, useAgentsStore } from '@/stores/agents';
import {
  resetApprovalsStoreForTest,
  useApprovalsStore,
} from '@/stores/approvals';
import {
  resetArtifactsStoreForTest,
  useArtifactsStore,
} from '@/stores/artifacts';
import { useChatStore } from '@/stores/chat';
import {
  resetCheckpointsStoreForTest,
  useCheckpointsStore,
} from '@/stores/checkpoints';
import {
  resetCustomProvidersStoreForTest,
  useCustomProvidersStore,
} from '@/stores/customProviders';
import { resetKnowledgeStoreForTest } from '@/stores/knowledge';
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
import type { ChatMessage } from '@/types/claude';

const mockedUseChat = vi.mocked(useChat);
const mockedUseConversations = vi.mocked(useConversations);
const mockedTauriInvoke = vi.mocked(tauriInvoke);

describe('Claw 2.0 Chat & Workstation Upgrades', () => {
  const send = vi.fn();
  const cancel = vi.fn();
  const compactConversation = vi.fn();
  const editAndFork = vi.fn();
  const regenerate = vi.fn();
  const switchBranch = vi.fn();
  const updateConv = vi.fn();
  const createNew = vi.fn();

  beforeEach(() => {
    resetApprovalsStoreForTest();
    resetArtifactsStoreForTest();
    resetCheckpointsStoreForTest();
    resetCustomProvidersStoreForTest();
    useCustomProvidersStore.setState({ hydrated: true });
    resetWorkstationStoreForTest();
    resetWorkspacesStoreForTest();
    resetAgentsStoreForTest();
    resetSkillsStoreForTest();
    resetKnowledgeStoreForTest();
    resetMediaStoreForTest();
    useChatStore.getState().clear();

    send.mockReset();
    cancel.mockReset();
    compactConversation.mockReset();
    compactConversation.mockResolvedValue(undefined);
    editAndFork.mockReset();
    regenerate.mockReset();
    switchBranch.mockReset();
    updateConv.mockReset();
    createNew.mockReset();
    mockedTauriInvoke.mockReset();

    mockedUseChat.mockReturnValue({
      send,
      cancel,
      compactConversation,
      editAndFork,
      regenerate,
      switchBranch,
      isStreaming: false,
      error: null,
    });

    mockedUseConversations.mockReturnValue({
      list: [],
      currentId: 'conv-1',
      current: {
        id: 'conv-1',
        title: 'Claw 2.0 工程联调',
        model: 'claude-sonnet-4-6',
        system_prompt: null,
        thinking_enabled: 0,
        thinking_budget: null,
        approval_mode: 'ask',
        created_at: 1,
        updated_at: 1,
      },
      loading: false,
      refresh: vi.fn(),
      selectConversation: vi.fn(),
      createNew,
      update: updateConv,
      remove: vi.fn(),
      removeMany: vi.fn(),
    });
  });

  it('ToolApprovalCard 展示风险等级与命令预览，点击允许/拒绝可解析审批 Promise', async () => {
    const decisionPromise = useApprovalsStore.getState().requestApproval({
      id: 'req-shell-1',
      toolUseId: 'tu-1',
      toolName: 'run_shell',
      input: { command: 'pnpm test:run', cwd: '/repo/claw' },
      risk: 'high',
      reason: '执行本地终端命令需用户确认',
      createdAt: 1,
    });

    const req = useApprovalsStore.getState().pending[0]!;
    render(<ToolApprovalCard request={req} />);

    expect(screen.getByText('高风险')).toBeInTheDocument();
    expect(screen.getByText('pnpm test:run')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /本会话始终允许/ }));

    await expect(decisionPromise).resolves.toBe('allow-session');
    expect(useApprovalsStore.getState().pending).toHaveLength(0);
    expect(useApprovalsStore.getState().sessionAllowedTools).toContain(
      'run_shell',
    );
  });

  it('MessageItem 支持分支切换器、编辑分叉、Usage 成本展示与 Artifact 点击聚焦画布', () => {
    const userMsg1: ChatMessage = {
      id: 'u1',
      parentId: null,
      role: 'user',
      content: [{ type: 'text', text: '旧版本提问' }],
      createdAt: 1,
    };
    const userMsg2: ChatMessage = {
      id: 'u2',
      parentId: null,
      role: 'user',
      content: [{ type: 'text', text: '新版本提问' }],
      createdAt: 2,
    };
    const assistantMsg: ChatMessage = {
      id: 'a1',
      parentId: 'u2',
      role: 'assistant',
      model: 'claude-sonnet-4-6',
      content: [
        { type: 'text', text: '这是架构图回答' },
        {
          type: 'tool_use',
          id: 'tu-edit',
          name: 'edit_file',
          input: { path: 'src/App.tsx', target: 'a', replacement: 'b' },
        },
        {
          type: 'tool_result',
          tool_use_id: 'tu-edit',
          content: JSON.stringify({ diff: '-a\n+b' }),
        },
      ],
      usage: { input_tokens: 1200, output_tokens: 400 },
      createdAt: 3,
    };

    useChatStore.setState({
      conversationId: 'conv-1',
      allMessages: [userMsg1, userMsg2, assistantMsg],
      messages: [userMsg2, assistantMsg],
    });

    useArtifactsStore.setState({
      byConversation: {
        'conv-1': [
          {
            id: 'art-1',
            conversationId: 'conv-1',
            messageId: 'a1',
            title: 'Architecture Diagram',
            kind: 'mermaid',
            content: 'flowchart LR\nA-->B',
            version: 2,
            createdAt: 3,
          },
        ],
      },
    });

    render(
      <div>
        <MessageItem message={userMsg2} />
        <MessageItem message={assistantMsg} />
      </div>,
    );

    expect(screen.getByTestId('branch-switcher-u2')).toHaveTextContent('2 / 2');
    fireEvent.click(screen.getByRole('button', { name: '上一个分支' }));
    expect(switchBranch).toHaveBeenCalledWith('u1');

    fireEvent.click(screen.getByRole('button', { name: '编辑并分叉' }));
    const editor = screen.getByLabelText('编辑消息并分叉');
    fireEvent.change(editor, { target: { value: '分叉后的新问题' } });
    fireEvent.click(screen.getByRole('button', { name: '保存并创建分支' }));
    expect(editAndFork).toHaveBeenCalledWith('u2', '分叉后的新问题');

    const usagePill = screen.getByTestId('usage-pill-a1');
    expect(usagePill).toHaveTextContent('1.2k↑');
    expect(usagePill).toHaveTextContent('$0.0096');

    fireEvent.click(screen.getByTestId('artifact-chip-art-1'));
    expect(useArtifactsStore.getState().activeArtifactId).toBe('art-1');
    expect(useWorkstationStore.getState().rightCanvasOpen).toBe(true);
    expect(useWorkstationStore.getState().rightCanvasTab).toBe('artifacts');

    fireEvent.click(screen.getByRole('button', { name: 'Diff' }));
    expect(useWorkstationStore.getState().rightCanvasTab).toBe('diff');
  });

  it('MessageList 渲染旗舰欢迎主页 4 大工作模式卡片、子代理进度横幅与内联审批卡片', () => {
    useAgentsStore.setState({
      profiles: [
        {
          id: 'ag-1',
          name: '前端架构师',
          avatar: 'F',
          description: '架构评审',
          systemPrompt: '',
          enabledTools: [],
          mcpServerIds: [],
          skillNames: [],
          kbIds: [],
          builtin: true,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      activeProfileId: 'ag-1',
    });
    useChatStore.setState({
      activeSubagents: [
        {
          toolUseId: 'sub-1',
          subagentId: 'sa-1',
          task: '扫描依赖安全',
          role: '安全审计子代理',
          model: 'claude-haiku-4-5-20251001',
          status: 'running',
        },
      ],
    });
    void useApprovalsStore.getState().requestApproval({
      id: 'req-inline-1',
      toolUseId: 'tu-2',
      toolName: 'edit_file',
      input: { path: 'README.md', target: 'old', replacement: 'new' },
      risk: 'medium',
      reason: '修改本地文件',
      createdAt: 1,
    });

    Element.prototype.scrollIntoView = vi.fn();

    render(<MessageList />);

    expect(screen.getByText('今天想打造什么？')).toBeInTheDocument();
    expect(screen.getByTestId('empty-context-pills')).toHaveTextContent(
      '前端架构师',
    );
    expect(screen.getByTestId('subagents-banner')).toHaveTextContent(
      '安全审计子代理',
    );
    expect(screen.getByTestId('approval-card-req-inline-1')).toHaveTextContent(
      'edit_file',
    );

    // 4 张模式卡片：点击图像创作 / 视频导演台 / Arena
    fireEvent.click(screen.getByTestId('welcome-card-image-studio'));
    expect(useWorkstationStore.getState().activeNavView).toBe('media');
    expect(useMediaStore.getState().activeTab).toBe('image');

    fireEvent.click(screen.getByTestId('welcome-card-video-studio'));
    expect(useWorkstationStore.getState().activeNavView).toBe('media');
    expect(useMediaStore.getState().activeTab).toBe('video');

    fireEvent.click(screen.getByTestId('welcome-card-multi-arena'));
    expect(useWorkstationStore.getState().activeNavView).toBe('arena');
  });

  it('MessageInput 2-Tier Composer 支持 @ 引用、/ 命令、深度思考开关与 AI 生图/生视频快捷跳转', async () => {
    useWorkspacesStore.setState({
      workspaces: [
        {
          id: 'ws-1',
          name: 'claw-client',
          rootPath: '/repo/claw-client',
          approvalMode: 'ask',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      activeWorkspaceId: 'ws-1',
      fileTree: [
        {
          name: 'src',
          path: '/repo/claw-client/src',
          relativePath: 'src',
          isDir: true,
          size: 0,
          children: [
            {
              name: 'App.tsx',
              path: '/repo/claw-client/src/App.tsx',
              relativePath: 'src/App.tsx',
              isDir: false,
              size: 512,
            },
          ],
        },
      ],
    });
    useSkillsStore.setState({
      skills: [
        {
          id: 'sk-1',
          name: 'code-review',
          description: '代码评审规范',
          source: 'workspace',
          path: '/skills/code-review/SKILL.md',
          updatedAt: 1,
        },
      ],
    });
    mockedTauriInvoke.mockResolvedValue({
      path: '/repo/claw-client/src/App.tsx',
      content: 'export default function App() {}',
      size: 32,
    });

    render(
      <TooltipProvider>
        <MessageInput />
      </TooltipProvider>,
    );

    const textarea = screen.getByPlaceholderText(/向 Claw 提问/);

    // 底部一体化工具栏包含深度思考开关与 AI 生图 / AI 生视频微按钮
    fireEvent.click(screen.getByTestId('composer-thinking-toggle'));
    await waitFor(() => {
      expect(updateConv).toHaveBeenCalledWith({
        id: 'conv-1',
        thinking_enabled: true,
      });
    });

    fireEvent.click(screen.getByTestId('composer-quick-image'));
    expect(useWorkstationStore.getState().activeNavView).toBe('media');
    expect(useMediaStore.getState().activeTab).toBe('image');

    fireEvent.click(screen.getByTestId('composer-quick-video'));
    expect(useWorkstationStore.getState().activeNavView).toBe('media');
    expect(useMediaStore.getState().activeTab).toBe('video');

    fireEvent.change(textarea, { target: { value: '@App' } });
    expect(screen.getByTestId('at-mention-popover')).toBeInTheDocument();
    fireEvent.click(screen.getByText('src/App.tsx'));

    await waitFor(() => {
      expect(screen.getByTestId('composer-chips')).toHaveTextContent(
        '@src/App.tsx',
      );
    });

    window.dispatchEvent(
      new CustomEvent('claw:insert-mention', {
        detail: {
          type: 'file',
          label: 'README.md',
          value: '/repo/claw-client/README.md',
          content: '# Claw',
        },
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('composer-chips')).toHaveTextContent(
        '@README.md',
      );
    });

    fireEvent.change(textarea, { target: { value: '请审查这两个文件' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

    await waitFor(() => {
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          text: '请审查这两个文件',
          mentions: expect.arrayContaining([
            expect.objectContaining({ label: 'src/App.tsx', type: 'file' }),
            expect.objectContaining({ label: 'README.md', type: 'file' }),
          ]),
        }),
      );
    });

    fireEvent.change(textarea, { target: { value: '/' } });
    expect(screen.getByTestId('slash-command-popover')).toBeInTheDocument();
    expect(screen.getByText('/compact')).toBeInTheDocument();
    expect(screen.getByText('/skill:code-review')).toBeInTheDocument();

    fireEvent.click(screen.getByText('/arena'));
    expect(useWorkstationStore.getState().activeNavView).toBe('arena');
  });

  it('ChatHeader 展示内联模型选择器、Agent 角色、4 档审批模式、上下文 Popover 与右侧画布角标计数', async () => {
    useChatStore.setState({
      conversationId: 'conv-1',
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: [{ type: 'text', text: '检查工作台状态' }],
          createdAt: 1,
        },
      ],
    });
    useArtifactsStore.setState({
      byConversation: {
        'conv-1': [
          {
            id: 'art-1',
            conversationId: 'conv-1',
            title: 'Demo',
            kind: 'html',
            content: '<div>ok</div>',
            version: 1,
            createdAt: 1,
          },
        ],
      },
    });
    useCheckpointsStore.setState({
      byConversation: {
        'conv-1': [
          {
            id: 'cp-1',
            conversationId: 'conv-1',
            filePath: 'src/App.tsx',
            diffText: '+1',
            existedBefore: true,
            reverted: false,
            createdAt: 1,
          },
        ],
      },
    });

    render(
      <TooltipProvider>
        <ChatHeader />
      </TooltipProvider>,
    );

    expect(screen.getByTestId('header-model-picker')).toBeInTheDocument();
    expect(screen.getByTestId('agent-profile-selector')).toHaveTextContent(
      '默认助手',
    );
    expect(screen.getByTestId('approval-mode-pill')).toHaveTextContent('询问');
    expect(screen.getByTestId('context-window-meter')).toBeInTheDocument();
    expect(screen.getByTestId('toggle-right-canvas')).toHaveTextContent('2');
    expect(screen.getByTestId('toggle-right-canvas')).toHaveTextContent('画布');

    fireEvent.click(screen.getByTestId('approval-mode-pill'));
    fireEvent.click(screen.getByText('工作区自动'));
    await waitFor(() => {
      expect(updateConv).toHaveBeenCalledWith({
        id: 'conv-1',
        approval_mode: 'workspace-auto',
      });
    });

    // 点击紧凑上下文胶囊打开详细 Token 与 /compact 弹窗
    fireEvent.click(screen.getByTestId('context-window-meter'));
    fireEvent.click(screen.getByRole('button', { name: '压缩上下文' }));
    await waitFor(() => {
      expect(compactConversation).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByTestId('toggle-right-canvas'));
    expect(useWorkstationStore.getState().rightCanvasOpen).toBe(true);
  });

  it('WorkspaceSwitcher 与 ConversationList 支持规则徽章、按时间分组与搜索筛选', () => {
    useWorkspacesStore.setState({
      workspaces: [
        {
          id: 'ws-1',
          name: 'Claw Desktop',
          rootPath: '/Users/dev/apps/claw-client',
          approvalMode: 'ask',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      activeWorkspaceId: 'ws-1',
      activeContext: {
        workspace: {
          id: 'ws-1',
          name: 'Claw Desktop',
          rootPath: '/Users/dev/apps/claw-client',
          approvalMode: 'ask',
          createdAt: 1,
          updatedAt: 1,
        },
        rulesFiles: [
          {
            name: 'AGENTS.md',
            path: '/Users/dev/apps/claw-client/AGENTS.md',
            content: '# Rules',
          },
        ],
        gitStatus: {
          isRepo: true,
          branch: 'main',
          dirtyCount: 2,
          entries: [],
        },
      },
    });

    const now = Date.now();
    mockedUseConversations.mockReturnValue({
      list: [
        {
          id: 'c-pin',
          title: '架构规范置顶会话',
          model: 'claude-sonnet-4-6',
          system_prompt: null,
          thinking_enabled: 0,
          thinking_budget: null,
          pinned: 1,
          created_at: 1,
          updated_at: now,
        },
        {
          id: 'c-normal',
          title: '普通临时调试',
          model: 'gpt-5',
          system_prompt: null,
          thinking_enabled: 0,
          thinking_budget: null,
          pinned: 0,
          created_at: 1,
          updated_at: now - 5_000,
        },
      ],
      currentId: 'c-pin',
      current: null,
      loading: false,
      refresh: vi.fn(),
      selectConversation: vi.fn(),
      createNew,
      update: updateConv,
      remove: vi.fn(),
      removeMany: vi.fn(),
    });

    render(
      <div>
        <WorkspaceSwitcher />
        <ConversationList />
      </div>,
    );

    expect(screen.getByTestId('workspace-switcher')).toHaveTextContent(
      'Claw Desktop',
    );
    expect(screen.getByTestId('workspace-rules-dot')).toHaveAttribute(
      'title',
      '已加载 AGENTS.md',
    );
    fireEvent.click(screen.getByTestId('workspace-switcher'));
    expect(screen.getByTestId('workspace-rules-badge')).toHaveTextContent(
      'AGENTS.md',
    );
    expect(screen.getByText('已置顶')).toBeInTheDocument();
    expect(screen.getByText('今天')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('筛选会话'), {
      target: { value: '临时调试' },
    });
    expect(screen.getByText('普通临时调试')).toBeInTheDocument();
    expect(screen.queryByText('架构规范置顶会话')).not.toBeInTheDocument();
  });

  it('MessageInput 流式期间允许提前输入追问、发送首步抛错自动回滚草稿且欢迎页可使用预设按钮', async () => {
    mockedUseChat.mockReturnValue({
      send,
      cancel,
      compactConversation,
      editAndFork,
      regenerate,
      switchBranch,
      isStreaming: true,
      error: null,
    });
    mockedUseConversations.mockReturnValue({
      list: [],
      currentId: null,
      current: null,
      loading: false,
      refresh: vi.fn(),
      selectConversation: vi.fn(),
      createNew,
      update: updateConv,
      remove: vi.fn(),
      removeMany: vi.fn(),
    });

    const { rerender } = render(
      <TooltipProvider>
        <MessageInput />
      </TooltipProvider>,
    );

    const streamingTextarea = screen.getByPlaceholderText(/回复生成中/);
    expect(streamingTextarea).not.toBeDisabled();
    fireEvent.change(streamingTextarea, { target: { value: '下一条追问草稿' } });
    expect(streamingTextarea).toHaveValue('下一条追问草稿');
    expect(screen.getByRole('button', { name: '停止生成' })).toBeInTheDocument();

    // 结束流式，模拟发送首步抛错 -> 回滚草稿不丢失；且欢迎页 (!current) 预设按钮可用
    send.mockRejectedValueOnce(new Error('请先配置 API Key'));
    mockedUseChat.mockReturnValue({
      send,
      cancel,
      compactConversation,
      editAndFork,
      regenerate,
      switchBranch,
      isStreaming: false,
      error: null,
    });

    rerender(
      <TooltipProvider>
        <MessageInput />
      </TooltipProvider>,
    );

    expect(screen.getByRole('button', { name: '应用提示词预设' })).not.toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

    await waitFor(() => {
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ text: '下一条追问草稿' }),
      );
      expect(screen.getByPlaceholderText(/向 Claw 提问/)).toHaveValue('下一条追问草稿');
    });
  });
});
