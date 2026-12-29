import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { WorkbenchCanvas } from '@/components/canvas/WorkbenchCanvas';
import { resetApprovalsStoreForTest, useApprovalsStore } from '@/stores/approvals';
import { resetArtifactsStoreForTest, useArtifactsStore } from '@/stores/artifacts';
import { useChatStore } from '@/stores/chat';
import { resetCheckpointsStoreForTest, useCheckpointsStore } from '@/stores/checkpoints';
import { useConversationsStore } from '@/stores/conversations';
import { resetWorkspacesStoreForTest, useWorkspacesStore } from '@/stores/workspaces';
import { resetWorkstationStoreForTest, useWorkstationStore } from '@/stores/workstation';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async () => ({
      svg: '<svg data-testid="rendered-mermaid"><g><text>Claw Flow</text></g></svg>',
    })),
  },
}));

const mockedInvoke = vi.mocked(invoke);

describe('WorkbenchCanvas', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetWorkstationStoreForTest();
    resetArtifactsStoreForTest();
    resetWorkspacesStoreForTest();
    resetCheckpointsStoreForTest();
    resetApprovalsStoreForTest();
    useConversationsStore.setState({ list: [], currentId: 'conv_1', loading: false });
    useChatStore.getState().clear();
    useChatStore.setState({ conversationId: 'conv_1' });
  });

  it('rightCanvasOpen 为 false 时返回 null', () => {
    const { container } = render(<WorkbenchCanvas />);
    expect(container.firstChild).toBeNull();
  });

  it('渲染 4 个标签页并支持切换、调宽与关闭', () => {
    useWorkstationStore.setState({ rightCanvasOpen: true, rightCanvasTab: 'artifacts' });
    useArtifactsStore.setState({ byConversation: { conv_1: [] } });
    useCheckpointsStore.setState({ byConversation: { conv_1: [] } });

    render(<WorkbenchCanvas />);

    const panel = screen.getByTestId('workbench-canvas');
    expect(panel).toHaveStyle({ width: '440px' });

    const resizer = screen.getByRole('separator', { name: '调整画布宽度' });
    fireEvent.keyDown(resizer, { key: 'ArrowLeft' });
    expect(panel).toHaveStyle({ width: '460px' });

    fireEvent.click(screen.getByRole('tab', { name: /Files/i }));
    expect(useWorkstationStore.getState().rightCanvasTab).toBe('files');

    fireEvent.click(screen.getByRole('tab', { name: /Diff & 回滚/i }));
    expect(useWorkstationStore.getState().rightCanvasTab).toBe('checkpoints');

    fireEvent.click(screen.getByRole('tab', { name: /Terminal/i }));
    expect(useWorkstationStore.getState().rightCanvasTab).toBe('terminal');

    fireEvent.click(screen.getByRole('button', { name: '关闭右侧画布' }));
    expect(useWorkstationStore.getState().rightCanvasOpen).toBe(false);
  });

  it('Artifacts 面板支持按标题版本切换、Preview/Code 切换、沙箱 iframe 与删除', async () => {
    mockedInvoke.mockResolvedValue(undefined);
    useWorkstationStore.setState({ rightCanvasOpen: true, rightCanvasTab: 'artifacts' });
    useArtifactsStore.setState({
      activeArtifactId: 'art_v2',
      byConversation: {
        conv_1: [
          {
            id: 'art_v1',
            conversationId: 'conv_1',
            title: 'Telemetry Card',
            kind: 'html',
            language: 'html',
            content: '<h1>Version 1</h1>',
            version: 1,
            createdAt: 1000,
          },
          {
            id: 'art_v2',
            conversationId: 'conv_1',
            title: 'Telemetry Card',
            kind: 'html',
            language: 'html',
            content: '<h1>Version 2</h1>',
            version: 2,
            createdAt: 2000,
          },
          {
            id: 'art_csv',
            conversationId: 'conv_1',
            title: 'Model Pricing',
            kind: 'csv',
            language: 'csv',
            content: 'Model,Input\nClaude,3\nGPT-5,2.5',
            version: 1,
            createdAt: 1500,
          },
        ],
      },
    });

    render(<WorkbenchCanvas />);

    // 默认 Preview 渲染 sandbox="allow-scripts" iframe
    const iframe = screen.getByTestId('artifact-sandbox-iframe') as HTMLIFrameElement;
    expect(iframe.tagName).toBe('IFRAME');
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.getAttribute('srcdoc')).toContain('Version 2');

    // 切换版本到 v1
    fireEvent.click(screen.getByRole('button', { name: 'v1' }));
    const iframeV1 = screen.getByTestId('artifact-sandbox-iframe') as HTMLIFrameElement;
    expect(iframeV1.getAttribute('srcdoc')).toContain('Version 1');

    // 切换到 Code 模式
    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    expect(screen.getByTestId('artifact-code-view')).toHaveTextContent('<h1>Version 1</h1>');

    // 切回 Preview 并切换到 CSV Artifact 渲染表格与过滤
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.click(screen.getByRole('button', { name: /Model Pricing/i }));
    expect(screen.getByText('Claude')).toBeInTheDocument();
    expect(screen.getByText('GPT-5')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('过滤表格行…'), { target: { value: 'GPT' } });
    expect(screen.queryByText('Claude')).not.toBeInTheDocument();
    expect(screen.getByText('GPT-5')).toBeInTheDocument();

    // 删除当前 Artifact（需经 ConfirmDialog 二次确认）
    fireEvent.click(screen.getByRole('button', { name: '删除 Artifact' }));
    const deleteDialog = screen.getByRole('dialog');
    expect(deleteDialog).toHaveTextContent('Model Pricing');
    fireEvent.click(within(deleteDialog).getByRole('button', { name: '删除' }));
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('delete_artifact', { id: 'art_csv' });
    });
  });

  it('SVG 与 React Artifact 均在 sandbox="allow-scripts" iframe 中隔离渲染', () => {
    useWorkstationStore.setState({ rightCanvasOpen: true, rightCanvasTab: 'artifacts' });
    useArtifactsStore.setState({
      activeArtifactId: 'art_react',
      byConversation: {
        conv_1: [
          {
            id: 'art_react',
            conversationId: 'conv_1',
            title: 'CounterWidget.tsx',
            kind: 'react',
            language: 'tsx',
            content: 'export default function CounterWidget() { return (<button>Run</button>); }',
            version: 1,
            createdAt: 2000,
          },
          {
            id: 'art_svg',
            conversationId: 'conv_1',
            title: 'Logo Mark',
            kind: 'svg',
            language: 'svg',
            content: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" /></svg>',
            version: 1,
            createdAt: 1000,
          },
        ],
      },
    });

    render(<WorkbenchCanvas />);

    const reactIframe = screen.getByTestId('artifact-sandbox-iframe') as HTMLIFrameElement;
    expect(reactIframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(reactIframe.getAttribute('srcdoc')).toContain('CounterWidget');

    fireEvent.click(screen.getByRole('button', { name: /Logo Mark/i }));
    const svgIframe = screen.getByTestId('artifact-sandbox-iframe') as HTMLIFrameElement;
    expect(svgIframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(svgIframe.getAttribute('srcdoc')).toContain('<circle cx="12" cy="12" r="8" />');
  });

  it('Mermaid Artifact 懒加载渲染 SVG', async () => {
    useWorkstationStore.setState({ rightCanvasOpen: true, rightCanvasTab: 'artifacts' });
    useArtifactsStore.setState({
      activeArtifactId: 'art_mmd',
      byConversation: {
        conv_1: [
          {
            id: 'art_mmd',
            conversationId: 'conv_1',
            title: 'System Diagram',
            kind: 'mermaid',
            language: 'mermaid',
            content: 'flowchart LR\nA --> B',
            version: 1,
            createdAt: 1000,
          },
        ],
      },
    });

    render(<WorkbenchCanvas />);

    await waitFor(() => {
      expect(screen.getByTestId('rendered-mermaid')).toBeInTheDocument();
    });

    // 放大图表采用标准 CSS transform: scale() 而非非标准 zoom
    fireEvent.click(screen.getByRole('button', { name: '放大图表' }));
    const host = screen.getByTestId('mermaid-svg-host');
    expect(host.style.transform).toBe('scale(1.25)');
  });

  it('Files 面板展示工作区 Git 状态、文件树、文本预览并触发插入 @文件 引用', async () => {
    mockedInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'read_text_file') {
        return {
          path: '/repo/src/index.ts',
          content: 'export const version = 2;\nconsole.log(version);',
          size: 48,
        };
      }
      return undefined;
    });

    useWorkstationStore.setState({ rightCanvasOpen: true, rightCanvasTab: 'files' });
    useWorkspacesStore.setState({
      hydrated: true,
      activeWorkspaceId: 'ws_1',
      workspaces: [
        {
          id: 'ws_1',
          name: 'Claw Repo',
          rootPath: '/repo',
          approvalMode: 'ask',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      activeContext: {
        workspace: {
          id: 'ws_1',
          name: 'Claw Repo',
          rootPath: '/repo',
          approvalMode: 'ask',
          createdAt: 1,
          updatedAt: 1,
        },
        rulesFiles: [{ name: 'AGENTS.md', path: '/repo/AGENTS.md', content: '# Rules' }],
        gitStatus: {
          isRepo: true,
          branch: 'feat/claw-2',
          dirtyCount: 1,
          entries: [{ path: 'src/index.ts', status: 'M' }],
        },
      },
      fileTree: [
        {
          name: 'src',
          path: '/repo/src',
          relativePath: 'src',
          isDir: true,
          size: 0,
          children: [
            {
              name: 'index.ts',
              path: '/repo/src/index.ts',
              relativePath: 'src/index.ts',
              isDir: false,
              size: 48,
            },
          ],
        },
      ],
    });

    const receivedEvents: CustomEvent[] = [];
    const listener = (ev: Event) => receivedEvents.push(ev as CustomEvent);
    window.addEventListener('claw:insert-mention', listener);

    render(<WorkbenchCanvas />);

    expect(screen.getByText('Claw Repo')).toBeInTheDocument();
    expect(screen.getByText('feat/claw-2')).toBeInTheDocument();
    expect(screen.getByText('AGENTS.md')).toBeInTheDocument();

    // 点击文件触发内容预览
    fireEvent.click(screen.getByRole('button', { name: /index\.ts/i }));
    await waitFor(() => {
      expect(screen.getByTestId('file-preview-pane')).toHaveTextContent(
        'export const version = 2;',
      );
    });

    // 点击插入 @文件 引用
    fireEvent.click(screen.getByRole('button', { name: /插入 @文件 引用/i }));
    await waitFor(() => {
      expect(screen.getByText('已插入 @引用')).toBeInTheDocument();
    });
    expect(receivedEvents).toHaveLength(1);
    expect(receivedEvents[0]?.detail).toMatchObject({
      type: 'file',
      label: 'src/index.ts',
      value: '/repo/src/index.ts',
    });

    // 从 Files 切到 Artifacts 再切回 Files，刚才预览的文件保持选中不丢失
    fireEvent.click(screen.getByRole('tab', { name: /Artifacts/i }));
    expect(screen.queryByTestId('file-preview-pane')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Files/i }));
    await waitFor(() => {
      expect(screen.getByTestId('file-preview-pane')).toHaveTextContent(
        'export const version = 2;',
      );
    });

    window.removeEventListener('claw:insert-mention', listener);
  });

  it('Diff & 回滚面板渲染 Unified Diff 并支持一键回滚与切换实时 Git Diff', async () => {
    mockedInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'revert_file_checkpoint') {
        return {
          checkpointId: 'cp_1',
          path: '/repo/src/engine.ts',
          restored: true,
          deletedNewFile: false,
        };
      }
      if (cmd === 'get_git_diff') {
        return 'diff --git a/README.md b/README.md\n@@ -1,1 +1,1 @@\n-old\n+new';
      }
      return undefined;
    });

    useWorkstationStore.setState({ rightCanvasOpen: true, rightCanvasTab: 'checkpoints' });
    useWorkspacesStore.setState({
      hydrated: true,
      activeWorkspaceId: 'ws_1',
      workspaces: [
        {
          id: 'ws_1',
          name: 'Claw Repo',
          rootPath: '/repo',
          approvalMode: 'ask',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    useCheckpointsStore.setState({
      byConversation: {
        conv_1: [
          {
            id: 'cp_1',
            conversationId: 'conv_1',
            filePath: '/repo/src/engine.ts',
            diffText:
              '--- a/src/engine.ts\n+++ b/src/engine.ts\n@@ -1,1 +1,1 @@\n-const MAX = 5;\n+const MAX = 25;',
            existedBefore: true,
            reverted: false,
            createdAt: Date.now() - 120_000,
          },
        ],
      },
    });

    render(<WorkbenchCanvas />);

    expect(screen.getByText('engine.ts')).toBeInTheDocument();
    expect(screen.getByText('const MAX = 5;')).toBeInTheDocument();
    expect(screen.getByText('const MAX = 25;')).toBeInTheDocument();

    // 回滚此改动（需经 ConfirmDialog 二次确认）
    fireEvent.click(screen.getByRole('button', { name: /回滚此改动/i }));
    const revertDialog = screen.getByRole('dialog');
    expect(revertDialog).toHaveTextContent('engine.ts');
    fireEvent.click(within(revertDialog).getByRole('button', { name: '确认回滚' }));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('revert_file_checkpoint', {
        checkpointId: 'cp_1',
      });
    });
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('已回滚 engine.ts');
    });
    expect(useCheckpointsStore.getState().byConversation.conv_1?.[0]?.reverted).toBe(true);

    // 切换至实时 Git Diff
    fireEvent.click(screen.getByRole('button', { name: /Git Diff/i }));
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('get_git_diff', {
        rootPath: '/repo',
        filePath: undefined,
      });
      expect(screen.getByText('new')).toBeInTheDocument();
    });
  });

  it('Terminal 面板渲染流式 stdout/stderr、终止进程与清空按钮', async () => {
    mockedInvoke.mockResolvedValue(true);
    useWorkstationStore.setState({ rightCanvasOpen: true, rightCanvasTab: 'terminal' });
    useApprovalsStore.setState({
      activeShellRunId: 'run_1',
      shellRunOrder: ['run_1'],
      shellRuns: {
        run_1: {
          runId: 'run_1',
          command: 'pnpm test:run',
          cwd: '/repo',
          status: 'running',
          output: [
            { runId: 'run_1', stream: 'stdout', chunk: 'PASS src/app.test.ts\n' },
            { runId: 'run_1', stream: 'stderr', chunk: 'WARN deprecated api\n' },
          ],
          exitCode: null,
          durationMs: 320,
          startedAt: Date.now(),
        },
      },
    });

    render(<WorkbenchCanvas />);

    const terminal = screen.getByTestId('terminal-surface');
    expect(terminal).toHaveTextContent('pnpm test:run');
    expect(terminal).toHaveTextContent('PASS src/app.test.ts');
    expect(terminal).toHaveTextContent('WARN deprecated api');
    expect(terminal).toHaveTextContent('320 ms');

    // 终止运行中进程
    fireEvent.click(screen.getByRole('button', { name: /终止进程/i }));
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('cancel_shell_command', { runId: 'run_1' });
    });

    // 清空记录
    fireEvent.click(screen.getByRole('button', { name: /清空/i }));
    expect(screen.getByText('暂无终端执行记录')).toBeInTheDocument();
  });
});
