import { useEffect, useMemo, useState } from 'react';
import {
  CheckSquareIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  SearchIcon,
  Share2Icon,
  SquareIcon,
  TagIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';

import { cancelActiveChatStream } from '@/hooks/useChat';
import { useConversations } from '@/hooks/useConversations';
import { dispatchOpenExportDialog } from '@/lib/conversation-export-events';
import {
  PRESET_CONVERSATION_TAGS,
  addConversationTag,
  collectConversationTagStats,
  getTagDotClass,
  getTagToneClass,
  parseConversationTags,
  serializeConversationTags,
  toggleConversationTag,
} from '@/lib/conversation-tags';
import { useChatStore } from '@/stores/chat';
import type { Conversation } from '@/types/conversation';

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { cn } from '@/lib/utils';

type DateGroupKey = 'today' | 'yesterday' | 'last7days' | 'earlier';

interface DateGroupSection {
  key: DateGroupKey;
  label: string;
  items: Conversation[];
}

const MS_PER_DAY = 86_400_000;
const MAX_COLLAPSED_FILTER_TAGS = 8;

function groupRegularConversationsByDate(
  conversations: readonly Conversation[],
  nowMs: number = Date.now(),
): DateGroupSection[] {
  const nowDate = new Date(nowMs);
  const startOfToday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
  ).getTime();
  const startOfYesterday = startOfToday - MS_PER_DAY;
  const startOfLast7Days = startOfToday - MS_PER_DAY * 6;

  const buckets: Record<DateGroupKey, Conversation[]> = {
    today: [],
    yesterday: [],
    last7days: [],
    earlier: [],
  };

  for (const item of conversations) {
    const ts = item.updated_at || item.created_at;
    if (ts >= startOfToday) {
      buckets.today.push(item);
    } else if (ts >= startOfYesterday) {
      buckets.yesterday.push(item);
    } else if (ts >= startOfLast7Days) {
      buckets.last7days.push(item);
    } else {
      buckets.earlier.push(item);
    }
  }

  const ordered: Array<{ key: DateGroupKey; label: string }> = [
    { key: 'today', label: '今天' },
    { key: 'yesterday', label: '昨天' },
    { key: 'last7days', label: '近 7 天' },
    { key: 'earlier', label: '更早' },
  ];

  return ordered
    .filter(({ key }) => buckets[key].length > 0)
    .map(({ key, label }) => ({ key, label, items: buckets[key] }));
}

interface ItemProps {
  id: string;
  title: string;
  tags: string[];
  pinned: boolean;
  active: boolean;
  selectionMode: boolean;
  selected: boolean;
  disabledSelection: boolean;
  onSelect: () => void;
  onToggleSelected: () => void;
  onTogglePin: () => void;
  onRename: (newTitle: string) => void;
  onUpdateTags: (nextTags: string[]) => void;
  onExport: () => void;
  onDelete: () => void;
}

