import {
  FileCode2Icon,
  FileTextIcon,
  ImageIcon,
  SparklesIcon,
  XIcon,
} from 'lucide-react';

import type { Attachment, ContextMention } from '@/types/workstation';

import { formatByteSize } from './attachments';
import type { PendingPreset } from './types';

export interface AttachmentStripProps {
  pendingPreset: PendingPreset | null;
  mentions: readonly ContextMention[];
  attachments: readonly Attachment[];
  onRemovePendingPreset: () => void;
  onRemoveMention: (id: string) => void;
  onPreviewAttachment: (id: string) => void;
  onRemoveAttachment: (id: string) => void;
}

/**
 * Renders the Tier-1 pill strip for pending prompt presets, `@` context mentions,
 * and attached images/files inside the composer card.
 */
export function AttachmentStrip({
  pendingPreset,
  mentions,
  attachments,
  onRemovePendingPreset,
  onRemoveMention,
  onPreviewAttachment,
  onRemoveAttachment,
}: AttachmentStripProps) {
  if (attachments.length === 0 && mentions.length === 0 && !pendingPreset) {
    return null;
  }

  return (
    <div
      data-testid="composer-chips"
      className="mb-2 flex flex-wrap items-center gap-1.5"
    >
      {pendingPreset && (
        <span
          data-testid="composer-pending-preset"
          className="inline-flex items-center gap-1 rounded-md bg-primary/12 px-2 py-0.5 text-[11px] font-medium text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18 dark:ring-primary/30"
        >
          <SparklesIcon className="size-3 shrink-0" />
          <span>预设：{pendingPreset.name}</span>
          <button
            type="button"
            aria-label={`移除预设 ${pendingPreset.name}`}
            onClick={onRemovePendingPreset}
            className="rounded hover:bg-primary/15"
          >
            <XIcon className="size-3" />
          </button>
        </span>
      )}

      {mentions.map((mention) => (
        <span
          key={mention.id}
          className="inline-flex items-center gap-1 rounded-md bg-primary/12 px-2 py-0.5 text-[11px] font-medium text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18 dark:text-accent-foreground dark:ring-primary/30"
        >
          <span>@{mention.label}</span>
          <button
            type="button"
            aria-label={`移除引用 ${mention.label}`}
            onClick={() => onRemoveMention(mention.id)}
            className="rounded hover:bg-primary/15"
          >
            <XIcon className="size-3" />
          </button>
        </span>
      ))}

      {attachments.map((att) => (
        <span
          key={att.id}
          className="inline-flex items-center gap-1 rounded-lg border border-border/80 bg-surface-subtle p-1 pr-1.5 text-[11px] text-foreground transition-colors hover:border-primary/40"
        >
          <button
            type="button"
            aria-label={`预览附件 ${att.name}`}
            onClick={() => onPreviewAttachment(att.id)}
            className="claw-press flex min-w-0 items-center gap-1.5 rounded px-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {att.kind === 'image' && att.dataUrl ? (
              <img
                src={att.dataUrl}
                alt={att.name}
                className="size-6 shrink-0 rounded object-cover"
              />
            ) : att.kind === 'image' ? (
              <ImageIcon className="size-3.5 shrink-0 text-primary" />
            ) : att.kind === 'code' ? (
              <FileCode2Icon className="size-3.5 shrink-0 text-primary" />
            ) : (
              <FileTextIcon className="size-3.5 shrink-0 text-primary" />
            )}
            <span className="max-w-36 truncate font-medium">{att.name}</span>
            {att.sizeBytes > 0 && (
              <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                {formatByteSize(att.sizeBytes)}
              </span>
            )}
          </button>
          <button
            type="button"
            aria-label={`移除附件 ${att.name}`}
            onClick={() => onRemoveAttachment(att.id)}
            className="claw-press rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <XIcon className="size-3" />
          </button>
        </span>
      ))}
    </div>
  );
}
