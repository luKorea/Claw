/**
 * 主动记忆与自我进化复盘引擎（Module E）
 *
 * 每次 Mission 结案（或长对话触发「提炼经验」）后：
 * 1. 优先调用用户配置的 `quickModel`（否则回退默认模型）做结构化复盘；
 * 2. 若未配置可用模型或模型响应非结构化，自动降级为确定性启发式复盘器，确保随时可用；
 * 3. 产出可勾选的 `MemoryCandidate[]` 与带合法 YAML frontmatter 的 `SkillCandidate[]`；
 * 4. 用户确认后调用 `commitReflectionSelections`，通过既有 `saveMemory` 与 `saveLocalSkill` 落盘，
 *    并实时同步 `useMemoriesStore` 与 `useSkillsStore`。
 */

import { getApiKey, listConfiguredProviders } from '@/lib/keyring';
import { resolveRuntimeTarget } from '@/lib/model-routing';
import { selectAdapter, type AdapterRequest } from '@/lib/providers';
import {
  BROWSER_DEMO_API_KEY,
  shouldUseBrowserFallback,
} from '@/lib/tauri-bridge';
import { now, uuid } from '@/lib/utils';
import { saveLocalSkill, saveMemory } from '@/lib/workstation';
import { useMemoriesStore } from '@/stores/memories';
import { useSettingsStore } from '@/stores/settings';
import { useSkillsStore } from '@/stores/skills';
import type { ChatMessage, ContentBlock } from '@/types/claude';
import type { MemoryCategory, MemoryScope } from '@/types/workstation';
import type {
  MemoryCandidate,
  Mission,
  MissionNode,
  MissionReflection,
  ReflectionCommitResult,
  SkillCandidate,
} from '@/lib/agi/types';

/** 将任意技能名称规范化为安全、可读的 kebab-case slug。 */
export function sanitizeSkillSlug(rawName: string): string {
  const cleaned = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || `skill-${uuid().slice(0, 6)}`;
}

/** 构造带合法 YAML frontmatter、触发条件与复现步骤的标准 `SKILL.md` 文档。 */
export function buildSkillMarkdown(params: {
  name: string;
  description: string;
  triggerWhen: string;
  steps: readonly string[];
}): string {
  const safeName = sanitizeSkillSlug(params.name);
  const safeDesc = params.description.replace(/\r?\n/g, ' ').replace(/"/g, '\\"').trim();
  const safeTrigger = params.triggerWhen.trim() || `当需要复用「${safeName}」流程时触发`;
  const stepLines =
    params.steps.length > 0
      ? params.steps.map((step, idx) => `${idx + 1}. ${step.trim()}`)
      : ['1. 明确目标上下文与输入约束', '2. 按既定流程执行并校验输出质量'];

  return [
    '---',
    `name: ${safeName}`,
    `description: "${safeDesc || safeName}"`,
    '---',
    '',
    `# ${params.name.trim() || safeName}`,
    '',
    '## 适用场景与触发条件',
    '',
    `- ${safeTrigger}`,
    '',
    '## 标准执行步骤',
    '',
    ...stepLines,
    '',
    '## 验收与自检清单',
    '',
    '- 核对产物是否满足原始目标与安全/质量约束。',
    '- 如发现新边界条件，及时补充到本技能模板。',
    '',
  ].join('\n');
}

/** 校验 SKILL.md 字符串是否包含合法 YAML frontmatter（含 name 与 description）。 */
export function hasValidSkillFrontmatter(markdown: string): boolean {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown.trim());
  if (!match?.[1]) return false;
  const frontmatter = match[1];
  return /(?:^|\n)name:\s*.+/i.test(frontmatter) && /(?:^|\n)description:\s*.+/i.test(frontmatter);
}

/** 从 SKILL.md 剥离 frontmatter 后的正文内容（供 `saveLocalSkill` 使用，避免重复包裹）。 */
export function stripSkillFrontmatter(markdown: string): string {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '').trim();
}

function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawText);
  const candidate = fenced?.[1]?.trim() || rawText.trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(candidate.slice(start, end + 1));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function normalizeMemoryCategory(raw: unknown): MemoryCategory {
  if (
    raw === 'preference' ||
    raw === 'fact' ||
    raw === 'decision' ||
    raw === 'workflow'
  ) {
    return raw;
  }
  return 'workflow';
}

