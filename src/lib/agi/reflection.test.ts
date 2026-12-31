import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import {
  buildSkillMarkdown,
  commitReflectionSelections,
  generateConversationReflection,
  generateMissionReflection,
  hasValidSkillFrontmatter,
  parseReflectionResponse,
  sanitizeSkillSlug,
  stripSkillFrontmatter,
} from '@/lib/agi/reflection';
import type { Mission, MissionNode } from '@/lib/agi/types';
import { resetMemoriesStoreForTest, useMemoriesStore } from '@/stores/memories';
import { resetSkillsStoreForTest } from '@/stores/skills';

const mockedInvoke = vi.mocked(invoke);

const sampleMission: Mission = {
  id: 'mis_ref_1',
  title: '优化构建与测试门禁',
  goal: '修复 TypeScript 严苛检查并加速 CI',
  status: 'completed',
  approvalMode: 'guard_risky',
  maxSteps: 40,
  maxCostUsd: 3.0,
  stepsUsed: 6,
  costUsd: 0.12,
  workspaceId: 'ws_1',
  summary: '已完成构建门禁优化，单测全绿。',
  reflectionJson: null,
  createdAt: 1000,
  updatedAt: 2000,
};

const sampleNodes: MissionNode[] = [
  {
    id: 'n1',
    missionId: 'mis_ref_1',
    seq: 0,
    title: '诊断构建瓶颈',
    description: '分析构建与类型检查耗时',
    role: 'architect',
    deps: [],
    status: 'completed',
    attempts: 1,
    inputJson: null,
    outputMarkdown: '定位到冗余扫描目录。',
    artifacts: [],
    toolLogs: [],
    startedAt: 1000,
    finishedAt: 1200,
  },
  {
    id: 'n2',
    missionId: 'mis_ref_1',
    seq: 1,
    title: '独立质量审校',
    description: '核查所有回归测试',
    role: 'reviewer',
    deps: ['n1'],
    status: 'completed',
    attempts: 1,
    inputJson: null,
    outputMarkdown: 'VERDICT: PASS',
    artifacts: [],
    toolLogs: [],
    startedAt: 1200,
    finishedAt: 1500,
  },
];

