import {
  CheckIcon,
  CopyIcon,
  FileCode2Icon,
  FileTextIcon,
  ImageIcon,
  Trash2Icon,
} from 'lucide-react';

import type { Attachment } from '@/types/workstation';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

import { formatByteSize } from './attachments';
import { ATTACHMENT_KIND_LABELS } from './types';

export interface AttachmentPreviewDialogProps {
  attachment: Attachment | null;
  copied: boolean;
  onClose: () => void;
  onHandoffToMedia: (
    target: 'i2i' | 'i2v',
    imageUrl: string,
    removeAttachmentIds?: readonly string[],
  ) => void;
  onCopy: (attachment: Attachment) => void;
  onRemove: (attachment: Attachment) => void;
}

/**
 * Renders the Lightbox / text inspector dialog for previewing, copying,
 * handing off to Media Studio, or removing an attached item.
 */
export function AttachmentPreviewDialog({
  attachment,
  copied,
  onClose,
  onHandoffToMedia,
  onCopy,
  onRemove,
}: AttachmentPreviewDialogProps) {
  return (
    <Dialog
      open={Boolean(attachment)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        data-testid="attachment-preview-dialog"
        className="max-w-2xl gap-0 overflow-hidden border-border/80 bg-popover p-0 sm:max-w-2xl"
      >
        {attachment && (
          <>
            <DialogHeader className="border-b border-border/70 px-5 pt-5 pb-3.5 text-left">
              <DialogTitle className="flex items-center gap-2 pr-8 text-sm font-semibold">
                {attachment.kind === 'image' ? (
                  <ImageIcon className="size-4 shrink-0 text-primary" />
                ) : attachment.kind === 'code' ? (
                  <FileCode2Icon className="size-4 shrink-0 text-primary" />
                ) : (
                  <FileTextIcon className="size-4 shrink-0 text-primary" />
                )}
                <span className="truncate">{attachment.name}</span>
              </DialogTitle>
              <DialogDescription className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                  {ATTACHMENT_KIND_LABELS[attachment.kind]}
                </span>
                <span className="font-mono text-[11px] tabular-nums">
                  {formatByteSize(attachment.sizeBytes)}
                </span>
                {attachment.extractedText !== undefined && (
                  <span className="font-mono text-[11px] tabular-nums">
                    {attachment.extractedText.length.toLocaleString()} 字符 ·{' '}
                    {attachment.extractedText
                      ? attachment.extractedText.split(/\r?\n/).length
                      : 0}{' '}
                    行
                  </span>
                )}
                {attachment.truncated && (
                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                    已按上限截断
                  </span>
                )}
              </DialogDescription>
            </DialogHeader>

            <div className="max-h-[60vh] overflow-auto px-5 py-4">
              {attachment.kind === 'image' && attachment.dataUrl ? (
                <div className="flex items-center justify-center rounded-xl border border-border/70 bg-surface-subtle p-3">
                  <img
                    src={attachment.dataUrl}
                    alt={attachment.name}
                    className="max-h-[52vh] w-auto rounded-lg object-contain"
                  />
                </div>
              ) : (
                <pre className="overflow-x-auto rounded-xl border border-border/70 bg-surface-subtle p-3.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
                  {attachment.extractedText || '（该附件暂无可预览的文本内容）'}
                </pre>
              )}
            </div>

            <DialogFooter className="flex-row items-center justify-between gap-2 border-t border-border/70 bg-surface-subtle/60 px-5 py-3 sm:justify-between">
              <div className="flex flex-wrap items-center gap-1.5">
                {attachment.kind === 'image' && attachment.dataUrl && (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="claw-press h-7.5 border-border/80 px-2.5 text-xs"
                      onClick={() =>
                        onHandoffToMedia('i2i', attachment.dataUrl!, [
                          attachment.id,
                        ])
                      }
                    >
                      转去图生图
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="claw-press h-7.5 border-border/80 px-2.5 text-xs"
                      onClick={() =>
                        onHandoffToMedia('i2v', attachment.dataUrl!, [
                          attachment.id,
                        ])
                      }
                    >
                      转去图生视频
                    </Button>
                  </>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="claw-press h-7.5 gap-1 border-border/80 px-2.5 text-xs"
                  onClick={() => onCopy(attachment)}
                >
                  {copied ? (
                    <>
                      <CheckIcon className="size-3.5 text-emerald-500" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon className="size-3.5" />
                      <span>复制</span>
                    </>
                  )}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="claw-press h-7.5 gap-1 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => onRemove(attachment)}
                >
                  <Trash2Icon className="size-3.5" />
                  <span>移除</span>
                </Button>
              </div>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
