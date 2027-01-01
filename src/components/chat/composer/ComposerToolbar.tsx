import type { RefObject } from 'react';
import {
  ArrowUpIcon,
  AtSignIcon,
  BrainIcon,
  ChevronDownIcon,
  FilmIcon,
  ImageIcon,
  Loader2Icon,
  MicIcon,
  SlashIcon,
  SquareIcon,
} from 'lucide-react';

import { formatCompactTokens } from '@/lib/compaction';
import { cn } from '@/lib/utils';
import { formatRecordingDuration } from '@/lib/voice-state';
import type { PromptPreset } from '@/lib/prompts';

import { PresetDropdown } from '@/components/chat/PresetDropdown';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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

import {
  AttachmentMenuPopover,
  type AttachmentMenuPopoverProps,
} from './AttachmentMenuPopover';
import type { VoicePhase } from './types';

export interface ComposerToolbarProps {
  fileInputRef: RefObject<HTMLInputElement | null>;
  onFilesSelected: (files: FileList) => void;
  attachmentMenu: Omit<AttachmentMenuPopoverProps, 'disabled'>;
  isStreaming: boolean;
  canSend: boolean;
  sendShortcut: 'enter' | 'mod+enter';
  supportsThinking: boolean;
  thinkingEnabled: boolean;
  budgetOpen: boolean;
  budgetDraft: number;
  onBudgetOpenChange: (open: boolean) => void;
  onBudgetDraftChange: (value: number) => void;
  onToggleThinking: () => void;
  onSaveThinkingBudget: (budget: number) => void;
  onTriggerAt: () => void;
  onTriggerSlash: () => void;
  onLaunchMedia: (tab: 'image' | 'video') => void;
  toast: string | null;
  prompts: PromptPreset[];
  onApplyPreset: (id: string) => void;
  hasContextSignal: boolean;
  contextTooltip: string;
  onOpenAgentsView: () => void;
  voicePhase: VoicePhase;
  voiceSeconds: number;
  onToggleVoice: () => void;
  onCancel: () => void;
  onSubmit: () => void;
}

/**
 * Renders Tier 2 of the composer card: attachment picker, `@`/`/` shortcuts,
 * extended thinking controls, media shortcuts, presets, voice input, and send/stop button.
 */
