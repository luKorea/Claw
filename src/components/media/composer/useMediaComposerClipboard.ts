import {
  type ClipboardEvent,
  type DragEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  fetchImageUrlAsDataUrl,
  inspectPasteEvent,
  readSmartClipboard,
  type ClipboardImagePayload,
  type ClipboardSnapshot,
} from '@/lib/clipboard';
import type { MediaKind } from '@/types/media';

import { readFileAsDataUrl } from '../media-studio-helpers';
import type { MediaImageSlot, PasteChoiceState } from './types';

export interface UseMediaComposerClipboardOptions {
  activeTab: MediaKind;
  isImage: boolean;
  prompt: string;
  sourceImageDataUrl: string | null;
  firstFrameDataUrl: string | null;
  lastFrameDataUrl: string | null;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onChangePrompt: (val: string) => void;
  onChangeNegativePrompt: (val: string) => void;
  onChangeSourceImage: (dataUrl: string | null) => void;
  onChangeFirstFrame: (dataUrl: string | null) => void;
  onChangeLastFrame: (dataUrl: string | null) => void;
  onFormError: (message: string | null) => void;
  onNotice?: (message: string) => void;
  onOpenReferenceTray: () => void;
  onOpenFrameTray: () => void;
  onOpenNegativePrompt: () => void;
  onCloseSourcePopovers: () => void;
  onClearUndoPrompt: () => void;
}

/**
 * 封装胶囊创作器的智能剪贴板读取、非破坏性 ⌘V 粘贴分支、图片链接拉取与拖放图片载入逻辑。
 */
