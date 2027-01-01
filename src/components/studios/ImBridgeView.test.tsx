import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ImBridgeView } from '@/components/studios/ImBridgeView';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import { resetImBridgeFallbackForTest } from '@/lib/v4/im-bridge';
import { useImBridgeStore } from '@/stores/v4Workstation';

describe('ImBridgeView (Pillar 2 7x24 Event Triggers & IM Remote Bridge)', () => {
  beforeEach(() => {
    localStorage.clear();
    setBrowserFallbackOverrideForTest(true);
    resetImBridgeFallbackForTest();
    useImBridgeStore.setState({
      loading: false,
      error: null,
      channels: [],
      triggers: [],
      approvals: [],
      lastTestResult: null,
      lastTriggerRun: null,
    });
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
  });

  it('渲染零公网 IM 通道并支持连通测试与启停切换', async () => {
    render(<ImBridgeView />);

    expect(screen.getByTestId('im-bridge-view')).toBeInTheDocument();

    // Demo Feishu channel hydrated
    const feishuCard = await screen.findByTestId('im-channel-card-im_feishu_demo');
    expect(feishuCard).toHaveTextContent('oc_prod_alert_01');

    // Run connectivity test
    fireEvent.click(within(feishuCard).getByRole('button', { name: '连通测试' }));
    expect(await screen.findByTestId('im-test-result')).toHaveTextContent('feishu');

    // Stop then reconnect
    fireEvent.click(within(feishuCard).getByRole('button', { name: '停止' }));
    await waitFor(() => {
      expect(feishuCard).toHaveTextContent('stopped');
    });

    fireEvent.click(within(feishuCard).getByRole('button', { name: '启动连接' }));
    await waitFor(() => {
      expect(feishuCard).toHaveTextContent('connected');
    });
  });

  it('支持切换事件触发器标签页执行 Run Now，并在待审批队列中批准高危操作', async () => {
    render(<ImBridgeView />);

    await screen.findByTestId('im-channel-card-im_feishu_demo');

    // Event Triggers tab -> Run Now
    fireEvent.click(screen.getByTestId('tab-im-triggers'));
    const runNowBtn = await screen.findByTestId('trigger-run-now-trg_web_diff_1');
    fireEvent.click(runNowBtn);
    expect(await screen.findByTestId('im-trigger-run-result')).toBeInTheDocument();

    // Pending Approvals tab -> Approve
    fireEvent.click(screen.getByTestId('tab-im-approvals'));
    const approveBtn = await screen.findByTestId('im-approval-approve-appr_im_01');
    fireEvent.click(approveBtn);

    await waitFor(() => {
      expect(
        useImBridgeStore
          .getState()
          .approvals.find((a) => a.id === 'appr_im_01')?.status,
      ).toBe('approved');
    });
  });
});
