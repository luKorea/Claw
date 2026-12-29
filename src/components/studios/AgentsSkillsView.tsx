import { type ComponentType, useEffect, useMemo, useState } from 'react';
import {
  BookOpenIcon,
  BotIcon,
  CheckIcon,
  Code2Icon,
  CompassIcon,
  CopyIcon,
  DatabaseIcon,
  FileTextIcon,
  FlaskConicalIcon,
  FolderOpenIcon,
  GlobeIcon,
  LayersIcon,
  MessageSquarePlusIcon,
  MicroscopeIcon,
  PaletteIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  RulerIcon,
  SearchIcon,
  ServerIcon,
  ShieldCheckIcon,
  Trash2Icon,
  WrenchIcon,
  ZapIcon,
} from 'lucide-react';

import { useAvailableModels } from '@/hooks/useAvailableModels';
import { conversationApi } from '@/lib/db';
import { BUILTIN_TOOLS } from '@/lib/tools/builtin';
import { cn } from '@/lib/utils';
import { useAgentsStore } from '@/stores/agents';
import { useChatStore } from '@/stores/chat';
import { useConversationsStore } from '@/stores/conversations';
import { useKnowledgeStore } from '@/stores/knowledge';
import { useMcpServersStore } from '@/stores/mcpServers';
import { useSettingsStore } from '@/stores/settings';
import { useSkillsStore } from '@/stores/skills';
import { useWorkspacesStore } from '@/stores/workspaces';
import { useWorkstationStore } from '@/stores/workstation';
import { ALL_MODELS } from '@/types/providers';
import type { AgentProfile, AgentProfileInput, SkillSource, SkillSummary } from '@/types/workstation';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';

interface AvatarPresetDefinition {
  key: string;
  label: string;
  Icon: ComponentType<{ className?: string }>;
  aliases: readonly string[];
}

const AVATAR_PRESETS: readonly AvatarPresetDefinition[] = [
  { key: 'compass', label: '架构导航', Icon: CompassIcon, aliases: ['compass', '🧭', '🏗️'] },
  { key: 'shield', label: '安全审计', Icon: ShieldCheckIcon, aliases: ['shield', '🛡️'] },
  { key: 'palette', label: '界面设计', Icon: PaletteIcon, aliases: ['palette', '🎨'] },
  { key: 'zap', label: '性能加速', Icon: ZapIcon, aliases: ['zap', '⚡'] },
  { key: 'microscope', label: '深度研究', Icon: MicroscopeIcon, aliases: ['microscope', '🔬'] },
  { key: 'ruler', label: '工程规范', Icon: RulerIcon, aliases: ['ruler', '📐'] },
  { key: 'flask', label: '实验验证', Icon: FlaskConicalIcon, aliases: ['flask', '🧪'] },
  { key: 'book', label: '知识文档', Icon: BookOpenIcon, aliases: ['book', '📚'] },
  { key: 'code', label: '代码开发', Icon: Code2Icon, aliases: ['code', '💻'] },
  { key: 'bot', label: '通用智能体', Icon: BotIcon, aliases: ['bot', '🤖'] },
];

const EMOJI_PICTOGRAPH_RE = /\p{Extended_Pictographic}/u;
const DEFAULT_MODEL_SENTINEL = '__default__';

function findAvatarPreset(avatar: string | null | undefined): AvatarPresetDefinition | null {
  const raw = (avatar ?? '').trim();
  if (!raw) return AVATAR_PRESETS[AVATAR_PRESETS.length - 1] ?? null;
  const lowered = raw.toLowerCase();
  return (
    AVATAR_PRESETS.find(
      (preset) => preset.key === lowered || preset.aliases.includes(raw),
    ) ?? null
  );
}

function normalizeAvatarKey(avatar: string | null | undefined): string {
  const raw = (avatar ?? '').trim();
  if (!raw) return 'compass';
  const matched = findAvatarPreset(raw);
  if (matched) return matched.key;
  if (EMOJI_PICTOGRAPH_RE.test(raw)) return 'bot';
  return raw;
}

interface AgentAvatarGlyphProps {
  avatar: string | null | undefined;
  className?: string;
  iconClassName?: string;
}

/**
 * 渲染统一的单色矢量 Agent 头像徽标；自定义字母自动回退为 1-2 字符等宽缩写，绝不裸露系统彩色 Emoji。
 */
export function AgentAvatarGlyph({
  avatar,
  className,
  iconClassName,
}: AgentAvatarGlyphProps) {
  const raw = (avatar ?? '').trim();
  const preset = findAvatarPreset(raw);
  const FallbackBotIcon = BotIcon;

  let glyphContent: React.ReactNode;
  if (preset) {
    const PresetIcon = preset.Icon;
    glyphContent = <PresetIcon className={cn('size-4.5', iconClassName)} />;
  } else if (!raw || EMOJI_PICTOGRAPH_RE.test(raw)) {
    glyphContent = <FallbackBotIcon className={cn('size-4.5', iconClassName)} />;
  } else {
    const monogram = Array.from(raw).slice(0, 2).join('').toUpperCase();
    glyphContent = (
      <span className="font-mono text-xs font-semibold tracking-tight">{monogram}</span>
    );
  }

  return (
    <div
      className={cn(
        'flex size-10 shrink-0 items-center justify-center rounded-xl border border-primary/20 bg-primary/8 text-primary',
        className,
      )}
    >
      {glyphContent}
    </div>
  );
}

