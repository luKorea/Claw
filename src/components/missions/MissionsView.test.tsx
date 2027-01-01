import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MissionsView } from '@/components/missions/MissionsView';
import { MessageItem } from '@/components/chat/MessageItem';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import { resetSuperbrainFallbackForTest } from '@/lib/v4/superbrain';
import type {
  BrowserLiveFrame,
  Mission,
  MissionNode,
  MissionReflection,
  PendingMissionApproval,
} from '@/lib/agi/types';
import {
  resetCustomProvidersStoreForTest,
  useCustomProvidersStore,
} from '@/stores/customProviders';
import {
  MISSION_TEMPLATES,
  resetMissionsStoreForTest,
  useMissionsStore,
} from '@/stores/missions';
import {
  resetWorkstationStoreForTest,
  useWorkstationStore,
} from '@/stores/workstation';

function makeMission(overrides?: Partial<Mission>): Mission {
  const ts = 1_735_600_000_000;
  return {
    id: 'm_test_1',
    title: '实现支付风控看板',
    goal: '端到端设计并实现支付风控监控看板与单元测试',
    status: 'awaiting_plan',
    approvalMode: 'plan_first',
    maxSteps: 40,
    maxCostUsd: 3.0,
    stepsUsed: 6,
    costUsd: 0.42,
    workspaceId: null,
    summary: null,
    reflectionJson: null,
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  };
}

function makeNodes(missionId: string): MissionNode[] {
  return [
    {
      id: 'n_arch',
      missionId,
      seq: 0,
      title: '架构契约设计',
      description: '拆解核心数据契约与组件边界',
      role: 'architect',
      deps: [],
      status: 'completed',
      attempts: 1,
      inputJson: null,
      outputMarkdown: '### 架构设计结论\n已确定三栏架构与接口契约。',
      artifacts: [
        {
          id: 'art_md',
          kind: 'markdown',
          title: '架构说明书.md',
          content: '**核心接口**：`POST /api/risk/rules`',
          createdAt: 1,
        },
      ],
      toolLogs: [
        {
          id: 'tl_1',
          toolName: 'read_file',
          inputPreview: '{"path":"README.md"}',
          outputPreview: 'ok',
          ok: true,
          risk: 'low',
          timestamp: 1,
        },
      ],
      startedAt: 1,
      finishedAt: 2,
    },
    {
      id: 'n_code',
      missionId,
      seq: 1,
      title: '前端与接口实现',
      description: '完成风控规则表格与单测',
      role: 'coder',
      deps: ['n_arch'],
      status: 'running',
      attempts: 2,
      inputJson: null,
      outputMarkdown: '正在编写风控规则组件。',
      artifacts: [
        {
          id: 'art_diff',
          kind: 'diff',
          title: 'risk-panel.diff',
          content: '@@ -1,2 +1,3 @@\n-const limit = 10;\n+const limit = 40;',
          createdAt: 2,
        },
      ],
      toolLogs: [],
      startedAt: 2,
      finishedAt: null,
    },
    {
      id: 'n_dir',
      missionId,
      seq: 2,
      title: '品牌宣传成片导出',
      description: '通过长视频导演台输出 30 秒宣传片',
      role: 'director',
      deps: ['n_arch'],
      status: 'completed',
      attempts: 1,
      inputJson: null,
      outputMarkdown: '已完成 30 秒成片渲染。',
      artifacts: [
        {
          id: 'art_video',
          kind: 'video',
          title: 'promo-30s.mp4',
          url: 'https://example.com/promo-30s.mp4',
          createdAt: 3,
        },
      ],
      toolLogs: [],
      startedAt: 2,
      finishedAt: 3,
    },
  ];
}

