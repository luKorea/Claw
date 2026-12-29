import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { ToolsSection } from '@/components/settings/ToolsSection';
import { useSettingsStore } from '@/stores/settings';
import { DEFAULT_DISABLED_TOOLS, useToolsStore } from '@/stores/tools';

describe('ToolsSection', () => {
  beforeEach(() => {
    useToolsStore.setState({ disabled: [...DEFAULT_DISABLED_TOOLS] });
    useSettingsStore.setState({ webFetchEnabled: true });
  });

  it('write_file 显示危险标签并使用 destructive 文案颜色', () => {
    render(<ToolsSection />);

    const writeFile = screen.getByText('write_file').closest('[data-slot="card"]');
    expect(writeFile).not.toBeNull();
    expect(writeFile).toHaveClass('border-destructive/30');
    expect(writeFile).toHaveClass('bg-destructive/5');

    const dangerousBadge = within(writeFile as HTMLElement).getByText('危险');
    expect(dangerousBadge.closest('[data-slot="badge"]')).toHaveClass(
      'text-destructive-foreground',
    );

    const description = within(writeFile as HTMLElement).getByText(/危险操作/);
    expect(description).toHaveClass('text-destructive');
  });

  it('read_file 和 list_dir 不显示危险标签', () => {
    render(<ToolsSection />);

    const readFile = screen.getByText('read_file').closest('[data-slot="card"]');
    const listDir = screen.getByText('list_dir').closest('[data-slot="card"]');

    expect(readFile).not.toBeNull();
    expect(listDir).not.toBeNull();
    expect(within(readFile as HTMLElement).queryByText('危险')).not.toBeInTheDocument();
    expect(within(listDir as HTMLElement).queryByText('危险')).not.toBeInTheDocument();
  });

  it('分组展示全部 13 个内置工具及对应风险徽章', () => {
    render(<ToolsSection />);

    expect(screen.getByText('12 / 13 已启用')).toBeInTheDocument();
    expect(screen.getByText('run_shell')).toBeInTheDocument();
    expect(screen.getByText('spawn_subagent')).toBeInTheDocument();
    expect(screen.getByText('kb_search')).toBeInTheDocument();
    expect(screen.getByText('edit_file')).toBeInTheDocument();

    const runShellCard = screen.getByText('run_shell').closest('[data-slot="card"]');
    expect(within(runShellCard as HTMLElement).getByText('终端执行')).toBeInTheDocument();

    const editFileCard = screen.getByText('edit_file').closest('[data-slot="card"]');
    expect(within(editFileCard as HTMLElement).getByText('需审批写操作')).toBeInTheDocument();

    const grepCard = screen.getByText('grep_search').closest('[data-slot="card"]');
    expect(within(grepCard as HTMLElement).getByText('只读')).toBeInTheDocument();
  });

  it('切换 web_fetch 工具开关时同步联动 settings.webFetchEnabled', () => {
    render(<ToolsSection />);

    const webFetchSwitch = screen.getByLabelText('启用工具 web_fetch');
    expect(webFetchSwitch).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(webFetchSwitch);
    expect(useToolsStore.getState().disabled).toContain('web_fetch');
    expect(useSettingsStore.getState().webFetchEnabled).toBe(false);

    fireEvent.click(webFetchSwitch);
    expect(useToolsStore.getState().disabled).not.toContain('web_fetch');
    expect(useSettingsStore.getState().webFetchEnabled).toBe(true);
  });
});