export function ComposerToolbar({
  fileInputRef,
  onFilesSelected,
  attachmentMenu,
  isStreaming,
  canSend,
  sendShortcut,
  supportsThinking,
  thinkingEnabled,
  budgetOpen,
  budgetDraft,
  onBudgetOpenChange,
  onBudgetDraftChange,
  onToggleThinking,
  onSaveThinkingBudget,
  onTriggerAt,
  onTriggerSlash,
  onLaunchMedia,
  toast,
  prompts,
  onApplyPreset,
  hasContextSignal,
  contextTooltip,
  onOpenAgentsView,
  voicePhase,
  voiceSeconds,
  onToggleVoice,
  onCancel,
  onSubmit,
}: ComposerToolbarProps) {
  return (
    <div
      data-testid="composer-toolbar"
      className="flex flex-nowrap items-center justify-between gap-1 px-2 pt-1 pb-2 @[520px]:gap-2 @[520px]:px-2.5 @[520px]:pb-2.5"
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        aria-label="选择附件文件"
        accept="image/*,.pdf,.docx,.xlsx,.md,.txt,.csv,.json,.ts,.tsx,.js,.jsx,.py,.rs,.go,.html,.css"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            onFilesSelected(e.target.files);
          }
          e.target.value = '';
        }}
      />

      {/* 左侧快捷能力组（单行自适应，不折行） */}
      <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden @[520px]:gap-1">
        <AttachmentMenuPopover {...attachmentMenu} disabled={isStreaming} />

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="插入上下文引用"
              disabled={isStreaming}
              onClick={onTriggerAt}
              className="size-7 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
            >
              <AtSignIcon className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>引用 @文件 / @Git / @知识库 / @MCP</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="斜杠命令"
              disabled={isStreaming}
              onClick={onTriggerSlash}
              className="size-7 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
            >
              <SlashIcon className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>斜杠命令 (/compact /arena /skill)</TooltipContent>
        </Tooltip>

        {supportsThinking && (
          <>
            <span
              aria-hidden="true"
              className="mx-0.5 h-3.5 w-px shrink-0 bg-border/80 @[520px]:mx-1 @[520px]:h-4"
            />
            <div
              className={cn(
                'inline-flex h-7 shrink-0 items-center rounded-lg border transition-colors',
                thinkingEnabled
                  ? 'border-transparent bg-primary/12 text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18 dark:text-accent-foreground dark:ring-primary/30'
                  : 'border-transparent text-muted-foreground hover:bg-muted/70 hover:text-foreground',
              )}
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    data-testid="composer-thinking-toggle"
                    aria-label="深度思考"
                    aria-pressed={thinkingEnabled}
                    disabled={isStreaming}
                    onClick={onToggleThinking}
                    className="inline-flex h-full items-center gap-1 px-1.5 text-xs font-medium whitespace-nowrap disabled:opacity-50 @[520px]:px-2"
                  >
                    <BrainIcon className="size-3.5 shrink-0" />
                    <span
                      className={cn(
                        'whitespace-nowrap',
                        thinkingEnabled
                          ? 'hidden @[480px]:inline'
                          : 'hidden @[410px]:inline',
                      )}
                    >
                      思考
                    </span>
                  </button>
                </TooltipTrigger>
                <TooltipContent>切换扩展深度思考 (⌘⇧T)</TooltipContent>
              </Tooltip>

              {thinkingEnabled && (
                <Popover open={budgetOpen} onOpenChange={onBudgetOpenChange}>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      aria-label="思考预算设置"
                      disabled={isStreaming}
                      className="tabular-nums inline-flex h-full items-center gap-0.5 border-l border-primary/20 px-1.5 font-mono text-[11px] font-medium whitespace-nowrap hover:bg-primary/10 disabled:opacity-50"
                    >
                      <span>{formatCompactTokens(budgetDraft)}</span>
                      <ChevronDownIcon className="size-2.5 shrink-0 opacity-75" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-56 space-y-2.5 p-3">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs font-medium">
                        思考 Token 预算
                      </Label>
                      <span className="tabular-nums font-mono text-[11px] text-muted-foreground">
                        1k – 64k
                      </span>
                    </div>
                    <Input
                      type="number"
                      min={1024}
                      max={64000}
                      step={1024}
                      value={budgetDraft}
                      onChange={(e) =>
                        onBudgetDraftChange(Number(e.target.value) || 0)
                      }
                      onBlur={() => onSaveThinkingBudget(budgetDraft)}
                      className="tabular-nums h-8 text-xs"
                    />
                    <div className="flex items-center gap-1">
                      {[4096, 10000, 32000].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => {
                            onSaveThinkingBudget(preset);
                            onBudgetOpenChange(false);
                          }}
                          className={cn(
                            'tabular-nums flex-1 rounded border py-1 font-mono text-[11px] transition-colors',
                            budgetDraft === preset
                              ? 'border-primary bg-primary/12 text-accent-foreground dark:bg-primary/18'
                              : 'hover:bg-muted',
                          )}
                        >
                          {formatCompactTokens(preset)}
                        </button>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>
              )}
            </div>
          </>
        )}

        <span
          aria-hidden="true"
          className="mx-0.5 h-3.5 w-px shrink-0 bg-border/80 @[520px]:mx-1 @[520px]:h-4"
        />

        {/* AI 生图 / AI 生视频 快捷入口 */}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-testid="composer-quick-image"
              aria-label="AI 生图"
              onClick={() => onLaunchMedia('image')}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-1.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground @[520px]:px-2"
            >
              <ImageIcon className="size-3.5 shrink-0" />
              <span className="hidden whitespace-nowrap @[420px]:inline">
                生图
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent>打开 AI 图像创作工坊（文生图 / 图生图）</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-testid="composer-quick-video"
              aria-label="AI 生视频"
              onClick={() => onLaunchMedia('video')}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-1.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground @[520px]:px-2"
            >
              <FilmIcon className="size-3.5 shrink-0" />
              <span className="hidden whitespace-nowrap @[420px]:inline">
                生视频
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent>打开 AI 视频导演台（文生视频 / 首尾帧 I2V）</TooltipContent>
        </Tooltip>
      </div>

      {/* 右侧：反馈微提示 + 预设 + 工作区/技能微点 + 主色发送/停止按钮 */}
      <div className="flex shrink-0 items-center gap-1">
        {toast && (
          <span className="max-w-44 truncate rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
            {toast}
          </span>
        )}

        <PresetDropdown
          presets={prompts}
          disabled={isStreaming}
          onApply={onApplyPreset}
        />

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-testid="composer-context-dot"
              aria-label={contextTooltip}
              onClick={onOpenAgentsView}
              className="flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
            >
              <span
                className={cn(
                  'size-2 rounded-full',
                  hasContextSignal
                    ? 'bg-emerald-500 ring-2 ring-emerald-500/20'
                    : 'bg-muted-foreground/35',
                )}
              />
            </button>
          </TooltipTrigger>
          <TooltipContent>{contextTooltip}</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size={voicePhase === 'idle' ? 'icon-sm' : 'sm'}
              variant={voicePhase === 'recording' ? 'outline' : 'ghost'}
              data-testid="voice-input-trigger"
              aria-label={voicePhase === 'recording' ? '停止录音' : '语音输入'}
              disabled={isStreaming || voicePhase === 'transcribing'}
              onClick={onToggleVoice}
              className={cn(
                'claw-press h-8 shrink-0 rounded-xl transition-all',
                voicePhase === 'idle' &&
                  'size-8 text-muted-foreground hover:bg-muted/70 hover:text-foreground',
                voicePhase === 'recording' &&
                  'gap-1.5 border-rose-500/40 bg-rose-500/10 px-2.5 text-xs font-medium text-rose-600 hover:bg-rose-500/18 hover:text-rose-700 dark:border-rose-400/40 dark:bg-rose-500/15 dark:text-rose-400',
                voicePhase === 'transcribing' &&
                  'gap-1.5 bg-primary/10 px-2.5 text-xs font-medium text-primary',
              )}
            >
              {voicePhase === 'recording' ? (
                <>
                  <span
                    data-testid="voice-recording-pulse"
                    className="size-2 animate-pulse rounded-full bg-rose-500 ring-2 ring-rose-500/25"
                  />
                  <span className="font-mono text-[11px] tabular-nums">
                    {formatRecordingDuration(voiceSeconds)}
                  </span>
                </>
              ) : voicePhase === 'transcribing' ? (
                <>
                  <Loader2Icon className="size-3.5 animate-spin" />
                  <span>转写中…</span>
                </>
              ) : (
                <MicIcon className="size-4" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {voicePhase === 'recording'
              ? '停止并转写'
              : voicePhase === 'transcribing'
                ? '正在转写语音…'
                : '语音输入'}
          </TooltipContent>
        </Tooltip>

        {isStreaming ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon-sm"
                variant="destructive"
                aria-label="停止生成"
                onClick={onCancel}
                className="size-8 shrink-0 rounded-xl shadow-2xs"
              >
                <SquareIcon className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>停止生成 (Esc)</TooltipContent>
          </Tooltip>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon-sm"
                aria-label="发送消息"
                onClick={onSubmit}
                disabled={!canSend}
                className="size-8 shrink-0 rounded-xl shadow-2xs"
              >
                <ArrowUpIcon className="size-4" strokeWidth={2.3} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {sendShortcut === 'mod+enter'
                ? '发送 (⌘+Enter)'
                : '发送 (Enter · Shift+Enter 换行)'}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  );
}