function ConversationItem({
  title,
  tags,
  pinned,
  active,
  selectionMode,
  selected,
  disabledSelection,
  onSelect,
  onToggleSelected,
  onTogglePin,
  onRename,
  onUpdateTags,
  onExport,
  onDelete,
}: ItemProps) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [customTagDraft, setCustomTagDraft] = useState('');

  const availableTagChoices = useMemo(() => {
    const presetSet = new Set<string>(PRESET_CONVERSATION_TAGS);
    const customTags = tags.filter((tag) => !presetSet.has(tag));
    return [...PRESET_CONVERSATION_TAGS, ...customTags];
  }, [tags]);

  const handleAddInlineCustomTag = () => {
    const res = addConversationTag(tags, customTagDraft);
    if (!res.added) return;
    setCustomTagDraft('');
    onUpdateTags(res.tags);
  };

  return (
    <div
      className={cn(
        'group/item relative flex w-full min-w-0 items-center gap-1 overflow-hidden rounded-lg border px-2 text-sm transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)]',
        tags.length > 0 ? 'min-h-[46px] py-1.5' : 'h-8.5',
        active
          ? 'border-border/80 bg-background font-medium text-foreground shadow-2xs dark:border-white/10 dark:bg-surface-elevated'
          : 'border-transparent text-foreground/85 hover:bg-background/75 hover:text-foreground dark:hover:bg-white/[0.05]',
      )}
    >
      <div
        className={cn(
          'flex shrink-0 items-center overflow-hidden transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)]',
          selectionMode ? 'w-5 opacity-100' : 'w-0 opacity-0',
        )}
      >
        {selectionMode && (
          <button
            type="button"
            className="claw-press flex size-5 shrink-0 items-center justify-center text-muted-foreground transition-colors duration-150 hover:text-foreground"
            disabled={disabledSelection}
            onClick={(event) => {
              event.stopPropagation();
              onToggleSelected();
            }}
          >
            {selected ? (
              <CheckSquareIcon className="size-3.5 text-primary transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]" />
            ) : (
              <SquareIcon className="size-3.5 transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]" />
            )}
          </button>
        )}
      </div>

      {editing ? (
        <Input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => {
            if (value.trim()) onRename(value.trim());
            setEditing(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              if (value.trim()) onRename(value.trim());
              setEditing(false);
            } else if (e.key === 'Escape') {
              setValue(title);
              setEditing(false);
            }
          }}
          className="claw-panel-enter h-6.5 min-w-0 flex-1 bg-background text-xs"
        />
      ) : (
        <button
          type="button"
          onClick={selectionMode ? onToggleSelected : onSelect}
          title={title}
          className="claw-press flex min-w-0 flex-1 flex-col justify-center overflow-hidden pr-1 text-left"
        >
          <div className="flex w-full min-w-0 items-center">
            {pinned ? (
              <PinIcon
                className={cn(
                  'mr-1.5 size-3 shrink-0 transition-colors duration-180',
                  active ? 'text-primary' : 'text-primary/70',
                )}
              />
            ) : (
              <span
                aria-hidden="true"
                className={cn(
                  'shrink-0 rounded-full bg-primary transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  active
                    ? 'mr-1.5 size-1.5 scale-100 opacity-100'
                    : 'mr-0 size-0 scale-0 opacity-0',
                )}
              />
            )}
            <span className="block min-w-0 flex-1 truncate text-[13px] leading-snug">
              {title}
            </span>
          </div>
          {tags.length > 0 && (
            <div
              className={cn(
                'mt-1 flex min-w-0 items-center gap-1 overflow-hidden',
                pinned ? 'pl-[18px]' : active ? 'pl-3' : '',
              )}
            >
              {tags.slice(0, 2).map((tag) => (
                <span
                  key={tag}
                  data-testid="conversation-row-tag"
                  className={cn(
                    'inline-flex max-w-[88px] shrink-0 items-center gap-1 truncate rounded-full border px-1.5 py-0 text-[10px] leading-[16px] font-medium',
                    getTagToneClass(tag),
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn('size-1 shrink-0 rounded-full', getTagDotClass(tag))}
                  />
                  <span className="truncate">{tag}</span>
                </span>
              ))}
              {tags.length > 2 && (
                <span className="shrink-0 text-[10px] leading-[16px] text-muted-foreground/70">
                  +{tags.length - 2}
                </span>
              )}
            </div>
          )}
        </button>
      )}

      {!selectionMode && !editing && (
        <div
          className={cn(
            'flex shrink-0 items-center gap-0.5 overflow-hidden transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]',
            active
              ? 'max-w-14 opacity-100'
              : 'max-w-0 opacity-0 group-hover/item:max-w-14 group-hover/item:opacity-100 group-focus-within/item:max-w-14 group-focus-within/item:opacity-100',
          )}
        >
          <button
            type="button"
            aria-label={pinned ? `取消置顶 ${title}` : `置顶 ${title}`}
            title={pinned ? '取消置顶' : '置顶'}
            onClick={(e) => {
              e.stopPropagation();
              onTogglePin();
            }}
            className="claw-press flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-background/80 hover:text-foreground"
          >
            {pinned ? (
              <PinOffIcon className="size-3" />
            ) : (
              <PinIcon className="size-3" />
            )}
          </button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`更多操作 ${title}`}
                className="claw-press size-6 shrink-0 text-muted-foreground hover:text-foreground"
                onClick={(e) => e.stopPropagation()}
              >
                <MoreHorizontalIcon className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="right">
              <DropdownMenuItem onSelect={onTogglePin}>
                {pinned ? (
                  <>
                    <PinOffIcon className="size-3.5" />
                    取消置顶
                  </>
                ) : (
                  <>
                    <PinIcon className="size-3.5" />
                    置顶会话
                  </>
                )}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  setValue(title);
                  setEditing(true);
                }}
              >
                <PencilIcon className="size-3.5" />
                重命名
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger className="gap-2">
                  <TagIcon className="size-3.5" />
                  管理标签
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-48 p-1">
                  {availableTagChoices.map((tag) => {
                    const checked = tags.includes(tag);
                    return (
                      <DropdownMenuCheckboxItem
                        key={tag}
                        checked={checked}
                        onSelect={(event) => {
                          event.preventDefault();
                          onUpdateTags(toggleConversationTag(tags, tag));
                        }}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            'mr-1.5 inline-block size-1.5 shrink-0 rounded-full',
                            getTagDotClass(tag),
                          )}
                        />
                        <span className="truncate text-xs">{tag}</span>
                      </DropdownMenuCheckboxItem>
                    );
                  })}
                  <DropdownMenuSeparator />
                  <div
                    className="flex items-center gap-1 p-1"
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    <input
                      type="text"
                      value={customTagDraft}
                      onChange={(e) => setCustomTagDraft(e.target.value)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          handleAddInlineCustomTag();
                        }
                      }}
                      placeholder="自定义标签…"
                      aria-label="添加会话自定义标签"
                      className="h-6 min-w-0 flex-1 rounded border border-border/80 bg-background px-1.5 text-[11px] outline-none focus:border-primary"
                    />
                    <button
                      type="button"
                      aria-label="确认添加标签"
                      disabled={!customTagDraft.trim()}
                      onClick={handleAddInlineCustomTag}
                      className="flex size-6 shrink-0 items-center justify-center rounded border border-border/80 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
                    >
                      <PlusIcon className="size-3" />
                    </button>
                  </div>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuItem onSelect={onExport}>
                <Share2Icon className="size-3.5" />
                导出 / 分享
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={() => setConfirmDeleteOpen(true)}
              >
                <Trash2Icon className="size-3.5" />
                删除
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      <ConfirmDialog
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        title={`删除会话「${title}」`}
        description="此操作不可撤销。"
        confirmText="删除"
        destructive
        onConfirm={onDelete}
      />
    </div>
  );
}

