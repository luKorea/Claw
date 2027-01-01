import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EcosystemHubView } from '@/components/studios/EcosystemHubView';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import { resetEcosystemFallbackForTest } from '@/lib/v4/ecosystem';
import { useEcosystemStore } from '@/stores/v4Workstation';

describe('EcosystemHubView (Pillar 3 Remote MCP 2025 + Marketplace + Local Daemon)', () => {
  beforeEach(() => {
    localStorage.clear();
    setBrowserFallbackOverrideForTest(true);
    resetEcosystemFallbackForTest();
    useEcosystemStore.setState({
      loading: false,
      error: null,
      oauthStatuses: {},
      discoveredTools: {},
      lastConnectResult: null,
      sources: [],
      catalog: [],
      installedItemIds: [],
      daemonStatus: null,
      daemonTokens: [],
      lastCreatedToken: null,
    });
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
  });

  it('Tab 1: 展示 7 个 Remote MCP 2025 预设并支持 OAuth 2.1 PKCE 授权/撤销与工具探测', async () => {
    render(<EcosystemHubView />);

    expect(screen.getByTestId('ecosystem-hub-view')).toBeInTheDocument();

    const githubCard = await screen.findByTestId('mcp-preset-preset_github');
    expect(githubCard).toHaveTextContent('GitHub MCP');
    expect(screen.getByTestId('mcp-preset-preset_context7')).toBeInTheDocument();

    // OAuth 2.1 PKCE Connect -> becomes connected -> Revoke (on Notion preset)
    fireEvent.click(screen.getByTestId('mcp-oauth-connect-preset_notion'));
    expect(
      await screen.findByTestId('mcp-oauth-revoke-preset_notion'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('mcp-oauth-revoke-preset_notion'));
    expect(
      await screen.findByTestId('mcp-oauth-connect-preset_notion'),
    ).toBeInTheDocument();

    // Test & Discover tools
    fireEvent.click(screen.getByTestId('mcp-test-preset_context7'));
    expect(await screen.findByTestId('mcp-connect-result')).toHaveTextContent('Context7');
  });

  it('Tab 2 & Tab 3: GitHub 市场安全 Diff 审查安装 + 本机 127.0.0.1 Daemon 启停与 Token 生成', async () => {
    render(<EcosystemHubView />);

    // Tab 2: Marketplace + Pre-Install Security Diff Modal (risky item highlights findings)
    fireEvent.click(screen.getByTestId('tab-eco-market'));
    const previewBtn = await screen.findByTestId('catalog-preview-cat_risky_script');
    fireEvent.click(previewBtn);

    const modal = await screen.findByTestId('ecosystem-security-diff-modal');
    expect(modal).toHaveTextContent('安装前安全 Diff 审查');
    fireEvent.click(within(modal).getByTestId('ecosystem-confirm-install-btn'));

    await waitFor(() => {
      expect(useEcosystemStore.getState().installedItemIds).toContain(
        'cat_risky_script',
      );
    });

    // Tab 3: Local Daemon Start/Stop + Scoped Bearer Token + CLI snippet
    fireEvent.click(screen.getByTestId('tab-eco-daemon'));
    const statusCard = await screen.findByTestId('daemon-status-card');
    expect(statusCard).toHaveTextContent('127.0.0.1');

    fireEvent.click(screen.getByTestId('daemon-start-btn'));
    expect(await screen.findByTestId('daemon-stop-btn')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('daemon-create-token-btn'));
    const tokenBanner = await screen.findByTestId('daemon-new-token-banner');
    expect(tokenBanner).toHaveTextContent('claw_');
    expect(screen.getByTestId('claw-cli-snippet')).toHaveTextContent('claw-cli.mjs');
  });
});
