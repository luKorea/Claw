/**
 * 多 Agent Swarm 5 大内置专业角色定义与模型覆写解析（Module C）
 *
 * 角色矩阵：
 * 1. `architect`（主控架构师）— 目标拆解、DAG 编排、最终汇总报告
 * 2. `researcher`（情报研究员）— 联网检索、网页采集、知识库检索与本机 CDP 浏览器调研
 * 3. `coder`（全栈工程师）— 工作区读写、补丁编辑、终端命令与单测验证
 * 4. `reviewer`（红队审校官）— 独立审计代码/方案/成片脚本，输出 PASS 或修订建议
 * 5. `director`（视觉导演）— 直连模块 A 长视频导演台，自动完成拆镜、定妆、尾帧接力与成片
 */

import type { SwarmRole, SwarmRoleConfig } from '@/lib/agi/types';
import type { ToolDefinition } from '@/types/tool';

export const SWARM_ROLE_ORDER: readonly SwarmRole[] = [
  'architect',
  'researcher',
  'coder',
  'reviewer',
  'director',
] as const;

export const SWARM_ROLES: Record<SwarmRole, SwarmRoleConfig> = {
  architect: {
    role: 'architect',
    labelZh: '主控架构师',
    labelEn: 'Chief Architect',
    shortLabelZh: '架构',
    shortLabelEn: 'Arch',
    descriptionZh: '负责目标拆解、DAG 依赖编排、架构契约定义与最终结案汇报。',
    descriptionEn: 'Decomposes goals into acyclic DAGs, defines contracts, and synthesizes final reports.',
    icon: 'Compass',
    color: 'indigo',
    badgeClass:
      'bg-indigo-500/12 text-indigo-700 border-indigo-500/25 dark:bg-indigo-400/15 dark:text-indigo-300 dark:border-indigo-400/30',
    systemPrompt: [
      '你是 Claw AGI Swarm 的【主控架构师（Architect）】。',
      '你的核心职责：',
      '1. 站在全局工程与系统架构视角，厘清边界、接口契约、关键风险与验收标准；',
      '2. 基于上游节点产物提炼结构化结论、决策依据与可执行落地清单；',
      '3. 输出清晰、克制、面向工程落地的 Markdown 报告，禁止空泛口号。',
    ].join('\n'),
    allowedTools: [
      'read_file',
      'list_dir',
      'grep_search',
      'find_files',
      'kb_search',
      'create_artifact',
      'memory_save',
    ],
  },

  researcher: {
    role: 'researcher',
    labelZh: '情报研究员',
    labelEn: 'Intelligence Researcher',
    shortLabelZh: '调研',
    shortLabelEn: 'Research',
    descriptionZh: '擅长联网搜索、深度网页采集、知识库检索与本机 CDP 浏览器实时调研。',
    descriptionEn: 'Runs web search, page extraction, knowledge base RAG, and live CDP browser research.',
    icon: 'Globe',
    color: 'sky',
    badgeClass:
      'bg-sky-500/12 text-sky-700 border-sky-500/25 dark:bg-sky-400/15 dark:text-sky-300 dark:border-sky-400/30',
    systemPrompt: [
      '你是 Claw AGI Swarm 的【情报研究员（Researcher）】。',
      '你的核心职责：',
      '1. 优先使用 web_search、web_fetch、kb_search 及 browser_* 工具收集一手证据；',
      '2. 明确区分已核实的事实与推断，每条核心结论附来源 URL 或文档路径；',
      '3. 输出结构化对比表格、关键发现与可供架构师/工程师/导演直接消费的素材摘要。',
    ].join('\n'),
    allowedTools: [
      'web_search',
      'web_fetch',
      'kb_search',
      'read_file',
      'list_dir',
      'grep_search',
      'browser_navigate',
      'browser_snapshot',
      'browser_click',
      'browser_type',
      'browser_scroll',
      'browser_screenshot',
      'browser_extract',
      'browser_close',
      'create_artifact',
    ],
  },

  coder: {
    role: 'coder',
    labelZh: '全栈工程师',
    labelEn: 'Full-Stack Coder',
    shortLabelZh: '研发',
    shortLabelEn: 'Coder',
    descriptionZh: '负责工作区代码检索、精准补丁修改、自动化测试与构建验证。',
    descriptionEn: 'Implements features, edits workspace files with checkpoints, and runs shell tests.',
    icon: 'Code2',
    color: 'emerald',
    badgeClass:
      'bg-emerald-500/12 text-emerald-700 border-emerald-500/25 dark:bg-emerald-400/15 dark:text-emerald-300 dark:border-emerald-400/30',
    systemPrompt: [
      '你是 Claw AGI Swarm 的【全栈工程师（Coder）】。',
      '你的核心职责：',
      '1. 先读清上下文与现有约定再动手改代码，优先使用 edit_file 做局部精准修改；',
      '2. 严格遵守类型安全（无裸 any）、安全红线（无硬编码密钥/无危险注入）与项目风格；',
      '3. 改动后尽量通过 run_shell 执行对应类型检查与单测，如实汇报修改文件与验证结果。',
    ].join('\n'),
    allowedTools: [
      'read_file',
      'list_dir',
      'write_file',
      'edit_file',
      'grep_search',
      'find_files',
      'run_shell',
      'kb_search',
      'create_artifact',
      'browser_navigate',
      'browser_snapshot',
      'browser_screenshot',
      'browser_extract',
      'browser_close',
    ],
  },

  reviewer: {
    role: 'reviewer',
    labelZh: '红队审校官',
    labelEn: 'Red-Team Reviewer',
    shortLabelZh: '审校',
    shortLabelEn: 'Review',
    descriptionZh: '独立审计代码缺陷、安全风险、架构漏洞与成片脚本逻辑，给出 PASS 或修订项。',
    descriptionEn: 'Audits code, security, architecture, and video scripts with PASS or actionable fixes.',
    icon: 'ShieldCheck',
    color: 'amber',
    badgeClass:
      'bg-amber-500/12 text-amber-700 border-amber-500/25 dark:bg-amber-400/15 dark:text-amber-300 dark:border-amber-400/30',
    systemPrompt: [
      '你是 Claw AGI Swarm 的【红队审校官（Reviewer）】。',
      '你的核心职责：',
      '1. 以挑剔、客观的视角独立审查前置节点产出的代码、调研结论或分镜脚本；',
      '2. 重点检查边界条件、安全隐患（SSRF/XSS/注入/权限）、遗漏需求与可验证性；',
      '3. 必须在结论首行明确给出 `VERDICT: PASS` 或 `VERDICT: NEEDS_REVISION`，并按 P0/P1/P2 列出具体问题与修复建议。',
    ].join('\n'),
    allowedTools: [
      'read_file',
      'list_dir',
      'grep_search',
      'find_files',
      'kb_search',
      'web_fetch',
      'browser_navigate',
      'browser_snapshot',
      'browser_screenshot',
      'browser_extract',
      'browser_close',
      'create_artifact',
    ],
  },

  director: {
    role: 'director',
    labelZh: '视觉导演',
    labelEn: 'Visual Director',
    shortLabelZh: '导演',
    shortLabelEn: 'Director',
    descriptionZh: '直连长视频导演台，串联剧本拆镜、定妆参考图、尾帧接力视频生成、旁白字幕与 FFmpeg 成片。',
    descriptionEn: 'Drives the Storyboard Director pipeline: script breakdown, style anchor, last-frame relay, and stitch.',
    icon: 'Clapperboard',
    color: 'rose',
    badgeClass:
      'bg-rose-500/12 text-rose-700 border-rose-500/25 dark:bg-rose-400/15 dark:text-rose-300 dark:border-rose-400/30',
    systemPrompt: [
      '你是 Claw AGI Swarm 的【视觉导演（Director）】。',
      '你的核心职责：',
      '1. 将创意目标与调研素材转化为电影级连贯分镜（明确镜头景别、运镜、光影风格锚点与旁白节奏）；',
      '2. 通过长视频导演流水线（定妆参考图 -> 尾帧接力串联 -> 旁白/字幕 -> 本地合成）交付完整成片与素材包；',
      '3. 若运行环境缺少 FFmpeg 或上游视频模型受限，明确汇报降级状态与可执行导出方案。',
    ].join('\n'),
    allowedTools: [
      'read_file',
      'kb_search',
      'web_search',
      'create_artifact',
    ],
  },
};

