import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';

import {
  fetchImageUrlAsDataUrl,
  inspectPasteEvent,
  readSmartClipboard,
  type ClipboardFileEntry,
  type ClipboardImagePayload,
  type ClipboardSnapshot,
} from '@/lib/clipboard';
import { isTauriRuntime } from '@/lib/tauri-bridge';
import { uuid } from '@/lib/utils';
import { webFetch } from '@/lib/workstation';
import { useMediaStore } from '@/stores/media';
import type {
  Attachment,
  ContextMention,
  WorkstationNavView,
} from '@/types/workstation';

import {
  clipboardImageToAttachment,
  fileToAttachment,
  loadClipboardFilesAsAttachments,
  loadLocalPathsAsAttachments,
  measureUtf8Bytes,
  removeExactSlice,
  textSnippetToAttachment,
} from './attachments';
import {
  ATTACHMENT_PICKER_CONFIG,
  SMART_PASTE_LONG_TEXT_CHARS,
  SMART_PASTE_LONG_TEXT_LINES,
  type AttachmentPickerCategory,
  type SmartPasteState,
} from './types';

interface UseAttachmentsAndPasteOptions {
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  attachments: Attachment[];
  setAttachments: Dispatch<SetStateAction<Attachment[]>>;
  addMention: (mention: ContextMention) => void;
  setActiveNavView: (view: WorkstationNavView) => void;
  showToast: (message: string) => void;
  insertTextIntoComposer: (snippet: string) => void;
  scheduleAdjustHeight: () => void;
  fileInputRef: RefObject<HTMLInputElement | null>;
}

/**
 * Coordinates file picking, clipboard sensing, smart-paste suggestions, media studio handoff,
 * and attachment preview state for the chat composer.
 */
