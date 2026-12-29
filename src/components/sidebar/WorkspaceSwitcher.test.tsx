import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceSwitcher } from '@/components/sidebar/WorkspaceSwitcher';
import { resetWorkspacesStoreForTest, useWorkspacesStore } from '@/stores/workspaces';

const mockedPickLocalDirectory = vi.fn();
const mockedRegisterBrowserWorkspaceFiles = vi.fn();

vi.mock('@/lib/local-picker', () => ({
  pickLocalDirectory: (...args: unknown[]) => mockedPickLocalDirectory(...args),
}));

vi.mock('@/lib/browser-fallback', () => ({
  registerBrowserWorkspaceFiles: (...args: unknown[]) =>
    mockedRegisterBrowserWorkspaceFiles(...args),
}));

describe('WorkspaceSwitcher (Native Local Folder Picker)', () => {
  beforeEach(() => {
    mockedPickLocalDirectory.mockReset();
    mockedRegisterBrowserWorkspaceFiles.mockReset();
    resetWorkspacesStoreForTest();
  });

  it('点击选择本地目录直接调起系统选择器并自动挂载扫描到的本地文件，默认不弹出手填路径表单', async () => {
    const createWorkspace = vi.fn().mockResolvedValue({
      id: 'ws_local_1',
      name: 'my-app',
      rootPath: '/local/my-app',
      approvalMode: 'ask',
      createdAt: 1,
      updatedAt: 1,
    });
    useWorkspacesStore.setState({
      workspaces: [],
      activeWorkspaceId: null,
      createWorkspace,
    });

    mockedPickLocalDirectory.mockResolvedValueOnce({
      name: 'my-app',
      rootPath: '/local/my-app',
      source: 'fs-access',
      files: [
        { relativePath: 'AGENTS.md', name: 'AGENTS.md', content: '# Rules', size: 7 },
      ],
    });

    render(<WorkspaceSwitcher />);

    fireEvent.click(screen.getByTestId('workspace-switcher'));

    // 默认没有强制手填路径的输入框
    expect(screen.queryByPlaceholderText(/输入目录路径/)).not.toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: '选择本地目录' }));

    await waitFor(() => {
      expect(mockedPickLocalDirectory).toHaveBeenCalledTimes(1);
      expect(mockedRegisterBrowserWorkspaceFiles).toHaveBeenCalledWith('/local/my-app', [
        { relativePath: 'AGENTS.md', name: 'AGENTS.md', content: '# Rules', size: 7 },
      ]);
      expect(createWorkspace).toHaveBeenCalledWith({
        name: 'my-app',
        rootPath: '/local/my-app',
        approvalMode: 'ask',
      });
    });
  });

  it('取消系统选择器后不强行跳转手填输入框，仅在点击「手动输入路径」时展开高级表单', async () => {
    useWorkspacesStore.setState({ workspaces: [], activeWorkspaceId: null });
    mockedPickLocalDirectory.mockResolvedValueOnce(null);

    render(<WorkspaceSwitcher />);
    fireEvent.click(screen.getByTestId('workspace-switcher'));

    fireEvent.click(await screen.findByRole('button', { name: '选择本地目录' }));
    await waitFor(() => expect(mockedPickLocalDirectory).toHaveBeenCalledTimes(1));

    // 取消后依然不强制切到手填路径输入框
    expect(screen.queryByPlaceholderText(/输入目录路径/)).not.toBeInTheDocument();

    // 手动点击底部次级入口「手动输入路径」才展开
    fireEvent.click(screen.getByRole('button', { name: /手动输入路径/ }));
    expect(screen.getByPlaceholderText(/输入目录路径/)).toBeInTheDocument();
  });

  it('删除工作区前必须经过 ConfirmDialog 二次确认', async () => {
    const deleteWorkspace = vi.fn().mockResolvedValue(undefined);
    useWorkspacesStore.setState({
      workspaces: [
        {
          id: 'ws_1',
          name: 'Claw Repo',
          rootPath: '/local/claw',
          approvalMode: 'ask',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      activeWorkspaceId: 'ws_1',
      deleteWorkspace,
    });

    render(<WorkspaceSwitcher />);
    fireEvent.click(screen.getByTestId('workspace-switcher'));
    fireEvent.click(screen.getByRole('button', { name: '删除工作区 Claw Repo' }));

    // 未确认前不触发删除
    expect(deleteWorkspace).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveTextContent('移除工作区「Claw Repo」');

    fireEvent.click(screen.getByRole('button', { name: '移除' }));
    await waitFor(() => {
      expect(deleteWorkspace).toHaveBeenCalledWith('ws_1');
    });
  });
});