function normalizeMemoryScope(raw: unknown, hasWorkspace: boolean): MemoryScope {
  if (raw === 'workspace' && hasWorkspace) return 'workspace';
  return 'global';
}

/** 将模型返回的 JSON 文本解析为规范化的 `MissionReflection`。 */
export function parseReflectionResponse(
  rawText: string,
  meta: {
    missionId: string | null;
    sourceTitle: string;
    hasWorkspace: boolean;
    modelUsed: string | null;
  },
): MissionReflection | null {
  const parsed = extractJsonObject(rawText);
  if (!parsed) return null;

  const summary =
    typeof parsed.summary === 'string' && parsed.summary.trim()
      ? parsed.summary.trim()
      : `已完成「${meta.sourceTitle}」的结构化复盘。`;

  const lessonsLearned = Array.isArray(parsed.lessonsLearned)
    ? parsed.lessonsLearned
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
        .slice(0, 8)
    : [];

  const rawMemories = Array.isArray(parsed.memoryCandidates)
    ? parsed.memoryCandidates
    : Array.isArray(parsed.memories)
      ? parsed.memories
      : [];

  const memoryCandidates: MemoryCandidate[] = rawMemories
    .map((item): MemoryCandidate | null => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const r = item as Record<string, unknown>;
      const content = typeof r.content === 'string' ? r.content.trim() : '';
      if (!content) return null;
      return {
        id: `memc_${uuid().slice(0, 8)}`,
        content,
        category: normalizeMemoryCategory(r.category),
        scope: normalizeMemoryScope(r.scope, meta.hasWorkspace),
        rationale:
          typeof r.rationale === 'string' && r.rationale.trim()
            ? r.rationale.trim()
            : '来自本次任务沉淀的关键经验',
        selected: true,
      };
    })
    .filter((item): item is MemoryCandidate => item !== null)
    .slice(0, 8);

  const rawSkills = Array.isArray(parsed.skillCandidates)
    ? parsed.skillCandidates
    : Array.isArray(parsed.skills)
      ? parsed.skills
      : [];

  const skillCandidates: SkillCandidate[] = rawSkills
    .map((item): SkillCandidate | null => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const r = item as Record<string, unknown>;
      const name = typeof r.name === 'string' ? r.name.trim() : '';
      const description = typeof r.description === 'string' ? r.description.trim() : '';
      if (!name) return null;
      const triggerWhen =
        typeof r.triggerWhen === 'string' && r.triggerWhen.trim()
          ? r.triggerWhen.trim()
          : `当处理类似「${meta.sourceTitle}」的任务时触发`;
      const steps = Array.isArray(r.steps)
        ? r.steps
            .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
            .map((s) => s.trim())
        : [];
      const rawMarkdown =
        typeof r.skillMarkdown === 'string' && hasValidSkillFrontmatter(r.skillMarkdown)
          ? r.skillMarkdown.trim()
          : buildSkillMarkdown({
              name,
              description: description || `复用「${meta.sourceTitle}」的最佳实践流程`,
              triggerWhen,
              steps,
            });
      return {
        id: `skc_${uuid().slice(0, 8)}`,
        name: sanitizeSkillSlug(name),
        description: description || `复用「${meta.sourceTitle}」的最佳实践流程`,
        triggerWhen,
        steps: steps.length > 0 ? steps : ['梳理输入需求与约束', '按阶段执行并验收结果'],
        skillMarkdown: rawMarkdown,
        scope: r.scope === 'workspace' && meta.hasWorkspace ? 'workspace' : 'global',
        selected: true,
      };
    })
    .filter((item): item is SkillCandidate => item !== null)
    .slice(0, 4);

  return {
    missionId: meta.missionId,
    sourceTitle: meta.sourceTitle,
    summary,
    lessonsLearned,
    memoryCandidates,
    skillCandidates,
    generatedAt: now(),
    modelUsed: meta.modelUsed,
  };
}

