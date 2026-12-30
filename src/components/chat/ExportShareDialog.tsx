import { useEffect, useMemo, useState } from 'react';
import {
  CheckIcon,
  Code2Icon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  FileCode2Icon,
  FileTextIcon,
  ImageIcon,
  MoonIcon,
  SunIcon,
} from 'lucide-react';

import { useTimeoutMessage } from '@/hooks/useTimeoutMessage';
import {
  copyExportTextToClipboard,
  copyPngBlobToClipboard,
  exportConversationToHtml,
  exportConversationToMarkdown,
  renderConversationToPngCard,
  saveExportedPngFile,
  saveExportedTextFile,
  selectExportMessages,
  type ConversationExportFormat,
  type ExportCardTheme,
  type PngCardRenderResult,
} from '@/lib/conversation-export';
import { formatModelDisplayLabel } from '@/lib/model-routing';
import { cn } from '@/lib/utils';
import { useSettingsStore } from '@/stores/settings';
import type { ChatMessage } from '@/types/claude';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

export interface ExportShareDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  model?: string | null;
  messages: readonly ChatMessage[];
  focusMessageId?: string | null;
  defaultFormat?: ConversationExportFormat;
}

function detectInitialCardTheme(settingsTheme: 'light' | 'dark' | 'system'): ExportCardTheme {
  if (settingsTheme === 'dark') return 'dark';
  if (settingsTheme === 'light') return 'light';
  if (
    typeof document !== 'undefined' &&
    document.documentElement.classList.contains('dark')
  ) {
    return 'dark';
  }
  return 'light';
}

/**
 * 会话多格式导出与 2x 高清分享长图弹窗
 */
