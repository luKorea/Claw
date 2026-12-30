import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ClipboardIcon,
  Code2Icon,
  CopyIcon,
  CornerDownLeftIcon,
  LanguagesIcon,
  ListChecksIcon,
  RefreshCwIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';

import { useAvailableModels } from '@/hooks/useAvailableModels';
import { BROWSER_DEMO_API_KEY } from '@/lib/browser-fallback';
import { runChatTurn } from '@/lib/chat-engine';
import { getApiKey } from '@/lib/keyring';
import {
  filterEnabledStaticProviders,
  formatModelDisplayLabel,
  formatProviderChatError,
  resolveRuntimeTarget,
  type ResolvedRuntimeTarget,
} from '@/lib/model-routing';
import { shouldUseBrowserFallback } from '@/lib/tauri-bridge';
import { cn, now, uuid } from '@/lib/utils';
import { promoteSpotlightToMain, toggleSpotlightWindow } from '@/lib/workstation';
import { useSettingsStore } from '@/stores/settings';
import { useWorkstationStore } from '@/stores/workstation';
import type { ChatMessage } from '@/types/claude';
import { ALL_PROVIDER_IDS, type StaticProviderId } from '@/types/providers';

import { Markdown } from '@/components/chat/Markdown';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';

const BRAND_ICON_SRC = '/brand/final/claw-ui-mark.svg';

interface QuickChip {
  id: 'clipboard' | 'translate' | 'review' | 'summarize';
  label: string;
  prefix: string;
  icon: typeof ClipboardIcon;
}

const TRANSLATE_CHIP_PREFIX =
  '请对以下内容进行自然、准确的中英互译（中文译为地道英文，英文译为地道中文），保留专业术语：';

const QUICK_CHIPS: readonly QuickChip[] = [
  {
    id: 'clipboard',
    label: '解释剪贴板',
    prefix: '请简洁清晰地解释以下内容的核心含义、背景与关键细节：',
    icon: ClipboardIcon,
  },
  {
    id: 'translate',
    label: '中英精准互译',
    prefix: TRANSLATE_CHIP_PREFIX,
    icon: LanguagesIcon,
  },
  {
    id: 'review',
    label: '代码审查',
    prefix: '请对以下代码进行工程审查，按 P0/P1/P2 列出潜在缺陷、类型安全与性能风险并给出修复建议：',
    icon: Code2Icon,
  },
  {
    id: 'summarize',
    label: '提炼核心要点',
    prefix: '请将以下内容提炼为 3–5 条结构化核心要点与可执行结论：',
    icon: ListChecksIcon,
  },
];

export interface SpotlightAppProps {
  onClose?: () => void;
}

type SpotlightRouteMode = 'quick' | 'translate';

function resolveSpotlightTarget(
  preferredModels: readonly string[],
  configuredStaticProviders: ReadonlySet<StaticProviderId>,
  hasConfiguredCustomProvider: boolean,
): ResolvedRuntimeTarget | null {
  const candidates = preferredModels.map((m) => m.trim()).filter(Boolean);
  const eligibleStatic =
    configuredStaticProviders.size > 0 || hasConfiguredCustomProvider
      ? configuredStaticProviders
      : filterEnabledStaticProviders(ALL_PROVIDER_IDS);

  for (const candidate of candidates) {
    const resolved = resolveRuntimeTarget(candidate, eligibleStatic);
    if (!resolved) continue;
    const isExactMatch =
      resolved.conversationModel === candidate ||
      resolved.requestModel === candidate ||
      resolved.provider === candidate;
    if (isExactMatch) return resolved;
  }

  return resolveRuntimeTarget(candidates[0], eligibleStatic);
}

/**
 * Raycast 风格的 OS Spotlight 快速问答浮窗（支持独立 `?mode=spotlight` 窗口与主应用内浮层双形态）。
 *
 * - 支持多行 `<textarea>` 粘贴（Enter 发送 / Shift+Enter 换行）；
 * - 内置快捷模型切换器、流式智能滚底与失败一键重试；
 * - 严格区分主窗口浮层态与独立窗口态，彻底消除 Tauri 双重事件派发，并精准携带实际响应模型升格至主对话。
 */