/** 确定性离线兜底复盘（在无 API Key、浏览器预览或模型输出异常时确保仍能产出高价值候选）。 */
export function buildFallbackMissionReflection(
  mission: Mission,
  nodes: readonly MissionNode[],
): MissionReflection {
  const completedNodes = nodes.filter((n) => n.status === 'completed');
  const failedNodes = nodes.filter((n) => n.status === 'failed');
  const hasWorkspace = Boolean(mission.workspaceId);

  const stepDescriptions = completedNodes.map(
    (node) => `[${node.role}] ${node.title}：${node.description.slice(0, 80)}`,
  );

  const lessons: string[] = [
    `共执行 ${nodes.length} 个 DAG 节点，完成 ${completedNodes.length} 个，消耗 ${mission.stepsUsed} 步。`,
  ];
  if (failedNodes.length > 0) {
    lessons.push(
      `遇到 ${failedNodes.length} 个失败节点（${failedNodes.map((n) => n.title).join('、')}），后续类似任务应提前补充前置校验与回退策略。`,
    );
  }
  if (completedNodes.some((n) => n.role === 'reviewer')) {
    lessons.push('通过红队审校官独立把关，有效降低了交付缺陷风险。');
  }

  const memoryCandidates: MemoryCandidate[] = [
    {
      id: `memc_${uuid().slice(0, 8)}`,
      content: `任务模式「${mission.title}」已验证有效路径：${completedNodes.map((n) => n.title).join(' → ') || mission.goal.slice(0, 80)}`,
      category: 'workflow',
      scope: hasWorkspace ? 'workspace' : 'global',
      rationale: '保留经实战验证的任务拆解顺序，便于后续复用',
      selected: true,
    },
  ];

  if (mission.summary?.trim()) {
    memoryCandidates.push({
      id: `memc_${uuid().slice(0, 8)}`,
      content: mission.summary.trim().slice(0, 220),
      category: 'decision',
      scope: hasWorkspace ? 'workspace' : 'global',
      rationale: '记录本次任务的关键结案结论与决策上下文',
      selected: true,
    });
  }

  const skillName = sanitizeSkillSlug(mission.title || 'mission-workflow');
  const skillDesc = `复现「${mission.title}」的多阶段自主协作工作流`;
  const triggerWhen = `当用户提出类似「${mission.goal.slice(0, 60)}」的复合目标时`;
  const steps =
    stepDescriptions.length > 0
      ? stepDescriptions
      : ['明确目标范围与验收标准', '拆解并执行子任务', '独立审校并总结交付'];

  const skillCandidates: SkillCandidate[] = [
    {
      id: `skc_${uuid().slice(0, 8)}`,
      name: skillName,
      description: skillDesc,
      triggerWhen,
      steps,
      skillMarkdown: buildSkillMarkdown({
        name: skillName,
        description: skillDesc,
        triggerWhen,
        steps,
      }),
      scope: hasWorkspace ? 'workspace' : 'global',
      selected: true,
    },
  ];

  return {
    missionId: mission.id,
    sourceTitle: mission.title,
    summary:
      mission.summary?.trim() ||
      `任务「${mission.title}」已完成复盘，提炼出 ${memoryCandidates.length} 条候选记忆与 ${skillCandidates.length} 个可复用技能模板。`,
    lessonsLearned: lessons,
    memoryCandidates,
    skillCandidates,
    generatedAt: now(),
    modelUsed: null,
  };
}

export interface ReflectionModelRunner {
  (prompt: string, systemPrompt: string): Promise<{ text: string; modelUsed: string | null }>;
}

const REFLECTION_SYSTEM_PROMPT = [
  '你是 Claw 工作站的【自我进化与知识沉淀分析官】。',
  '请严格输出合法 JSON（不要附加解释性文字），结构如下：',
  '{',
  '  "summary": "一句高密度结案复盘摘要",',
  '  "lessonsLearned": ["经验教训1", "经验教训2"],',
  '  "memoryCandidates": [',
  '    { "content": "简洁可复用的长期记忆条目", "category": "preference|fact|decision|workflow", "scope": "global|workspace", "rationale": "为什么值得长期记忆" }',
  '  ],',
  '  "skillCandidates": [',
  '    { "name": "kebab-case-skill-name", "description": "一句话说明技能用途", "triggerWhen": "何时触发", "steps": ["步骤1", "步骤2"], "scope": "global|workspace" }',
  '  ]',
  '}',
  '要求：去噪保真，不写入任何敏感密钥/Token/个人隐私，记忆条目每条不超过 180 字，技能步骤具体可执行。',
].join('\n');

