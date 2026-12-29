/**
 * SettingsDialog — 兼容层，将全屏 Cherry Studio SettingsWorkspace 包装在宽幅 Dialog 中，
 * 保证任何外部弹窗调用方 100% 兼容。
 */

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  SettingsWorkspace,
  normalizeSettingsSection,
} from '@/components/settings/SettingsWorkspace';
import type { AvailableUpdate } from '@/lib/updater';
import type { SettingsTab } from '@/types/workstation';

export type { SettingsTab };

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeTab: SettingsTab;
  onActiveTabChange: (tab: SettingsTab) => void;
  onUpdateAvailable?: (update: AvailableUpdate) => void;
}

export function SettingsDialog({
  open,
  onOpenChange,
  activeTab,
  onActiveTabChange,
  onUpdateAvailable,
}: Props) {
  const normalizedSection = normalizeSettingsSection(activeTab);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[86vh] gap-0 overflow-hidden p-0 sm:max-w-6xl">
        <DialogHeader className="sr-only">
          <DialogTitle>设置</DialogTitle>
          <DialogDescription>
            Claw 把你的 API Key 写入本机配置文件,不会上传任何服务端。
          </DialogDescription>
        </DialogHeader>
        <SettingsWorkspace
          activeSection={normalizedSection}
          onSectionChange={(section) => onActiveTabChange(section)}
          onUpdateAvailable={onUpdateAvailable}
        />
      </DialogContent>
    </Dialog>
  );
}
