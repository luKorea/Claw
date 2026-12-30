import type { LucideIcon } from 'lucide-react';

import type { ClipboardFileEntry } from '@/lib/clipboard';
import type { ApprovalMode, AttachmentKind } from '@/types/workstation';

/** Props for the flagship chat {@link MessageInput} component. */
export interface MessageInputProps {
  onSend?: () => void;
  className?: string;
}

/** Pending system prompt preset selected on the welcome view before a conversation exists. */
export interface PendingPreset {
  id: string;
  name: string;
  content: string;
}

/** Single item rendered inside the `@` context mention popover. */
export interface MentionOption {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  icon: LucideIcon;
  onPick: () => Promise<void> | void;
}

/** Single command item rendered inside the `/` slash command popover. */
export interface SlashOption {
  id: string;
  command: string;
  label: string;
  description: string;
  badge?: string;
  icon: LucideIcon;
  onExecute: (restArg: string) => Promise<void> | void;
}

/** Category filter for the native or browser file attachment picker. */
export type AttachmentPickerCategory = 'image' | 'document' | 'code';

/** Dialog filter configuration for an attachment picker category. */
export interface PickerCategoryConfig {
  title: string;
  filters: Array<{ name: string; extensions: string[] }>;
  browserAccept: string;
}

/** Active non-blocking smart-paste suggestion bar state. */
export type SmartPasteState =
  | {
      kind: 'images';
      attachmentIds: string[];
      previewUrl: string;
      name: string;
      width?: number;
      height?: number;
      count: number;
      fallbackText?: string;
    }
  | {
      kind: 'files';
      files: ClipboardFileEntry[];
    }
  | {
      kind: 'image-url';
      url: string;
    }
  | {
      kind: 'web-url';
      url: string;
    }
  | {
      kind: 'long-text';
      pastedText: string;
      lineCount: number;
      charCount: number;
      sizeBytes: number;
      detectedLanguage?: string;
    };

/** Voice recording and transcription lifecycle phase. */
export type VoicePhase = 'idle' | 'recording' | 'transcribing';

export const MAX_ROWS = 12;
export const MAX_TEXT_ATTACHMENT_CHARS = 48_000;
export const SMART_PASTE_LONG_TEXT_CHARS = 360;
export const SMART_PASTE_LONG_TEXT_LINES = 10;

export const ATTACHMENT_PICKER_CONFIG: Record<
  AttachmentPickerCategory,
  PickerCategoryConfig
> = {
  image: {
    title: '选择图片',
    filters: [
      {
        name: '图片文件',
        extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'],
      },
    ],
    browserAccept: 'image/*',
  },
  document: {
    title: '选择文档或表格',
    filters: [
      {
        name: '文档与表格',
        extensions: ['pdf', 'docx', 'xlsx', 'csv', 'md', 'txt'],
      },
    ],
    browserAccept: '.pdf,.docx,.xlsx,.csv,.md,.txt',
  },
  code: {
    title: '选择代码或任意文件',
    filters: [
      {
        name: '代码与文本文件',
        extensions: [
          'ts',
          'tsx',
          'js',
          'jsx',
          'py',
          'rs',
          'go',
          'json',
          'yaml',
          'yml',
          'sql',
          'html',
          'css',
          'sh',
          'log',
          'txt',
          'md',
        ],
      },
      {
        name: '所有文件',
        extensions: ['*'],
      },
    ],
    browserAccept: '',
  },
};

export const APPROVAL_LABELS: Record<ApprovalMode, string> = {
  'read-only': '只读',
  ask: '询问审批',
  'workspace-auto': '工作区自动',
  'full-auto': '全自动',
};

export const ATTACHMENT_KIND_LABELS: Record<AttachmentKind, string> = {
  image: '图片',
  pdf: 'PDF 文档',
  code: '代码片段',
  text: '文本附件',
  file: '文档附件',
};
