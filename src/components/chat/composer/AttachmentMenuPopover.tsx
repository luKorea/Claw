import {
  AtSignIcon,
  ClipboardIcon,
  FileCode2Icon,
  FileSpreadsheetIcon,
  FilesIcon,
  GlobeIcon,
  ImageIcon,
  Loader2Icon,
  PaperclipIcon,
  RefreshCwIcon,
} from 'lucide-react';

import type {
  ClipboardFileEntry,
  ClipboardImagePayload,
  ClipboardSnapshot,
} from '@/lib/clipboard';
import { cn } from '@/lib/utils';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';

import { formatByteSize, formatUrlHostname } from './attachments';
import type { AttachmentPickerCategory } from './types';

export interface AttachmentMenuPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled: boolean;
  clipboardSnapshot: ClipboardSnapshot | null;
  clipboardLoading: boolean;
  clipboardActionBusy: boolean;
  showClipboardFilesCard: boolean;
  onRefreshClipboard: () => void;
  onAttachFiles: (
    files: readonly ClipboardFileEntry[],
    preloadedImage?: ClipboardImagePayload | null,
  ) => void;
  onInsertClipboardPaths: (files: readonly ClipboardFileEntry[]) => void;
  onAttachClipboardImage: (image: ClipboardImagePayload) => void;
  onHandoffToMedia: (target: 'i2i' | 'i2v', imageUrl: string) => void;
  onFetchClipboardImageUrl: (url: string) => void;
  onFetchClipboardWebUrl: (url: string) => void;
  onAddClipboardTextCard: (content: string, detectedLanguage?: string) => void;
  onInsertClipboardText: (content: string) => void;
  onPickAttachmentByCategory: (category: AttachmentPickerCategory) => void;
  onTriggerAtMention: () => void;
  onOpenUrlInput: () => void;
}

/**
 * Renders the Paperclip trigger and smart attachment/clipboard popover menu.
 */
