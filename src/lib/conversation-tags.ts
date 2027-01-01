/**
 * Claw 会话多标签体系工具库
 *
 * - 内置 6 个高频中文工作流预设标签，并为任意自定义标签提供确定性语义色板（Light/Dark 双端高对比）。
 * - 统一管理解析、规范化、去重、数量/长度限制与 SQLite JSON 序列化边界。
 */

export const PRESET_CONVERSATION_TAGS = [
  '开发',
  '架构',
  '写作',
  '调研',
  '产品',
  '待跟进',
] as const;

export type PresetConversationTag = (typeof PRESET_CONVERSATION_TAGS)[number];

export const MAX_TAGS_PER_CONVERSATION = 6;
export const MAX_TAG_LENGTH = 16;

type TagToneKey = 'emerald' | 'blue' | 'violet' | 'amber' | 'rose' | 'slate';

interface TagToneTokens {
  badgeClass: string;
  dotClass: string;
}

const TAG_TONE_ORDER: readonly TagToneKey[] = [
  'emerald',
  'blue',
  'violet',
  'amber',
  'rose',
  'slate',
];

const TAG_TONE_TOKENS: Record<TagToneKey, TagToneTokens> = {
  emerald: {
    badgeClass:
      'border-emerald-500/18 bg-emerald-500/[0.08] text-emerald-700/95 dark:border-emerald-400/25 dark:bg-emerald-500/15 dark:text-emerald-300',
    dotClass: 'bg-emerald-500 dark:bg-emerald-400',
  },
  blue: {
    badgeClass:
      'border-blue-500/18 bg-blue-500/[0.08] text-blue-700/95 dark:border-blue-400/25 dark:bg-blue-500/15 dark:text-blue-300',
    dotClass: 'bg-blue-500 dark:bg-blue-400',
  },
  violet: {
    badgeClass:
      'border-violet-500/18 bg-violet-500/[0.08] text-violet-700/95 dark:border-violet-400/25 dark:bg-violet-500/15 dark:text-violet-300',
    dotClass: 'bg-violet-500 dark:bg-violet-400',
  },
  amber: {
    badgeClass:
      'border-amber-500/20 bg-amber-500/[0.09] text-amber-700/95 dark:border-amber-400/25 dark:bg-amber-500/15 dark:text-amber-300',
    dotClass: 'bg-amber-500 dark:bg-amber-400',
  },
  rose: {
    badgeClass:
      'border-rose-500/18 bg-rose-500/[0.08] text-rose-700/95 dark:border-rose-400/25 dark:bg-rose-500/15 dark:text-rose-300',
    dotClass: 'bg-rose-500 dark:bg-rose-400',
  },
  slate: {
    badgeClass:
      'border-slate-500/18 bg-slate-500/[0.08] text-slate-700/95 dark:border-slate-400/25 dark:bg-slate-400/15 dark:text-slate-300',
    dotClass: 'bg-slate-500 dark:bg-slate-400',
  },
};

const PRESET_TONE_MAP: Record<PresetConversationTag, TagToneKey> = {
  开发: 'emerald',
  架构: 'blue',
  写作: 'violet',
  调研: 'amber',
  产品: 'rose',
  待跟进: 'slate',
};

function resolveTagToneKey(tag: string): TagToneKey {
  const normalized = normalizeTag(tag) ?? tag.trim();
  if (normalized in PRESET_TONE_MAP) {
    return PRESET_TONE_MAP[normalized as PresetConversationTag];
  }
  // FNV-1a 32-bit 哈希，保证同一自定义标签在任意端色彩恒定
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return TAG_TONE_ORDER[(hash >>> 0) % TAG_TONE_ORDER.length]!;
}

/** 规范化单个标签：去除首尾空白与前导 `#`，合并连续空格并按 Unicode 码点截断至 16 字。 */
export function normalizeTag(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^#+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  const chars = Array.from(cleaned);
  return chars.slice(0, MAX_TAG_LENGTH).join('');
}

/** 对标签数组执行清洗、去重（英文忽略大小写）并限制最多 6 个标签。 */
export function normalizeConversationTags(tags: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  for (const item of tags) {
    if (typeof item !== 'string') continue;
    const normalized = normalizeTag(item);
    if (!normalized) continue;
    const dedupeKey = normalized.toLocaleLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    result.push(normalized);
    if (result.length >= MAX_TAGS_PER_CONVERSATION) break;
  }

  return result;
}