const SKILL_SOURCE_META: Record<
  SkillSource,
  { label: string; className: string }
> = {
  global: {
    label: 'global',
    className: 'border-primary/25 bg-primary/10 text-primary',
  },
  claude: {
    label: 'claude',
    className: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  },
  workspace: {
    label: 'workspace',
    className: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  },
};

function formatDate(ts: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function emptyAgentForm(): AgentProfileInput {
  return {
    name: '',
    avatar: 'compass',
    description: '',
    model: null,
    thinkingBudget: null,
    systemPrompt: '',
    enabledTools: ['read_file', 'list_dir', 'grep_search', 'find_files'],
    mcpServerIds: [],
    skillNames: [],
    kbIds: [],
  };
}

function formFromProfile(profile: AgentProfile): AgentProfileInput {
  return {
    id: profile.id,
    name: profile.name,
    avatar: normalizeAvatarKey(profile.avatar),
    description: profile.description,
    model: profile.model ?? null,
    thinkingBudget: profile.thinkingBudget ?? null,
    systemPrompt: profile.systemPrompt,
    enabledTools: [...profile.enabledTools],
    mcpServerIds: [...profile.mcpServerIds],
    skillNames: [...profile.skillNames],
    kbIds: [...profile.kbIds],
    builtin: profile.builtin,
  };
}

function toggleStringItem(list: readonly string[], value: string): string[] {
  return list.includes(value)
    ? list.filter((item) => item !== value)
    : [...list, value];
}

function ThemedCheckboxIndicator({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors duration-150',
        checked
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-input bg-background/80',
      )}
    >
      {checked && <CheckIcon className="size-2.5 stroke-[2.75]" />}
    </span>
  );
}

interface AgentEditorDialogProps {
  open: boolean;
  initial: AgentProfileInput;
  isEditing: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (input: AgentProfileInput) => Promise<void>;
}