/**
 * 按时间段分组的会话列表（已置顶 / 今天 / 昨天 / 近 7 天 / 更早）
 */
export function ConversationList() {
  const conv = useConversations();
  const isStreaming = useChatStore((s) => s.isStreaming);
  const [confirmSwitchOpen, setConfirmSwitchOpen] = useState(false);
  const [pendingSelect, setPendingSelect] = useState<string | null>(null);
  const [pendingExportAfterSwitch, setPendingExportAfterSwitch] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [confirmBulkDeleteOpen, setConfirmBulkDeleteOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [tagFilterExpanded, setTagFilterExpanded] = useState(false);

  const tagStats = useMemo(
    () => collectConversationTagStats(conv.list),
    [conv.list],
  );

  const hasOverflowTags = tagStats.length > MAX_COLLAPSED_FILTER_TAGS;
  const visibleTagStats = useMemo(() => {
    if (!hasOverflowTags || tagFilterExpanded) return tagStats;
    const head = tagStats.slice(0, MAX_COLLAPSED_FILTER_TAGS);
    if (!selectedTag) return head;
    const selectedKey = selectedTag.toLocaleLowerCase();
    if (head.some((item) => item.tag.toLocaleLowerCase() === selectedKey)) {
      return head;
    }
    const activeItem = tagStats.find(
      (item) => item.tag.toLocaleLowerCase() === selectedKey,
    );
    return activeItem ? [...head.slice(0, MAX_COLLAPSED_FILTER_TAGS - 1), activeItem] : head;
  }, [hasOverflowTags, selectedTag, tagFilterExpanded, tagStats]);

  useEffect(() => {
    if (!selectedTag) return;
    const stillExists = tagStats.some(
      (item) => item.tag.toLocaleLowerCase() === selectedTag.toLocaleLowerCase(),
    );
    if (!stillExists) {
      setSelectedTag(null);
    }
  }, [selectedTag, tagStats]);

  const filteredList = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase();
    const targetTagKey = selectedTag?.toLocaleLowerCase() ?? null;
    if (!q && !targetTagKey) return conv.list;

    return conv.list.filter((item) => {
      const tags = parseConversationTags(item.tags);
      if (
        targetTagKey &&
        !tags.some((tag) => tag.toLocaleLowerCase() === targetTagKey)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.title.toLocaleLowerCase().includes(q) ||
        item.model.toLocaleLowerCase().includes(q) ||
        tags.some((tag) => tag.toLocaleLowerCase().includes(q))
      );
    });
  }, [conv.list, searchQuery, selectedTag]);

  const { pinnedList, dateGroups } = useMemo(() => {
    const pinned: Conversation[] = [];
    const regular: Conversation[] = [];
    for (const item of filteredList) {
      if (item.pinned === 1) {
        pinned.push(item);
      } else {
        regular.push(item);
      }
    }
    return {
      pinnedList: pinned,
      dateGroups: groupRegularConversationsByDate(regular),
    };
  }, [filteredList]);

  const selectedList = useMemo(() => Array.from(selectedIds), [selectedIds]);
  const allCurrentSelected =
    filteredList.length > 0 &&
    filteredList.every((item) => selectedIds.has(item.id));

  useEffect(() => {
    setSelectedIds((prev) => {
      const existing = new Set(conv.list.map((item) => item.id));
      const next = new Set([...prev].filter((id) => existing.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [conv.list]);

  if (conv.list.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-4 py-10 text-center text-xs text-muted-foreground">
        <div className="mb-2.5 flex size-9 items-center justify-center rounded-xl border border-border/70 bg-background/70">
          <MessagesSquareIcon className="size-4 text-muted-foreground/80" />
        </div>
        <div className="font-medium text-foreground">暂无对话</div>
        <div className="mt-0.5 text-[11px]">点击上方「新建对话」开始</div>
      </div>
    );
  }

  const requestSelect = (id: string) => {
    if (isStreaming) {
      setPendingSelect(id);
      setPendingExportAfterSwitch(false);
      setConfirmSwitchOpen(true);
      return;
    }
    void conv.selectConversation(id);
  };

  const requestExport = async (id: string) => {
    if (conv.currentId === id) {
      dispatchOpenExportDialog({ defaultFormat: 'image' });
      return;
    }
    if (isStreaming) {
      setPendingSelect(id);
      setPendingExportAfterSwitch(true);
      setConfirmSwitchOpen(true);
      return;
    }
    await conv.selectConversation(id);
    dispatchOpenExportDialog({ defaultFormat: 'image' });
  };

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelectedIds((prev) => {
      if (allCurrentSelected) return new Set();
      return new Set([...prev, ...filteredList.map((item) => item.id)]);
    });
  };

  const renderItem = (c: Conversation) => (
    <ConversationItem
      key={c.id}
      id={c.id}
      title={c.title}
      tags={parseConversationTags(c.tags)}
      pinned={c.pinned === 1}
      active={conv.currentId === c.id}
      selectionMode={selectionMode}
      selected={selectedIds.has(c.id)}
      disabledSelection={isStreaming}
      onSelect={() => requestSelect(c.id)}
      onToggleSelected={() => toggleSelected(c.id)}
      onTogglePin={() => void conv.update({ id: c.id, pinned: !(c.pinned === 1) })}
      onRename={(newTitle) => void conv.update({ id: c.id, title: newTitle })}
      onUpdateTags={(nextTags) =>
        void conv.update({ id: c.id, tags: serializeConversationTags(nextTags) })
      }
      onExport={() => void requestExport(c.id)}
      onDelete={() => void conv.remove(c.id)}
    />
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {/* 紧凑内联搜索框 + 静默批量管理栏 */}
      <div className="space-y-2 border-b border-border/45 px-3 pt-1.5 pb-2">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/75" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="筛选会话…"
            aria-label="筛选会话"
            className="h-8 rounded-lg border-border/55 bg-background/85 pr-7 pl-8 text-xs shadow-2xs transition-colors focus-visible:border-primary/40 focus-visible:bg-background"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="清空筛选"
              onClick={() => setSearchQuery('')}
              className="claw-press claw-panel-enter absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground transition-colors duration-150 hover:bg-muted/80 hover:text-foreground"
            >
              <XIcon className="size-3" />
            </button>
          )}
        </div>

        {tagStats.length > 0 && (
          <div
            data-testid="sidebar-tag-filter"
            role="group"
            aria-label="按标签筛选会话"
            className="flex flex-wrap items-center gap-1.5"
          >
            <button
              type="button"
              aria-pressed={selectedTag === null}
              onClick={() => setSelectedTag(null)}
              className={cn(
                'claw-press inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[11px] leading-none font-medium transition-colors',
                selectedTag === null
                  ? 'border-primary/35 bg-primary/10 text-primary'
                  : 'border-border/55 bg-background/80 text-muted-foreground hover:border-border hover:bg-background hover:text-foreground',
              )}
            >
              <span>全部</span>
              <span className="tabular-nums text-[10px] opacity-70">
                {conv.list.length}
              </span>
            </button>
            {visibleTagStats.map(({ tag, count }) => {
              const active =
                selectedTag !== null &&
                selectedTag.toLocaleLowerCase() === tag.toLocaleLowerCase();
              return (
                <button
                  key={tag}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedTag(active ? null : tag)}
                  className={cn(
                    'claw-press inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11px] leading-none font-medium transition-colors',
                    active
                      ? getTagToneClass(tag)
                      : 'border-border/55 bg-background/80 text-muted-foreground hover:border-border hover:bg-background hover:text-foreground',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn('size-1.5 shrink-0 rounded-full', getTagDotClass(tag))}
                  />
                  <span>{tag}</span>
                  <span className="tabular-nums text-[10px] opacity-65">{count}</span>
                </button>
              );
            })}
            {hasOverflowTags && (
              <button
                type="button"
                data-testid="sidebar-tag-filter-toggle"
                aria-expanded={tagFilterExpanded}
                onClick={() => setTagFilterExpanded((v) => !v)}
                className="claw-press inline-flex h-6 shrink-0 items-center rounded-full border border-dashed border-border/75 bg-transparent px-2 text-[11px] leading-none font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
              >
                {tagFilterExpanded
                  ? '收起'
                  : `+${tagStats.length - visibleTagStats.length} 更多`}
              </button>
            )}
          </div>
        )}

        <div className="flex items-center gap-1 px-0.5">
          <Button
            variant="ghost"
            size="sm"
            className="claw-press h-6 px-1.5 text-[11px] text-muted-foreground transition-colors duration-150 hover:text-foreground"
            disabled={isStreaming}
            onClick={() => {
              setSelectionMode((value) => !value);
              setSelectedIds(new Set());
            }}
          >
            {selectionMode ? '取消' : '选择'}
          </Button>
          {selectionMode ? (
            <div className="claw-panel-enter flex flex-1 items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="claw-press h-6 px-1.5 text-[11px] text-muted-foreground transition-colors duration-150 hover:text-foreground"
                disabled={isStreaming}
                onClick={toggleSelectAll}
              >
                {allCurrentSelected ? '取消全选' : '全选'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="claw-press ml-auto h-6 px-1.5 text-[11px] text-destructive transition-colors duration-150 hover:text-destructive"
                disabled={isStreaming || selectedIds.size === 0}
                onClick={() => setConfirmBulkDeleteOpen(true)}
              >
                <Trash2Icon className="size-3" />
                删除 {selectedIds.size}
              </Button>
            </div>
          ) : (
            <span className="tabular-nums ml-auto px-1 text-[10px] text-muted-foreground/75 transition-opacity duration-150">
              {filteredList.length} 条
            </span>
          )}
        </div>
      </div>

      {/* 按时间分组的会话列表（显式覆写 Radix viewport 内层 display:table，保证长标题稳健显示省略号） */}
      <ScrollArea className="min-w-0 flex-1 [&_[data-radix-scroll-area-viewport]>div]:!block [&_[data-radix-scroll-area-viewport]>div]:!min-w-0 [&_[data-radix-scroll-area-viewport]>div]:!w-full">
        <div className="min-w-0 space-y-3 px-2.5 pt-1 pb-4">
          {filteredList.length === 0 ? (
            <div className="px-2 py-10 text-center text-xs text-muted-foreground">
              没有匹配的会话
            </div>
          ) : (
            <>
              {pinnedList.length > 0 && (
                <section aria-label="已置顶" className="space-y-0.5">
                  <div className="flex items-center gap-1 px-2 pt-1.5 pb-1 text-[11px] font-medium text-muted-foreground/75">
                    <PinIcon className="size-2.5" />
                    <span>已置顶</span>
                  </div>
                  {pinnedList.map(renderItem)}
                </section>
              )}

              {dateGroups.map((group) => (
                <section
                  key={group.key}
                  aria-label={group.label}
                  className="space-y-0.5"
                >
                  <div className="px-2 pt-1.5 pb-1 text-[11px] font-medium text-muted-foreground/75">
                    {group.label}
                  </div>
                  {group.items.map(renderItem)}
                </section>
              ))}
            </>
          )}
        </div>
      </ScrollArea>

      <ConfirmDialog
        open={confirmSwitchOpen}
        onOpenChange={(o) => {
          setConfirmSwitchOpen(o);
          if (!o) {
            setPendingSelect(null);
            setPendingExportAfterSwitch(false);
          }
        }}
        title="中断当前回复?"
        description="正在生成回复中，切换会话会中断当前回复。继续?"
        confirmText="继续"
        onConfirm={async () => {
          cancelActiveChatStream();
          const shouldOpenExport = pendingExportAfterSwitch;
          if (pendingSelect) await conv.selectConversation(pendingSelect);
          setPendingSelect(null);
          setPendingExportAfterSwitch(false);
          if (shouldOpenExport) {
            dispatchOpenExportDialog({ defaultFormat: 'image' });
          }
        }}
      />

      <ConfirmDialog
        open={confirmBulkDeleteOpen}
        onOpenChange={setConfirmBulkDeleteOpen}
        title={`删除 ${selectedIds.size} 个会话`}
        description="选中的会话和消息都会被删除，此操作不可撤销。"
        confirmText="删除"
        destructive
        onConfirm={async () => {
          await conv.removeMany(selectedList);
          setSelectedIds(new Set());
          setSelectionMode(false);
        }}
      />
    </div>
  );
}
