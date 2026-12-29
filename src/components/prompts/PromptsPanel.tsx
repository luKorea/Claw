import { useState } from 'react';
import { PlusIcon, SaveIcon, Trash2Icon } from 'lucide-react';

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

export function PromptsPanel({
  activePresetId,
  draftSystemPrompt,
  onApplyPreset,
  className,
}: Props) {
  const prompts = usePrompts();
  const [selectedId, setSelectedId] = useState<string | null>(activePresetId ?? null);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [content, setContent] = useState('');
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);

  const selected = prompts.list.find((p) => p.id === selectedId);

  const startNew = () => {
    setSelectedId(null);
    setName('');
    setContent('');
    setEditing(true);
  };

  const startEdit = () => {
    if (!selected) return;
    setName(selected.name);
    setContent(selected.content);
    setEditing(true);
  };

  const save = async () => {
    if (!name.trim() || !content.trim()) return;
    if (selectedId) {
      await prompts.update(selectedId, { name: name.trim(), content });
    } else {
      const created = await prompts.create({ name: name.trim(), content });
      setSelectedId(created.id);
    }
    setEditing(false);
  };

  const remove = async () => {
    if (!selected || selected.builtin) return;
    await prompts.remove(selected.id);
    setSelectedId(null);
  };

  return (
    <div className={cn('flex h-full min-h-0 overflow-hidden', className)}>
      {/* 左侧：预设列表 */}
      <div className="flex w-56 shrink-0 flex-col border-r border-border/70 bg-surface-subtle/40">
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3">
          <span className="text-xs font-semibold text-foreground">系统提示词</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="新建系统提示词预设"
            className="ml-auto size-7"
            onClick={startNew}
          >
            <PlusIcon className="size-4" />
          </Button>
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <div className="space-y-0.5 p-2">
            {prompts.list.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setSelectedId(p.id);
                  setEditing(false);
                  onApplyPreset?.(p.id);
                }}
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
            ))}
          </div>
        </ScrollArea>
      </div>

      {/* 右侧：编辑/预览 */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {editing || (!selected && !activePresetId) ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-4">
              <h3 className="truncate text-sm font-medium text-foreground">
                {selectedId ? '编辑提示词预设' : '新建提示词预设'}
              </h3>
              <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">
                支持 {'{{variable}}'} 模板变量
              </span>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
              <div className="space-y-2">
                <Label>名称</Label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例：代码审查"
                />
              </div>
              <div className="flex min-h-0 flex-1 flex-col space-y-2">
                <Label>内容（支持 {'{{variable}}'} 占位）</Label>
                <Textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="你是一位…"
                  className="flex-1 resize-none font-mono text-sm"
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setEditing(false)}>
                  取消
                </Button>
                <Button type="button" onClick={save} disabled={!name.trim() || !content.trim()}>
                  <SaveIcon className="size-4" />
                  保存
                </Button>
              </div>
            </div>
          </div>
        ) : selected ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/70 px-4">
              <h3 className="truncate text-sm font-medium text-foreground">{selected.name}</h3>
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
              <pre className="whitespace-pre-wrap p-4 font-mono text-sm">{selected.content}</pre>
            </ScrollArea>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex h-11 shrink-0 items-center border-b border-border/70 px-4">
              <span className="text-xs font-medium text-muted-foreground">预设详情</span>
            </div>
            <div className="flex flex-1 flex-col items-center justify-center p-4 text-sm text-muted-foreground">
              选中左侧预设查看，或点击 + 新建
              {draftSystemPrompt && (
                <div className="mt-4 w-full max-w-2xl px-4">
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
