import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  SettingsWorkspace,
  normalizeSettingsSection,
} from '@/components/settings/SettingsWorkspace';
import type { SettingsSection } from '@/types/workstation';

vi.mock('@/components/settings/ModelProvidersPanel', () => ({
  ModelProvidersPanel: () => <div>Providers Stage</div>,
}));
vi.mock('@/components/settings/DefaultModelsPanel', () => ({
  DefaultModelsPanel: ({
    onNavigateToProviders,
  }: {
    onNavigateToProviders?: () => void;
  }) => (
    <div>
      Default Models Stage
      <button type="button" onClick={onNavigateToProviders}>
        Jump Providers
      </button>
    </div>
  ),
}));
vi.mock('@/components/settings/WebSearchPanel', () => ({
  WebSearchPanel: () => <div>Web Search Stage</div>,
}));
vi.mock('@/components/settings/McpServersTab', () => ({
  McpServersTab: () => <div>MCP Stage</div>,
}));
vi.mock('@/components/settings/ToolsTab', () => ({
  ToolsTab: () => <div>Tools Stage</div>,
}));
vi.mock('@/components/settings/DisplayGeneralPanel', () => ({
  DisplayGeneralPanel: () => <div>Display Stage</div>,
}));
vi.mock('@/components/settings/PromptsTab', () => ({
  PromptsTab: () => <div>Prompts Stage</div>,
}));
vi.mock('@/components/settings/ShortcutsPanel', () => ({
  ShortcutsPanel: () => <div>Shortcuts Stage</div>,
}));
vi.mock('@/components/settings/DataBackupPanel', () => ({
  DataBackupPanel: () => <div>Data Backup Stage</div>,
}));
vi.mock('@/components/settings/AboutTab', () => ({
  AboutTab: () => <div>About Stage</div>,
}));

describe('normalizeSettingsSection', () => {
  it('正确归一化旧版 SettingsTab 别名与新版分区', () => {
    expect(normalizeSettingsSection(undefined)).toBe('providers');
    expect(normalizeSettingsSection('apikey')).toBe('providers');
    expect(normalizeSettingsSection('models')).toBe('default-model');
    expect(normalizeSettingsSection('web-search')).toBe('web-search');
    expect(normalizeSettingsSection('mcp')).toBe('mcp');
    expect(normalizeSettingsSection('data')).toBe('data');
  });
});

describe('SettingsWorkspace', () => {
  it('展示 3 个分组标题、全部 10 个设置导航项与返回按钮', () => {
    const onBack = vi.fn();
    const onSectionChange = vi.fn();
    render(
      <SettingsWorkspace
        activeSection="providers"
        onSectionChange={onSectionChange}
        onBack={onBack}
      />,
    );

    expect(screen.getByText('模型配置')).toBeInTheDocument();
    expect(screen.getByText('工具与扩展')).toBeInTheDocument();
    expect(screen.getByText('常规与数据')).toBeInTheDocument();
    expect(screen.getByText('Providers Stage')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(onBack).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '数据与备份' }));
    expect(onSectionChange).toHaveBeenCalledWith('data');
  });

  it.each<Array<[SettingsSection, string]>[number]>([
    ['providers', 'Providers Stage'],
    ['default-model', 'Default Models Stage'],
    ['web-search', 'Web Search Stage'],
    ['mcp', 'MCP Stage'],
    ['tools', 'Tools Stage'],
    ['display', 'Display Stage'],
    ['prompts', 'Prompts Stage'],
    ['shortcuts', 'Shortcuts Stage'],
    ['data', 'Data Backup Stage'],
    ['about', 'About Stage'],
  ])('分区 %s 正确渲染对应面板 %s', (section, expectedText) => {
    render(
      <SettingsWorkspace
        activeSection={section}
        onSectionChange={vi.fn()}
      />,
    );
    expect(screen.getByText(expectedText)).toBeInTheDocument();
  });

  it('DefaultModelsPanel 支持一键跳转回模型服务分区', () => {
    const onSectionChange = vi.fn();
    render(
      <SettingsWorkspace
        activeSection="default-model"
        onSectionChange={onSectionChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Jump Providers' }));
    expect(onSectionChange).toHaveBeenCalledWith('providers');
  });

  it('宽屏展开态保持 w-[216px] shrink-0 不压扁，并支持手动收起至 56px 图标轨与重新展开', () => {
    const onBack = vi.fn();
    render(
      <SettingsWorkspace
        activeSection="providers"
        onSectionChange={vi.fn()}
        onBack={onBack}
      />,
    );

    const layout = screen.getByTestId('settings-layout');
    const aside = layout.querySelector('aside')!;
    expect(aside).toHaveAttribute('data-collapsed', 'false');
    expect(aside.className).toContain('shrink-0');
    expect(aside.className).toContain('@[920px]:w-[216px]');
    expect(aside.className).not.toContain('w-14');

    // 收起 -> 严格切换为 w-14 icon-only 且返回按钮仍可点击不被遮挡
    fireEvent.click(screen.getByLabelText('收起设置导航'));
    expect(aside).toHaveAttribute('data-collapsed', 'true');
    expect(aside.className).toContain('w-14');
    expect(screen.getByLabelText('展开设置导航')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(onBack).toHaveBeenCalledTimes(1);

    // 重新展开 -> 恢复完整宽度
    fireEvent.click(screen.getByLabelText('展开设置导航'));
    expect(aside).toHaveAttribute('data-collapsed', 'false');
    expect(aside.className).toContain('@[920px]:w-[216px]');
    expect(screen.getByLabelText('收起设置导航')).toBeInTheDocument();
  });
});