async function invokeQuickModelForReflection(
  prompt: string,
  systemPrompt: string,
): Promise<{ text: string; modelUsed: string | null }> {
  const settings = useSettingsStore.getState();
  const preferredModel = settings.quickModel.trim() || settings.defaultModel.trim();
  const configured = await listConfiguredProviders().catch(() => []);
  const target = resolveRuntimeTarget(preferredModel, configured);
  if (!target) {
    return { text: '', modelUsed: null };
  }

  let apiKey = '';
  try {
    apiKey = await getApiKey(target.provider);
  } catch {
    return { text: '', modelUsed: null };
  }

  if (!apiKey || (shouldUseBrowserFallback() && apiKey === BROWSER_DEMO_API_KEY)) {
    return { text: '', modelUsed: target.conversationModel };
  }

  const adapter = selectAdapter(target.provider);
  const controller = new AbortController();
  const req: AdapterRequest = {
    model: target.requestModel,
    system: systemPrompt,
    messages: [{ role: 'user', content: prompt }],
    tools: [],
    thinking: null,
    max_tokens: 2048,
  };

  let collected = '';
  for await (const ev of adapter.stream(req, apiKey, controller.signal)) {
    if (ev.type === 'text_delta') {
      collected += ev.text;
    } else if (ev.type === 'error') {
      throw new Error(ev.error.message);
    }
  }

  return { text: collected, modelUsed: target.conversationModel };
}