describe('MissionsView (Claw v3.0 AGI Workstation)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetMissionsStoreForTest();
    resetCustomProvidersStoreForTest();
    resetWorkstationStoreForTest();
    useCustomProvidersStore.setState({ hydrated: true, providers: [] });
    useMissionsStore.setState({ hydrated: true });
  });

  it('渲染三栏工作站、3 个内置模板，支持通过弹窗和模板新建自主任务', async () => {
    const createMissionFromGoal = vi.fn().mockResolvedValue(makeMission());
    const createMissionFromTemplate = vi
      .fn()
      .mockResolvedValue(makeMission({ id: 'm_tpl', title: '全栈功能开发' }));
    useMissionsStore.setState({
      createMissionFromGoal,
      createMissionFromTemplate,
      refreshBrowserRuntime: vi.fn().mockResolvedValue({
        available: false,
        executablePath: null,
        browserName: null,
        version: null,
        activeSessionId: null,
        headless: true,
      }),
      initBrowserFrameListener: vi.fn().mockResolvedValue(() => {}),
    });

    render(<MissionsView />);

    expect(screen.getByTestId('missions-view')).toBeInTheDocument();
    expect(screen.getByTestId('missions-sidebar')).toBeInTheDocument();
    expect(screen.getByTestId('missions-inspector')).toBeInTheDocument();

    // 3 个内置高价值模板全部可见
    expect(MISSION_TEMPLATES).toHaveLength(3);
    expect(screen.getByTestId('mission-template-tpl-fullstack-feature')).toHaveTextContent(
      '全栈功能开发',
    );
    expect(screen.getByTestId('mission-template-tpl-competitor-research')).toHaveTextContent(
      '竞品深度调研',
    );
    expect(screen.getByTestId('mission-template-tpl-brand-promo-video')).toHaveTextContent(
      '30 秒品牌宣传长视频',
    );

    // 点击模板一键创建
    fireEvent.click(screen.getByTestId('mission-template-tpl-fullstack-feature'));
    await waitFor(() => {
      expect(createMissionFromTemplate).toHaveBeenCalledWith(
        'tpl-fullstack-feature',
        expect.objectContaining({ workspaceId: null }),
      );
    });

    // 通过 `+ 新建自主任务` 弹窗创建任务
    fireEvent.click(screen.getByTestId('new-mission-button'));
    fireEvent.change(screen.getByLabelText('任务标题'), {
      target: { value: '自动调研竞品定价' },
    });
    fireEvent.change(screen.getByLabelText('任务目标与验收要求'), {
      target: { value: '调研 5 款竞品并生成对比矩阵' },
    });
    fireEvent.click(screen.getByTestId('confirm-create-mission-btn'));

    await waitFor(() => {
      expect(createMissionFromGoal).toHaveBeenCalledWith(
        expect.objectContaining({
          title: '自动调研竞品定价',
          goal: '调研 5 款竞品并生成对比矩阵',
          approvalMode: 'guard_risky',
          maxSteps: 40,
          maxCostUsd: 3,
        }),
      );
    });
  });

  it('展示 DAG 拓扑图、点击节点在右侧检查器预览 Markdown / Diff / Video 产物，并支持熔断与审批操作', async () => {
    const mission = makeMission({ status: 'awaiting_plan' });
    const nodes = makeNodes(mission.id);
    const approvePlanAndStart = vi.fn().mockResolvedValue(undefined);
    const resolveMissionApproval = vi.fn();

    const approval: PendingMissionApproval = {
      id: 'appr_1',
      missionId: mission.id,
      nodeId: 'n_code',
      nodeTitle: '前端与接口实现',
      role: 'coder',
      kind: 'tool',
      toolName: 'run_shell',
      risk: 'high',
      title: '允许执行测试命令',
      reason: '需要运行 pnpm test:run 校验改动',
      preview: 'pnpm test:run',
      createdAt: 10,
    };

    useMissionsStore.setState({
      missions: [mission],
      nodesByMissionId: { [mission.id]: nodes },
      activeMissionId: mission.id,
      selectedNodeId: 'n_arch',
      pendingApprovals: [approval],
      approvePlanAndStart,
      resolveMissionApproval,
      refreshBrowserRuntime: vi.fn().mockResolvedValue({
        available: true,
        executablePath: '/Applications/Google Chrome.app',
        browserName: 'Google Chrome',
        version: null,
        activeSessionId: null,
        headless: true,
      }),
      initBrowserFrameListener: vi.fn().mockResolvedValue(() => {}),
    });

    render(<MissionsView />);

    // 进度与步数/费用熔断栏
    expect(screen.getByTestId('circuit-breaker-steps')).toHaveTextContent('6/40');
    expect(screen.getByTestId('circuit-breaker-cost')).toHaveTextContent('$0.42/$3.00');

    // DAG 节点与边渲染
    expect(screen.getByTestId('mission-dag-graph')).toBeInTheDocument();
    expect(screen.getByTestId('dag-node-n_arch')).toBeInTheDocument();
    expect(screen.getByTestId('dag-node-n_code')).toBeInTheDocument();
    expect(screen.getByTestId('dag-edge-n_arch->n_code')).toBeInTheDocument();

    // 默认选中 n_arch -> Markdown 产物预览
    expect(screen.getByTestId('mission-artifact-art_md')).toHaveTextContent(
      '架构说明书.md',
    );

    // 点击 n_code -> Diff 产物预览
    fireEvent.click(screen.getByTestId('dag-node-n_code'));
    expect(screen.getByTestId('mission-artifact-art_diff')).toHaveTextContent(
      '+const limit = 40;',
    );

    // 点击 n_dir -> Video 产物预览
    fireEvent.click(screen.getByTestId('dag-node-n_dir'));
    const videoEl = screen.getByTestId('artifact-video-art_video');
    expect(videoEl).toHaveAttribute('src', 'https://example.com/promo-30s.mp4');

    // 审批确认卡：批准继续
    const approvalCard = screen.getByTestId('mission-approval-card');
    expect(approvalCard).toHaveTextContent('允许执行测试命令');
    fireEvent.click(within(approvalCard).getByRole('button', { name: '批准继续' }));
    expect(resolveMissionApproval).toHaveBeenCalledWith('appr_1', 'approve');

    // 批准并开始计划
    fireEvent.click(screen.getByTestId('mission-approve-start-btn'));
    expect(approvePlanAndStart).toHaveBeenCalledWith(mission.id);
  });

  it('切换到 Swarm 5 角色泳道支持实时日志、在线编辑、重试与跳过节点', async () => {
    const mission = makeMission({ status: 'running' });
    const nodes = makeNodes(mission.id);
    const editMissionNode = vi.fn().mockResolvedValue(nodes[1]);
    const retryMissionNode = vi.fn().mockResolvedValue(undefined);
    const skipMissionNode = vi.fn().mockResolvedValue(undefined);

    useMissionsStore.setState({
      missions: [mission],
      nodesByMissionId: { [mission.id]: nodes },
      activeMissionId: mission.id,
      runningMissionIds: [mission.id],
      logsByMissionId: {
        [mission.id]: [
          {
            id: 'log_1',
            missionId: mission.id,
            nodeId: 'n_code',
            role: 'coder',
            level: 'tool',
            message: 'edit_file src/risk.ts OK',
            timestamp: Date.now(),
          },
        ],
      },
      editMissionNode,
      retryMissionNode,
      skipMissionNode,
      refreshBrowserRuntime: vi.fn().mockResolvedValue({
        available: false,
        executablePath: null,
        browserName: null,
        version: null,
        activeSessionId: null,
        headless: true,
      }),
      initBrowserFrameListener: vi.fn().mockResolvedValue(() => {}),
    });

    render(<MissionsView />);

    fireEvent.click(screen.getByTestId('tab-swarm'));

    // 5 条角色泳道全部展示
    expect(screen.getByTestId('swarm-lane-architect')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-lane-researcher')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-lane-coder')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-lane-reviewer')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-lane-director')).toBeInTheDocument();

    // Coder 泳道展示实时节点日志
    expect(screen.getByTestId('swarm-lane-coder')).toHaveTextContent(
      'edit_file src/risk.ts OK',
    );

    // 编辑 architect 节点指令
    const archCard = screen.getByTestId('swarm-node-n_arch');
    fireEvent.click(within(archCard).getByRole('button', { name: /编辑指令/ }));
    fireEvent.change(within(archCard).getByLabelText('节点标题'), {
      target: { value: '架构契约与安全边界' },
    });
    fireEvent.click(within(archCard).getByRole('button', { name: '保存指令' }));

    await waitFor(() => {
      expect(editMissionNode).toHaveBeenCalledWith(mission.id, 'n_arch', {
        title: '架构契约与安全边界',
        description: '拆解核心数据契约与组件边界',
      });
    });

    // 重试已完成节点
    fireEvent.click(within(archCard).getByRole('button', { name: /重试节点/ }));
    expect(retryMissionNode).toHaveBeenCalledWith(mission.id, 'n_arch');
  });

  it('BrowserLivePane 展示实时截屏并响应刷新/关闭，EvolutionDrawer 支持勾选记忆、编辑 SKILL.md 并一键提交', async () => {
    const mission = makeMission({ status: 'completed' });
    const nodes = makeNodes(mission.id);
    const captureBrowserFrame = vi.fn().mockResolvedValue(null);
    const closeBrowserSession = vi.fn().mockResolvedValue(undefined);
    const commitActiveReflection = vi.fn().mockResolvedValue({
      savedMemories: 1,
      savedSkills: 1,
      errors: [],
    });

    const liveFrame: BrowserLiveFrame = {
      sessionId: 'cdp_1',
      url: 'https://docs.example.com/pricing',
      title: 'Pricing Plans',
      imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      headless: false,
      capturedAt: Date.now(),
    };

    const reflection: MissionReflection = {
      missionId: mission.id,
      sourceTitle: mission.title,
      summary: '本次任务验证了三栏工作台与 CDP 采集链路。',
      lessonsLearned: ['优先在提交前执行单测与类型检查'],
      memoryCandidates: [
        {
          id: 'mem_1',
          content: '支付模块统一采用分（整数）存储金额',
          category: 'decision',
          scope: 'workspace',
          rationale: '避免浮点误差',
          selected: true,
        },
      ],
      skillCandidates: [
        {
          id: 'sk_1',
          name: 'risk-dashboard-delivery',
          description: '风控看板标准化交付流程',
          triggerWhen: '当需要构建风控看板时',
          steps: ['定义契约', '编写单测'],
          skillMarkdown: '---\nname: risk-dashboard-delivery\n---\n# 步骤\n1. 定义契约',
          scope: 'workspace',
          selected: true,
        },
      ],
      generatedAt: Date.now(),
      modelUsed: 'claude-sonnet-4-6',
    };

    useMissionsStore.setState({
      missions: [mission],
      nodesByMissionId: { [mission.id]: nodes },
      activeMissionId: mission.id,
      browserLiveFrame: liveFrame,
      reflectionDrawerOpen: false,
      activeReflection: reflection,
      captureBrowserFrame,
      closeBrowserSession,
      commitActiveReflection,
      openReflectionForMission: vi.fn().mockImplementation(async () => {
        useMissionsStore.setState({
          reflectionDrawerOpen: true,
          activeReflection: reflection,
        });
        return reflection;
      }),
      refreshBrowserRuntime: vi.fn().mockResolvedValue({
        available: true,
        executablePath: '/Applications/Google Chrome.app',
        browserName: 'Google Chrome',
        version: null,
        activeSessionId: 'cdp_1',
        headless: false,
      }),
      initBrowserFrameListener: vi.fn().mockResolvedValue(() => {}),
    });

    render(<MissionsView />);

    // 已完成任务的主按钮文案显示「重新执行」
    expect(screen.getByTestId('mission-start-btn')).toHaveTextContent('重新执行');

    // BrowserLivePane 展示实时截屏、URL 与可视窗口标识
    const browserPane = screen.getByTestId('browser-live-pane');
    expect(within(browserPane).getByTestId('browser-live-screenshot')).toHaveAttribute(
      'src',
      liveFrame.imageDataUrl,
    );
    expect(within(browserPane).getByTestId('browser-mode-badge')).toHaveTextContent(
      '可视窗口',
    );
    expect(browserPane).toHaveTextContent('https://docs.example.com/pricing');

    fireEvent.click(within(browserPane).getByRole('button', { name: '刷新截屏' }));
    expect(captureBrowserFrame).toHaveBeenCalledTimes(1);

    fireEvent.click(within(browserPane).getByRole('button', { name: '关闭浏览器' }));
    expect(closeBrowserSession).toHaveBeenCalledTimes(1);

    // 点击「提炼经验 / 自我进化」打开 EvolutionDrawer
    fireEvent.click(screen.getByTestId('mission-reflect-btn'));

    // EvolutionDrawer 展示候选记忆与可编辑 SKILL.md 并一键写入
    const drawer = await screen.findByTestId('evolution-drawer');
    expect(drawer).toHaveTextContent('本次任务验证了三栏工作台与 CDP 采集链路。');
    expect(within(drawer).getByTestId('evolution-memory-mem_1')).toBeInTheDocument();

    // 切到 SKILL.md 标签页修改内容
    const skillsTab = within(drawer).getByRole('tab', { name: /候选 SKILL\.md/ });
    fireEvent.mouseDown(skillsTab);
    fireEvent.click(skillsTab);
    const skillEditor = await within(drawer).findByLabelText(
      'SKILL.md risk-dashboard-delivery',
    );
    fireEvent.change(skillEditor, {
      target: {
        value: '---\nname: risk-dashboard-delivery\n---\n# 更新后的步骤',
      },
    });
    expect(
      useMissionsStore.getState().activeReflection?.skillCandidates[0]?.skillMarkdown,
    ).toContain('# 更新后的步骤');

    // 提交已勾选条目
    await act(async () => {
      fireEvent.click(within(drawer).getByRole('button', { name: /一键写入已勾选/ }));
    });
    expect(commitActiveReflection).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('evolution-commit-feedback')).toHaveTextContent(
      '已写入 1 条记忆与 1 个本地 Skill',
    );
  });

  it('对话消息「升级为自主任务」按钮创建任务并自动切换至 AGI 任务台', async () => {
    const createMissionFromGoal = vi.fn().mockResolvedValue(makeMission());
    useMissionsStore.setState({ createMissionFromGoal });

    render(
      <MessageItem
        message={{
          id: 'msg_upgrade_1',
          role: 'assistant',
          content: [{ type: 'text', text: '把当前架构演进为多 Agent 自主任务台' }],
          createdAt: 1,
        }}
      />,
    );

    fireEvent.click(screen.getByTestId('message-upgrade-mission-button'));

    await waitFor(() => {
      expect(useWorkstationStore.getState().activeNavView).toBe('missions');
      expect(createMissionFromGoal).toHaveBeenCalledWith(
        expect.objectContaining({
          goal: '把当前架构演进为多 Agent 自主任务台',
        }),
      );
    });
  });

  it('Claw v4.0: 支持切换 Worktree 沙箱与回放与评测标签页并执行沙箱 Diff / 多模型评测矩阵', async () => {
    setBrowserFallbackOverrideForTest(true);
    resetSuperbrainFallbackForTest();
    try {
      const mission = makeMission({ status: 'completed' });
      const nodes = makeNodes(mission.id);

      useMissionsStore.setState({
        missions: [mission],
        nodesByMissionId: { [mission.id]: nodes },
        activeMissionId: mission.id,
        refreshBrowserRuntime: vi.fn().mockResolvedValue({
          available: false,
          executablePath: null,
          browserName: null,
          version: null,
          activeSessionId: null,
          headless: true,
        }),
        initBrowserFrameListener: vi.fn().mockResolvedValue(() => {}),
      });

      render(<MissionsView />);

      // Switch to Worktree Sandbox tab
      const worktreeTab = screen.getByTestId('tab-worktree');
      expect(worktreeTab).toHaveTextContent('Worktree 沙箱');
      fireEvent.click(worktreeTab);

      expect(await screen.findByTestId('worktree-diff-panel')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('worktree-create-btn'));
      await waitFor(() => {
        expect(screen.getByTestId('worktree-diff-viewer')).toHaveTextContent(
          'claw/n_code-',
        );
      });

      // Switch to Replay & Eval Lab tab
      const evalTab = screen.getByTestId('tab-eval');
      expect(evalTab).toHaveTextContent('回放与评测');
      fireEvent.click(evalTab);

      expect(await screen.findByTestId('eval-replay-lab')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('eval-run-matrix-btn'));
      await waitFor(() => {
        expect(screen.getByTestId('eval-replay-lab')).toHaveTextContent('Pareto Optimal');
      });
    } finally {
      setBrowserFallbackOverrideForTest(null);
    }
  });
});