export function SpotlightApp({ onClose }: SpotlightAppProps) {
  const defaultModel = useSettingsStore((s) => s.defaultModel);
  const defaultThinkingEnabled = useSettingsStore((s) => s.defaultThinkingEnabled);
  const quickModel = useSettingsStore((s) => s.quickModel);
  const translationModel = useSettingsStore((s) => s.translationModel);
  const {
    flat: availableModels,
    configuredProviders,
    firstModelId,
    getModelLabel,
    hasAvailableModels,
  } = useAvailableModels();

  const [prompt, setPrompt] = useState('');
  const [routeMode, setRouteMode] = useState<SpotlightRouteMode>('quick');
  const [manualModelId, setManualModelId] = useState<string | null>(null);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [lastSubmittedPrompt, setLastSubmittedPrompt] = useState('');
  const [lastRespondedModel, setLastRespondedModel] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [promoting, setPromoting] = useState(false);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const responseScrollRef = useRef<HTMLDivElement | null>(null);
  const isStickyBottomRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);

  const manualTarget = useMemo(() => {
    if (!manualModelId) return null;
    return resolveSpotlightTarget(
      [manualModelId],
      configuredProviders,
      hasAvailableModels,
    );
  }, [manualModelId, configuredProviders, hasAvailableModels]);

  const quickTarget = useMemo(
    () =>
      resolveSpotlightTarget(
        [quickModel, defaultModel, firstModelId].filter((m): m is string =>
          Boolean(m),
        ),
        configuredProviders,
        hasAvailableModels,
      ),
    [quickModel, defaultModel, firstModelId, configuredProviders, hasAvailableModels],
  );

  const translateTarget = useMemo(
    () =>
      resolveSpotlightTarget(
        [translationModel, quickModel, defaultModel, firstModelId].filter(
          (m): m is string => Boolean(m),
        ),
        configuredProviders,
        hasAvailableModels,
      ),
    [
      translationModel,
      quickModel,
      defaultModel,
      firstModelId,
      configuredProviders,
      hasAvailableModels,
    ],
  );

  const activeTarget =
    manualTarget ?? (routeMode === 'translate' ? translateTarget : quickTarget);

  const activeModelLabel = useMemo(() => {
    if (!activeTarget) {
      return formatModelDisplayLabel(defaultModel);
    }
    const byDisplay = getModelLabel(activeTarget.conversationModel);
    if (byDisplay && byDisplay !== activeTarget.conversationModel) return byDisplay;
    return formatModelDisplayLabel(activeTarget.conversationModel);
  }, [activeTarget, defaultModel, getModelLabel]);

  const adjustInputHeight = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(el.scrollHeight, 120);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > 120 ? 'auto' : 'hidden';
  }, []);

  useEffect(() => {
    inputRef.current?.focus();
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  // 流式响应区智能自动滚底
  useEffect(() => {
    if (!isStickyBottomRef.current) return;
    const el = responseScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [reply, streaming, error]);

  const handleDismiss = useCallback(() => {
    abortRef.current?.abort();
    if (onClose) {
      onClose();
    } else {
      void toggleSpotlightWindow().catch(() => {});
    }
  }, [onClose]);

  const stopStreaming = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
  }, []);

  const submitPrompt = useCallback(
    async (rawText: string, mode: SpotlightRouteMode = routeMode) => {
      const trimmed = rawText.trim();
      if (!trimmed) return;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      isStickyBottomRef.current = true;

      setRouteMode(mode);
      setLastSubmittedPrompt(trimmed);
      setReply('');
      setError(null);
      setStreaming(true);

      const resolved =
        manualTarget ?? (mode === 'translate' ? translateTarget : quickTarget);
      if (!resolved) {
        setError('请先配置并启用至少一个模型服务商');
        setStreaming(false);
        return;
      }

      setLastRespondedModel(resolved.conversationModel);

      try {
        let apiKey: string;
        try {
          apiKey = await getApiKey(resolved.provider);
        } catch (keyErr) {
          if (shouldUseBrowserFallback()) {
            apiKey = BROWSER_DEMO_API_KEY;
          } else {
            throw keyErr;
          }
        }

        const userMessage: ChatMessage = {
          id: `spot_u_${uuid().slice(0, 8)}`,
          role: 'user',
          content: [{ type: 'text', text: trimmed }],
          createdAt: now(),
        };

        const stream = runChatTurn({
          provider: resolved.provider,
          apiKey,
          model: resolved.requestModel,
          system:
            '你是 Claw Spotlight 快速助手。直接、精准、结构化作答，优先给出结论与可执行信息，避免寒暄。',
          thinking: null,
          maxTokens: 2048,
          tools: [],
          maxRounds: 1,
          history: () => [userMessage],
          nextAssistantId: () => `spot_a_${uuid().slice(0, 8)}`,
          signal: controller.signal,
        });

        for await (const ev of stream) {
          if (controller.signal.aborted) break;
          if (ev.type === 'text_delta') {
            setReply((prev) => prev + ev.text);
          } else if (ev.type === 'error') {
            setError(
              formatProviderChatError(
                ev.message,
                resolved.provider,
                resolved.requestModel,
              ),
            );
            break;
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          const msg = err instanceof Error ? err.message : String(err);
          setError(
            formatProviderChatError(
              msg || '请求失败，请检查模型 API Key 配置',
              resolved.provider,
              resolved.requestModel,
            ),
          );
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setStreaming(false);
        }
      }
    },
    [manualTarget, quickTarget, routeMode, translateTarget],
  );

  const handleChipClick = useCallback(
    async (chip: QuickChip) => {
      setError(null);
      const nextMode: SpotlightRouteMode =
        chip.id === 'translate' ? 'translate' : 'quick';
      setRouteMode(nextMode);

      if (chip.id === 'clipboard') {
        let clipText = '';
        try {
          clipText = (await navigator.clipboard?.readText())?.trim() ?? '';
        } catch {
          clipText = '';
        }
        const payload = clipText || prompt.trim();
        if (payload) {
          const full = `${chip.prefix}\n\n${payload}`;
          setPrompt(full);
          await submitPrompt(full, 'quick');
        } else {
          setPrompt(`${chip.prefix} `);
          inputRef.current?.focus();
        }
        return;
      }

      const current = prompt.trim();
      if (current) {
        const full = `${chip.prefix}\n\n${current}`;
        setPrompt(full);
        await submitPrompt(full, nextMode);
      } else {
        setPrompt(`${chip.prefix} `);
        inputRef.current?.focus();
      }
    },
    [prompt, submitPrompt],
  );

  const handlePromote = useCallback(async () => {
    const effectivePrompt = (lastSubmittedPrompt || prompt).trim();
    if (!effectivePrompt && !reply.trim()) return;
    setPromoting(true);
    try {
      stopStreaming();
      const targetModel =
        lastRespondedModel ?? activeTarget?.conversationModel ?? null;
      const trimmedReply = reply.trim() || null;

      if (onClose) {
        // 应用内浮层模式：直接写入主窗口 store，不再重复发 Tauri 事件避免双重派发创建双会话
        const ws = useWorkstationStore.getState();
        ws.setPendingSpotlightPrompt({
          prompt: effectivePrompt,
          reply: trimmedReply,
          model: targetModel,
          thinkingEnabled: defaultThinkingEnabled,
        });
        ws.setActiveNavView('chat');
        ws.setSpotlightPreviewOpen(false);
        onClose();
      } else {
        // 独立 Spotlight 窗口模式：通过 Rust IPC 将问答升格并唤醒主窗口
        await promoteSpotlightToMain(
          effectivePrompt,
          trimmedReply,
          targetModel,
          defaultThinkingEnabled,
        ).catch(() => {});
      }
    } finally {
      setPromoting(false);
    }
  }, [
    activeTarget?.conversationModel,
    defaultThinkingEnabled,
    lastRespondedModel,
    lastSubmittedPrompt,
    onClose,
    prompt,
    reply,
    stopStreaming,
  ]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (modelPickerOpen) {
          setModelPickerOpen(false);
          return;
        }
        event.preventDefault();
        handleDismiss();
        return;
      }
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void handlePromote();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleDismiss, handlePromote, modelPickerOpen]);

  const handleCopyReply = async () => {
    if (!reply) return;
    try {
      await navigator.clipboard?.writeText(reply);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  const handleResponseScroll = () => {
    const el = responseScrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    isStickyBottomRef.current = distance <= 36;
  };

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      if (!streaming && prompt.trim()) {
        void submitPrompt(prompt);
      }
    }
  };

  const canPromote = Boolean((lastSubmittedPrompt || prompt).trim() || reply.trim());
  const retryTargetPrompt = (lastSubmittedPrompt || prompt).trim();

  const panel = (
    <div
      role="dialog"
      aria-label="Claw Spotlight 快速问答"
      className={cn(
        'animate-in fade-in-0 zoom-in-95 slide-in-from-top-2 relative flex w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-primary/25 bg-background/95 shadow-2xl backdrop-blur-xl duration-220 ease-[cubic-bezier(0.16,1,0.3,1)]',
        !onClose && 'mx-auto my-auto max-h-full',
      )}
    >
      {/* 顶部主色细光条（内缩以保证 rounded-2xl 顶角锐利无毛边） */}
      <div aria-hidden="true" className="mx-4 h-0.5 shrink-0 rounded-full bg-primary/70" />

      {/* 主输入栏（支持多行粘贴：Enter 发送 / Shift+Enter 换行） */}
      <form
        className="flex shrink-0 items-start gap-2 border-b px-3.5 py-3 sm:gap-3 sm:px-4 sm:py-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          void submitPrompt(prompt);
        }}
      >
        <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background dark:border-white/12 dark:bg-neutral-900">
          <img
            src={BRAND_ICON_SRC}
            alt="Claw"
            className="size-5 select-none"
            draggable={false}
          />
        </div>

        <textarea
          ref={inputRef}
          rows={1}
          value={prompt}
          onChange={(e) => {
            const nextValue = e.target.value;
            setPrompt(nextValue);
            adjustInputHeight();
            if (
              routeMode === 'translate' &&
              !nextValue.trimStart().startsWith(TRANSLATE_CHIP_PREFIX)
            ) {
              setRouteMode('quick');
            }
          }}
          onKeyDown={handleTextareaKeyDown}
          placeholder="向 Claw 快速提问、粘贴代码或翻译…"
          aria-label="Spotlight 快速提问输入"
          className="max-h-[120px] min-h-8 min-w-0 flex-1 resize-none overflow-y-hidden bg-transparent py-1.5 text-[13px] leading-5 text-foreground outline-none placeholder:text-muted-foreground sm:text-sm"
        />

        <div className="mt-0.5 flex shrink-0 items-center gap-1.5">
          {/* 快捷切换模型 Popover */}
          <Popover open={modelPickerOpen} onOpenChange={setModelPickerOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                data-testid="spotlight-model-picker"
                aria-label={`当前快问模型：${activeModelLabel}`}
                title={
                  manualModelId
                    ? `手动指定模型：${activeModelLabel}`
                    : routeMode === 'translate'
                      ? `翻译路由模型：${activeModelLabel}`
                      : `快问路由模型：${activeModelLabel}`
                }
                className="claw-press inline-flex h-7 max-w-32 shrink-0 cursor-pointer items-center gap-1 rounded-md border bg-muted/50 px-2 font-mono text-[10.5px] text-muted-foreground transition-colors duration-150 hover:border-primary/40 hover:text-foreground sm:max-w-44"
              >
                {routeMode === 'translate' && !manualModelId && (
                  <LanguagesIcon className="size-3 shrink-0 text-primary/80" />
                )}
                <span className="min-w-0 truncate">{activeModelLabel}</span>
                <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-64 p-1.5">
              <div className="px-2 py-1 text-[11px] font-semibold text-muted-foreground">
                临时切换快问模型
              </div>
              <div className="max-h-56 space-y-0.5 overflow-y-auto">
                <button
                  type="button"
                  onClick={() => {
                    setManualModelId(null);
                    setModelPickerOpen(false);
                  }}
                  className={cn(
                    'flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                    manualModelId === null
                      ? 'bg-accent font-medium text-accent-foreground'
                      : 'hover:bg-muted/70',
                  )}
                >
                  <span className="truncate">自动路由（默认/快问模型）</span>
                  {manualModelId === null && (
                    <CheckIcon className="size-3.5 shrink-0 text-primary" />
                  )}
                </button>
                {availableModels.map((model) => {
                  const selected = manualModelId === model.id;
                  return (
                    <button
                      key={model.id}
                      type="button"
                      onClick={() => {
                        setManualModelId(model.id);
                        setModelPickerOpen(false);
                      }}
                      className={cn(
                        'flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                        selected
                          ? 'bg-accent font-medium text-accent-foreground'
                          : 'hover:bg-muted/70',
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{model.label}</span>
                      {selected && (
                        <CheckIcon className="size-3.5 shrink-0 text-primary" />
                      )}
                    </button>
                  );
                })}
              </div>
            </PopoverContent>
          </Popover>

          {streaming ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 shrink-0 gap-1 whitespace-nowrap px-2.5 text-xs"
              onClick={stopStreaming}
            >
              <SquareIcon className="size-3 fill-current" />
              停止
            </Button>
          ) : (
            <Button
              type="submit"
              size="sm"
              className="h-8 shrink-0 gap-1 whitespace-nowrap px-2.5 text-xs sm:px-3"
              disabled={!prompt.trim()}
            >
              <CornerDownLeftIcon className="size-3.5" />
              发送
            </Button>
          )}

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="关闭 Spotlight"
            className="shrink-0"
            onClick={handleDismiss}
          >
            <XIcon className="size-4 text-muted-foreground" />
          </Button>
        </div>
      </form>

      {/* 4 枚即时动作芯片 */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b bg-muted/20 px-3.5 py-2 sm:px-4 sm:py-2.5">
        {QUICK_CHIPS.map((chip) => {
          const Icon = chip.icon;
          return (
            <button
              key={chip.id}
              type="button"
              onClick={() => void handleChipClick(chip)}
              className="claw-press inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-primary/40 hover:bg-primary/10 hover:text-accent-foreground"
            >
              <Icon className="size-3.5 text-primary/80" />
              {chip.label}
            </button>
          );
        })}
      </div>

      {/* 紧凑流式响应区（支持智能贴底滚动与失败一键重试） */}
      {(reply || streaming || error) && (
        <div
          ref={responseScrollRef}
          onScroll={handleResponseScroll}
          className="claw-panel-enter max-h-80 min-h-0 flex-1 overflow-y-auto px-4 py-3.5"
        >
          {error && (
            <div className="claw-panel-enter mb-2.5 flex items-start justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <span className="min-w-0 flex-1 break-words">{error}</span>
              {retryTargetPrompt && !streaming && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="spotlight-retry-button"
                  className="h-6 shrink-0 gap-1 border-destructive/30 bg-background px-2 text-[11px] text-destructive hover:bg-destructive/10"
                  onClick={() => void submitPrompt(retryTargetPrompt)}
                >
                  <RefreshCwIcon className="size-3" />
                  重试
                </Button>
              )}
            </div>
          )}

          {(reply || streaming) && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  {streaming ? (
                    <>
                      <Spinner size="sm" />
                      正在实时生成...
                    </>
                  ) : (
                    '回答完成'
                  )}
                </span>
                {reply && (
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => void handleCopyReply()}
                    >
                      {copied ? (
                        <CheckIcon className="size-3 text-emerald-600" />
                      ) : (
                        <CopyIcon className="size-3" />
                      )}
                      {copied ? '已复制' : '复制'}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => {
                        setReply('');
                        setError(null);
                      }}
                    >
                      <Trash2Icon className="size-3" />
                      清空
                    </Button>
                  </div>
                )}
              </div>

              <div className="rounded-xl border bg-muted/20 p-3.5 text-sm leading-relaxed text-foreground">
                {reply && <Markdown className="text-sm">{reply}</Markdown>}
                {streaming && (
                  <span className="mt-1 inline-block h-4 w-1.5 animate-pulse bg-primary align-middle" />
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 底部快捷键与转入主工作台栏 */}
      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-muted/30 px-3.5 py-2 text-[11px] text-muted-foreground sm:px-4 sm:py-2.5">
        <div className="flex items-center gap-3">
          <span className="whitespace-nowrap">
            <kbd className="rounded border bg-background px-1.5 py-0.5 font-mono text-[10px]">
              Enter
            </kbd>{' '}
            提问
          </span>
          <span className="whitespace-nowrap">
            <kbd className="rounded border bg-background px-1.5 py-0.5 font-mono text-[10px]">
              ⇧↵
            </kbd>{' '}
            换行
          </span>
          <span className="whitespace-nowrap">
            <kbd className="rounded border bg-background px-1.5 py-0.5 font-mono text-[10px]">
              Esc
            </kbd>{' '}
            关闭
          </span>
        </div>

        <Button
          type="button"
          size="sm"
          className="h-7 shrink-0 gap-1 whitespace-nowrap px-2.5 text-xs"
          disabled={!canPromote || promoting}
          onClick={() => void handlePromote()}
        >
          {promoting ? <Spinner size="sm" /> : <ArrowUpRightIcon className="size-3.5" />}
          转入主工作台 (⌘+Enter)
        </Button>
      </footer>
    </div>
  );

  if (onClose) {
    return (
      <div
        className="animate-in fade-in-0 fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[12vh] backdrop-blur-[2px] duration-180"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) handleDismiss();
        }}
      >
        {panel}
      </div>
    );
  }

  return (
    <div className="flex h-full w-full items-start justify-center bg-transparent">
      {panel}
    </div>
  );
}
