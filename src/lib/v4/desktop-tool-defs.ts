/**
 * Pillar 1 OS Computer Use 工具轻量定义模块
 *
 * 与运行时实现 (`computer-use.ts`) 解耦，使主入口仅引入纯 JSON Schema 与风险分类常量，
 * 避免在首屏加载桌面操控 IPC 封装、SVG 降级模拟与 Jarvis 语音状态机。
 */

import type { ToolDefinition } from '@/types/tool';

export const DESKTOP_TOOL_NAMES = [
  'desktop_list_windows',
  'desktop_capture_screen',
  'desktop_ui_tree',
  'desktop_click',
  'desktop_type',
  'desktop_hotkey',
] as const;

export type DesktopToolName = (typeof DESKTOP_TOOL_NAMES)[number];

const DESKTOP_TOOL_NAME_SET: ReadonlySet<string> = new Set(DESKTOP_TOOL_NAMES);

/** 只读桌面观察类工具（不产生输入副作用） */
export const DESKTOP_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'desktop_list_windows',
  'desktop_capture_screen',
  'desktop_ui_tree',
]);

/** 会向桌面应用注入键鼠输入的高危操控工具 */
export const DESKTOP_MUTATING_TOOLS: ReadonlySet<string> = new Set([
  'desktop_click',
  'desktop_type',
  'desktop_hotkey',
]);

/** 判断工具名是否属于 OS Computer Use 工具 */
export function isDesktopToolName(name: string): name is DesktopToolName {
  return DESKTOP_TOOL_NAME_SET.has(name);
}

/** 6 个统一注册到 BUILTIN_TOOLS 的 OS 桌面操控与感知工具定义。 */
export const DESKTOP_TOOLS: ToolDefinition[] = [
  {
    name: 'desktop_list_windows',
    description:
      '列出当前操作系统桌面的可见应用窗口列表（含 appId、窗口标题、坐标与安全隔离标记）。只读观察工具。',
    source: 'builtin',
    category: 'agent',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'desktop_capture_screen',
    description:
      '截取当前桌面屏幕画面并返回尺寸与 PNG 数据，供视觉定位与 Jarvis 看屏推理。只读观察工具。',
    source: 'builtin',
    category: 'agent',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        display_id: {
          type: 'string',
          description: '可选：指定显示器 ID（默认主显示器）',
        },
      },
      required: [],
    },
  },
  {
    name: 'desktop_ui_tree',
    description:
      '读取指定应用或当前前台窗口的原生无障碍控件树（macOS AX / Windows UIA / Linux AT-SPI），优先用于精准元素定位。只读观察工具。',
    source: 'builtin',
    category: 'agent',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        app_name: {
          type: 'string',
          description: '可选：目标应用名称（省略则读取当前前台应用）',
        },
      },
      required: [],
    },
  },
  {
    name: 'desktop_click',
    description:
      '点击桌面指定坐标或无障碍控件 ID。高危 OS 操控工具，受全局急停开关、分应用策略（allow/ask/deny）与密码管理器黑名单保护。',
    source: 'builtin',
    category: 'shell',
    risk: 'shell',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '屏幕横坐标（像素）' },
        y: { type: 'number', description: '屏幕纵坐标（像素）' },
        element_id: { type: 'string', description: '可选：无障碍控件节点 ID' },
        double_click: { type: 'boolean', description: '是否双击（默认 false）' },
        app_name: { type: 'string', description: '目标应用名称（用于沙箱策略校验）' },
        app_id: { type: 'string', description: '可选：目标应用 Bundle/App ID' },
      },
      required: [],
    },
  },
  {
    name: 'desktop_type',
    description:
      '向当前焦点或目标桌面应用输入文本。高危 OS 操控工具，禁止向密码管理器与系统安全弹窗输入。',
    source: 'builtin',
    category: 'shell',
    risk: 'shell',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要输入的文本内容' },
        app_name: { type: 'string', description: '目标应用名称（用于沙箱策略校验）' },
        app_id: { type: 'string', description: '可选：目标应用 Bundle/App ID' },
      },
      required: ['text'],
    },
  },
  {
    name: 'desktop_hotkey',
    description:
      '向目标桌面应用发送组合快捷键（如 ["Command", "S"] 或 ["Control", "C"]）。高危 OS 操控工具，受急停与沙箱策略保护。',
    source: 'builtin',
    category: 'shell',
    risk: 'shell',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        keys: {
          type: 'array',
          items: { type: 'string' },
          description: '按顺序触发的按键数组，例如 ["Command", "K"]',
        },
        app_name: { type: 'string', description: '目标应用名称（用于沙箱策略校验）' },
        app_id: { type: 'string', description: '可选：目标应用 Bundle/App ID' },
      },
      required: ['keys'],
    },
  },
];