export function useAttachmentsAndPaste({
  text,
  setText,
  attachments,
  setAttachments,
  addMention,
  setActiveNavView,
  showToast,
  insertTextIntoComposer,
  scheduleAdjustHeight,
  fileInputRef,
}: UseAttachmentsAndPasteOptions) {
  const [dragging, setDragging] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [clipboardSnapshot, setClipboardSnapshot] =
    useState<ClipboardSnapshot | null>(null);
  const [clipboardLoading, setClipboardLoading] = useState(false);
  const [clipboardActionBusy, setClipboardActionBusy] = useState(false);
  const [smartPaste, setSmartPaste] = useState<SmartPasteState | null>(null);
  const [smartPasteBusy, setSmartPasteBusy] = useState(false);
  const [previewAttachmentId, setPreviewAttachmentId] = useState<string | null>(
    null,
  );
  const [copiedPreview, setCopiedPreview] = useState(false);

  const clipboardReqSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const previewAttachment = useMemo(
    () => attachments.find((item) => item.id === previewAttachmentId) ?? null,
    [attachments, previewAttachmentId],
  );

  useEffect(() => {
    setCopiedPreview(false);
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [previewAttachmentId]);

  useEffect(
    () => () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  const appendFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return [];
      const converted = await Promise.all(list.map((f) => fileToAttachment(f)));
      setAttachments((prev) => [...prev, ...converted]);
      showToast(`已添加 ${converted.length} 个附件`);
      return converted;
    },
    [setAttachments, showToast],
  );

  const attachLocalPaths = useCallback(
    async (paths: readonly string[]): Promise<Attachment[]> => {
      if (paths.length === 0) return [];
      const { attachments: next, failedCount } =
        await loadLocalPathsAsAttachments(paths);

      if (next.length > 0) {
        setAttachments((prev) => [...prev, ...next]);
        showToast(
          failedCount > 0
            ? `已添加 ${next.length} 个附件（${failedCount} 个读取失败）`
            : `已添加 ${next.length} 个本地附件`,
        );
      } else if (failedCount > 0) {
        showToast('所选附件读取失败，请检查文件格式与大小');
      }
      return next;
    },
    [setAttachments, showToast],
  );

  const attachClipboardFiles = useCallback(
    async (
      files: readonly ClipboardFileEntry[],
      preloadedImage?: ClipboardImagePayload | null,
    ): Promise<Attachment[]> => {
      if (files.length === 0) return [];
      const { attachments: next, failedCount } =
        await loadClipboardFilesAsAttachments(files, preloadedImage);

      if (next.length > 0) {
        setAttachments((prev) => [...prev, ...next]);
        showToast(
          failedCount > 0
            ? `已附加 ${next.length} 个文件（${failedCount} 个读取失败）`
            : `已附加 ${next.length} 个剪贴板文件`,
        );
      } else if (failedCount > 0) {
        showToast('读取剪贴板文件失败，请检查文件是否存在');
      }
      return next;
    },
    [setAttachments, showToast],
  );

  const refreshClipboardSnapshot = useCallback(
    async (options?: { manual?: boolean }) => {
      const seq = ++clipboardReqSeqRef.current;
      setClipboardLoading(true);
      try {
        const snapshot = await readSmartClipboard();
        if (seq !== clipboardReqSeqRef.current) return;
        setClipboardSnapshot(snapshot);
        if (
          options?.manual &&
          snapshot.kind === 'empty' &&
          !snapshot.image &&
          snapshot.files.length === 0 &&
          !snapshot.text?.trim()
        ) {
          showToast('剪贴板暂无图片、文件或可用文本');
        }
      } catch {
        if (seq !== clipboardReqSeqRef.current) return;
        setClipboardSnapshot(null);
        if (options?.manual) {
          showToast('无法读取系统剪贴板，请检查权限后重试');
        }
      } finally {
        if (seq === clipboardReqSeqRef.current) {
          setClipboardLoading(false);
        }
      }
    },
    [showToast],
  );

  const handleAttachMenuOpenChange = useCallback(
    (open: boolean) => {
      setAttachMenuOpen(open);
      if (open) {
        void refreshClipboardSnapshot({ manual: false });
      }
    },
    [refreshClipboardSnapshot],
  );

  const handlePickAttachmentByCategory = useCallback(
    async (category: AttachmentPickerCategory) => {
      const cfg = ATTACHMENT_PICKER_CONFIG[category];
      setAttachMenuOpen(false);

      if (isTauriRuntime()) {
        try {
          const { open } = await import('@tauri-apps/plugin-dialog');
          const selected = await open({
            multiple: true,
            title: cfg.title,
            filters: cfg.filters,
          });
          const paths = Array.isArray(selected)
            ? selected
            : typeof selected === 'string'
              ? [selected]
              : [];
          if (paths.length === 0) return;
          await attachLocalPaths(paths);
          return;
        } catch {
          // 降级到标准文件输入
        }
      }

      const input = fileInputRef.current;
      if (input) {
        input.accept = cfg.browserAccept;
        input.click();
      }
    },
    [attachLocalPaths, fileInputRef],
  );

  const handleClipboardAttachImage = useCallback(
    (image: ClipboardImagePayload) => {
      const att = clipboardImageToAttachment(image);
      setAttachments((prev) => [...prev, att]);
      setAttachMenuOpen(false);
      showToast('已添加剪贴板图片附件');
    },
    [setAttachments, showToast],
  );

  const handleHandoffToMedia = useCallback(
    (
      target: 'i2i' | 'i2v',
      imageUrl: string,
      removeAttachmentIds?: readonly string[],
    ) => {
      const promptHint = text.trim() || undefined;
      if (target === 'i2i') {
        useMediaStore.getState().handoffImageToImage(imageUrl, promptHint);
      } else {
        useMediaStore.getState().handoffImageToVideo(imageUrl, promptHint);
      }
      if (removeAttachmentIds && removeAttachmentIds.length > 0) {
        setAttachments((prev) =>
          prev.filter((item) => !removeAttachmentIds.includes(item.id)),
        );
      }
      setAttachMenuOpen(false);
      setSmartPaste(null);
      setPreviewAttachmentId(null);
      setActiveNavView('media');
      showToast(target === 'i2i' ? '已送入 AI 图生图' : '已送入 AI 图生视频');
    },
    [setActiveNavView, setAttachments, showToast, text],
  );

  const handleClipboardAttachFiles = useCallback(
    async (
      files: readonly ClipboardFileEntry[],
      preloadedImage?: ClipboardImagePayload | null,
    ) => {
      setClipboardActionBusy(true);
      try {
        await attachClipboardFiles(files, preloadedImage);
        setAttachMenuOpen(false);
      } finally {
        setClipboardActionBusy(false);
      }
    },
    [attachClipboardFiles],
  );

  const handleClipboardFetchImageUrl = useCallback(
    async (url: string) => {
      setClipboardActionBusy(true);
      try {
        const img = await fetchImageUrlAsDataUrl(url);
        setAttachments((prev) => [...prev, clipboardImageToAttachment(img)]);
        setAttachMenuOpen(false);
        showToast('已拉取远程图片为附件');
      } catch {
        showToast('拉取远程图片失败，请检查链接是否可访问');
      } finally {
        setClipboardActionBusy(false);
      }
    },
    [setAttachments, showToast],
  );

  const handleClipboardFetchWebUrl = useCallback(
    async (url: string) => {
      setClipboardActionBusy(true);
      try {
        const res = await webFetch(url);
        addMention({
          id: `m_${uuid().slice(0, 8)}`,
          type: 'url',
          label: res.title || url,
          value: res.finalUrl || url,
          content: res.contentMarkdown,
        });
        setAttachMenuOpen(false);
        showToast(`已抓取网页：${res.title || url}`);
      } catch {
        showToast('网页抓取失败，请检查链接');
      } finally {
        setClipboardActionBusy(false);
      }
    },
    [addMention, showToast],
  );

  const handleClipboardAddTextCard = useCallback(
    (content: string, detectedLanguage?: string) => {
      const att = textSnippetToAttachment(content, detectedLanguage);
      setAttachments((prev) => [...prev, att]);
      setAttachMenuOpen(false);
      showToast(`已添加附件卡片 ${att.name}`);
    },
    [setAttachments, showToast],
  );

  const handleSmartPasteFetchImageUrl = useCallback(
    async (url: string) => {
      setSmartPasteBusy(true);
      try {
        const img = await fetchImageUrlAsDataUrl(url);
        setAttachments((prev) => [...prev, clipboardImageToAttachment(img)]);
        setText((prev) => removeExactSlice(prev, url));
        setSmartPaste(null);
        scheduleAdjustHeight();
        showToast('已拉取图片并替换为附件');
      } catch {
        showToast('拉取图片链接失败，已保留原链接');
      } finally {
        setSmartPasteBusy(false);
      }
    },
    [scheduleAdjustHeight, setAttachments, setText, showToast],
  );

  const handleSmartPasteImageUrlToI2i = useCallback(
    async (url: string) => {
      setSmartPasteBusy(true);
      try {
        let resolvedUrl = url;
        try {
          const img = await fetchImageUrlAsDataUrl(url);
          if (img.dataUrl) {
            resolvedUrl = img.dataUrl;
          }
        } catch {
          // 若远程图片无法代理转 dataUrl，则保留原 URL 交给媒体工坊处理
        }
        const cleanedText = removeExactSlice(text, url);
        setText(cleanedText);
        useMediaStore
          .getState()
          .handoffImageToImage(resolvedUrl, cleanedText.trim() || undefined);
        setSmartPaste(null);
        setActiveNavView('media');
        showToast('已送入 AI 图生图');
      } finally {
        setSmartPasteBusy(false);
      }
    },
    [setActiveNavView, setText, showToast, text],
  );

  const handleSmartPasteFetchWebUrl = useCallback(
    async (url: string) => {
      setSmartPasteBusy(true);
      try {
        const res = await webFetch(url);
        addMention({
          id: `m_${uuid().slice(0, 8)}`,
          type: 'url',
          label: res.title || url,
          value: res.finalUrl || url,
          content: res.contentMarkdown,
        });
        setText((prev) => removeExactSlice(prev, url));
        setSmartPaste(null);
        scheduleAdjustHeight();
        showToast(`已抓取网页：${res.title || url}`);
      } catch {
        showToast('抓取网页失败，已保留原链接');
      } finally {
        setSmartPasteBusy(false);
      }
    },
    [addMention, scheduleAdjustHeight, setText, showToast],
  );

  const handleSmartPasteAttachFiles = useCallback(
    async (files: readonly ClipboardFileEntry[]) => {
      setSmartPasteBusy(true);
      try {
        await attachClipboardFiles(files);
        setSmartPaste(null);
      } finally {
        setSmartPasteBusy(false);
      }
    },
    [attachClipboardFiles],
  );

  const handleSmartPasteCollapseLongText = useCallback(
    (pastedText: string, detectedLanguage?: string) => {
      const att = textSnippetToAttachment(pastedText, detectedLanguage);
      setAttachments((prev) => [...prev, att]);
      setText((prev) => removeExactSlice(prev, pastedText));
      setSmartPaste(null);
      scheduleAdjustHeight();
      showToast(`已折叠为附件 ${att.name}`);
    },
    [scheduleAdjustHeight, setAttachments, setText, showToast],
  );

  const removeAttachmentById = useCallback(
    (id: string) => {
      setAttachments((prev) => {
        const next = prev.filter((item) => item.id !== id);
        setSmartPaste((cur) => {
          if (cur?.kind !== 'images') return cur;
          const remainingIds = cur.attachmentIds.filter(
            (attId) => attId !== id,
          );
          if (remainingIds.length === 0) return null;
          if (remainingIds.length === cur.attachmentIds.length) return cur;
          const primaryChanged = remainingIds[0] !== cur.attachmentIds[0];
          const nextPrimary = next.find((item) => item.id === remainingIds[0]);
          if (!nextPrimary) return null;
          return {
            ...cur,
            attachmentIds: remainingIds,
            count: remainingIds.length,
            previewUrl: nextPrimary.dataUrl ?? '',
            name: nextPrimary.name,
            ...(primaryChanged ? { width: undefined, height: undefined } : {}),
          };
        });
        return next;
      });
    },
    [setAttachments],
  );

  const handleCopyPreviewAttachment = useCallback(
    async (att: Attachment) => {
      const contentToCopy =
        att.kind === 'image'
          ? (att.dataUrl ?? att.path ?? att.name)
          : (att.extractedText ?? '');
      if (!contentToCopy) {
        showToast('暂无可复制内容');
        return;
      }
      try {
        await navigator.clipboard?.writeText(contentToCopy);
        setCopiedPreview(true);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => {
          setCopiedPreview(false);
          copyTimerRef.current = null;
        }, 1800);
        showToast(att.kind === 'image' ? '已复制图片链接' : '已复制附件内容');
      } catch {
        showToast('复制失败，请手动选中复制');
      }
    },
    [showToast],
  );

  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const inspection = inspectPasteEvent({ clipboardData: e.clipboardData });

      // 1) 直接从剪贴板拿到图片（截图 / 网页复制图片）
      if (inspection.images.length > 0) {
        e.preventDefault();
        const fallbackText = inspection.text.trim()
          ? inspection.text
          : undefined;
        void (async () => {
          const convertedImages = await Promise.all(
            inspection.images.map((file) => fileToAttachment(file)),
          );
          const convertedOthers =
            inspection.files.length > 0
              ? await Promise.all(
                  inspection.files.map((file) => fileToAttachment(file)),
                )
              : [];
          const allNew = [...convertedImages, ...convertedOthers];
          if (allNew.length === 0) return;
          setAttachments((prev) => [...prev, ...allNew]);
          const primary = convertedImages[0];
          if (primary) {
            setSmartPaste({
              kind: 'images',
              attachmentIds: convertedImages.map((item) => item.id),
              previewUrl: primary.dataUrl ?? '',
              name: primary.name,
              count: convertedImages.length,
              fallbackText,
            });
          }
        })();
        return;
      }

      // 2) 直接携带非图片 File 对象
      if (inspection.files.length > 0) {
        e.preventDefault();
        void appendFiles(inspection.files);
        return;
      }

      // 3) macOS WKWebView 下复制 Finder 文件或 AppKit TIFF 截图时 clipboardData 可能为空，回退原生读取
      if (!inspection.text.trim()) {
        void readSmartClipboard()
          .then((snapshot) => {
            if (snapshot.kind === 'files' && snapshot.files.length > 0) {
              setSmartPaste({ kind: 'files', files: snapshot.files });
              return;
            }
            if (snapshot.image?.dataUrl) {
              const att = clipboardImageToAttachment(
                snapshot.image,
                snapshot.files.length === 1
                  ? snapshot.files[0]?.path
                  : undefined,
              );
              setAttachments((prev) => [...prev, att]);
              setSmartPaste({
                kind: 'images',
                attachmentIds: [att.id],
                previewUrl: snapshot.image.dataUrl,
                name: att.name,
                width: snapshot.image.width,
                height: snapshot.image.height,
                count: 1,
                fallbackText: snapshot.text?.trim() ? snapshot.text : undefined,
              });
              return;
            }
            if (snapshot.files.length > 0) {
              setSmartPaste({ kind: 'files', files: snapshot.files });
            }
          })
          .catch(() => {
            // 剪贴板不可用时静默忽略，不干扰用户输入
          });
        return;
      }

      // 4) 纯文本粘贴：永不拦截默认粘贴，按内容特征弹出非阻塞智能选择条
      const { snapshot, text: pastedText } = inspection;
      if (snapshot.kind === 'url' && snapshot.urls.length === 1) {
        const targetUrl = snapshot.urls[0]!;
        setSmartPaste({
          kind: snapshot.isImageUrl ? 'image-url' : 'web-url',
          url: targetUrl,
        });
        return;
      }

      const lineCount = snapshot.lineCount || pastedText.split(/\r?\n/).length;
      const charCount = snapshot.charCount || pastedText.length;
      if (
        charCount >= SMART_PASTE_LONG_TEXT_CHARS ||
        lineCount >= SMART_PASTE_LONG_TEXT_LINES
      ) {
        setSmartPaste({
          kind: 'long-text',
          pastedText,
          lineCount,
          charCount,
          sizeBytes: measureUtf8Bytes(pastedText),
          detectedLanguage: snapshot.detectedLanguage,
        });
      }
    },
    [appendFiles, setAttachments],
  );

  const showClipboardFilesCard = Boolean(
    clipboardSnapshot &&
      clipboardSnapshot.files.length > 0 &&
      (clipboardSnapshot.kind === 'files' || !clipboardSnapshot.image?.dataUrl),
  );

  const dismissSmartPasteAndFallbackText = useCallback(
    (attachmentIds: readonly string[], fallbackText?: string) => {
      setAttachments((prev) =>
        prev.filter((item) => !attachmentIds.includes(item.id)),
      );
      setSmartPaste(null);
      if (fallbackText) {
        insertTextIntoComposer(fallbackText);
      }
      showToast('已改为粘贴纯文本');
    },
    [insertTextIntoComposer, setAttachments, showToast],
  );

  const undoSmartPasteImages = useCallback(
    (attachmentIds: readonly string[]) => {
      setAttachments((prev) =>
        prev.filter((item) => !attachmentIds.includes(item.id)),
      );
      setSmartPaste(null);
      showToast('已撤销粘贴的图片');
    },
    [setAttachments, showToast],
  );

  return {
    dragging,
    setDragging,
    attachMenuOpen,
    setAttachMenuOpen,
    clipboardSnapshot,
    clipboardLoading,
    clipboardActionBusy,
    showClipboardFilesCard,
    smartPaste,
    setSmartPaste,
    smartPasteBusy,
    previewAttachmentId,
    setPreviewAttachmentId,
    previewAttachment,
    copiedPreview,
    appendFiles,
    refreshClipboardSnapshot,
    handleAttachMenuOpenChange,
    handlePickAttachmentByCategory,
    handleClipboardAttachImage,
    handleHandoffToMedia,
    handleClipboardAttachFiles,
    handleClipboardFetchImageUrl,
    handleClipboardFetchWebUrl,
    handleClipboardAddTextCard,
    handleSmartPasteFetchImageUrl,
    handleSmartPasteImageUrlToI2i,
    handleSmartPasteFetchWebUrl,
    handleSmartPasteAttachFiles,
    handleSmartPasteCollapseLongText,
    dismissSmartPasteAndFallbackText,
    undoSmartPasteImages,
    removeAttachmentById,
    handleCopyPreviewAttachment,
    handlePaste,
  };
}
