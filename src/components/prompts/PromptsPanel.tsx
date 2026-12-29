import { useMemo, useRef, useState } from 'react';
import {
  BracesIcon,
  ListIcon,
  PlusIcon,
  SaveIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';

import { usePrompts } from '@/hooks/usePrompts';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Badge } from '@/components/ui/badge';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { cn } from '@/lib/utils';

interface Props {
  /** 当前会话的 system prompt id（可空） */
  activePresetId?: string | null;
  /** 用户在编辑会话 system prompt 时的实时值 */
  draftSystemPrompt?: string;
  /** 用户选择预设时调用 */
  onApplyPreset?: (presetId: string | null) => void;
  className?: string;
}

type EditorMode = 'view' | 'create' | 'edit';

const TEMPLATE_VARIABLE_CHIPS: ReadonlyArray<{
  key: string;
  label: string;
  token: string;
}> = [
  { key: 'language', label: '语言', token: '{{language}}' },
  { key: 'topic', label: '主题', token: '{{topic}}' },
  { key: 'audience', label: '受众', token: '{{audience}}' },
  { key: 'format', label: '格式', token: '{{format}}' },
  { key: 'context', label: '背景', token: '{{context}}' },
];

function extractTemplateVariables(text: string): string[] {
  const matches = new Set<string>();
  const re = /\{\{\s*([a-zA-Z0-9_\u4e00-\u9fff]+)\s*\}\}/g;
  let match = re.exec(text);
  while (match) {
    if (match[1]) matches.add(match[1]);
    match = re.exec(text);
  }
  return Array.from(matches);
}