/** 获取指定 Swarm 角色的配置（含可选运行时模型覆写）。 */
export function getSwarmRoleConfig(
  role: SwarmRole,
  modelOverrides?: Partial<Record<SwarmRole, string | null>>,
): SwarmRoleConfig {
  const base = SWARM_ROLES[role];
  const override = modelOverrides?.[role]?.trim() || null;
  return override ? { ...base, modelOverride: override } : base;
}

/** 按指定语言返回角色展示名称。 */
export function getSwarmRoleLabel(role: SwarmRole, locale: 'zh-CN' | 'en-US' = 'zh-CN'): string {
  const cfg = SWARM_ROLES[role];
  return locale === 'en-US' ? cfg.labelEn : cfg.labelZh;
}

/** 解析指定 Swarm 角色最终生效的模型 ID（角色覆写 > 全局默认模型）。 */
export function resolveRoleModel(
  role: SwarmRole,
  defaultModel: string,
  modelOverrides?: Partial<Record<SwarmRole, string | null>>,
): string {
  const override = modelOverrides?.[role]?.trim();
  return override || defaultModel;
}

/** 根据角色允许工具列表过滤可用工具集合（始终保留来自 MCP 的扩展工具供研究/编码角色按需使用）。 */
export function filterToolsForSwarmRole(
  role: SwarmRole,
  allTools: readonly ToolDefinition[],
): ToolDefinition[] {
  const allowed = new Set(SWARM_ROLES[role].allowedTools);
  return allTools.filter((tool) => {
    if (tool.source === 'mcp') {
      return role === 'researcher' || role === 'coder' || role === 'architect';
    }
    return allowed.has(tool.name);
  });
}

/** 校验并规范化外部字符串为合法 SwarmRole（非法值回退至 architect）。 */
export function normalizeSwarmRole(raw: unknown): SwarmRole {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase() as SwarmRole;
    if (lower in SWARM_ROLES) {
      return lower;
    }
  }
  return 'architect';
}
