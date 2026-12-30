export type ConversationExportFormat = 'image' | 'markdown' | 'html';

export const OPEN_EXPORT_DIALOG_EVENT = 'claw:open-export-dialog' as const;

export interface OpenExportDialogDetail {
  messageId?: string;
  defaultFormat?: ConversationExportFormat;
}

/** 广播打开导出/分享弹窗的跨组件事件（供 MessageItem / ConversationList 解耦调用）。 */
export function dispatchOpenExportDialog(detail: OpenExportDialogDetail = {}): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<OpenExportDialogDetail>(OPEN_EXPORT_DIALOG_EVENT, {
      detail,
    }),
  );
}
