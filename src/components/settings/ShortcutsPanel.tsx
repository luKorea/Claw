import { KeyboardIcon } from 'lucide-react';

import { useSettingsStore } from '@/stores/settings';

interface ShortcutItem {
  label: string;
  description: string;
  keys: string[];
}

interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

export function ShortcutsPanel() {
  const sendShortcut = useSettingsStore((s) => s.sendShortcut);

  const groups: ShortcutGroup[] = [
    {
      title: '全局导航与窗口',
      items: [
        {
          label: '打开全局命令面板',
          description: '快速检索历史消息、切换视图或执行快捷命令',
          keys: ['⌘', 'K'],
        },
        {
          label: '全局快问浮窗 (Spotlight)',
          description: '跨应用随时呼出独立轻量提问与翻译窗口',
          keys: ['⌥', 'Space'],
        },
        {
          label: '应用内切换快问预览',
          description: '在主窗口内快速切换 Spotlight 面板',
          keys: ['⌘', '⇧', 'P'],
        },
        {
          label: '打开设置工作区',
          description: '直接进入模型服务与偏好配置',
          keys: ['⌘', ','],
        },
        {
          label: '展开 / 收起左侧会话栏',
          description: '专注模式下隐藏会话列表获得更宽阅读区',
          keys: ['⌘', 'B'],
        },
      ],
    },
    {
      title: '对话与输入',
      items: [
        {
          label: '新建会话',
          description: '以当前默认助手模型开启全新对话',
          keys: ['⌘', 'N'],
        },
        {
          label: '发送消息',
          description:
            sendShortcut === 'enter'
              ? '当前模式为 Enter 直接发送（可在「常规与显示」修改）'
              : '当前模式为 ⌘+Enter 发送，Enter 换行',
          keys: sendShortcut === 'enter' ? ['Enter'] : ['⌘', 'Enter'],
        },
        {
          label: '输入框换行',
          description: '在不触发发送的情况下插入新行',
          keys: sendShortcut === 'enter' ? ['⇧', 'Enter'] : ['Enter'],
        },
        {
          label: '切换深度思考模式',
          description: '开启或关闭当前会话的 Extended Thinking 链路',
          keys: ['⌘', '⇧', 'T'],
        },
      ],
    },
    {
      title: '工作台画布与上下文',
      items: [
        {
          label: '展开 / 收起右侧工作画布',
          description: '查看文件树、Artifact 预览、终端输出与 Checkpoint Diff',
          keys: ['⌘', '⇧', 'L'],
        },
        {
          label: '引用上下文 (@ Mention)',
          description: '在输入框中键入 @ 快速挂载文件、Git Diff、知识库或 Skill',
          keys: ['@'],
        },
        {
          label: '斜杠指令 (/ Command)',
          description: '键入 / 执行 /compact 上下文压缩、切换预设或导出对话',
          keys: ['/'],
        },
      ],
    },
  ];

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2 rounded-xl border bg-surface-subtle/70 px-4 py-3 text-xs text-muted-foreground">
        <KeyboardIcon className="size-4 shrink-0 text-primary" />
        <span>
          Windows / Linux 平台请将 <kbd className="kbd-chip">⌘</kbd> 替换为{' '}
          <kbd className="kbd-chip">Ctrl</kbd>，将 <kbd className="kbd-chip">⌥</kbd>{' '}
          替换为 <kbd className="kbd-chip">Alt</kbd>。
        </span>
      </div>

      {groups.map((group) => (
        <section
          key={group.title}
          className="overflow-hidden rounded-xl border bg-card shadow-2xs"
        >
          <div className="border-b bg-surface-subtle/70 px-4 py-2.5">
            <h4 className="text-xs font-semibold text-foreground">{group.title}</h4>
          </div>
          <div className="divide-y">
            {group.items.map((item) => (
              <div
                key={item.label}
                className="flex items-center justify-between gap-4 px-4 py-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium text-foreground">
                    {item.label}
                  </div>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {item.description}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {item.keys.map((key) => (
                    <kbd key={key} className="kbd-chip px-1.5">
                      {key}
                    </kbd>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