export function useMediaComposerClipboard({
  activeTab,
  isImage,
  prompt,
  sourceImageDataUrl,
  firstFrameDataUrl,
  lastFrameDataUrl,
  textareaRef,
  onChangePrompt,
  onChangeNegativePrompt,
  onChangeSourceImage,
  onChangeFirstFrame,
  onChangeLastFrame,
  onFormError,
  onNotice,
  onOpenReferenceTray,
  onOpenFrameTray,
  onOpenNegativePrompt,
  onCloseSourcePopovers,
  onClearUndoPrompt,
}: UseMediaComposerClipboardOptions) {
  const clipboardReqIdRef = useRef(0);

  const [composerDragOver, setComposerDragOver] = useState(false);
  const [clipboardPopoverOpen, setClipboardPopoverOpen] = useState(false);
  const [clipboardLoading, setClipboardLoading] = useState(false);
  const [clipboardSnapshot, setClipboardSnapshot] = useState<ClipboardSnapshot | null>(null);
  const [fetchingImageUrl, setFetchingImageUrl] = useState(false);
  const [pasteChoice, setPasteChoice] = useState<PasteChoiceState | null>(null);
  const [sourceClipboardBusy, setSourceClipboardBusy] = useState(false);
  const [sourceClipboardHint, setSourceClipboardHint] = useState<string | null>(null);

  // 切换模态时清理临时粘贴选择条与剪贴板浮层状态
  useEffect(() => {
    setPasteChoice(null);
    setClipboardPopoverOpen(false);
    setSourceClipboardHint(null);
  }, [activeTab]);

  const refreshClipboardSnapshot = useCallback(async () => {
    const reqId = ++clipboardReqIdRef.current;
    setClipboardLoading(true);
    try {
      const snap = await readSmartClipboard();
      if (clipboardReqIdRef.current === reqId) {
        setClipboardSnapshot(snap);
      }
    } catch {
      if (clipboardReqIdRef.current === reqId) {
        setClipboardSnapshot({
          kind: 'empty',
          image: null,
          files: [],
          text: null,
          urls: [],
          isImageUrl: false,
          lineCount: 0,
          charCount: 0,
        });
      }
    } finally {
      if (clipboardReqIdRef.current === reqId) {
        setClipboardLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (clipboardPopoverOpen) {
      void refreshClipboardSnapshot();
    }
  }, [clipboardPopoverOpen, refreshClipboardSnapshot]);

  const handleLoadFile = useCallback(
    async (file: File | undefined, slot: MediaImageSlot) => {
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        onFormError('请上传 PNG / JPG / WebP 等常见图片格式');
        return;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        if (slot === 'image') {
          onChangeSourceImage(dataUrl);
          onOpenReferenceTray();
        } else if (slot === 'first') {
          onChangeFirstFrame(dataUrl);
          onOpenFrameTray();
        } else {
          onChangeLastFrame(dataUrl);
          onOpenFrameTray();
        }
        onFormError(null);
      } catch (err) {
        onFormError(err instanceof Error ? err.message : '图片读取失败');
      }
    },
    [
      onChangeFirstFrame,
      onChangeLastFrame,
      onChangeSourceImage,
      onFormError,
      onOpenFrameTray,
      onOpenReferenceTray,
    ],
  );

  const applyImageToSlot = useCallback(
    (dataUrl: string, slot: MediaImageSlot, noticeText?: string) => {
      if (slot === 'image') {
        onChangeSourceImage(dataUrl);
        onOpenReferenceTray();
      } else if (slot === 'first') {
        onChangeFirstFrame(dataUrl);
        onOpenFrameTray();
      } else {
        onChangeLastFrame(dataUrl);
        onOpenFrameTray();
      }
      onFormError(null);
      if (noticeText) {
        onNotice?.(noticeText);
      }
    },
    [
      onChangeFirstFrame,
      onChangeLastFrame,
      onChangeSourceImage,
      onFormError,
      onNotice,
      onOpenFrameTray,
      onOpenReferenceTray,
    ],
  );

  const handleIncomingClipboardImage = useCallback(
    (image: ClipboardImagePayload) => {
      if (isImage) {
        if (!sourceImageDataUrl) {
          onChangeSourceImage(image.dataUrl);
          onOpenReferenceTray();
          onFormError(null);
          setPasteChoice({ kind: 'image-loaded-undo', image });
        } else {
          setPasteChoice({ kind: 'image-conflict', image });
        }
        return;
      }
      setPasteChoice({ kind: 'video-image-choice', image });
    },
    [isImage, onChangeSourceImage, onFormError, onOpenReferenceTray, sourceImageDataUrl],
  );

  const handleFetchImageUrlToSlot = useCallback(
    async (url: string, slot: MediaImageSlot, restorePrompt?: string) => {
      setFetchingImageUrl(true);
      onFormError(null);
      try {
        const fetched = await fetchImageUrlAsDataUrl(url);
        applyImageToSlot(
          fetched.dataUrl,
          slot,
          slot === 'image'
            ? '已拉取图片链接设为参考图'
            : slot === 'first'
              ? '已拉取图片链接设为首帧'
              : '已拉取图片链接设为尾帧',
        );
        if (restorePrompt !== undefined) {
          onChangePrompt(restorePrompt);
        }
        setPasteChoice(null);
        setClipboardPopoverOpen(false);
        onCloseSourcePopovers();
      } catch (err) {
        onFormError(err instanceof Error ? `图片链接拉取失败：${err.message}` : '图片链接拉取失败');
      } finally {
        setFetchingImageUrl(false);
      }
    },
    [applyImageToSlot, onChangePrompt, onCloseSourcePopovers, onFormError],
  );

  const handleReadClipboardForSlot = useCallback(
    async (slot: MediaImageSlot) => {
      setSourceClipboardBusy(true);
      setSourceClipboardHint(null);
      try {
        const snap = await readSmartClipboard();
        if (snap.image) {
          applyImageToSlot(
            snap.image.dataUrl,
            slot,
            slot === 'image'
              ? '已从剪贴板载入参考图'
              : slot === 'first'
                ? '已从剪贴板载入首帧参考图'
                : '已从剪贴板载入尾帧参考图',
          );
          onCloseSourcePopovers();
          return;
        }
        if (snap.isImageUrl && snap.urls[0]) {
          await handleFetchImageUrlToSlot(snap.urls[0], slot);
          return;
        }
        setSourceClipboardHint('剪贴板未检测到图片或图片链接，请先截图或复制图片');
      } catch {
        setSourceClipboardHint('剪贴板读取失败，请检查系统剪贴板权限');
      } finally {
        setSourceClipboardBusy(false);
      }
    },
    [applyImageToSlot, handleFetchImageUrlToSlot, onCloseSourcePopovers],
  );

  const handleSmartPaste = useCallback(
    (e: ClipboardEvent<HTMLElement>) => {
      const target = e.target as HTMLElement | null;
      if (target && target.tagName === 'INPUT') {
        return;
      }

      const inspection = inspectPasteEvent(e);

      // 1. Direct clipboard image file(s)
      if (inspection.images.length > 0) {
        e.preventDefault();
        const file = inspection.images[0]!;
        void readFileAsDataUrl(file)
          .then((dataUrl) => {
            handleIncomingClipboardImage({
              dataUrl,
              mimeType: file.type || 'image/png',
              sizeBytes: file.size,
              sourceName: file.name || '剪贴板图片',
            });
          })
          .catch((err) => {
            onFormError(err instanceof Error ? err.message : '剪贴板图片读取失败');
          });
        return;
      }

      // 2. Text / URL in clipboardData
      const rawText = inspection.text;
      if (rawText.trim().length > 0) {
        if (inspection.snapshot.isImageUrl && inspection.snapshot.urls[0]) {
          const url = inspection.snapshot.urls[0];
          const previousPrompt = prompt;
          setPasteChoice({ kind: 'image-url', url, previousPrompt });
          return;
        }

        if (rawText.trim().length >= 80 && prompt.trim().length > 0) {
          e.preventDefault();
          const previousPrompt = prompt;
          const cleanPasted = rawText.trim();
          onChangePrompt(`${previousPrompt.trim()}\n${cleanPasted}`);
          onClearUndoPrompt();
          setPasteChoice({
            kind: 'long-text',
            pastedText: cleanPasted,
            previousPrompt,
          });
          return;
        }

        return;
      }

      // 3. Empty clipboardData fallback (macOS Finder copied image files / AppKit TIFF screenshots)
      if (inspection.files.length === 0) {
        void readSmartClipboard()
          .then((snap) => {
            if (snap.image) {
              handleIncomingClipboardImage(snap.image);
              return;
            }
            if (snap.isImageUrl && snap.urls[0]) {
              setPasteChoice({
                kind: 'image-url',
                url: snap.urls[0],
                previousPrompt: prompt,
              });
              return;
            }
            if (snap.text && snap.text.trim().length > 0) {
              const cleanText = snap.text.trim();
              if (cleanText.length >= 80 && prompt.trim().length > 0) {
                const previousPrompt = prompt;
                onChangePrompt(`${previousPrompt.trim()}\n${cleanText}`);
                setPasteChoice({
                  kind: 'long-text',
                  pastedText: cleanText,
                  previousPrompt,
                });
              } else {
                onChangePrompt(prompt.trim() ? `${prompt.trim()}\n${cleanText}` : cleanText);
              }
            }
          })
          .catch(() => {
            // 静默忽略空剪贴板或权限受限情况
          });
      }
    },
    [handleIncomingClipboardImage, onChangePrompt, onClearUndoPrompt, onFormError, prompt],
  );

  const handleComposerDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setComposerDragOver(false);
      const file = e.dataTransfer.files?.[0];
      if (!file) return;
      if (isImage) {
        void handleLoadFile(file, 'image');
      } else if (!firstFrameDataUrl) {
        void handleLoadFile(file, 'first');
      } else if (!lastFrameDataUrl) {
        void handleLoadFile(file, 'last');
      } else {
        void readFileAsDataUrl(file)
          .then((dataUrl) => {
            setPasteChoice({
              kind: 'video-image-choice',
              image: {
                dataUrl,
                mimeType: file.type || 'image/png',
                sizeBytes: file.size,
                sourceName: file.name || '拖入图片',
              },
            });
          })
          .catch((err) => {
            onFormError(err instanceof Error ? err.message : '图片读取失败');
          });
      }
    },
    [firstFrameDataUrl, handleLoadFile, isImage, lastFrameDataUrl, onFormError],
  );

  const handleAppendClipboardText = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      const next = prompt.trim() ? `${prompt.trim()}\n${clean}` : clean;
      onChangePrompt(next);
      onClearUndoPrompt();
      setClipboardPopoverOpen(false);
      onNotice?.('已从剪贴板追加内容到提示词');
      textareaRef.current?.focus();
    },
    [onChangePrompt, onClearUndoPrompt, onNotice, prompt, textareaRef],
  );

  const handleReplaceClipboardText = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      onChangePrompt(clean);
      onClearUndoPrompt();
      setClipboardPopoverOpen(false);
      onNotice?.('已用剪贴板内容替换提示词');
      textareaRef.current?.focus();
    },
    [onChangePrompt, onClearUndoPrompt, onNotice, textareaRef],
  );

  const handleFillClipboardNegative = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      onChangeNegativePrompt(clean);
      onOpenNegativePrompt();
      setClipboardPopoverOpen(false);
      onNotice?.('已将剪贴板内容填入反向词');
    },
    [onChangeNegativePrompt, onNotice, onOpenNegativePrompt],
  );

  return {
    composerDragOver,
    setComposerDragOver,
    clipboardPopoverOpen,
    setClipboardPopoverOpen,
    clipboardLoading,
    clipboardSnapshot,
    fetchingImageUrl,
    pasteChoice,
    setPasteChoice,
    sourceClipboardBusy,
    sourceClipboardHint,
    setSourceClipboardHint,
    refreshClipboardSnapshot,
    handleLoadFile,
    applyImageToSlot,
    handleFetchImageUrlToSlot,
    handleReadClipboardForSlot,
    handleSmartPaste,
    handleComposerDrop,
    handleAppendClipboardText,
    handleReplaceClipboardText,
    handleFillClipboardNegative,
  };
}