/** 安全解析数据库 `conversation.tags` JSON 字段，畸形输入静默返回空数组。 */
export function parseConversationTags(raw: string | null | undefined): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) return [];
    const stringEntries = parsed.filter(
      (entry): entry is string => typeof entry === 'string',
    );
    return normalizeConversationTags(stringEntries);
  } catch {
    return [];
  }
}

/** 将标签列表序列化为 SQLite 存储字符串；空列表返回 `null`。 */
export function serializeConversationTags(tags: readonly string[]): string | null {
  const normalized = normalizeConversationTags(tags);
  if (normalized.length === 0) return null;
  return JSON.stringify(normalized);
}

/** 切换某个标签（存在则移除；不存在且未达上限则追加）。 */
export function toggleConversationTag(
  currentTags: readonly string[],
  targetTag: string,
): string[] {
  const normalizedTarget = normalizeTag(targetTag);
  const existing = normalizeConversationTags(currentTags);
  if (!normalizedTarget) return existing;

  const targetKey = normalizedTarget.toLocaleLowerCase();
  const hasTarget = existing.some((item) => item.toLocaleLowerCase() === targetKey);
  if (hasTarget) {
    return existing.filter((item) => item.toLocaleLowerCase() !== targetKey);
  }
  if (existing.length >= MAX_TAGS_PER_CONVERSATION) {
    return existing;
  }
  return [...existing, normalizedTarget];
}

export interface AddTagResult {
  tags: string[];
  added: boolean;
  reason?: 'empty' | 'duplicate' | 'limit';
}

/** 向当前标签列表添加自定义标签，返回更新结果与失败原因（用于温和 UI 提示）。 */
export function addConversationTag(
  currentTags: readonly string[],
  rawTag: string,
): AddTagResult {
  const existing = normalizeConversationTags(currentTags);
  const normalized = normalizeTag(rawTag);
  if (!normalized) {
    return { tags: existing, added: false, reason: 'empty' };
  }
  const key = normalized.toLocaleLowerCase();
  if (existing.some((item) => item.toLocaleLowerCase() === key)) {
    return { tags: existing, added: false, reason: 'duplicate' };
  }
  if (existing.length >= MAX_TAGS_PER_CONVERSATION) {
    return { tags: existing, added: false, reason: 'limit' };
  }
  return { tags: [...existing, normalized], added: true };
}

/** 返回标签在 Light/Dark 双端下稳定可读的 Tailwind 语义配色类名。 */
export function getTagToneClass(tag: string): string {
  return TAG_TONE_TOKENS[resolveTagToneKey(tag)].badgeClass;
}

/** 返回标签筛选圆点的语义色类名。 */
export function getTagDotClass(tag: string): string {
  return TAG_TONE_TOKENS[resolveTagToneKey(tag)].dotClass;
}

export interface ConversationTagStat {
  tag: string;
  count: number;
}

/** 汇总所有会话中正在使用的标签及其计数，预设标签按固定顺序优先排列，其余按频次降序。 */
export function collectConversationTagStats(
  conversations: readonly { tags?: string | null }[],
): ConversationTagStat[] {
  const counts = new Map<string, { label: string; count: number }>();

  for (const conv of conversations) {
    const tags = parseConversationTags(conv.tags);
    for (const tag of tags) {
      const key = tag.toLocaleLowerCase();
      const prev = counts.get(key);
      if (prev) {
        prev.count += 1;
      } else {
        counts.set(key, { label: tag, count: 1 });
      }
    }
  }

  const presetIndex = new Map<string, number>(
    PRESET_CONVERSATION_TAGS.map((tag, idx) => [tag.toLocaleLowerCase(), idx]),
  );

  return Array.from(counts.entries())
    .sort(([keyA, valA], [keyB, valB]) => {
      const idxA = presetIndex.get(keyA);
      const idxB = presetIndex.get(keyB);
      if (idxA !== undefined && idxB !== undefined) return idxA - idxB;
      if (idxA !== undefined) return -1;
      if (idxB !== undefined) return 1;
      if (valB.count !== valA.count) return valB.count - valA.count;
      return valA.label.localeCompare(valB.label, 'zh-Hans-CN');
    })
    .map(([, val]) => ({ tag: val.label, count: val.count }));
}
