import type { RefObject } from 'react';
import {
  EraserIcon,
  Maximize2Icon,
  Minimize2Icon,
  RotateCcwIcon,
  SparklesIcon,
  XIcon,
} from 'lucide-react';

import { cn } from '@/lib/utils';

export interface ComposerPromptAreaProps {
  isImage: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  prompt: string;
  editorExpanded: boolean;
  undoClearPrompt: string | null;
  canUndoPolish: boolean;
  hasActivePolishSuggestion: boolean;
  detectedRatio: string | null;
  showRatioSuggestion: boolean;
  onChangePrompt: (val: string) => void;
  onToggleEditorExpanded: () => void;
  onClearPrompt: () => void;
  onUndoClearPrompt: () => void;
  onUndoPolish: () => void;
  onApplyDetectedRatio: (ratio: string) => void;
  onDismissRatioSuggestion: () => void;
  onTriggerSubmit: () => void;
}

/**
 * 胶囊创作器核心提示词编辑区：
 * 包含顶角人因微工具栏（撤销清空/撤销润色、字数统计、展开/收起、清空）、自适应高度文本域以及智能比例建议芯片。
 */
export function ComposerPromptArea({
  isImage,
  textareaRef,
  prompt,
  editorExpanded,
  undoClearPrompt,
  canUndoPolish,
  hasActivePolishSuggestion,
  detectedRatio,
  showRatioSuggestion,
  onChangePrompt,
  onToggleEditorExpanded,
  onClearPrompt,
  onUndoClearPrompt,
  onUndoPolish,
  onApplyDetectedRatio,
  onDismissRatioSuggestion,
  onTriggerSubmit,
}: ComposerPromptAreaProps) {
  return (
    <>
      {/* Quiet Top-Right Ergonomics Micro-Toolbar + Contextual Undo Strips */}
      <div className="mb-1 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {undoClearPrompt !== null ? (
            <div
              data-testid="undo-clear-banner"
              className="claw-panel-enter border-border/80 bg-muted/60 text-muted-foreground inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px]"
            >
              <span>已清空</span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={onUndoClearPrompt}
                className="text-primary cursor-pointer font-medium hover:underline"
              >
                撤销
              </button>
            </div>
          ) : canUndoPolish && !hasActivePolishSuggestion ? (
            <button
              type="button"
              onClick={onUndoPolish}
              className="claw-panel-enter border-primary/25 bg-primary/8 text-primary hover:bg-primary/14 inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors"
            >
              <RotateCcwIcon className="size-2.5" />
              <span>撤销润色</span>
            </button>
          ) : null}
        </div>

        <div className="text-muted-foreground/80 flex shrink-0 items-center gap-1 text-[10.5px]">
          <span data-testid="prompt-char-count" className="font-mono tabular-nums">
            {prompt.length} 字
          </span>

          <button
            type="button"
            aria-label={editorExpanded ? '收起编辑区' : '展开编辑区'}
            onClick={onToggleEditorExpanded}
            className="claw-press text-muted-foreground hover:bg-muted hover:text-foreground inline-flex size-5 cursor-pointer items-center justify-center rounded-md transition-colors"
          >
            {editorExpanded ? (
              <Minimize2Icon className="size-3" />
            ) : (
              <Maximize2Icon className="size-3" />
            )}
          </button>

          {prompt.length > 0 && (
            <button
              type="button"
              aria-label="清空提示词"
              onClick={onClearPrompt}
              className="claw-press text-muted-foreground hover:bg-destructive/10 hover:text-destructive inline-flex size-5 cursor-pointer items-center justify-center rounded-md transition-colors"
            >
              <EraserIcon className="size-3" />
            </button>
          )}
        </div>
      </div>

      {/* Main Prompt Textarea */}
      <textarea
        ref={textareaRef}
        rows={editorExpanded ? 5 : 2}
        aria-label={isImage ? '画面描述' : '分镜描述'}
        value={prompt}
        onChange={(e) => onChangePrompt(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            onTriggerSubmit();
          }
        }}
        placeholder={
          isImage
            ? '描述画面主体、光影与材质风格…（支持 ⌘V 粘贴图片/提示词，⌘+Enter 生成）'
            : '描述镜头主体、动态与光影节奏…（支持 ⌘V 粘贴首尾帧/提示词，⌘+Enter 提交）'
        }
        className={cn(
          'text-foreground placeholder:text-muted-foreground/75 w-full resize-none border-0 bg-transparent text-[13px] leading-[21px] focus:outline-none',
          editorExpanded ? 'max-h-[300px] min-h-[110px]' : 'max-h-[140px] min-h-[44px]',
        )}
      />

      {/* Smart Aspect-Ratio Suggestion Chip */}
      {showRatioSuggestion && detectedRatio && (
        <div
          data-testid="ratio-suggestion-chip"
          className="claw-panel-enter border-primary/25 bg-primary/8 mt-1 flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1 text-[11.5px]"
        >
          <button
            type="button"
            onClick={() => onApplyDetectedRatio(detectedRatio)}
            className="text-primary flex min-w-0 cursor-pointer items-center gap-1.5 font-medium hover:underline"
          >
            <SparklesIcon className="size-3 shrink-0" />
            <span className="truncate">
              提示词提及 {detectedRatio} · 切换为 {detectedRatio}
            </span>
          </button>
          <button
            type="button"
            aria-label="忽略比例建议"
            onClick={onDismissRatioSuggestion}
            className="claw-press text-muted-foreground hover:bg-muted hover:text-foreground shrink-0 cursor-pointer rounded p-0.5 transition-colors"
          >
            <XIcon className="size-3" />
          </button>
        </div>
      )}
    </>
  );
}