function AgentEditorDialog({
  open,
  initial,
  isEditing,
  onOpenChange,
  onSave,
}: AgentEditorDialogProps) {
  const [form, setForm] = useState<AgentProfileInput>(initial);
  const [budgetText, setBudgetText] = useState<string>(
    initial.thinkingBudget ? String(initial.thinkingBudget) : '',
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { flat: availableModels } = useAvailableModels();
  const mcpServers = useMcpServersStore((s) => s.servers);
  const knowledgeBases = useKnowledgeStore((s) => s.knowledgeBases);
  const skills = useSkillsStore((s) => s.skills);

  useEffect(() => {
    if (open) {
      setForm({
        ...initial,
        avatar: normalizeAvatarKey(initial.avatar),
      });
      setBudgetText(initial.thinkingBudget ? String(initial.thinkingBudget) : '');
      setError(null);
    }
  }, [initial, open]);

  const modelOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of ALL_MODELS) map.set(m.id, `${m.label} (${m.groupLabel})`);
    for (const m of availableModels) map.set(m.id, `${m.label} (${m.groupLabel})`);
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }));
  }, [availableModels]);

  const activePresetKey = findAvatarPreset(form.avatar)?.key ?? null;

  const handleSubmit = async () => {
    const trimmedName = form.name.trim();
    if (!trimmedName) {
      setError('Agent 名称不能为空');
      return;
    }
    if (!form.systemPrompt.trim()) {
      setError('系统提示词不能为空');
      return;
    }
    const parsedBudget = budgetText.trim() ? Number(budgetText.trim()) : null;
    if (parsedBudget !== null && (!Number.isFinite(parsedBudget) || parsedBudget < 0)) {
      setError('Thinking Budget 必须是非负整数');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await onSave({
        ...form,
        name: trimmedName,
        avatar: normalizeAvatarKey(form.avatar),
        description: form.description.trim(),
        systemPrompt: form.systemPrompt.trim(),
        thinkingBudget: parsedBudget && parsedBudget > 0 ? Math.floor(parsedBudget) : null,
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] flex-col gap-3 overflow-hidden sm:max-w-2xl">
        <DialogHeader className="shrink-0">
          <DialogTitle>{isEditing ? `编辑 Agent「${initial.name}」` : '新建 Agent 角色'}</DialogTitle>
          <DialogDescription>
            配置角色指令、默认模型、思考预算以及可调用的本地工具、MCP、知识库与技能。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1.5 pb-3">
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_220px]">
              <div className="space-y-1.5">
                <Label htmlFor="agent-name">角色名称</Label>
                <div className="flex items-center gap-2.5">
                  <AgentAvatarGlyph avatar={form.avatar} className="size-9 rounded-lg" iconClassName="size-4" />
                  <Input
                    id="agent-name"
                    value={form.name}
                    placeholder="例如：架构评审专家"
                    onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="agent-avatar">矢量图标 / 缩写</Label>
                <Input
                  id="agent-avatar"
                  value={form.avatar}
                  placeholder="预设名或 1-2 字缩写"
                  onChange={(e) => setForm((prev) => ({ ...prev, avatar: e.target.value }))}
                  className="font-mono text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] text-muted-foreground">图标预设：</span>
              {AVATAR_PRESETS.map((preset) => {
                const PresetIcon = preset.Icon;
                const selected = activePresetKey === preset.key;
                return (
                  <button
                    key={preset.key}
                    type="button"
                    title={preset.label}
                    aria-label={`选择图标 ${preset.label}`}
                    onClick={() => setForm((prev) => ({ ...prev, avatar: preset.key }))}
                    className={cn(
                      'claw-press flex size-7 items-center justify-center rounded-md border transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]',
                      selected
                        ? 'border-primary bg-primary/12 text-primary ring-1 ring-primary/25'
                        : 'border-border bg-muted/30 text-muted-foreground hover:border-primary/35 hover:bg-muted hover:text-foreground',
                    )}
                  >
                    <PresetIcon className="size-3.5" />
                  </button>
                );
              })}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="agent-description">职责简介</Label>
              <Input
                id="agent-description"
                value={form.description}
                placeholder="一句话说明该 Agent 擅长的任务边界与交付标准"
                onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>绑定模型</Label>
              <Select
                value={form.model ?? DEFAULT_MODEL_SENTINEL}
                onValueChange={(value) =>
                  setForm((prev) => ({
                    ...prev,
                    model: value === DEFAULT_MODEL_SENTINEL ? null : value,
                  }))
                }
              >
                <SelectTrigger className="gap-2 overflow-hidden pr-2 [&>span]:min-w-0 [&>span]:truncate">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={DEFAULT_MODEL_SENTINEL}>跟随工作台默认模型</SelectItem>
                  {modelOptions.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="agent-thinking-budget">Thinking Budget (Tokens，0 为关闭)</Label>
              <Input
                id="agent-thinking-budget"
                type="number"
                min={0}
                step={1024}
                placeholder="例如：8192"
                value={budgetText}
                onChange={(e) => setBudgetText(e.target.value)}
                className="tabular-nums"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="agent-system-prompt">系统提示词 (System Prompt)</Label>
            <Textarea
              id="agent-system-prompt"
              value={form.systemPrompt}
              placeholder="定义角色视角、输出格式、安全边界与优先使用的工具策略..."
              className="min-h-24 text-xs leading-relaxed"
              onChange={(e) => setForm((prev) => ({ ...prev, systemPrompt: e.target.value }))}
            />
          </div>

          <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-semibold">
                启用内置工具 ({form.enabledTools.length}/{BUILTIN_TOOLS.length})
              </Label>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[11px]"
                  onClick={() =>
                    setForm((prev) => ({
                      ...prev,
                      enabledTools: BUILTIN_TOOLS.filter((t) => !t.dangerous).map((t) => t.name),
                    }))
                  }
                >
                  仅安全工具
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[11px]"
                  onClick={() =>
                    setForm((prev) => ({
                      ...prev,
                      enabledTools: BUILTIN_TOOLS.map((t) => t.name),
                    }))
                  }
                >
                  全选
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => setForm((prev) => ({ ...prev, enabledTools: [] }))}
                >
                  清空
                </Button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {BUILTIN_TOOLS.map((tool) => {
                const checked = form.enabledTools.includes(tool.name);
                return (
                  <label
                    key={tool.name}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs transition-colors',
                      checked
                        ? 'border-primary/40 bg-primary/8 text-foreground'
                        : 'border-border bg-background text-muted-foreground hover:bg-muted/40',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setForm((prev) => ({
                          ...prev,
                          enabledTools: toggleStringItem(prev.enabledTools, tool.name),
                        }))
                      }
                      className="sr-only"
                    />
                    <ThemedCheckboxIndicator checked={checked} />
                    <span className="truncate font-mono">{tool.name}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
              <Label className="text-xs font-semibold">
                MCP Server ({form.mcpServerIds.length})
              </Label>
              {mcpServers.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">暂无已安装 MCP</p>
              ) : (
                <div className="max-h-32 space-y-1.5 overflow-y-auto">
                  {mcpServers.map((server) => {
                    const checked = form.mcpServerIds.includes(server.id);
                    return (
                      <label
                        key={server.id}
                        className="flex cursor-pointer items-center gap-2 text-xs"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setForm((prev) => ({
                              ...prev,
                              mcpServerIds: toggleStringItem(prev.mcpServerIds, server.id),
                            }))
                          }
                          className="sr-only"
                        />
                        <ThemedCheckboxIndicator checked={checked} />
                        <span className="truncate">{server.name}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
              <Label className="text-xs font-semibold">
                绑定知识库 ({form.kbIds.length})
              </Label>
              {knowledgeBases.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">暂无知识库</p>
              ) : (
                <div className="max-h-32 space-y-1.5 overflow-y-auto">
                  {knowledgeBases.map((kb) => {
                    const checked = form.kbIds.includes(kb.id);
                    return (
                      <label key={kb.id} className="flex cursor-pointer items-center gap-2 text-xs">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setForm((prev) => ({
                              ...prev,
                              kbIds: toggleStringItem(prev.kbIds, kb.id),
                            }))
                          }
                          className="sr-only"
                        />
                        <ThemedCheckboxIndicator checked={checked} />
                        <span className="truncate">{kb.name}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
              <Label className="text-xs font-semibold">
                绑定 Skills ({form.skillNames.length})
              </Label>
              {skills.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">暂无本地 Skill</p>
              ) : (
                <div className="max-h-32 space-y-1.5 overflow-y-auto">
                  {skills.map((skill) => {
                    const checked = form.skillNames.includes(skill.name);
                    return (
                      <label
                        key={skill.path}
                        className="flex cursor-pointer items-center gap-2 text-xs"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setForm((prev) => ({
                              ...prev,
                              skillNames: toggleStringItem(prev.skillNames, skill.name),
                            }))
                          }
                          className="sr-only"
                        />
                        <ThemedCheckboxIndicator checked={checked} />
                        <span className="truncate font-mono">{skill.name}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {error && <p className="shrink-0 text-xs text-destructive">{error}</p>}

        <DialogFooter className="mt-1 shrink-0 border-t border-border/70 bg-background pt-3">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" onClick={() => void handleSubmit()} disabled={saving}>
            {saving && <Spinner size="sm" />}
            {isEditing ? '保存修改' : '创建 Agent'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface NewSkillDialogProps {
  open: boolean;
  workspaceName: string | null;
  workspaceRoot: string | null;
  onOpenChange: (open: boolean) => void;
  onSave: (
    name: string,
    description: string,
    body: string,
    workspaceRoot: string | null,
  ) => Promise<void>;
}

function NewSkillDialog({
  open,
  workspaceName,
  workspaceRoot,
  onOpenChange,
  onSave,
}: NewSkillDialogProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [scope, setScope] = useState<'global' | 'workspace'>('global');
  const [body, setBody] = useState(
    '## 目标\n描述该技能适用的工程任务与触发条件。\n\n## 执行规范\n1. 先检查上下文与类型契约。\n2. 输出可执行、可验证的结论。\n',
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName('');
      setDescription('');
      setScope(workspaceRoot ? 'workspace' : 'global');
      setError(null);
    }
  }, [open, workspaceRoot]);

  const handleSave = async () => {
    const slug = name.trim().toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '');
    if (!slug) {
      setError('Skill 标识名不能为空（建议使用 kebab-case，如 api-review）');
      return;
    }
    if (!description.trim()) {
      setError('请填写简短描述，便于模型按需召回该技能');
      return;
    }
    const trimmedBody = body.trim();
    const fullContent = trimmedBody.startsWith('---')
      ? trimmedBody
      : `---\nname: ${slug}\ndescription: ${description.trim()}\n---\n\n${trimmedBody}\n`;

    setSaving(true);
    setError(null);
    try {
      await onSave(
        slug,
        description.trim(),
        fullContent,
        scope === 'workspace' ? workspaceRoot : null,
      );
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] flex-col gap-3 overflow-hidden sm:max-w-2xl">
        <DialogHeader className="shrink-0">
          <DialogTitle>新建本地 SKILL.md</DialogTitle>
          <DialogDescription>
            保存为标准 Frontmatter + Markdown 技能文件，可立即在对话{' '}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">
              /skill:
            </code>{' '}
            与 Agent 绑定中使用。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1 pb-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="skill-name">Skill 名称 (kebab-case)</Label>
              <Input
                id="skill-name"
                value={name}
                placeholder="例如：pr-security-review"
                className="font-mono text-xs"
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>保存位置</Label>
              <Select
                value={scope}
                onValueChange={(v) => setScope(v as 'global' | 'workspace')}
              >
                <SelectTrigger className="gap-2 overflow-hidden pr-2 [&>span]:min-w-0 [&>span]:truncate">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="global">global (~/.agents &amp; ~/.claw)</SelectItem>
                  {workspaceRoot && (
                    <SelectItem value="workspace">
                      当前工作区 ({workspaceName ?? workspaceRoot}/.claw/skills/)
                    </SelectItem>
                  )}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="skill-description">触发描述</Label>
            <Input
              id="skill-description"
              value={description}
              placeholder="说明该技能解决什么问题以及何时应激活"
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="skill-body">SKILL.md 正文</Label>
            <Textarea
              id="skill-body"
              value={body}
              spellCheck={false}
              className="min-h-44 font-mono text-xs leading-relaxed"
              onChange={(e) => setBody(e.target.value)}
            />
          </div>
        </div>

        {error && <p className="shrink-0 text-xs text-destructive">{error}</p>}

        <DialogFooter className="mt-1 shrink-0 border-t border-border/70 bg-background pt-3">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" onClick={() => void handleSave()} disabled={saving}>
            {saving && <Spinner size="sm" />}
            保存 SKILL.md
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const AGENT_FILTER_OPTIONS = [
  { id: 'all', label: '全部' },
  { id: 'builtin', label: '内置角色' },
  { id: 'custom', label: '自定义' },
] as const;

const SKILL_SOURCE_FILTER_OPTIONS = [
  { id: 'all', label: '全部来源' },
  { id: 'global', label: 'global (~/.agents & ~/.claw)' },
  { id: 'claude', label: 'claude (~/.claude/skills)' },
  { id: 'workspace', label: 'workspace (.claw/skills)' },
] as const;

/**
 * Claw 2.0 Agent 角色工作台与本地 SKILL.md 技能库视图。
 */
export function AgentsSkillsView() {
  const activeNavView = useWorkstationStore((s) => s.activeNavView);
  const setActiveNavView = useWorkstationStore((s) => s.setActiveNavView);

  const profiles = useAgentsStore((s) => s.profiles);
  const activeProfileId = useAgentsStore((s) => s.activeProfileId);
  const agentsHydrated = useAgentsStore((s) => s.hydrated);
  const agentsLoading = useAgentsStore((s) => s.loading);
  const agentsError = useAgentsStore((s) => s.error);
  const hydrateAgents = useAgentsStore((s) => s.hydrate);
  const setActiveProfile = useAgentsStore((s) => s.setActiveProfile);
  const upsertProfile = useAgentsStore((s) => s.upsertProfile);
  const deleteProfile = useAgentsStore((s) => s.deleteProfile);

  const skills = useSkillsStore((s) => s.skills);
  const selectedSkillNames = useSkillsStore((s) => s.selectedSkillNames);
  const contentCache = useSkillsStore((s) => s.contentCache);
  const skillsHydrated = useSkillsStore((s) => s.hydrated);
  const skillsLoading = useSkillsStore((s) => s.loading);
  const skillsError = useSkillsStore((s) => s.error);
  const hydrateSkills = useSkillsStore((s) => s.hydrate);
  const toggleSkill = useSkillsStore((s) => s.toggleSkill);
  const readSkill = useSkillsStore((s) => s.readSkill);
  const saveSkill = useSkillsStore((s) => s.saveSkill);

  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId],
  );

  const knowledgeHydrated = useKnowledgeStore((s) => s.hydrated);
  const hydrateKnowledge = useKnowledgeStore((s) => s.hydrate);
  const mcpHydrated = useMcpServersStore((s) => s.hydrated);
  const hydrateMcp = useMcpServersStore((s) => s.hydrate);
  const defaultModel = useSettingsStore((s) => s.defaultModel);

  const [tab, setTab] = useState<'agents' | 'skills'>(
    activeNavView === 'skills' ? 'skills' : 'agents',
  );
  const [agentQuery, setAgentQuery] = useState('');
  const [agentFilter, setAgentFilter] = useState<'all' | 'builtin' | 'custom'>('all');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorInitial, setEditorInitial] = useState<AgentProfileInput>(emptyAgentForm);
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [deletingProfile, setDeletingProfile] = useState<AgentProfile | null>(null);
  const [startingAgentId, setStartingAgentId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [skillQuery, setSkillQuery] = useState('');
  const [skillSourceFilter, setSkillSourceFilter] = useState<'all' | SkillSource>('all');
  const [activeSkillPath, setActiveSkillPath] = useState<string | null>(null);
  const [loadingSkillContent, setLoadingSkillContent] = useState(false);
  const [copiedSkillPath, setCopiedSkillPath] = useState<string | null>(null);
  const [newSkillOpen, setNewSkillOpen] = useState(false);

  useEffect(() => {
    if (activeNavView === 'skills') setTab('skills');
    else if (activeNavView === 'agents') setTab('agents');
  }, [activeNavView]);

  useEffect(() => {
    if (!agentsHydrated) void hydrateAgents();
    if (!skillsHydrated) void hydrateSkills(activeWorkspace?.rootPath ?? null);
    if (!knowledgeHydrated) void hydrateKnowledge();
    if (!mcpHydrated) void hydrateMcp().catch(() => {});
  }, [
    activeWorkspace?.rootPath,
    agentsHydrated,
    hydrateAgents,
    hydrateKnowledge,
    hydrateMcp,
    hydrateSkills,
    knowledgeHydrated,
    mcpHydrated,
    skillsHydrated,
  ]);

  const filteredProfiles = useMemo(() => {
    const q = agentQuery.trim().toLowerCase();
    return profiles.filter((p) => {
      if (agentFilter === 'builtin' && !p.builtin) return false;
      if (agentFilter === 'custom' && p.builtin) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        (p.model ?? '').toLowerCase().includes(q)
      );
    });
  }, [agentFilter, agentQuery, profiles]);

  const filteredSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase();
    return skills.filter((s) => {
      if (skillSourceFilter !== 'all' && s.source !== skillSourceFilter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.path.toLowerCase().includes(q)
      );
    });
  }, [skillQuery, skillSourceFilter, skills]);

  const activeSkill: SkillSummary | null = useMemo(() => {
    if (activeSkillPath) {
      const found = filteredSkills.find((s) => s.path === activeSkillPath);
      if (found) return found;
    }
    return filteredSkills[0] ?? null;
  }, [activeSkillPath, filteredSkills]);

  useEffect(() => {
    if (!activeSkill) return;
    if (contentCache[activeSkill.path] !== undefined) return;
    let cancelled = false;
    setLoadingSkillContent(true);
    void readSkill(activeSkill.path)
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingSkillContent(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSkill, contentCache, readSkill]);

  const openCreateAgent = () => {
    setEditingProfileId(null);
    setEditorInitial(emptyAgentForm());
    setEditorOpen(true);
  };

  const openEditAgent = (profile: AgentProfile) => {
    setEditingProfileId(profile.id);
    setEditorInitial(formFromProfile(profile));
    setEditorOpen(true);
  };

  const handleStartChatWithAgent = async (profile: AgentProfile) => {
    setStartingAgentId(profile.id);
    setActionError(null);
    try {
      setActiveProfile(profile.id);
      const conv = await conversationApi.create({
        title: `${profile.name} · 新会话`,
        model: profile.model ?? defaultModel,
        system_prompt: profile.systemPrompt || null,
        thinking_enabled: Boolean(profile.thinkingBudget && profile.thinkingBudget > 0),
        thinking_budget: profile.thinkingBudget ?? null,
        workspace_id: activeWorkspaceId,
        agent_profile_id: profile.id,
      });
      useConversationsStore.getState().upsert(conv);
      useConversationsStore.getState().setCurrent(conv.id);
      useChatStore.getState().setConversation(conv.id, []);
      setActiveNavView('chat');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setStartingAgentId(null);
    }
  };

  const handleCopySkill = async (skill: SkillSummary) => {
    const text = contentCache[skill.path] ?? '';
    if (!text) return;
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedSkillPath(skill.path);
      setTimeout(() => setCopiedSkillPath((cur) => (cur === skill.path ? null : cur)), 1600);
    } catch {
      // ignore clipboard denial
    }
  };

  return (
    <div className="claw-view-enter flex h-full min-h-0 w-full min-w-0 flex-1 flex-col bg-background">
      <Tabs
        value={tab}
        onValueChange={(value) => setTab(value as 'agents' | 'skills')}
        className="flex min-h-0 flex-1 flex-col"
      >
        <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-border/70 px-5">
          <div className="flex min-w-0 items-center gap-2">
            <BotIcon className="size-4 shrink-0 text-primary" />
            <h1 className="shrink-0 text-sm font-semibold tracking-tight text-foreground">
              Agent 与本地技能工作台
            </h1>
            <Badge variant="secondary" className="shrink-0 px-1.5 py-0.5 text-[11px] tabular-nums">
              {profiles.length} Agents · {skills.length} Skills
            </Badge>
            <p className="hidden xl:inline min-w-0 truncate text-xs text-muted-foreground">
              管理专业化 Agent 角色配置与本地 SKILL.md 技能库
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <TabsList className="h-8 p-0.5">
              <TabsTrigger
                value="agents"
                className="claw-press h-7 gap-1.5 px-2.5 text-xs transition-all duration-200"
              >
                <BotIcon className="size-3.5" />
                Agent 角色工作台
              </TabsTrigger>
              <TabsTrigger
                value="skills"
                className="claw-press h-7 gap-1.5 px-2.5 text-xs transition-all duration-200"
              >
                <BookOpenIcon className="size-3.5" />
                本地 SKILL.md 技能库
              </TabsTrigger>
            </TabsList>

            {tab === 'agents' ? (
              <Button size="sm" className="claw-press h-8 text-xs" onClick={openCreateAgent}>
                <PlusIcon className="size-3.5" />
                新建 Agent
              </Button>
            ) : (
              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  className="claw-press h-8 text-xs"
                  onClick={() =>
                    void hydrateSkills(activeWorkspace?.rootPath ?? null, { force: true })
                  }
                  disabled={skillsLoading}
                >
                  {skillsLoading ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3.5" />}
                  重新扫描
                </Button>
                <Button
                  size="sm"
                  className="claw-press h-8 text-xs"
                  onClick={() => setNewSkillOpen(true)}
                >
                  <PlusIcon className="size-3.5" />
                  新建 Skill
                </Button>
              </div>
            )}
          </div>
        </header>

        {(actionError || agentsError || skillsError) && (
          <div className="claw-panel-enter mx-5 mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {actionError ?? agentsError ?? skillsError}
          </div>
        )}

        <TabsContent
          value="agents"
          className="claw-panel-enter min-h-0 flex-1 overflow-y-auto px-5 py-4"
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="relative w-full max-w-sm">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={agentQuery}
                onChange={(e) => setAgentQuery(e.target.value)}
                placeholder="搜索 Agent 名称、职责或模型..."
                className="h-8 pl-8 text-xs"
              />
            </div>
            <div
              role="group"
              aria-label="Agent 角色筛选"
              className="relative grid grid-cols-3 items-center rounded-lg border bg-muted/30 p-0.5"
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc((100%-0.25rem)/3)] rounded-md bg-background shadow-xs transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
                style={{
                  transform: `translateX(${Math.max(
                    0,
                    AGENT_FILTER_OPTIONS.findIndex((item) => item.id === agentFilter),
                  ) * 100}%)`,
                }}
              />
              {AGENT_FILTER_OPTIONS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setAgentFilter(item.id)}
                  className={cn(
                    'claw-press relative z-10 rounded-md px-3 py-1 text-center text-xs font-medium whitespace-nowrap transition-colors duration-200',
                    agentFilter === item.id
                      ? 'text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {agentsLoading && profiles.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
              <Spinner size="sm" />
              正在加载 Agent 角色...
            </div>
          ) : filteredProfiles.length === 0 ? (
            <div className="claw-panel-enter flex flex-col items-center justify-center rounded-xl border border-dashed py-16 text-center">
              <BotIcon className="size-8 text-muted-foreground/50" />
              <p className="mt-3 text-sm font-medium">没有匹配的 Agent 角色</p>
              <p className="mt-1 text-xs text-muted-foreground">
                调整筛选条件或创建一个绑定专属工具与知识库的新角色。
              </p>
              <Button size="sm" className="claw-press mt-4" onClick={openCreateAgent}>
                <PlusIcon className="size-4" />
                新建 Agent
              </Button>
            </div>
          ) : (
            <div
              key={agentFilter}
              className="claw-panel-enter grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3"
            >
              {filteredProfiles.map((profile) => {
                const isSelected = activeProfileId === profile.id;
                const isStarting = startingAgentId === profile.id;
                return (
                  <article
                    key={profile.id}
                    className={cn(
                      'group flex h-full flex-col rounded-xl border bg-card p-4 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:border-primary/45 hover:shadow-md',
                      isSelected && 'border-primary/60 shadow-xs ring-1 ring-primary/20',
                    )}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <AgentAvatarGlyph
                          avatar={profile.avatar}
                          className="transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-105 group-hover:border-primary/35"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h2 className="truncate text-sm font-semibold">{profile.name}</h2>
                            {profile.builtin && (
                              <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                                内置
                              </Badge>
                            )}
                            {isSelected && (
                              <span className="inline-flex items-center rounded-full border border-primary/30 bg-primary/10 px-1.5 py-0 text-[10px] font-medium text-primary">
                                当前激活
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                              {profile.model ?? '跟随默认模型'}
                            </span>
                            {profile.thinkingBudget ? (
                              <span className="inline-flex items-center rounded border border-primary/20 bg-primary/5 px-1.5 py-0.5 text-[10px] text-primary tabular-nums">
                                思考 {Math.round(profile.thinkingBudget / 1000)}k
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="claw-press"
                          aria-label={`编辑 ${profile.name}`}
                          onClick={() => openEditAgent(profile)}
                        >
                          <PencilIcon className="size-3.5" />
                        </Button>
                        {!profile.builtin && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="claw-press"
                            aria-label={`删除 ${profile.name}`}
                            onClick={() => setDeletingProfile(profile)}
                          >
                            <Trash2Icon className="size-3.5 text-muted-foreground hover:text-destructive" />
                          </Button>
                        )}
                      </div>
                    </div>

                    <p className="mt-3 line-clamp-2 min-h-8 text-xs leading-relaxed text-muted-foreground">
                      {profile.description || profile.systemPrompt}
                    </p>

                    <div className="mt-auto pt-3">
                      <div className="grid grid-cols-4 gap-1.5 rounded-lg border bg-muted/20 p-2 text-[11px] tabular-nums transition-colors duration-200 group-hover:border-primary/20 group-hover:bg-muted/30">
                        <div className="flex flex-col items-center gap-0.5">
                          <span className="flex items-center gap-1 text-muted-foreground">
                            <WrenchIcon className="size-3" />
                            工具
                          </span>
                          <span className="font-semibold text-foreground">
                            {profile.enabledTools.length}
                          </span>
                        </div>
                        <div className="flex flex-col items-center gap-0.5">
                          <span className="flex items-center gap-1 text-muted-foreground">
                            <ServerIcon className="size-3" />
                            MCP
                          </span>
                          <span className="font-semibold text-foreground">
                            {profile.mcpServerIds.length}
                          </span>
                        </div>
                        <div className="flex flex-col items-center gap-0.5">
                          <span className="flex items-center gap-1 text-muted-foreground">
                            <DatabaseIcon className="size-3" />
                            知识库
                          </span>
                          <span className="font-semibold text-foreground">
                            {profile.kbIds.length}
                          </span>
                        </div>
                        <div className="flex flex-col items-center gap-0.5">
                          <span className="flex items-center gap-1 text-muted-foreground">
                            <LayersIcon className="size-3" />
                            Skills
                          </span>
                          <span className="font-semibold text-foreground">
                            {profile.skillNames.length}
                          </span>
                        </div>
                      </div>

                      <div className="mt-3 flex items-center justify-between gap-2 border-t border-border/70 pt-3">
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          更新于 {formatDate(profile.updatedAt)}
                        </span>
                        <Button
                          size="sm"
                          className="claw-press h-8 text-xs"
                          disabled={isStarting}
                          onClick={() => void handleStartChatWithAgent(profile)}
                        >
                          {isStarting ? (
                            <Spinner size="sm" />
                          ) : (
                            <MessageSquarePlusIcon className="size-3.5" />
                          )}
                          以此 Agent 开始对话
                        </Button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </TabsContent>

        <TabsContent
          value="skills"
          className="claw-panel-enter min-h-0 flex-1 overflow-hidden px-5 py-4"
        >
          <div className="flex h-full min-h-0 flex-col gap-3">
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
              <div className="relative w-full max-w-sm">
                <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={skillQuery}
                  onChange={(e) => setSkillQuery(e.target.value)}
                  placeholder="搜索 Skill 名称、描述或路径..."
                  className="h-8 pl-8 text-xs"
                />
              </div>

              <div
                role="group"
                aria-label="Skill 来源筛选"
                className="flex flex-wrap items-center gap-1 rounded-lg border bg-muted/30 p-0.5"
              >
                {SKILL_SOURCE_FILTER_OPTIONS.map((item) => {
                  const isActive = skillSourceFilter === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSkillSourceFilter(item.id)}
                      className={cn(
                        'claw-press rounded-md px-2.5 py-1 text-xs font-medium transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                        isActive
                          ? 'bg-background text-primary shadow-xs ring-1 ring-primary/25'
                          : 'text-muted-foreground hover:bg-background/50 hover:text-foreground',
                      )}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
              <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card">
                <div className="flex h-12 shrink-0 items-center justify-between border-b border-border/70 bg-muted/20 px-3.5 text-xs text-muted-foreground">
                  <span className="font-medium">已发现技能 ({filteredSkills.length})</span>
                  <span className="tabular-nums">对话已启用 {selectedSkillNames.length}</span>
                </div>
                <div
                  key={skillSourceFilter}
                  className="claw-panel-enter min-h-0 flex-1 divide-y overflow-y-auto"
                >
                  {filteredSkills.length === 0 ? (
                    <div className="p-8 text-center text-xs text-muted-foreground">
                      暂无匹配的本地 Skill，点击右上角「新建 Skill」创建。
                    </div>
                  ) : (
                    filteredSkills.map((skill) => {
                      const active = activeSkill?.path === skill.path;
                      const enabledInChat = selectedSkillNames.includes(skill.name);
                      const sourceMeta = SKILL_SOURCE_META[skill.source];
                      return (
                        <button
                          key={skill.path}
                          type="button"
                          onClick={() => setActiveSkillPath(skill.path)}
                          className={cn(
                            'claw-press relative flex w-full flex-col gap-1.5 px-3.5 py-3 text-left transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-muted/40',
                            active && 'bg-primary/6',
                          )}
                        >
                          <span
                            aria-hidden="true"
                            className={cn(
                              'absolute inset-y-2 left-0 w-0.5 rounded-r bg-primary transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                              active ? 'scale-y-100 opacity-100' : 'scale-y-50 opacity-0',
                            )}
                          />
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-mono text-xs font-semibold text-foreground">
                              {skill.name}
                            </span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {enabledInChat && (
                                <span
                                  className="size-2 rounded-full bg-primary transition-transform duration-200"
                                  title="已在对话启用"
                                />
                              )}
                              <span
                                className={cn(
                                  'rounded border px-1.5 py-0.5 text-[10px] font-medium',
                                  sourceMeta.className,
                                )}
                              >
                                {sourceMeta.label}
                              </span>
                            </div>
                          </div>
                          <p className="line-clamp-2 text-xs text-muted-foreground">
                            {skill.description}
                          </p>
                          <span className="truncate font-mono text-[10px] text-muted-foreground/80">
                            {skill.path}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card">
                <div
                  key={activeSkill?.path ?? 'empty'}
                  className="claw-panel-enter flex min-h-0 flex-1 flex-col"
                >
                  {activeSkill ? (
                    <>
                      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border/70 bg-muted/20 px-4">
                        <div className="flex min-w-0 items-center gap-2">
                          <FileTextIcon className="size-4 shrink-0 text-primary" />
                          <h3 className="shrink-0 truncate font-mono text-sm font-semibold">
                            {activeSkill.name}
                          </h3>
                          <span
                            className={cn(
                              'shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium',
                              SKILL_SOURCE_META[activeSkill.source].className,
                            )}
                          >
                            {SKILL_SOURCE_META[activeSkill.source].label}
                          </span>
                          <span className="hidden xl:inline-flex min-w-0 items-center gap-1 truncate font-mono text-[11px] text-muted-foreground">
                            {activeSkill.source === 'workspace' ? (
                              <FolderOpenIcon className="size-3 shrink-0" />
                            ) : (
                              <GlobeIcon className="size-3 shrink-0" />
                            )}
                            <span className="truncate">{activeSkill.path}</span>
                          </span>
                        </div>

                        <div className="flex shrink-0 items-center gap-3">
                          <div className="flex items-center gap-2">
                            <Label className="text-xs whitespace-nowrap text-muted-foreground">
                              会话自动注入
                            </Label>
                            <Switch
                              aria-label={`启用技能 ${activeSkill.name}`}
                              checked={selectedSkillNames.includes(activeSkill.name)}
                              onCheckedChange={() => toggleSkill(activeSkill.name)}
                            />
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="claw-press h-7 px-2.5 text-xs"
                            onClick={() => void handleCopySkill(activeSkill)}
                          >
                            {copiedSkillPath === activeSkill.path ? (
                              <CheckIcon className="size-3.5 text-emerald-600" />
                            ) : (
                              <CopyIcon className="size-3.5" />
                            )}
                            {copiedSkillPath === activeSkill.path ? '已复制' : '复制全文'}
                          </Button>
                        </div>
                      </div>

                      <div className="min-h-0 flex-1 overflow-y-auto p-4">
                        {loadingSkillContent && contentCache[activeSkill.path] === undefined ? (
                          <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
                            <Spinner size="sm" />
                            正在读取 SKILL.md 内容...
                          </div>
                        ) : (
                          <pre className="whitespace-pre-wrap break-words rounded-lg border bg-muted/20 p-4 font-mono text-xs leading-relaxed text-foreground">
                            {contentCache[activeSkill.path] ?? ''}
                          </pre>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-xs text-muted-foreground">
                      <BookOpenIcon className="mb-2 size-7 opacity-40" />
                      从左侧选择一个 Skill 查看完整 SKILL.md 规范内容
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </TabsContent>
      </Tabs>

      <AgentEditorDialog
        open={editorOpen}
        initial={editorInitial}
        isEditing={Boolean(editingProfileId)}
        onOpenChange={setEditorOpen}
        onSave={async (input) => {
          await upsertProfile(input);
        }}
      />

      <NewSkillDialog
        open={newSkillOpen}
        workspaceName={activeWorkspace?.name ?? null}
        workspaceRoot={activeWorkspace?.rootPath ?? null}
        onOpenChange={setNewSkillOpen}
        onSave={async (name, description, body, workspaceRoot) => {
          const saved = await saveSkill(name, description, body, workspaceRoot);
          setActiveSkillPath(saved.path);
        }}
      />

      <ConfirmDialog
        open={Boolean(deletingProfile)}
        onOpenChange={(open) => {
          if (!open) setDeletingProfile(null);
        }}
        title={`删除 Agent「${deletingProfile?.name ?? ''}」`}
        description="删除后无法恢复，已有历史会话不受影响。"
        confirmText="删除"
        destructive
        onConfirm={async () => {
          if (deletingProfile) {
            await deleteProfile(deletingProfile.id);
            setDeletingProfile(null);
          }
        }}
      />
    </div>
  );
}
