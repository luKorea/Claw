import {
  FileCode2Icon,
  FileTextIcon,
  FilesIcon,
  GlobeIcon,
  ImageIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';

import type { ClipboardFileEntry } from '@/lib/clipboard';

import { Button } from '@/components/ui/button';

import { formatUrlHostname } from './attachments';
import type { SmartPasteState, VoicePhase } from './types';

export interface SmartPasteBarsProps {
  urlInputOpen: boolean;
  urlDraft: string;
  fetchingUrl: boolean;
  onUrlDraftChange: (value: string) => void;
  onFetchInlineUrl: () => void;
  onCloseUrlInput: () => void;
  smartPaste: SmartPasteState | null;
  smartPasteBusy: boolean;
  onDismissSmartPaste: () => void;
  onHandoffToMedia: (
    target: 'i2i' | 'i2v',
    imageUrl: string,
    removeAttachmentIds?: readonly string[],
  ) => void;
  onFallbackPasteText: (
    attachmentIds: readonly string[],
    fallbackText?: string,
  ) => void;
  onUndoPastedImages: (attachmentIds: readonly string[]) => void;
  onAttachSmartPasteFiles: (files: readonly ClipboardFileEntry[]) => void;
  onInsertSmartPastePaths: (files: readonly ClipboardFileEntry[]) => void;
  onFetchSmartPasteImageUrl: (url: string) => void;
  onSmartPasteImageUrlToI2i: (url: string) => void;
  onFetchSmartPasteWebUrl: (url: string) => void;
  onCollapseLongText: (pastedText: string, detectedLanguage?: string) => void;
  voicePhase: VoicePhase;
  voiceInterimText: string;
}

/**
 * Renders the non-blocking inline banners stacked above the composer card:
 * URL fetcher bar, smart-paste action bar, and live speech recognition subtitle bar.
 */
export function SmartPasteBars({
  urlInputOpen,
  urlDraft,
  fetchingUrl,
  onUrlDraftChange,
  onFetchInlineUrl,
  onCloseUrlInput,
  smartPaste,
  smartPasteBusy,
  onDismissSmartPaste,
  onHandoffToMedia,
  onFallbackPasteText,
  onUndoPastedImages,
  onAttachSmartPasteFiles,
  onInsertSmartPastePaths,
  onFetchSmartPasteImageUrl,
  onSmartPasteImageUrlToI2i,
  onFetchSmartPasteWebUrl,
  onCollapseLongText,
  voicePhase,
  voiceInterimText,
}: SmartPasteBarsProps) {
  return (
    <>
      {urlInputOpen && (
        <div className="claw-panel-enter mb-2 flex items-center gap-2 rounded-xl border border-border/80 bg-card p-2 shadow-sm">
          <GlobeIcon className="size-4 shrink-0 text-primary" />
          <input
            type="url"
            value={urlDraft}
            onChange={(e) => onUrlDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onFetchInlineUrl();
              } else if (e.key === 'Escape') {
                onCloseUrlInput();
              }
            }}
            placeholder="输入要抓取的网页 URL（如 https://docs.example.com）"
            className="flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
            autoFocus
          />
          <Button
            type="button"
            size="sm"
            className="claw-press h-7 px-2.5 text-xs"
            disabled={!urlDraft.trim() || fetchingUrl}
            onClick={onFetchInlineUrl}
          >
            {fetchingUrl ? '抓取中…' : '添加引用'}
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="关闭网页抓取条"
            className="claw-press size-7"
            onClick={onCloseUrlInput}
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      )}

      {smartPaste && (
        <div
          data-testid="smart-paste-bar"
          role="region"
          aria-label="智能粘贴建议"
          className="claw-panel-enter mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-popover/95 px-2.5 py-2 text-xs shadow-sm backdrop-blur-sm"
        >
          {smartPaste.kind === 'images' && (
            <>
              <div className="flex min-w-0 items-center gap-2">
                {smartPaste.previewUrl ? (
                  <img
                    src={smartPaste.previewUrl}
                    alt={smartPaste.name}
                    className="size-8 shrink-0 rounded-md border border-border/70 object-cover"
                  />
                ) : (
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                    <ImageIcon className="size-4" />
                  </span>
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-medium text-foreground">
                    <span className="truncate">
                      已读取剪贴板图片
                      {smartPaste.count > 1 ? ` ×${smartPaste.count}` : ''}
                    </span>
                    {smartPaste.width && smartPaste.height && (
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular-nums">
                        {smartPaste.width}×{smartPaste.height}
                      </span>
                    )}
                  </div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    {smartPaste.name}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="claw-press h-6.5 rounded-md px-2 text-[11px]"
                  onClick={onDismissSmartPaste}
                >
                  保留在对话
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="claw-press h-6.5 rounded-md border-border/80 px-2 text-[11px]"
                  onClick={() =>
                    onHandoffToMedia(
                      'i2i',
                      smartPaste.previewUrl,
                      smartPaste.attachmentIds,
                    )
                  }
                >
                  转去 AI 图生图
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="claw-press h-6.5 rounded-md border-border/80 px-2 text-[11px]"
                  onClick={() =>
                    onHandoffToMedia(
                      'i2v',
                      smartPaste.previewUrl,
                      smartPaste.attachmentIds,
                    )
                  }
                >
                  转去 AI 图生视频
                </Button>
                {smartPaste.fallbackText && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="claw-press h-6.5 rounded-md px-2 text-[11px] text-muted-foreground hover:text-foreground"
                    onClick={() =>
                      onFallbackPasteText(
                        smartPaste.attachmentIds,
                        smartPaste.fallbackText,
                      )
                    }
                  >
                    改粘贴纯文本
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="claw-press h-6.5 gap-1 rounded-md px-2 text-[11px] text-muted-foreground hover:text-destructive"
                  onClick={() => onUndoPastedImages(smartPaste.attachmentIds)}
                >
                  <Undo2Icon className="size-3" />
                  <span>撤销</span>
                </Button>
              </div>
            </>
          )}

          {smartPaste.kind === 'files' && (
            <>
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                  <FilesIcon className="size-3.5" />
                </span>
                <span className="truncate font-medium text-foreground">
                  检测到剪贴板中的 {smartPaste.files.length} 个本地文件（
                  {smartPaste.files[0]?.name}
                  {smartPaste.files.length > 1 ? '…' : ''}）
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  className="claw-press h-6.5 rounded-md px-2 text-[11px]"
                  disabled={smartPasteBusy}
                  onClick={() => onAttachSmartPasteFiles(smartPaste.files)}
                >
                  {smartPasteBusy ? '读取中…' : '全部作为附件添加'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="claw-press h-6.5 rounded-md border-border/80 px-2 text-[11px]"
                  disabled={smartPasteBusy}
                  onClick={() => onInsertSmartPastePaths(smartPaste.files)}
                >
                  仅插入路径
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="claw-press h-6.5 rounded-md px-2 text-[11px] text-muted-foreground hover:text-foreground"
                  onClick={onDismissSmartPaste}
                >
                  忽略
                </Button>
              </div>
            </>
          )}

          {smartPaste.kind === 'image-url' && (
            <>
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                  <ImageIcon className="size-3.5" />
                </span>
                <div className="min-w-0">
                  <span className="font-medium text-foreground">
                    检测到图片链接
                  </span>
                  <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
                    {formatUrlHostname(smartPaste.url)}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  className="claw-press h-6.5 rounded-md px-2 text-[11px]"
                  disabled={smartPasteBusy}
                  onClick={() => onFetchSmartPasteImageUrl(smartPaste.url)}
                >
                  {smartPasteBusy ? '拉取中…' : '拉取为图片附件'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="claw-press h-6.5 rounded-md border-border/80 px-2 text-[11px]"
                  disabled={smartPasteBusy}
                  onClick={() => onSmartPasteImageUrlToI2i(smartPaste.url)}
                >
                  转去 AI 图生图
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="claw-press h-6.5 rounded-md px-2 text-[11px] text-muted-foreground hover:text-foreground"
                  onClick={onDismissSmartPaste}
                >
                  保留链接
                </Button>
              </div>
            </>
          )}

          {smartPaste.kind === 'web-url' && (
            <>
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                  <GlobeIcon className="size-3.5" />
                </span>
                <div className="min-w-0">
                  <span className="font-medium text-foreground">
                    检测到网页链接
                  </span>
                  <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
                    {formatUrlHostname(smartPaste.url)}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  className="claw-press h-6.5 rounded-md px-2 text-[11px]"
                  disabled={smartPasteBusy}
                  onClick={() => onFetchSmartPasteWebUrl(smartPaste.url)}
                >
                  {smartPasteBusy ? '抓取中…' : '抓取为 @网页上下文'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="claw-press h-6.5 rounded-md px-2 text-[11px] text-muted-foreground hover:text-foreground"
                  onClick={onDismissSmartPaste}
                >
                  保留链接
                </Button>
              </div>
            </>
          )}

          {smartPaste.kind === 'long-text' && (
            <>
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                  {smartPaste.detectedLanguage ? (
                    <FileCode2Icon className="size-3.5" />
                  ) : (
                    <FileTextIcon className="size-3.5" />
                  )}
                </span>
                <span className="truncate font-medium text-foreground tabular-nums">
                  已粘贴大段内容（{smartPaste.lineCount} 行 ·{' '}
                  {(smartPaste.sizeBytes / 1024).toFixed(1)} KB
                  {smartPaste.detectedLanguage
                    ? ` · ${smartPaste.detectedLanguage}`
                    : ''}
                  ）
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  className="claw-press h-6.5 rounded-md px-2 text-[11px]"
                  onClick={() =>
                    onCollapseLongText(
                      smartPaste.pastedText,
                      smartPaste.detectedLanguage,
                    )
                  }
                >
                  折叠为文件附件卡片
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="claw-press h-6.5 rounded-md px-2 text-[11px] text-muted-foreground hover:text-foreground"
                  onClick={onDismissSmartPaste}
                >
                  保留在输入框
                </Button>
                <button
                  type="button"
                  aria-label="关闭智能粘贴提示"
                  onClick={onDismissSmartPaste}
                  className="claw-press flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {voicePhase === 'recording' && voiceInterimText && (
        <div
          data-testid="voice-interim-bar"
          className="claw-panel-enter mb-2 flex items-center gap-2 rounded-xl border border-rose-500/25 bg-popover/95 px-3 py-1.5 text-xs text-muted-foreground shadow-sm backdrop-blur-sm"
        >
          <span className="size-2 shrink-0 animate-pulse rounded-full bg-rose-500" />
          <span className="min-w-0 flex-1 truncate text-foreground">
            {voiceInterimText}
          </span>
        </div>
      )}
    </>
  );
}
