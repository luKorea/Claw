import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getVersion } from '@tauri-apps/api/app';

import { AboutTab } from '@/components/settings/AboutTab';
import {
  exportDiagnosticsBundle,
  openLogsDirectory,
} from '@/lib/diagnostics';
import { openExternalUrl } from '@/lib/external-links';
import { checkForUpdate, type AvailableUpdate } from '@/lib/updater';

const mockedGetVersion = vi.mocked(getVersion);
const mockedCheckForUpdate = vi.mocked(checkForUpdate);
const mockedOpenExternalUrl = vi.mocked(openExternalUrl);
const mockedExportDiagnostics = vi.mocked(exportDiagnosticsBundle);
const mockedOpenLogsDirectory = vi.mocked(openLogsDirectory);

vi.mock('@/lib/updater', async () => {
  return {
    CLAW_RELEASES_DOWNLOAD_URL: 'https://korealu.top/claw-releases/',
    checkForUpdate: vi.fn(),
  };
});

vi.mock('@/lib/external-links', () => ({
  openExternalUrl: vi.fn(),
}));

vi.mock('@/lib/diagnostics', () => ({
  exportDiagnosticsBundle: vi.fn(),
  openLogsDirectory: vi.fn(),
}));

function makeUpdate(): AvailableUpdate {
  return {
    version: '0.2.0',
    date: null,
    body: null,
    raw: {
      version: '0.2.0',
      downloadAndInstall: vi.fn(),
    },
  };
}

describe('AboutTab', () => {
  beforeEach(() => {
    mockedGetVersion.mockReset();
    mockedGetVersion.mockResolvedValue('0.1.2');
    mockedCheckForUpdate.mockReset();
    mockedCheckForUpdate.mockResolvedValue({
      status: 'not-available',
      message: '已是最新版本。',
    });
    mockedOpenExternalUrl.mockReset();
    mockedOpenExternalUrl.mockResolvedValue(undefined);
    mockedExportDiagnostics.mockReset();
    mockedExportDiagnostics.mockResolvedValue({
      path: '/Users/demo/Downloads/claw-diagnostics-20261230.log',
      lineCount: 142,
      redactedSecrets: 4,
      sizeBytes: 12800,
    });
    mockedOpenLogsDirectory.mockReset();
    mockedOpenLogsDirectory.mockResolvedValue('/Users/demo/Library/Logs/Claw');
  });

  it('关于页展示 Claw logo 资源', async () => {
    render(<AboutTab />);

    expect(await screen.findByText(/v0\.1\.2/)).toBeInTheDocument();
    expect(screen.getByAltText('Claw')).toHaveAttribute(
      'src',
      '/brand/final/claw-ui-mark.svg',
    );
  });

  it('关于页版本号读取 Tauri 应用版本', async () => {
    mockedGetVersion.mockResolvedValueOnce('1.2.3');

    render(<AboutTab />);

    expect(await screen.findByText(/v1\.2\.3/)).toBeInTheDocument();
    expect(mockedGetVersion).toHaveBeenCalledTimes(1);
  });

  it('在非 Tauri 浏览器预览环境下回退显示默认版本号 v2.1.2', async () => {
    mockedGetVersion.mockRejectedValueOnce(new Error('not in tauri'));

    render(<AboutTab />);

    expect(await screen.findByText(/v2\.1\.2/)).toBeInTheDocument();
  });

  it('手动检查无更新时展示已是最新版本', async () => {
    render(<AboutTab />);

    fireEvent.click(screen.getByRole('button', { name: /检查更新/ }));

    expect(await screen.findByText('已是最新版本。')).toBeInTheDocument();
    expect(mockedCheckForUpdate).toHaveBeenCalledWith({ silent: false });
  });

  it('手动检查发现新版本时通知父组件', async () => {
    const update = makeUpdate();
    const onUpdateAvailable = vi.fn();
    mockedCheckForUpdate.mockResolvedValueOnce({
      status: 'available',
      update,
    });

    render(<AboutTab onUpdateAvailable={onUpdateAvailable} />);
    fireEvent.click(screen.getByRole('button', { name: /检查更新/ }));

    expect(await screen.findByText('发现新版本 v0.2.0')).toBeInTheDocument();
    expect(onUpdateAvailable).toHaveBeenCalledWith(update);
  });

  it('手动检查失败时展示错误文案', async () => {
    mockedCheckForUpdate.mockResolvedValueOnce({
      status: 'error',
      message: 'network down',
    });

    render(<AboutTab />);
    fireEvent.click(screen.getByRole('button', { name: /检查更新/ }));

    await waitFor(() => expect(screen.getByText('network down')).toBeInTheDocument());
    expect(screen.getByText('network down')).toHaveClass('text-destructive');
  });

  it('点击开源仓库链接通过 openExternalUrl 在系统浏览器中打开', async () => {
    render(<AboutTab />);

    const repoLink = screen.getByRole('link', {
      name: /https:\/\/github\.com\/luKorea\/Claw/,
    });
    fireEvent.click(repoLink);

    expect(mockedOpenExternalUrl).toHaveBeenCalledWith(
      'https://github.com/luKorea/Claw',
    );
  });

  it('诊断与支持卡片支持一键导出脱敏诊断包、打开日志目录与反馈问题', async () => {
    render(<AboutTab />);

    expect(screen.getByTestId('diagnostics-card')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '导出脱敏诊断包' }));
    const successBanner = await screen.findByTestId('diagnostics-export-success');
    expect(successBanner).toHaveTextContent('claw-diagnostics-20261230.log');
    expect(successBanner).toHaveTextContent('已自动脱敏 4 处敏感凭据');
    expect(mockedExportDiagnostics).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '打开日志目录' }));
    await waitFor(() => expect(mockedOpenLogsDirectory).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /反馈问题/ }));
    expect(mockedOpenExternalUrl).toHaveBeenCalledWith(
      'https://github.com/luKorea/Claw/issues/new',
    );
  });

  it('导出脱敏诊断包失败时展示清晰错误告警', async () => {
    mockedExportDiagnostics.mockRejectedValueOnce(new Error('磁盘空间不足'));

    render(<AboutTab />);
    fireEvent.click(screen.getByRole('button', { name: '导出脱敏诊断包' }));

    const errBox = await screen.findByTestId('diagnostics-error');
    expect(errBox).toHaveTextContent('磁盘空间不足');
  });
});
