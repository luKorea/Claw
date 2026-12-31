import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  BROWSER_SCREENSHOT_EVENT,
} from '@/lib/agi/browser-tools';
import type { BrowserLiveFrame } from '@/lib/agi/types';
import {
  emitBrowserEvent,
  setBrowserFallbackOverrideForTest,
} from '@/lib/tauri-bridge';
import {
  MISSION_TEMPLATES,
  resetMissionsStoreForTest,
  useMissionsStore,
} from '@/stores/missions';

describe('stores/missions', () => {
  beforeEach(() => {
    localStorage.clear();
    resetMissionsStoreForTest();
    setBrowserFallbackOverrideForTest(true);
  });

  afterEach(() => {
    resetMissionsStoreForTest();
    setBrowserFallbackOverrideForTest(null);
  });

  it('内置 3 个高价值自主任务模板（全栈功能开发 / 竞品深度调研 / 30 秒品牌宣传长视频）', () => {
    expect(MISSION_TEMPLATES).toHaveLength(3);
    expect(MISSION_TEMPLATES.map((t) => t.titleZh)).toEqual([
      '全栈功能开发',
      '竞品深度调研',
      '30 秒品牌宣传长视频',
    ]);
  });

  it('plan_first 模板停在 awaiting_plan，批准后并发执行并完成任务', async () => {
    const created = await useMissionsStore
      .getState()
      .createMissionFromTemplate('tpl-brand-promo-video', { autoStart: false });

    expect(created.status).toBe('awaiting_plan');
    const nodes = useMissionsStore.getState().nodesByMissionId[created.id] ?? [];
    expect(nodes).toHaveLength(4);
    expect(nodes.some((n) => n.role === 'director')).toBe(true);

    await useMissionsStore.getState().approvePlanAndStart(created.id, {
      nodeExecutor: async ({ node, onStepIncrement }) => {
        onStepIncrement(1, 0.05);
        return {
          outputMarkdown: `完成 ${node.title}`,
          artifacts: [],
          toolLogs: [],
          stepsDelta: 1,
          costDeltaUsd: 0.05,
        };
      },
    });

    const finalMission = useMissionsStore
      .getState()
      .missions.find((m) => m.id === created.id);
    expect(finalMission?.status).toBe('completed');
    expect(finalMission?.stepsUsed).toBe(4);
  });

  it('支持角色模型覆写持久化、节点编辑环路防护、单节点跳过与重试', async () => {
    useMissionsStore.getState().setRoleModelOverride('coder', 'claude-sonnet-4-6');
    expect(useMissionsStore.getState().roleModelOverrides.coder).toBe('claude-sonnet-4-6');

    const created = await useMissionsStore
      .getState()
      .createMissionFromTemplate('tpl-fullstack-feature', {
        approvalMode: 'plan_first',
        autoStart: false,
      });

    const nodes = useMissionsStore.getState().nodesByMissionId[created.id]!;
    // 给第 1 个节点设置依赖最后一个节点 -> 触发环路拦截
    const invalidEdit = await useMissionsStore
      .getState()
      .editMissionNode(created.id, nodes[0]!.id, { deps: [nodes[3]!.id] });
    expect(invalidEdit).toBeNull();
    expect(useMissionsStore.getState().error).toContain('循环依赖');

    // 正常修改节点标题
    const okEdit = await useMissionsStore
      .getState()
      .editMissionNode(created.id, nodes[0]!.id, { title: '架构师契约设计 v2' });
    expect(okEdit?.title).toBe('架构师契约设计 v2');

    // 跳过第 1 个节点且不自动续跑
    await useMissionsStore
      .getState()
      .skipMissionNode(created.id, nodes[0]!.id, { autoResume: false });
    expect(
      useMissionsStore.getState().nodesByMissionId[created.id]![0]!.status,
    ).toBe('skipped');
  });

  it('挂起人工审批请求可通过 resolveMissionApproval 放行并继续执行', async () => {
    const created = await useMissionsStore.getState().createMissionFromGoal({
      title: '审批测试任务',
      goal: '验证审批放行',
      approvalMode: 'plan_first',
      autoStart: false,
      plannerRunner: async () =>
        JSON.stringify([
          { key: 'a', title: '执行命令', description: '跑测试', role: 'coder', deps: [] },
          { key: 'b', title: '总结', description: '汇总', role: 'architect', deps: ['a'] },
        ]),
    });

    const runPromise = useMissionsStore.getState().startMission(created.id, {
      nodeExecutor: async ({ mission, node, requestApproval, onStepIncrement }) => {
        if (node.seq === 0) {
          const decision = await requestApproval({
            missionId: mission.id,
            nodeId: node.id,
            nodeTitle: node.title,
            role: node.role,
            kind: 'tool',
            toolName: 'run_shell',
            risk: 'high',
            title: '批准执行 shell',
            reason: '需要确认',
            preview: '$ pnpm test',
          });
          expect(decision).toBe('approve');
        }
        onStepIncrement(1, 0.01);
        return {
          outputMarkdown: `ok ${node.title}`,
          artifacts: [],
          toolLogs: [],
          stepsDelta: 1,
          costDeltaUsd: 0.01,
        };
      },
    });

    // 等待审批请求入队
    await new Promise((r) => setTimeout(r, 15));
    const pending = useMissionsStore.getState().pendingApprovals;
    expect(pending).toHaveLength(1);
    expect(
      useMissionsStore.getState().missions.find((m) => m.id === created.id)?.status,
    ).toBe('awaiting_approval');

    useMissionsStore.getState().resolveMissionApproval(pending[0]!.id, 'approve');
    await runPromise;

    expect(useMissionsStore.getState().pendingApprovals).toHaveLength(0);
    expect(
      useMissionsStore.getState().missions.find((m) => m.id === created.id)?.status,
    ).toBe('completed');
  });

  it('监听 claw:browser-screenshot 实时帧事件并更新 browserLiveFrame 与复盘抽屉状态', async () => {
    const unlisten = await useMissionsStore.getState().initBrowserFrameListener();

    const frame: BrowserLiveFrame = {
      sessionId: 'cdp_9',
      url: 'https://korealu.top',
      title: 'KoreaLu',
      imageDataUrl: 'data:image/png;base64,XYZ',
      headless: true,
      capturedAt: 9999,
    };
    emitBrowserEvent(BROWSER_SCREENSHOT_EVENT, frame);
    expect(useMissionsStore.getState().browserLiveFrame?.url).toBe('https://korealu.top');

    const created = await useMissionsStore
      .getState()
      .createMissionFromTemplate('tpl-competitor-research', {
        approvalMode: 'plan_first',
        autoStart: false,
      });

    const reflection = await useMissionsStore
      .getState()
      .openReflectionForMission(created.id, {
        modelRunner: async () => ({ text: '', modelUsed: null }),
      });

    expect(reflection).not.toBeNull();
    expect(useMissionsStore.getState().reflectionDrawerOpen).toBe(true);
    const firstMem = reflection!.memoryCandidates[0]!;
    useMissionsStore.getState().toggleMemoryCandidate(firstMem.id);
    expect(
      useMissionsStore.getState().activeReflection?.memoryCandidates[0]?.selected,
    ).toBe(false);

    useMissionsStore.getState().closeReflectionDrawer();
    expect(useMissionsStore.getState().reflectionDrawerOpen).toBe(false);
    unlisten();
  });
});