export function AttachmentMenuPopover({
  open,
  onOpenChange,
  disabled,
  clipboardSnapshot,
  clipboardLoading,
  clipboardActionBusy,
  showClipboardFilesCard,
  onRefreshClipboard,
  onAttachFiles,
  onInsertClipboardPaths,
  onAttachClipboardImage,
  onHandoffToMedia,
  onFetchClipboardImageUrl,
  onFetchClipboardWebUrl,
  onAddClipboardTextCard,
  onInsertClipboardText,
  onPickAttachmentByCategory,
  onTriggerAtMention,
  onOpenUrlInput,
}: AttachmentMenuPopoverProps) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="添加附件"
              disabled={disabled}
              className={cn(
                'claw-press size-7 shrink-0 rounded-lg text-muted-foreground hover:text-foreground',
                open && 'bg-accent text-accent-foreground',
              )}
            >
              <PaperclipIcon className="size-4" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>添加附件与剪贴板内容</TooltipContent>
      </Tooltip>

      <PopoverContent
        data-testid="attachment-menu-popover"
        align="start"
        side="top"
        sideOffset={8}
        className="claw-panel-enter w-[348px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border/80 bg-popover p-0 shadow-xl"
      >
        {/* Section A — 智能剪贴板感知区 */}
        <div className="border-b border-border/70 bg-surface-subtle/70 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-tight text-foreground">
              <ClipboardIcon className="size-3.5 text-primary" />
              <span>智能剪贴板</span>
              {clipboardLoading && (
                <Loader2Icon className="size-3 animate-spin text-muted-foreground" />
              )}
            </div>
            <button
              type="button"
              aria-label="刷新剪贴板"
              disabled={clipboardLoading || clipboardActionBusy}
              onClick={onRefreshClipboard}
              className="claw-press flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
            >
              <RefreshCwIcon
                className={cn('size-3', clipboardLoading && 'animate-spin')}
              />
            </button>
          </div>

          {clipboardLoading && !clipboardSnapshot ? (
            <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-background/70 px-2.5 py-2 text-xs text-muted-foreground">
              <Loader2Icon className="size-3.5 animate-spin text-primary" />
              <span>正在读取剪贴板内容…</span>
            </div>
          ) : showClipboardFilesCard && clipboardSnapshot ? (
            <div className="space-y-2 rounded-lg border border-border/70 bg-background/90 p-2.5">
              <div className="flex items-start gap-2">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <FilesIcon className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-foreground">
                    剪贴板本地文件（{clipboardSnapshot.files.length} 个）
                  </div>
                  <div className="mt-0.5 space-y-0.5 text-[11px] text-muted-foreground">
                    {clipboardSnapshot.files.slice(0, 3).map((file) => (
                      <div
                        key={file.path}
                        className="flex items-center justify-between gap-2"
                      >
                        <span className="truncate">{file.name}</span>
                        {file.sizeBytes > 0 && (
                          <span className="shrink-0 font-mono text-[10px] tabular-nums">
                            {formatByteSize(file.sizeBytes)}
                          </span>
                        )}
                      </div>
                    ))}
                    {clipboardSnapshot.files.length > 3 && (
                      <div className="text-[10px] text-muted-foreground/80">
                        另有 {clipboardSnapshot.files.length - 3} 个文件
                      </div>
                    )}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  className="claw-press h-7 rounded-md px-2.5 text-[11px]"
                  disabled={clipboardActionBusy}
                  onClick={() =>
                    onAttachFiles(
                      clipboardSnapshot.files,
                      clipboardSnapshot.image,
                    )
                  }
                >
                  {clipboardActionBusy
                    ? '正在附加…'
                    : `附加这 ${clipboardSnapshot.files.length} 个文件`}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="claw-press h-7 rounded-md border-border/80 px-2.5 text-[11px]"
                  disabled={clipboardActionBusy}
                  onClick={() =>
                    onInsertClipboardPaths(clipboardSnapshot.files)
                  }
                >
                  仅插入路径
                </Button>
              </div>
            </div>
          ) : clipboardSnapshot?.image?.dataUrl ? (
            <div className="space-y-2 rounded-lg border border-border/70 bg-background/90 p-2.5">
              <div className="flex items-center gap-2.5">
                <img
                  src={clipboardSnapshot.image.dataUrl}
                  alt={clipboardSnapshot.image.sourceName || '剪贴板图片'}
                  className="size-10 shrink-0 rounded-lg border border-border/70 object-cover"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-foreground">
                    剪贴板图片
                  </div>
                  <div className="truncate font-mono text-[11px] text-muted-foreground tabular-nums">
                    {[
                      clipboardSnapshot.image.width &&
                      clipboardSnapshot.image.height
                        ? `${clipboardSnapshot.image.width}×${clipboardSnapshot.image.height}`
                        : null,
                      clipboardSnapshot.image.sizeBytes > 0
                        ? formatByteSize(clipboardSnapshot.image.sizeBytes)
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ') || clipboardSnapshot.image.sourceName}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  className="claw-press h-7 rounded-md px-2.5 text-[11px]"
                  onClick={() =>
                    onAttachClipboardImage(clipboardSnapshot.image!)
                  }
                >
                  添加为图片附件
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="claw-press h-7 rounded-md border-border/80 px-2 text-[11px]"
                  onClick={() =>
                    onHandoffToMedia('i2i', clipboardSnapshot.image!.dataUrl)
                  }
                >
                  图生图
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="claw-press h-7 rounded-md border-border/80 px-2 text-[11px]"
                  onClick={() =>
                    onHandoffToMedia('i2v', clipboardSnapshot.image!.dataUrl)
                  }
                >
                  图生视频
                </Button>
              </div>
            </div>
          ) : clipboardSnapshot?.kind === 'url' &&
            (clipboardSnapshot.urls[0] || clipboardSnapshot.text) ? (
            (() => {
              const targetUrl =
                clipboardSnapshot.urls[0] ??
                clipboardSnapshot.text?.trim() ??
                '';
              return (
                <div className="space-y-2 rounded-lg border border-border/70 bg-background/90 p-2.5">
                  <div className="flex items-start gap-2">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      {clipboardSnapshot.isImageUrl ? (
                        <ImageIcon className="size-4" />
                      ) : (
                        <GlobeIcon className="size-4" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-foreground">
                        {formatUrlHostname(targetUrl)}
                      </div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">
                        {targetUrl}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {clipboardSnapshot.isImageUrl ? (
                      <Button
                        type="button"
                        size="sm"
                        className="claw-press h-7 rounded-md px-2.5 text-[11px]"
                        disabled={clipboardActionBusy}
                        onClick={() => onFetchClipboardImageUrl(targetUrl)}
                      >
                        {clipboardActionBusy ? '拉取中…' : '拉取为图片附件'}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        className="claw-press h-7 rounded-md px-2.5 text-[11px]"
                        disabled={clipboardActionBusy}
                        onClick={() => onFetchClipboardWebUrl(targetUrl)}
                      >
                        {clipboardActionBusy
                          ? '抓取中…'
                          : '抓取网页正文 (@上下文)'}
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="claw-press h-7 rounded-md border-border/80 px-2.5 text-[11px]"
                      disabled={clipboardActionBusy}
                      onClick={() => onInsertClipboardText(targetUrl)}
                    >
                      仅插入链接
                    </Button>
                  </div>
                </div>
              );
            })()
          ) : (clipboardSnapshot?.kind === 'code' ||
              clipboardSnapshot?.kind === 'long-text') &&
            clipboardSnapshot.text ? (
            <div className="space-y-2 rounded-lg border border-border/70 bg-background/90 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  {clipboardSnapshot.kind === 'code'
                    ? '剪贴板代码片段'
                    : '剪贴板长文本'}
                </span>
                <span className="shrink-0 rounded-full bg-primary/12 px-2 py-0.5 font-mono text-[10px] font-medium text-accent-foreground ring-1 ring-primary/20 tabular-nums">
                  {clipboardSnapshot.lineCount} 行 ·{' '}
                  {clipboardSnapshot.detectedLanguage ?? '文本'}
                </span>
              </div>
              <pre className="line-clamp-2 overflow-hidden rounded-md bg-muted/60 px-2 py-1.5 font-mono text-[11px] leading-4 whitespace-pre-wrap text-muted-foreground">
                {clipboardSnapshot.text}
              </pre>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  className="claw-press h-7 rounded-md px-2.5 text-[11px]"
                  onClick={() =>
                    onAddClipboardTextCard(
                      clipboardSnapshot.text!,
                      clipboardSnapshot.detectedLanguage,
                    )
                  }
                >
                  作为附件卡片添加
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="claw-press h-7 rounded-md border-border/80 px-2.5 text-[11px]"
                  onClick={() => onInsertClipboardText(clipboardSnapshot.text!)}
                >
                  粘贴到输入框
                </Button>
              </div>
            </div>
          ) : clipboardSnapshot?.kind === 'text' &&
            clipboardSnapshot.text?.trim() ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/90 px-2.5 py-2">
              <div className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {clipboardSnapshot.text.trim()}
              </div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="claw-press h-6.5 shrink-0 rounded-md px-2 text-[11px]"
                onClick={() => onInsertClipboardText(clipboardSnapshot.text!)}
              >
                粘贴到输入框
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={clipboardLoading}
              onClick={onRefreshClipboard}
              className="claw-press h-8 w-full justify-center gap-1.5 rounded-lg border-dashed border-border/80 bg-background/70 text-xs text-muted-foreground hover:border-primary/40 hover:text-foreground"
            >
              <ClipboardIcon className="size-3.5 text-primary" />
              <span>读取剪贴板图片或内容</span>
            </Button>
          )}
        </div>

        {/* Section B — 分类选择添加方式 */}
        <div className="p-1.5">
          <div className="px-2 py-1 text-[10px] font-medium text-muted-foreground">
            选择添加方式
          </div>
          <button
            type="button"
            onClick={() => onPickAttachmentByCategory('image')}
            className="claw-press flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent/80"
          >
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
              <ImageIcon className="size-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-foreground">
                上传图片
              </div>
              <div className="text-[10px] text-muted-foreground">
                PNG · JPG · WebP · GIF
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onPickAttachmentByCategory('document')}
            className="claw-press flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent/80"
          >
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
              <FileSpreadsheetIcon className="size-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-foreground">
                上传文档 / 表格
              </div>
              <div className="text-[10px] text-muted-foreground">
                PDF · DOCX · XLSX · CSV · MD · TXT
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onPickAttachmentByCategory('code')}
            className="claw-press flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent/80"
          >
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
              <FileCode2Icon className="size-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-foreground">
                上传代码 / 任意文件
              </div>
              <div className="text-[10px] text-muted-foreground">
                TS · PY · RS · GO · JSON · SQL 及任意文件
              </div>
            </div>
          </button>

          <div className="my-1 border-t border-border/60" />

          <button
            type="button"
            onClick={onTriggerAtMention}
            className="claw-press flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent/80"
          >
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
              <AtSignIcon className="size-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-foreground">
                引用工作区 / 知识库 (@)
              </div>
              <div className="text-[10px] text-muted-foreground">
                工作区文件 · Git 变更 · 知识库 · MCP 资源
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={onOpenUrlInput}
            className="claw-press flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent/80"
          >
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
              <GlobeIcon className="size-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-foreground">
                抓取网页链接 (URL)
              </div>
              <div className="text-[10px] text-muted-foreground">
                提取网页正文并转为 Markdown 注入上下文
              </div>
            </div>
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
