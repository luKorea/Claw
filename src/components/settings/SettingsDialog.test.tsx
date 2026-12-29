import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  SettingsDialog,
  type SettingsTab,
} from '@/components/settings/SettingsDialog';

vi.mock('@/components/settings/ModelProvidersPanel', () => ({
  ModelProvidersPanel: () => (
    <div data-testid="settings-content-scroll" className="min-h-0 overflow-y-auto">
      Model Providers Content
    </div>
  ),
}));

vi.mock('@/components/settings/DefaultModelsPanel', () => ({
  DefaultModelsPanel: () => <div>Default Models Content</div>,
}));

vi.mock('@/components/settings/WebSearchPanel', () => ({
  WebSearchPanel: () => <div>Web Search Content</div>,
}));

vi.mock('@/components/settings/McpServersTab', () => ({
  McpServersTab: () => (
    <div data-testid="settings-content-scroll" className="min-h-0 overflow-y-auto">
      MCP Servers Content
    </div>
  ),
}));

vi.mock('@/components/settings/PromptsTab', () => ({
  PromptsTab: () => <div>Prompts Content</div>,
}));

vi.mock('@/components/settings/ToolsTab', () => ({
  ToolsTab: () => <div>Tools Content</div>,
}));

vi.mock('@/components/settings/DisplayGeneralPanel', () => ({
  DisplayGeneralPanel: () => <div>Display Content</div>,
}));

vi.mock('@/components/settings/ShortcutsPanel', () => ({
  ShortcutsPanel: () => <div>Shortcuts Content</div>,
}));

vi.mock('@/components/settings/DataBackupPanel', () => ({
  DataBackupPanel: () => <div>Data Backup Content</div>,
}));

vi.mock('@/components/settings/AboutTab', () => ({
  AboutTab: () => <div>About Content</div>,
}));

function renderSettings(activeTab: SettingsTab = 'apikey') {
  const onActiveTabChange = vi.fn();
  render(
    <SettingsDialog
      open
      onOpenChange={vi.fn()}
      activeTab={activeTab}
      onActiveTabChange={onActiveTabChange}
    />,
  );
  return { onActiveTabChange };
}

describe('SettingsDialog', () => {
  it('使用 Cherry Studio 分组侧栏展示设置入口，并将旧 apikey 映射到模型服务', () => {
    renderSettings('apikey');

    expect(screen.getByRole('navigation', { name: '设置功能' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '模型服务' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('button', { name: '默认模型' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '网络搜索' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'MCP 服务器' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '内置工具与安全' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '常规与显示' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '提示词预设' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '快捷键' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '数据与备份' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '关于与更新' })).toBeInTheDocument();
    expect(screen.getByText('Model Providers Content')).toBeInTheDocument();
  });

  it('点击侧栏入口时回调对应 SettingsSection', () => {
    const { onActiveTabChange } = renderSettings('providers');

    fireEvent.click(screen.getByRole('button', { name: '内置工具与安全' }));

    expect(onActiveTabChange).toHaveBeenCalledWith('tools');
  });

  it('将旧 models 别名映射到默认模型页', () => {
    renderSettings('models');

    expect(screen.getByRole('heading', { name: '默认模型' })).toBeInTheDocument();
    expect(screen.getByText('Default Models Content')).toBeInTheDocument();
  });

  it('弹窗容器与内容区具备独立滚动结构', () => {
    renderSettings('tools');

    expect(screen.getByRole('dialog')).toHaveClass(
      'flex',
      'h-[86vh]',
      'gap-0',
      'overflow-hidden',
    );
    expect(screen.getByTestId('settings-layout')).toHaveClass('min-h-0', 'flex-1');
    expect(screen.getByTestId('settings-content-scroll')).toHaveClass(
      'min-h-0',
      'overflow-y-auto',
    );
  });
});
