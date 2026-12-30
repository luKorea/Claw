import { KeyboardIcon, MessageSquareIcon, NavigationIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { resolveLocale, type ResolvedLocale } from '@/lib/i18n';
import { useSettingsStore } from '@/stores/settings';

interface ShortcutsOverlayProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface ShortcutEntry {
  id: string;
  keys: readonly string[];
  label: Record<ResolvedLocale, string>;
  hint?: Record<ResolvedLocale, string>;
}

interface ShortcutGroup {
  id: string;
  icon: typeof NavigationIcon;
  title: Record<ResolvedLocale, string>;
  items: readonly ShortcutEntry[];
}

const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    id: 'navigation',
    icon: NavigationIcon,
    title: {
      'zh-CN': '导航与窗口',
      'en-US': 'Navigation & Windows',
    },
    items: [
      {
        id: 'command-palette',
        keys: ['⌘K'],
        label: {
          'zh-CN': '全局命令面板与全文搜索',
          'en-US': 'Command palette & global search',
        },
      },
      {
        id: 'new-conversation',
        keys: ['⌘N'],
        label: {
          'zh-CN': '新建对话',
          'en-US': 'New conversation',
        },
      },
      {
        id: 'open-settings',
        keys: ['⌘,'],
        label: {
          'zh-CN': '打开设置中心',
          'en-US': 'Open settings',
        },
      },
      {
        id: 'spotlight',
        keys: ['⌥Space'],
        label: {
          'zh-CN': '呼出全局快问浮窗（Spotlight）',
          'en-US': 'Global Spotlight quick ask',
        },
        hint: {
          'zh-CN': '应用内预览：⌘⇧P',
          'en-US': 'In-app preview: ⌘⇧P',
        },
      },
      {
        id: 'toggle-sidebar',
        keys: ['⌘B'],
        label: {
          'zh-CN': '展开 / 收起会话侧栏',
          'en-US': 'Toggle conversation sidebar',
        },
      },
      {
        id: 'shortcuts-overlay',
        keys: ['⌘/'],
        label: {
          'zh-CN': '打开 / 关闭快捷键速查',
          'en-US': 'Toggle keyboard shortcuts',
        },
      },
    ],
  },
  {
    id: 'chat-ai',
    icon: MessageSquareIcon,
    title: {
      'zh-CN': '对话与 AI',
      'en-US': 'Chat & AI',
    },
    items: [
      {
        id: 'toggle-thinking',
        keys: ['⌘⇧T'],
        label: {
          'zh-CN': '切换扩展思考（Thinking）',
          'en-US': 'Toggle extended thinking',
        },
      },
      {
        id: 'toggle-canvas',
        keys: ['⌘⇧L'],
        label: {
          'zh-CN': '打开 / 关闭右侧工作画布',
          'en-US': 'Toggle right workbench canvas',
        },
      },
      {
        id: 'send-message',
        keys: ['Enter', '⌘Enter'],
        label: {
          'zh-CN': '发送消息',
          'en-US': 'Send message',
        },
        hint: {
          'zh-CN': '可在「外观与通用」设置中切换发送键',
          'en-US': 'Configurable in Display & General settings',
        },
      },
      {
        id: 'escape',
        keys: ['Esc'],
        label: {
          'zh-CN': '停止流式生成或关闭当前弹窗',
          'en-US': 'Stop streaming or dismiss overlay',
        },
      },
    ],
  },
];

/**
 * 全局键盘快捷键速查弹窗（⌘/ 或 Ctrl+/ 触发，Esc 或关闭按钮退出，按需懒加载）。
 */
export function ShortcutsOverlay({ open, onOpenChange }: ShortcutsOverlayProps) {
  const locale = useSettingsStore((s) => s.locale);
  const resolvedLocale = resolveLocale(locale);
  const isEn = resolvedLocale === 'en-US';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="shortcuts-overlay"
        className="flex max-h-[82vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
      >
        <DialogHeader className="border-b border-border/80 bg-surface-subtle/50 px-6 pt-5 pb-4 text-left">
          <div className="flex items-center gap-3 pr-8">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-primary shadow-2xs">
              <KeyboardIcon className="size-4.5" strokeWidth={1.9} />
            </span>
            <div className="min-w-0">
              <DialogTitle className="text-base font-semibold tracking-tight text-foreground">
                {isEn ? 'Keyboard Shortcuts' : '键盘快捷键速查'}
              </DialogTitle>
              <DialogDescription className="mt-0.5 text-xs text-muted-foreground">
                {isEn
                  ? 'Navigate Claw Workstation and control AI conversations without leaving the keyboard.'
                  : '无需离开键盘，快速切换工作台视图并掌控对话与扩展思考。'}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-4">
          {SHORTCUT_GROUPS.map((group) => {
            const GroupIcon = group.icon;
            return (
              <section
                key={group.id}
                data-testid={`shortcuts-group-${group.id}`}
                className="space-y-2"
              >
                <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground">
                  <GroupIcon className="size-3.5 text-primary" />
                  <span>{group.title[resolvedLocale]}</span>
                </h3>
                <ul className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border/80 bg-card/80">
                  {group.items.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-foreground">
                          {item.label[resolvedLocale]}
                        </div>
                        {item.hint && (
                          <p className="mt-0.5 text-[11px] text-muted-foreground">
                            {item.hint[resolvedLocale]}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {item.keys.map((keyLabel, index) => (
                          <span key={keyLabel} className="inline-flex items-center gap-1">
                            {index > 0 && (
                              <span className="text-[11px] text-muted-foreground">/</span>
                            )}
                            <kbd className="kbd-chip px-1.5 py-0.5 font-mono text-[11px]">
                              {keyLabel}
                            </kbd>
                          </span>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>

        <DialogFooter className="flex-row items-center justify-between border-t border-border/80 bg-surface-subtle/35 px-6 py-3 sm:justify-between">
          <p className="text-[11px] text-muted-foreground">
            {isEn
              ? 'On Windows / Linux, use Ctrl instead of ⌘ and Alt instead of ⌥.'
              : 'Windows / Linux 请将 ⌘ 替换为 Ctrl，将 ⌥ 替换为 Alt。'}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="shortcuts-close-btn"
            onClick={() => onOpenChange(false)}
          >
            {isEn ? 'Close' : '关闭'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