describe('lib/agi/reflection', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    resetMemoriesStoreForTest();
    resetSkillsStoreForTest();
  });

  describe('SKILL.md frontmatter builders & validators', () => {
    it('生成带合法 YAML frontmatter 的 SKILL.md 并支持剥离正文', () => {
      const md = buildSkillMarkdown({
        name: 'CI Gate Optimizer!',
        description: '加速前端类型检查与单测流水线',
        triggerWhen: '当 CI 构建耗时超过 3 分钟时',
        steps: ['收集构建耗时剖析', '清理重复扫描并验证门禁'],
      });

      expect(sanitizeSkillSlug('CI Gate Optimizer!')).toBe('ci-gate-optimizer');
      expect(hasValidSkillFrontmatter(md)).toBe(true);
      expect(md).toContain('name: ci-gate-optimizer');
      expect(md).toContain('description: "加速前端类型检查与单测流水线"');

      const body = stripSkillFrontmatter(md);
      expect(body.startsWith('# CI Gate Optimizer!')).toBe(true);
      expect(body).not.toContain('---');
    });
  });

  describe('parseReflectionResponse & generateMissionReflection', () => {
    it('正确解析模型返回的 fenced JSON 复盘结构', async () => {
      const reflection = await generateMissionReflection(sampleMission, sampleNodes, {
        modelRunner: async () => ({
          modelUsed: 'claude-haiku-4-5-20251001',
          text: [
            '```json',
            JSON.stringify({
              summary: '成功将构建门禁耗时降低 45%。',
              lessonsLearned: ['优先排查 tsconfig include 范围'],
              memoryCandidates: [
                {
                  content: '本仓库修改前先执行 pnpm typecheck',
                  category: 'workflow',
                  scope: 'workspace',
                  rationale: '减少回归',
                },
              ],
              skillCandidates: [
                {
                  name: 'ci-gate-triage',
                  description: '前端构建与测试门禁排障流程',
                  triggerWhen: '构建或单测变慢时',
                  steps: ['运行 typecheck', '运行 test:run'],
                  scope: 'workspace',
                },
              ],
            }),
            '```',
          ].join('\n'),
        }),
      });

      expect(reflection.modelUsed).toBe('claude-haiku-4-5-20251001');
      expect(reflection.memoryCandidates).toHaveLength(1);
      expect(reflection.memoryCandidates[0]!.scope).toBe('workspace');
      expect(reflection.skillCandidates).toHaveLength(1);
      expect(hasValidSkillFrontmatter(reflection.skillCandidates[0]!.skillMarkdown)).toBe(true);
    });

    it('模型不可用或输出非 JSON 时优雅降级为确定性复盘', async () => {
      expect(
        parseReflectionResponse('not json', {
          missionId: 'mis_ref_1',
          sourceTitle: 'Test',
          hasWorkspace: false,
          modelUsed: null,
        }),
      ).toBeNull();

      const fallback = await generateMissionReflection(sampleMission, sampleNodes, {
        modelRunner: async () => ({ text: 'plain non-json text', modelUsed: null }),
      });

      expect(fallback.memoryCandidates.length).toBeGreaterThanOrEqual(1);
      expect(fallback.skillCandidates.length).toBeGreaterThanOrEqual(1);
      expect(hasValidSkillFrontmatter(fallback.skillCandidates[0]!.skillMarkdown)).toBe(true);
    });

    it('支持从长对话历史提炼候选记忆与技能', async () => {
      const reflection = await generateConversationReflection(
        'React 性能优化讨论',
        [
          {
            id: 'm1',
            role: 'user',
            content: [{ type: 'text', text: '帮我分析首屏 bundle 过大如何按路由懒加载' }],
            createdAt: 1000,
          },
          {
            id: 'm2',
            role: 'assistant',
            content: [{ type: 'text', text: '建议使用 React.lazy + Suspense 拆分重视图' }],
            createdAt: 1001,
          },
        ],
        {
          modelRunner: async () => ({ text: '', modelUsed: null }),
        },
      );

      expect(reflection.missionId).toBeNull();
      expect(reflection.memoryCandidates).toHaveLength(1);
      expect(reflection.skillCandidates).toHaveLength(1);
      expect(hasValidSkillFrontmatter(reflection.skillCandidates[0]!.skillMarkdown)).toBe(true);
    });
  });

  describe('commitReflectionSelections', () => {
    it('仅提交用户勾选的记忆与技能，调用既有 save_memory 与 save_local_skill', async () => {
      mockedInvoke.mockImplementation(async (command, args) => {
        if (command === 'save_memory') {
          const input = (args as { input: Record<string, unknown> }).input;
          return {
            id: 'mem_saved_1',
            scope: input.scope,
            workspaceId: input.workspaceId,
            category: input.category,
            content: input.content,
            enabled: true,
            createdAt: 100,
            updatedAt: 100,
          };
        }
        if (command === 'save_local_skill') {
          return {
            id: 'sk_1',
            name: 'ci-gate-triage',
            description: '前端构建与测试门禁排障流程',
            source: 'workspace',
            path: '/repo/.claude/skills/ci-gate-triage/SKILL.md',
            updatedAt: 100,
          };
        }
        if (command === 'list_local_skills') {
          return [];
        }
        return null;
      });

      const result = await commitReflectionSelections({
        workspaceId: 'ws_1',
        workspaceRoot: '/repo',
        memories: [
          {
            id: 'm1',
            content: '已勾选记忆',
            category: 'workflow',
            scope: 'workspace',
            rationale: '重要',
            selected: true,
          },
          {
            id: 'm2',
            content: '未勾选记忆',
            category: 'fact',
            scope: 'global',
            rationale: '次要',
            selected: false,
          },
        ],
        skills: [
          {
            id: 's1',
            name: 'ci-gate-triage',
            description: '前端构建与测试门禁排障流程',
            triggerWhen: '构建变慢时',
            steps: ['运行检查'],
            skillMarkdown: buildSkillMarkdown({
              name: 'ci-gate-triage',
              description: '前端构建与测试门禁排障流程',
              triggerWhen: '构建变慢时',
              steps: ['运行检查'],
            }),
            scope: 'workspace',
            selected: true,
          },
          {
            id: 's2',
            name: 'ignored-skill',
            description: '未勾选技能',
            triggerWhen: '无',
            steps: [],
            skillMarkdown: '---\nname: ignored-skill\ndescription: "x"\n---\n# Body',
            scope: 'global',
            selected: false,
          },
        ],
      });

      expect(result).toEqual({ savedMemories: 1, savedSkills: 1, errors: [] });
      expect(mockedInvoke).toHaveBeenCalledWith('save_memory', {
        input: expect.objectContaining({
          scope: 'workspace',
          workspaceId: 'ws_1',
          content: '已勾选记忆',
        }),
      });
      expect(mockedInvoke).toHaveBeenCalledWith('save_local_skill', {
        name: 'ci-gate-triage',
        description: '前端构建与测试门禁排障流程',
        body: expect.stringContaining('# ci-gate-triage'),
        workspaceRoot: '/repo',
      });
      expect(useMemoriesStore.getState().memories).toHaveLength(1);
    });
  });
});
