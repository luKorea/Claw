import { describe, expect, it, vi } from 'vitest';

import {
  checkCircuitBreaker,
  planMissionNodes,
  runMissionSchedule,
  selectReadyMissionNodes,
  shouldInterceptMissionAction,
  validateMissionDag,
  type MissionNodeExecutor,
} from '@/lib/agi/mission-runner';
import type { Mission, MissionNode } from '@/lib/agi/types';

function makeMission(overrides: Partial<Mission> = {}): Mission {
  return {
    id: 'mis_test',
    title: '测试任务',
    goal: '完成测试目标',
    status: 'running',
    approvalMode: 'guard_risky',
    maxSteps: 20,
    maxCostUsd: 3.0,
    stepsUsed: 0,
    costUsd: 0,
    workspaceId: null,
    summary: null,
    reflectionJson: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeNode(
  id: string,
  seq: number,
  deps: string[] = [],
  overrides: Partial<MissionNode> = {},
): MissionNode {
  return {
    id,
    missionId: 'mis_test',
    seq,
    title: `Node ${id}`,
    description: `Run ${id}`,
    role: 'coder',
    deps,
    status: 'pending',
    attempts: 0,
    inputJson: null,
    outputMarkdown: null,
    artifacts: [],
    toolLogs: [],
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

describe('lib/agi/mission-runner', () => {
  describe('validateMissionDag', () => {
    it('校验无环菱形 DAG 并返回合法拓扑序', () => {
      const nodes = [
        makeNode('n1', 0, []),
        makeNode('n2', 1, ['n1']),
        makeNode('n3', 2, ['n1']),
        makeNode('n4', 3, ['n2', 'n3']),
      ];
      const res = validateMissionDag(nodes);
      expect(res.valid).toBe(true);
      expect(res.order).toEqual(['n1', 'n2', 'n3', 'n4']);
      expect(res.cycleNodeIds).toEqual([]);
      expect(res.missingDeps).toEqual([]);
    });

    it('拦截循环依赖并返回环路节点 ID', () => {
      const nodes = [
        makeNode('a', 0, ['b']),
        makeNode('b', 1, ['c']),
        makeNode('c', 2, ['a']),
      ];
      const res = validateMissionDag(nodes);
      expect(res.valid).toBe(false);
      expect(res.cycleNodeIds).toEqual(['a', 'b', 'c']);
      expect(res.error).toContain('循环依赖');
    });

    it('拦截自环与缺失前置依赖', () => {
      const selfLoop = validateMissionDag([makeNode('a', 0, ['a'])]);
      expect(selfLoop.valid).toBe(false);
      expect(selfLoop.cycleNodeIds).toEqual(['a']);

      const missing = validateMissionDag([makeNode('a', 0, ['ghost'])]);
      expect(missing.valid).toBe(false);
      expect(missing.missingDeps).toEqual([{ nodeId: 'a', depId: 'ghost' }]);
    });
  });

  describe('planMissionNodes', () => {
    it('解析 LLM 输出的 2-8 个无环节点并映射 deps key 到真实节点 ID', async () => {
      const planned = await planMissionNodes('mis_1', '开发用户登录模块', {
        plannerRunner: async () =>
          JSON.stringify([
            { key: 'design', title: '接口设计', description: '定义登录协议', role: 'architect', deps: [] },
            { key: 'impl', title: '代码实现', description: '实现登录接口', role: 'coder', deps: ['design'] },
            { key: 'audit', title: '安全审计', description: '检查认证漏洞', role: 'reviewer', deps: ['impl'] },
          ]),
      });

      expect(planned.usedLlm).toBe(true);
      expect(planned.nodes).toHaveLength(3);
      expect(validateMissionDag(planned.nodes).valid).toBe(true);
      expect(planned.nodes[1]!.deps).toEqual([planned.nodes[0]!.id]);
      expect(planned.nodes[2]!.deps).toEqual([planned.nodes[1]!.id]);
    });

    it('LLM 返回非法环路时自动回退至确定性无环 DAG', async () => {
      const planned = await planMissionNodes('mis_2', '制作 30 秒品牌宣传长视频', {
        plannerRunner: async () =>
          JSON.stringify([
            { key: 'a', title: 'A', description: 'A', role: 'architect', deps: ['b'] },
            { key: 'b', title: 'B', description: 'B', role: 'director', deps: ['a'] },
          ]),
      });

      expect(planned.usedLlm).toBe(false);
      expect(planned.nodes.length).toBeGreaterThanOrEqual(2);
      expect(planned.nodes.some((n) => n.role === 'director')).toBe(true);
      expect(validateMissionDag(planned.nodes).valid).toBe(true);
    });
  });

  describe('approval & circuit breaker policies', () => {
    it('正确评估三档审批模式与熔断线', () => {
      expect(shouldInterceptMissionAction('full_auto', 'run_shell')).toBe(false);
      expect(shouldInterceptMissionAction('guard_risky', 'read_file')).toBe(false);
      expect(shouldInterceptMissionAction('guard_risky', 'run_shell')).toBe(true);
      expect(shouldInterceptMissionAction('plan_first', 'write_file')).toBe(true);
      expect(
        shouldInterceptMissionAction('guard_risky', 'write_file', new Set(['write_file'])),
      ).toBe(false);

      expect(
        checkCircuitBreaker({ stepsUsed: 10, maxSteps: 10, costUsd: 0.1, maxCostUsd: 3 }).tripped,
      ).toBe(true);
      expect(
        checkCircuitBreaker({ stepsUsed: 2, maxSteps: 10, costUsd: 3.01, maxCostUsd: 3 }).tripped,
      ).toBe(true);
      expect(
        checkCircuitBreaker({ stepsUsed: 2, maxSteps: 10, costUsd: 0.5, maxCostUsd: 3 }).tripped,
      ).toBe(false);
    });

    it('selectReadyMissionNodes 放行前置为 completed 或 skipped 的 pending 节点', () => {
      const nodes = [
        makeNode('n1', 0, [], { status: 'completed' }),
        makeNode('n2', 1, [], { status: 'skipped' }),
        makeNode('n3', 2, ['n1', 'n2'], { status: 'pending' }),
        makeNode('n4', 3, ['n3'], { status: 'pending' }),
      ];
      expect(selectReadyMissionNodes(nodes).map((n) => n.id)).toEqual(['n3']);
    });
  });

  describe('runMissionSchedule', () => {
    it('遵守最大并发度 2，并发执行就绪分支并在汇聚节点后完成', async () => {
      let mission = makeMission();
      let nodes: MissionNode[] = [
        makeNode('a', 0, []),
        makeNode('b', 1, []),
        makeNode('c', 2, []),
        makeNode('d', 3, ['a', 'b', 'c']),
      ];

      let active = 0;
      let peakActive = 0;
      const finishedOrder: string[] = [];

      const executor: MissionNodeExecutor = async ({ node, onStepIncrement }) => {
        active += 1;
        peakActive = Math.max(peakActive, active);
        await new Promise((r) => setTimeout(r, 15));
        active -= 1;
        finishedOrder.push(node.id);
        onStepIncrement(1, 0.01);
        return {
          outputMarkdown: `done ${node.id}`,
          artifacts: [],
          toolLogs: [],
          stepsDelta: 1,
          costDeltaUsd: 0.01,
        };
      };

      const controller = new AbortController();
      const result = await runMissionSchedule({
        missionId: mission.id,
        maxConcurrency: 2,
        getMission: () => mission,
        getNodes: () => nodes,
        getRoleModelOverrides: () => ({}),
        isPaused: () => false,
        signal: controller.signal,
        updateMissionState: async (patch) => {
          mission = { ...mission, ...patch };
        },
        updateNodeState: async (nodeId, patch) => {
          nodes = nodes.map((n) => (n.id === nodeId ? { ...n, ...patch } : n));
        },
        requestApproval: async () => 'approve',
        appendLog: vi.fn(),
        nodeExecutor: executor,
      });

      expect(result.status).toBe('completed');
      expect(peakActive).toBe(2);
      expect(finishedOrder[finishedOrder.length - 1]).toBe('d');
      expect(nodes.every((n) => n.status === 'completed')).toBe(true);
      expect(mission.stepsUsed).toBe(4);
    });

    it('单节点失败时携带错误摘要自动重试最多 2 次，第 3 次成功则继续完成', async () => {
      let mission = makeMission();
      let nodes: MissionNode[] = [makeNode('flaky', 0, [])];
      const seenErrors: Array<string | null> = [];

      const executor: MissionNodeExecutor = async ({ attempt, previousError, onStepIncrement }) => {
        seenErrors.push(previousError);
        if (attempt < 3) {
          throw new Error(`boom-${attempt}`);
        }
        onStepIncrement(1, 0.02);
        return {
          outputMarkdown: 'recovered on attempt 3',
          artifacts: [],
          toolLogs: [],
          stepsDelta: 1,
          costDeltaUsd: 0.02,
        };
      };

      const result = await runMissionSchedule({
        missionId: mission.id,
        maxRetries: 2,
        getMission: () => mission,
        getNodes: () => nodes,
        getRoleModelOverrides: () => ({}),
        isPaused: () => false,
        signal: new AbortController().signal,
        updateMissionState: async (patch) => {
          mission = { ...mission, ...patch };
        },
        updateNodeState: async (nodeId, patch) => {
          nodes = nodes.map((n) => (n.id === nodeId ? { ...n, ...patch } : n));
        },
        requestApproval: async () => 'approve',
        appendLog: vi.fn(),
        nodeExecutor: executor,
      });

      expect(result.status).toBe('completed');
      expect(seenErrors).toEqual([null, 'boom-1', 'boom-2']);
      expect(nodes[0]!.attempts).toBe(3);
      expect(nodes[0]!.status).toBe('completed');
    });

    it('触达 maxSteps 或 maxCostUsd 熔断线时优雅暂停任务', async () => {
      let mission = makeMission({ maxSteps: 1, maxCostUsd: 0.05 });
      let nodes: MissionNode[] = [
        makeNode('n1', 0, []),
        makeNode('n2', 1, ['n1']),
      ];

      const executor: MissionNodeExecutor = async ({ node, onStepIncrement }) => {
        onStepIncrement(1, 0.06);
        return {
          outputMarkdown: `ran ${node.id}`,
          artifacts: [],
          toolLogs: [],
          stepsDelta: 1,
          costDeltaUsd: 0.06,
        };
      };

      const result = await runMissionSchedule({
        missionId: mission.id,
        getMission: () => mission,
        getNodes: () => nodes,
        getRoleModelOverrides: () => ({}),
        isPaused: () => false,
        signal: new AbortController().signal,
        updateMissionState: async (patch) => {
          mission = { ...mission, ...patch };
        },
        updateNodeState: async (nodeId, patch) => {
          nodes = nodes.map((n) => (n.id === nodeId ? { ...n, ...patch } : n));
        },
        requestApproval: async () => 'approve',
        appendLog: vi.fn(),
        nodeExecutor: executor,
      });

      expect(result.status).toBe('paused');
      expect(result.summary).toContain('熔断上限');
      expect(nodes[0]!.status).toBe('completed');
      expect(nodes[1]!.status).toBe('pending');
    });
  });
});
