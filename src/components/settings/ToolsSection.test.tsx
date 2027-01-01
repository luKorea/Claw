import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ToolsSection } from '@/components/settings/ToolsSection';
import { getBrowserAgentSettings } from '@/lib/agi/browser-tools';
import { BUILTIN_TOOLS } from '@/lib/tools/builtin';
import { useSettingsStore } from '@/stores/settings';
import { DEFAULT_DISABLED_TOOLS, useToolsStore } from '@/stores/tools';

describe('ToolsSection', () => {
  beforeEach(() => {
    localStorage.clear();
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

  it('分组展示全部内置工具（含 Browser Agent）及对应风险徽章', () => {
    render(<ToolsSection />);

    const expectedEnabled =
      BUILTIN_TOOLS.length - DEFAULT_DISABLED_TOOLS.length;
    expect(
      screen.getByText(`${expectedEnabled} / ${BUILTIN_TOOLS.length} 已启用`),
    ).toBeInTheDocument();
    expect(screen.getByText('run_shell')).toBeInTheDocument();
    expect(screen.getByText('spawn_subagent')).toBeInTheDocument();
    expect(screen.getByText('kb_search')).toBeInTheDocument();
    expect(screen.getByText('edit_file')).toBeInTheDocument();
    expect(screen.getByText('browser_navigate')).toBeInTheDocument();

    const runShellCard = screen.getByText('run_shell').closest('[data-slot="card"]');
    expect(within(runShellCard as HTMLElement).getByText('终端执行')).toBeInTheDocument();

    const editFileCard = screen.getByText('edit_file').closest('[data-slot="card"]');
    expect(within(editFileCard as HTMLElement).getByText('需审批写操作')).toBeInTheDocument();

    const grepCard = screen.getByText('grep_search').closest('[data-slot="card"]');
    expect(within(grepCard as HTMLElement).getByText('只读')).toBeInTheDocument();
  });

  it('支持配置本机 Chrome / Edge 路径覆写与 localhost 访问白名单开关', () => {
    render(<ToolsSection />);

    const pathInput = screen.getByLabelText('浏览器可执行文件路径覆写（可选）');
    fireEvent.change(pathInput, {
      target: { value: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
    });
    fireEvent.blur(pathInput);
    expect(getBrowserAgentSettings().executablePath).toBe(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    );

    const localhostSwitch = screen.getByLabelText(
      '允许访问本机开发服务 (localhost / 127.0.0.1)',
    );
    expect(localhostSwitch).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(localhostSwitch);
    expect(localhostSwitch).toHaveAttribute('aria-checked', 'true');
    expect(getBrowserAgentSettings().allowLocalhost).toBe(true);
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

  it('展示 27 项内置工具（含 6 项 OS 桌面操控工具）及 Jarvis 沙箱状态卡与一键打开事件', () => {
    render(<ToolsSection />);

    expect(BUILTIN_TOOLS.length).toBe(27);
    expect(screen.getByText(/Claw 4\.0 内置 27 项自主工具/)).toBeInTheDocument();
    expect(screen.getByText('desktop_list_windows')).toBeInTheDocument();
    expect(screen.getByText('desktop_click')).toBeInTheDocument();

    const osCard = screen.getByTestId('os-computer-use-settings');
    expect(osCard).toHaveTextContent('OS 桌面操控沙箱');
    expect(osCard).toHaveTextContent('Keychain Access');

    const handler = vi.fn();
    window.addEventListener('claw:open-jarvis', handler);
    try {
      fireEvent.click(screen.getByTestId('open-jarvis-from-settings-btn'));
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('claw:open-jarvis', handler);
    }
  });
});