/** 对已结束的 Mission 执行结构化复盘，返回候选长期记忆与 `SKILL.md` 技能模板。 */
export async function generateMissionReflection(
  mission: Mission,
  nodes: readonly MissionNode[],
  options: { modelRunner?: ReflectionModelRunner } = {},
): Promise<MissionReflection> {
  const nodeDigest = nodes
    .map((n) => {
      const out = (n.outputMarkdown ?? '').trim().slice(0, 600);
      return [
        `### [${n.seq + 1}] (${n.role}) ${n.title} — ${n.status}`,
        `指令：${n.description}`,
        out ? `输出摘要：${out}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');

  const prompt = [
    `任务标题：${mission.title}`,
    `原始目标：${mission.goal}`,
    `最终状态：${mission.status}（步数 ${mission.stepsUsed}/${mission.maxSteps}，费用 $${mission.costUsd.toFixed(4)}）`,
    mission.summary ? `结案总结：${mission.summary}` : '',
    '',
    '## DAG 节点执行明细',
    nodeDigest || '（无节点明细）',
  ]
    .filter(Boolean)
    .join('\n');

  const runner = options.modelRunner ?? invokeQuickModelForReflection;
  try {
    const { text, modelUsed } = await runner(prompt, REFLECTION_SYSTEM_PROMPT);
    if (text.trim()) {
      const parsed = parseReflectionResponse(text, {
        missionId: mission.id,
        sourceTitle: mission.title,
        hasWorkspace: Boolean(mission.workspaceId),
        modelUsed,
      });
      if (parsed && (parsed.memoryCandidates.length > 0 || parsed.skillCandidates.length > 0)) {
        return parsed;
      }
    }
  } catch {
    // 复盘模型异常时回退至确定性复盘，不阻断用户审阅
  }

  return buildFallbackMissionReflection(mission, nodes);
}

function extractChatText(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

/** 对长对话历史手动触发「提炼经验」，复用同一复盘结构与 EvolutionDrawer。 */
export async function generateConversationReflection(
  title: string,
  messages: readonly ChatMessage[],
  options: { workspaceId?: string | null; modelRunner?: ReflectionModelRunner } = {},
): Promise<MissionReflection> {
  const transcript = messages
    .slice(-24)
    .map((msg) => {
      const text = extractChatText(msg.content);
      if (!text) return '';
      return `[${msg.role.toUpperCase()}]: ${text.slice(0, 700)}`;
    })
    .filter(Boolean)
    .join('\n\n');

  const prompt = [
    `对话主题：${title}`,
    '',
    '## 对话摘录',
    transcript || '（无有效文本消息）',
  ].join('\n');

  const hasWorkspace = Boolean(options.workspaceId);
  const runner = options.modelRunner ?? invokeQuickModelForReflection;

  try {
    const { text, modelUsed } = await runner(prompt, REFLECTION_SYSTEM_PROMPT);
    if (text.trim()) {
      const parsed = parseReflectionResponse(text, {
        missionId: null,
        sourceTitle: title,
        hasWorkspace,
        modelUsed,
      });
      if (parsed && (parsed.memoryCandidates.length > 0 || parsed.skillCandidates.length > 0)) {
        return parsed;
      }
    }
  } catch {
    // fallback below
  }

  const lastUser = [...messages]
    .reverse()
    .find((m) => m.role === 'user');
  const lastUserText = lastUser ? extractChatText(lastUser.content).slice(0, 120) : title;
  const skillName = sanitizeSkillSlug(title || 'chat-experience');
  const skillDesc = `沉淀自对话「${title}」的可复用解决路径`;

  return {
    missionId: null,
    sourceTitle: title,
    summary: `已从对话「${title}」（共 ${messages.length} 条消息）中提炼候选记忆与技能草案。`,
    lessonsLearned: [`沉淀关键诉求：${lastUserText || title}`],
    memoryCandidates: [
      {
        id: `memc_${uuid().slice(0, 8)}`,
        content: `对话「${title}」的关键上下文与偏好：${lastUserText || title}`,
        category: 'preference',
        scope: hasWorkspace ? 'workspace' : 'global',
        rationale: '从多轮长对话提炼出的高频背景信息',
        selected: true,
      },
    ],
    skillCandidates: [
      {
        id: `skc_${uuid().slice(0, 8)}`,
        name: skillName,
        description: skillDesc,
        triggerWhen: `当需要处理类似「${title}」的问题时`,
        steps: ['回顾已验证的约束与上下文', '按对话总结的步骤执行并复核输出'],
        skillMarkdown: buildSkillMarkdown({
          name: skillName,
          description: skillDesc,
          triggerWhen: `当需要处理类似「${title}」的问题时`,
          steps: ['回顾已验证的约束与上下文', '按对话总结的步骤执行并复核输出'],
        }),
        scope: hasWorkspace ? 'workspace' : 'global',
        selected: true,
      },
    ],
    generatedAt: now(),
    modelUsed: null,
  };
}

/**
 * 将用户在 EvolutionDrawer 中勾选的候选记忆与候选 `SKILL.md` 一键落盘，
 * 并同步刷新内存中的 `useMemoriesStore` 与 `useSkillsStore`。
 */
export async function commitReflectionSelections(params: {
  memories: readonly MemoryCandidate[];
  skills: readonly SkillCandidate[];
  workspaceId?: string | null;
  workspaceRoot?: string | null;
  sourceConversationId?: string | null;
}): Promise<ReflectionCommitResult> {
  let savedMemories = 0;
  let savedSkills = 0;
  const errors: string[] = [];

  for (const mem of params.memories) {
    if (!mem.selected) continue;
    const content = mem.content.trim();
    if (!content) continue;
    try {
      const scope: MemoryScope =
        mem.scope === 'workspace' && params.workspaceId ? 'workspace' : 'global';
      const saved = await saveMemory({
        scope,
        workspaceId: scope === 'workspace' ? params.workspaceId ?? null : null,
        category: mem.category,
        content,
        sourceConversationId: params.sourceConversationId ?? null,
        enabled: true,
      });
      useMemoriesStore.getState().upsertLocal(saved);
      savedMemories += 1;
    } catch (err) {
      errors.push(`保存记忆失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const skill of params.skills) {
    if (!skill.selected) continue;
    const slug = sanitizeSkillSlug(skill.name);
    const description = skill.description.trim() || slug;
    const body = stripSkillFrontmatter(skill.skillMarkdown) || skill.skillMarkdown.trim();
    if (!body) continue;
    try {
      const targetWorkspaceRoot =
        skill.scope === 'workspace' && params.workspaceRoot ? params.workspaceRoot : null;
      await saveLocalSkill(slug, description, body, targetWorkspaceRoot);
      savedSkills += 1;
    } catch (err) {
      errors.push(`保存技能 ${slug} 失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (savedSkills > 0) {
    await useSkillsStore
      .getState()
      .hydrate(params.workspaceRoot ?? null, { force: true })
      .catch(() => {});
  }

  return { savedMemories, savedSkills, errors };
}