export function ExportShareDialog({
  open,
  onOpenChange,
  title,
  model,
  messages,
  focusMessageId = null,
  defaultFormat = 'image',
}: ExportShareDialogProps) {
  const settingsTheme = useSettingsStore((s) => s.theme);

  const [format, setFormat] = useState<ConversationExportFormat>(defaultFormat);
  const [includeThinking, setIncludeThinking] = useState(false);
  const [cardTheme, setCardTheme] = useState<ExportCardTheme>(() =>
    detectInitialCardTheme(settingsTheme),
  );
  const [activeFocusMessageId, setActiveFocusMessageId] = useState<string | null>(
    focusMessageId,
  );
  const [htmlPreviewMode, setHtmlPreviewMode] = useState<'code' | 'web'>('code');
  const [exportedAt, setExportedAt] = useState<number>(() => Date.now());

  const [pngResult, setPngResult] = useState<PngCardRenderResult | null>(null);
  const [pngLoading, setPngLoading] = useState(false);
  const [pngError, setPngError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [copying, setCopying] = useState(false);
  const [copiedRecently, setCopiedRecently] = useState(false);
  const [statusMessage, showStatusMessage, clearStatusMessage] =
    useTimeoutMessage(3500);

  // 每次弹窗打开时对齐初始范围、默认格式与当前明暗主题
  useEffect(() => {
    if (!open) return;
    setFormat(defaultFormat);
    setActiveFocusMessageId(focusMessageId ?? null);
    setCardTheme(detectInitialCardTheme(settingsTheme));
    setHtmlPreviewMode('code');
    setExportedAt(Date.now());
    setCopiedRecently(false);
    clearStatusMessage();
  }, [open, defaultFormat, focusMessageId, settingsTheme, clearStatusMessage]);

  const scoped = useMemo(
    () => selectExportMessages(messages, activeFocusMessageId),
    [messages, activeFocusMessageId],
  );

  const hasThinkingInScope = useMemo(
    () =>
      scoped.messages.some((m) =>
        m.content.some(
          (b) => b.type === 'thinking' || b.type === 'redacted_thinking',
        ),
      ),
    [scoped.messages],
  );

  const exportOptions = useMemo(
    () => ({
      title,
      model,
      messages,
      includeThinking,
      includeTools: true,
      theme: cardTheme,
      exportedAt,
      focusMessageId: activeFocusMessageId,
    }),
    [title, model, messages, includeThinking, cardTheme, exportedAt, activeFocusMessageId],
  );

  const markdownOutput = useMemo(() => {
    if (!open || format !== 'markdown') return '';
    return exportConversationToMarkdown(exportOptions);
  }, [open, format, exportOptions]);

  const htmlOutput = useMemo(() => {
    if (!open || format !== 'html') return '';
    return exportConversationToHtml(exportOptions);
  }, [open, format, exportOptions]);

  // 仅在弹窗打开且切换到分享长图模式时渲染 2x Canvas PNG
  useEffect(() => {
    if (!open || format !== 'image') return;
    if (scoped.messages.length === 0) {
      setPngResult(null);
      setPngError(null);
      setPngLoading(false);
      return;
    }

    let cancelled = false;
    setPngLoading(true);
    setPngError(null);

    void renderConversationToPngCard(exportOptions)
      .then((res) => {
        if (cancelled) return;
        setPngResult(res);
        setPngLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setPngResult(null);
        setPngLoading(false);
        setPngError(
          err instanceof Error ? err.message : '生成分享长图失败，请切换 Markdown 或 HTML 导出',
        );
      });

    return () => {
      cancelled = true;
    };
  }, [open, format, exportOptions, scoped.messages.length]);

  const isEmpty = scoped.messages.length === 0;
  const displayModel = model?.trim() ? formatModelDisplayLabel(model) : 'Claw AI';

  const handleSave = async () => {
    if (isEmpty || saving) return;
    setSaving(true);
    try {
      if (format === 'image') {
        const rendered =
          pngResult ?? (await renderConversationToPngCard(exportOptions));
        setPngResult(rendered);
        const result = await saveExportedPngFile({
          title,
          dataUrl: rendered.dataUrl,
          blob: rendered.blob,
          isSingleScope: scoped.isSingleScope,
          exportedAt,
        });
        if (result.saved) {
          showStatusMessage(
            result.path
              ? `长图已保存：${result.path}`
              : `已下载分享长图：${result.filename}`,
          );
        }
      } else {
        const content =
          format === 'markdown'
            ? exportConversationToMarkdown(exportOptions)
            : exportConversationToHtml(exportOptions);
        const result = await saveExportedTextFile({
          title,
          format,
          content,
          isSingleScope: scoped.isSingleScope,
          exportedAt,
        });
        if (result.saved) {
          showStatusMessage(`已保存导出文件：${result.filename}`);
        }
      }
    } catch (err) {
      showStatusMessage(
        err instanceof Error ? `导出失败：${err.message}` : '导出文件失败，请重试',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    if (isEmpty || copying) return;
    setCopying(true);
    try {
      if (format === 'image') {
        const rendered =
          pngResult ?? (await renderConversationToPngCard(exportOptions));
        setPngResult(rendered);
        const res = await copyPngBlobToClipboard(rendered.blob);
        if (res.ok) {
          setCopiedRecently(true);
          showStatusMessage('2x 高清长图已复制到剪贴板');
          window.setTimeout(() => setCopiedRecently(false), 1800);
        } else {
          showStatusMessage(
            res.fallbackReason ??
              '当前环境不支持直接复制图片，请点击「导出保存」下载 PNG 文件',
          );
        }
      } else {
        const content =
          format === 'markdown'
            ? exportConversationToMarkdown(exportOptions)
            : exportConversationToHtml(exportOptions);
        const res = await copyExportTextToClipboard(content);
        if (res.ok) {
          setCopiedRecently(true);
          showStatusMessage(
            format === 'markdown'
              ? 'Markdown 内容已复制到剪贴板'
              : '独立网页 HTML 源码已复制到剪贴板',
          );
          window.setTimeout(() => setCopiedRecently(false), 1800);
        } else {
          showStatusMessage(
            res.fallbackReason ?? '复制失败，请直接点击「导出保存」',
          );
        }
      }
    } finally {
      setCopying(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="export-share-dialog"
        className="flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[760px]"
      >
        <DialogHeader className="border-b border-border/70 px-6 pt-5 pb-4">
          <div className="flex flex-wrap items-center gap-2 pr-8">
            <DialogTitle className="text-base font-semibold tracking-tight">
              导出与分享
            </DialogTitle>
            <Badge
              variant="secondary"
              data-testid="export-scope-badge"
              className="rounded-full border border-primary/20 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-accent-foreground"
            >
              {scoped.isSingleScope
                ? '单条精选问答'
                : `整个会话 (${scoped.messages.length} 条消息)`}
            </Badge>
            {scoped.isSingleScope && messages.length > scoped.messages.length && (
              <button
                type="button"
                onClick={() => setActiveFocusMessageId(null)}
                className="text-[11px] font-medium text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
              >
                切换为整个会话 ({messages.length})
              </button>
            )}
          </div>
          <DialogDescription className="truncate text-xs">
            {title || '未命名会话'} · {displayModel}
          </DialogDescription>
        </DialogHeader>

        {/* 格式切换 + 导出选项栏 */}
        <div className="flex flex-col gap-3 border-b border-border/60 bg-muted/20 px-6 py-3.5">
          <Tabs
            value={format}
            onValueChange={(value) => {
              setFormat(value as ConversationExportFormat);
              setCopiedRecently(false);
            }}
          >
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger
                value="image"
                data-testid="export-tab-image"
                className="gap-1.5 text-xs"
              >
                <ImageIcon className="size-3.5" />
                <span>分享长图 (PNG)</span>
              </TabsTrigger>
              <TabsTrigger
                value="markdown"
                data-testid="export-tab-markdown"
                className="gap-1.5 text-xs"
              >
                <FileTextIcon className="size-3.5" />
                <span>Markdown (.md)</span>
              </TabsTrigger>
              <TabsTrigger
                value="html"
                data-testid="export-tab-html"
                className="gap-1.5 text-xs"
              >
                <FileCode2Icon className="size-3.5" />
                <span>独立网页 (.html)</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Switch
                id="export-include-thinking"
                data-testid="export-include-thinking-toggle"
                checked={includeThinking}
                onCheckedChange={setIncludeThinking}
              />
              <Label
                htmlFor="export-include-thinking"
                className="cursor-pointer text-xs font-medium text-foreground"
              >
                包含思考过程
              </Label>
              {!hasThinkingInScope && (
                <span className="text-[11px] text-muted-foreground/80">
                  （当前范围无思考记录）
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {format === 'html' && (
                <div className="inline-flex items-center rounded-lg border border-border/80 bg-background p-0.5 text-[11px]">
                  <button
                    type="button"
                    data-testid="export-html-mode-code"
                    onClick={() => setHtmlPreviewMode('code')}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors',
                      htmlPreviewMode === 'code'
                        ? 'bg-muted text-foreground'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <Code2Icon className="size-3" />
                    源码
                  </button>
                  <button
                    type="button"
                    data-testid="export-html-mode-web"
                    onClick={() => setHtmlPreviewMode('web')}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors',
                      htmlPreviewMode === 'web'
                        ? 'bg-muted text-foreground'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <EyeIcon className="size-3" />
                    网页预览
                  </button>
                </div>
              )}

              {(format === 'image' || format === 'html') && (
                <div
                  role="group"
                  aria-label="卡片主题"
                  className="inline-flex items-center rounded-lg border border-border/80 bg-background p-0.5 text-[11px]"
                >
                  <button
                    type="button"
                    data-testid="export-theme-light"
                    aria-pressed={cardTheme === 'light'}
                    onClick={() => setCardTheme('light')}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors',
                      cardTheme === 'light'
                        ? 'bg-primary/12 text-accent-foreground'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <SunIcon className="size-3" />
                    浅色
                  </button>
                  <button
                    type="button"
                    data-testid="export-theme-dark"
                    aria-pressed={cardTheme === 'dark'}
                    onClick={() => setCardTheme('dark')}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors',
                      cardTheme === 'dark'
                        ? 'bg-primary/12 text-accent-foreground'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <MoonIcon className="size-3" />
                    深色
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 实时预览区 */}
        <div
          data-testid="export-preview-pane"
          className="min-h-[260px] flex-1 overflow-y-auto bg-surface-subtle/60 p-4 sm:max-h-[430px]"
        >
          {isEmpty ? (
            <div className="flex h-56 flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-background/70 text-center">
              <p className="text-sm font-medium text-foreground">当前会话暂无消息</p>
              <p className="mt-1 text-xs text-muted-foreground">
                发送至少一条消息后即可生成高清长图或导出文档
              </p>
            </div>
          ) : format === 'image' ? (
            <div className="flex flex-col items-center gap-2.5">
              {pngLoading ? (
                <div className="flex h-56 w-full items-center justify-center gap-2 rounded-xl border border-border/70 bg-background/80 text-xs text-muted-foreground">
                  <Spinner size="sm" />
                  <span>正在渲染 2x 高清长图…</span>
                </div>
              ) : pngError ? (
                <div className="flex h-56 w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-border/70 bg-background/80 px-4 text-center text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">无法预览长图</p>
                  <p>{pngError}</p>
                </div>
              ) : pngResult ? (
                <>
                  <div className="flex w-full items-center justify-between px-1 text-[11px] text-muted-foreground">
                    <span>
                      高清 Retina 2x 预览 · {pngResult.physicalWidth} ×{' '}
                      {pngResult.physicalHeight} px
                    </span>
                    {pngResult.truncated && (
                      <span className="text-amber-600 dark:text-amber-400">
                        内容较长已自动裁剪，完整记录建议导出 MD/HTML
                      </span>
                    )}
                  </div>
                  <div className="w-full overflow-hidden rounded-xl border border-border/80 bg-background shadow-sm">
                    <img
                      src={pngResult.dataUrl}
                      alt="会话分享长图预览"
                      data-testid="export-png-preview"
                      className="block h-auto w-full"
                    />
                  </div>
                </>
              ) : null}
            </div>
          ) : format === 'markdown' ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-1 text-[11px] text-muted-foreground">
                <span>Markdown 实时预览</span>
                <span className="tabular-nums">{markdownOutput.length} 字符</span>
              </div>
              <pre
                data-testid="export-markdown-preview"
                className="overflow-x-auto rounded-xl border border-border/80 bg-background p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground"
              >
                {markdownOutput}
              </pre>
            </div>
          ) : htmlPreviewMode === 'web' ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-1 text-[11px] text-muted-foreground">
                <span>独立网页沙箱预览（零外链 · 严格防 XSS）</span>
                <span className="tabular-nums">{htmlOutput.length} 字符</span>
              </div>
              <iframe
                title="独立网页导出预览"
                data-testid="export-html-iframe"
                sandbox=""
                srcDoc={htmlOutput}
                className="h-[340px] w-full rounded-xl border border-border/80 bg-background"
              />
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-1 text-[11px] text-muted-foreground">
                <span>独立网页 HTML 源码（零外链 · 严格防 XSS）</span>
                <span className="tabular-nums">{htmlOutput.length} 字符</span>
              </div>
              <pre
                data-testid="export-html-preview"
                className="overflow-x-auto rounded-xl border border-border/80 bg-background p-4 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-foreground"
              >
                {htmlOutput}
              </pre>
            </div>
          )}
        </div>

        <DialogFooter className="flex-col items-stretch justify-between gap-2.5 border-t border-border/70 bg-background px-6 py-3.5 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1 text-xs text-muted-foreground" role="status">
            {statusMessage ? (
              <span
                data-testid="export-status-message"
                className="inline-block truncate text-foreground"
              >
                {statusMessage}
              </span>
            ) : (
              <span>
                {format === 'image'
                  ? '纯本地 Canvas 2x 渲染，不会上传任何对话内容'
                  : format === 'html'
                    ? '单文件自包含排版样式，离线双击即可浏览'
                    : '标准 Markdown 格式，适配 Notion / Obsidian / GitHub'}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="export-copy-button"
              disabled={isEmpty || copying || (format === 'image' && (pngLoading || !pngResult))}
              onClick={() => void handleCopy()}
              className="gap-1.5"
            >
              {copiedRecently ? (
                <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <CopyIcon className="size-3.5" />
              )}
              <span>{format === 'image' ? '复制图片' : '复制内容'}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              data-testid="export-save-button"
              disabled={isEmpty || saving || (format === 'image' && (pngLoading || Boolean(pngError)))}
              onClick={() => void handleSave()}
              className="gap-1.5"
            >
              {saving ? (
                <Spinner size="sm" className="size-3.5" />
              ) : (
                <DownloadIcon className="size-3.5" />
              )}
              <span>导出保存</span>
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