export function PromptsPanel({
  activePresetId,
  draftSystemPrompt,
  onApplyPreset,
  className,
}: Props) {
  const prompts = usePrompts();
  const [selectedId, setSelectedId] = useState<string | null>(activePresetId ?? null);
  const [mode, setMode] = useState<EditorMode>('view');
  const [name, setName] = useState('');
  const [content, setContent] = useState('');
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const [narrowDrawerOpen, setNarrowDrawerOpen] = useState(false);

  const lastSelectedIdRef = useRef<string | null>(activePresetId ?? null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const selected = prompts.list.find((p) => p.id === selectedId);
  const isEditing = mode === 'create' || mode === 'edit';

  const detectedDraftVars = useMemo(
    () => extractTemplateVariables(content),
    [content],
  );
  const detectedSelectedVars = useMemo(
    () => (selected ? extractTemplateVariables(selected.content) : []),
    [selected],
  );

  const startNew = () => {
    if (selectedId) {
      lastSelectedIdRef.current = selectedId;
    }
    setSelectedId(null);
    setName('');
    setContent('');
    setMode('create');
    setNarrowDrawerOpen(false);
  };

  const startEdit = () => {
    if (!selected) return;
    lastSelectedIdRef.current = selected.id;
    setName(selected.name);
    setContent(selected.content);
    setMode('edit');
  };

  const cancelEdit = () => {
    setMode('view');
    setName('');
    setContent('');
    if (!selectedId && lastSelectedIdRef.current) {
      const stillExists = prompts.list.some(
        (item) => item.id === lastSelectedIdRef.current,
      );
      if (stillExists) {
        setSelectedId(lastSelectedIdRef.current);
      }
    }
  };

  const insertVariableToken = (token: string) => {
    const el = textareaRef.current;
    if (!el) {
      setContent((prev) => (prev ? `${prev} ${token}` : token));
      return;
    }
    const start = el.selectionStart ?? content.length;
    const end = el.selectionEnd ?? content.length;
    const next = `${content.slice(0, start)}${token}${content.slice(end)}`;
    setContent(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + token.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

  const save = async () => {
    if (!name.trim() || !content.trim()) return;
    if (mode === 'edit' && selectedId) {
      await prompts.update(selectedId, { name: name.trim(), content });
    } else {
      const created = await prompts.create({ name: name.trim(), content });
      setSelectedId(created.id);
      lastSelectedIdRef.current = created.id;
    }
    setMode('view');
  };

  const remove = async () => {
    if (!selected || selected.builtin) return;
    await prompts.remove(selected.id);
    setSelectedId(null);
    lastSelectedIdRef.current = null;
    setMode('view');
  };

  const handleSelectPreset = (presetId: string) => {
    setSelectedId(presetId);
    lastSelectedIdRef.current = presetId;
    setMode('view');
    setNarrowDrawerOpen(false);
    onApplyPreset?.(presetId);
  };

  return (
    <div
      className={cn(
        '@container relative flex h-full min-h-0 overflow-hidden',
        className,
      )}
    >
      {/* 窄屏遮罩 */}
      {narrowDrawerOpen && (
        <button
          type="button"
          aria-label="关闭提示词预设列表"
          onClick={() => setNarrowDrawerOpen(false)}
          className="absolute inset-0 z-20 bg-black/25 @[540px]:hidden"
        />
      )}

      {/* 左侧：预设列表（540px 以下可抽屉展开，540-680px 收窄为 176px，680px+ 恢复 224px） */}
      <aside
        className={cn(
          'flex min-h-0 shrink-0 flex-col border-r border-border/70 bg-surface-subtle/95 transition-transform duration-200 @[540px]:static @[540px]:z-auto @[540px]:w-44 @[540px]:translate-x-0 @[540px]:bg-surface-subtle/40 @[680px]:w-56',
          narrowDrawerOpen
            ? 'absolute inset-y-0 left-0 z-30 w-56 translate-x-0 shadow-lg'
            : 'absolute inset-y-0 left-0 z-30 w-56 -translate-x-full @[540px]:translate-x-0',
        )}
      >
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3">
          <span className="truncate text-xs font-semibold text-foreground">
            系统提示词
          </span>
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="新建系统提示词预设"
              className="size-7"
              onClick={startNew}
            >
              <PlusIcon className="size-4" />
            </Button>
            {narrowDrawerOpen && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="收起预设列表"
                className="size-7 @[540px]:hidden"
                onClick={() => setNarrowDrawerOpen(false)}
              >
                <XIcon className="size-3.5" />
              </Button>
            )}
          </div>
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <div className="space-y-0.5 p-2">
            {prompts.list.length === 0 ? (
              <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                暂无提示词预设，点击右上角 + 新建
              </p>
            ) : (
              prompts.list.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handleSelectPreset(p.id)}
                  className={cn(
                    'flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted/70',
                    selectedId === p.id && 'bg-accent text-accent-foreground hover:bg-accent',
                  )}
                >
                  <span className="flex-1 truncate">{p.name}</span>
                  {p.builtin ? (
                    <Badge variant="outline" className="shrink-0 whitespace-nowrap px-1 text-[10px]">
                      内置
                    </Badge>
                  ) : null}
                </button>
              ))
            )}
          </div>
        </ScrollArea>
      </aside>

      {/* 右侧：编辑/预览 */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {isEditing ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-4">
              <div className="flex min-w-0 items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="展开预设列表"
                  className="size-7 shrink-0 @[540px]:hidden"
                  onClick={() => setNarrowDrawerOpen(true)}
                >
                  <ListIcon className="size-3.5" />
                </Button>
                <h3 className="truncate text-sm font-medium text-foreground">
                  {mode === 'edit' ? '编辑提示词预设' : '新建提示词预设'}
                </h3>
              </div>
              <span className="hidden shrink-0 whitespace-nowrap text-xs text-muted-foreground @[440px]:inline">
                支持 {'{{variable}}'} 模板占位符
              </span>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
              <div className="space-y-1.5">
                <Label htmlFor="prompt-preset-name">名称</Label>
                <Input
                  id="prompt-preset-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例：代码审查"
                />
              </div>

              <div className="flex min-h-0 flex-1 flex-col space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="prompt-preset-content">内容</Label>
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                      <BracesIcon className="size-3" />
                      快捷插入变量：
                    </span>
                    {TEMPLATE_VARIABLE_CHIPS.map((chip) => (
                      <button
                        key={chip.key}
                        type="button"
                        onClick={() => insertVariableToken(chip.token)}
                        title={`插入 ${chip.token}（${chip.label}）`}
                        className="rounded border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[10px] text-foreground transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary"
                      >
                        {chip.token}
                      </button>
                    ))}
                  </div>
                </div>
                <Textarea
                  ref={textareaRef}
                  id="prompt-preset-content"
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="你是一位精通 {{language}} 的资深工程师，请围绕 {{topic}} 提供清晰、可落地的建议…"
                  className="min-h-40 flex-1 resize-none font-mono text-sm"
                />
                <div className="rounded-lg border bg-surface-subtle/60 px-3 py-2 text-[11px] text-muted-foreground">
                  <p>
                    使用 <code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">{'{{变量名}}'}</code> 标记可复用参数占位符（如语言、受众、格式）。应用预设到会话后，可按需将占位符替换为具体上下文。
                  </p>
                  {detectedDraftVars.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <span>已识别变量：</span>
                      {detectedDraftVars.map((v) => (
                        <Badge
                          key={v}
                          variant="secondary"
                          className="px-1.5 py-0 font-mono text-[10px]"
                        >
                          {`{{${v}}}`}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={cancelEdit}>
                  取消
                </Button>
                <Button
                  type="button"
                  onClick={() => void save()}
                  disabled={!name.trim() || !content.trim()}
                >
                  <SaveIcon className="size-4" />
                  保存
                </Button>
              </div>
            </div>
          </div>
        ) : selected ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/70 px-4">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="展开预设列表"
                className="size-7 shrink-0 @[540px]:hidden"
                onClick={() => setNarrowDrawerOpen(true)}
              >
                <ListIcon className="size-3.5" />
              </Button>
              <h3 className="truncate text-sm font-medium text-foreground">
                {selected.name}
              </h3>
              {selected.builtin ? (
                <Badge variant="outline" className="shrink-0 whitespace-nowrap text-[10px]">
                  内置
                </Badge>
              ) : null}
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 whitespace-nowrap px-2.5 text-xs"
                  onClick={startEdit}
                >
                  编辑
                </Button>
                {!selected.builtin && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`删除预设 ${selected.name}`}
                    className="size-7 text-destructive hover:text-destructive"
                    onClick={() => setConfirmRemoveOpen(true)}
                  >
                    <Trash2Icon className="size-4" />
                  </Button>
                )}
              </div>
            </div>
            <ScrollArea className="min-h-0 flex-1">
              <div className="space-y-3 p-4">
                {detectedSelectedVars.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 rounded-lg border bg-surface-subtle/60 px-3 py-2 text-[11px] text-muted-foreground">
                    <BracesIcon className="size-3 text-primary" />
                    <span>包含模板变量：</span>
                    {detectedSelectedVars.map((v) => (
                      <Badge
                        key={v}
                        variant="secondary"
                        className="px-1.5 py-0 font-mono text-[10px]"
                      >
                        {`{{${v}}}`}
                      </Badge>
                    ))}
                  </div>
                )}
                <pre className="whitespace-pre-wrap font-mono text-sm">
                  {selected.content}
                </pre>
              </div>
            </ScrollArea>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/70 px-4">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="展开预设列表"
                className="size-7 shrink-0 @[540px]:hidden"
                onClick={() => setNarrowDrawerOpen(true)}
              >
                <ListIcon className="size-3.5" />
              </Button>
              <span className="text-xs font-medium text-muted-foreground">预设详情</span>
            </div>
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center text-sm text-muted-foreground">
              <p>选中左侧预设查看详情，或创建一个新的系统提示词预设。</p>
              <Button type="button" size="sm" variant="outline" onClick={startNew}>
                <PlusIcon className="size-3.5" />
                新建提示词预设
              </Button>
              {draftSystemPrompt && (
                <div className="mt-2 w-full max-w-2xl px-4 text-left">
                  <Label className="text-xs">当前会话 system prompt 预览：</Label>
                  <pre className="mt-2 whitespace-pre-wrap rounded-md border bg-muted/30 p-3 font-mono text-xs">
                    {draftSystemPrompt}
                  </pre>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmRemoveOpen}
        onOpenChange={setConfirmRemoveOpen}
        title={`删除预设「${selected?.name ?? ''}」`}
        description="此操作不可撤销。"
        confirmText="删除"
        destructive
        onConfirm={remove}
      />
    </div>
  );
}
