/**
 * 本机 Chrome / Edge CDP Browser Agent 工具轻量定义模块
 *
 * 与运行时实现 (`browser-tools.ts`) 解耦，使主入口仅引入纯 JSON Schema 与风险分类常量，
 * 避免在首屏加载 CDP 封装与浏览器降级模拟代码。
 */

import type { ToolDefinition } from '@/types/tool';
import type { ToolApprovalRisk } from '@/types/workstation';

export const BROWSER_TOOL_NAMES = [
  'browser_navigate',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_scroll',
  'browser_screenshot',
  'browser_extract',
  'browser_close',
] as const;

export type BrowserToolName = (typeof BROWSER_TOOL_NAMES)[number];

const BROWSER_TOOL_NAME_SET: ReadonlySet<string> = new Set(BROWSER_TOOL_NAMES);

/** 只读型浏览器工具（无需写入/提交审批拦截） */
export const BROWSER_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'browser_navigate',
  'browser_snapshot',
  'browser_scroll',
  'browser_screenshot',
  'browser_extract',
  'browser_close',
]);

/** 存在页面表单/点击提交副作用的交互型浏览器工具 */
export const BROWSER_MUTATING_TOOLS: ReadonlySet<string> = new Set([
  'browser_click',
  'browser_type',
]);

/** 8 个统一注册到 Chat Agent 与 AGI Swarm 的本机 CDP 浏览器工具定义。 */
export const BROWSER_TOOLS: ToolDefinition[] = [
  {
    name: 'browser_navigate',
    description:
      '使用隔离的本机 Chrome/Edge CDP 浏览器打开指定 http/https 网页，受 SSRF 防护保护（默认拦截内网、云元数据与 file://）。',
    source: 'builtin',
    category: 'web',
    risk: 'network',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '要访问的目标 http/https URL' },
        headless: {
          type: 'boolean',
          description: '是否以无头模式启动（默认 true；设为 false 可视化窗口运行）',
        },
        allow_localhost: {
          type: 'boolean',
          description: '是否显式允许访问本机 localhost/127.0.0.1（仅用于本机开发验收）',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'browser_snapshot',
    description:
      '获取当前浏览器页面的精简可交互元素索引（如 [e1] button "搜索"）与页面正文摘要，严格控 token。',
    source: 'builtin',
    category: 'web',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'browser_click',
    description:
      '点击当前网页中由 browser_snapshot 返回的元素引用（如 e1）或 CSS 选择器。可能触发页面提交或状态变更。',
    source: 'builtin',
    category: 'web',
    risk: 'write',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        ref_or_selector: {
          type: 'string',
          description: '元素引用 ID（如 e1）或 CSS 选择器',
        },
      },
      required: ['ref_or_selector'],
    },
  },
  {
    name: 'browser_type',
    description:
      '在当前网页指定输入框中输入文本（可选自动按回车提交）。涉及表单提交时需遵循审批护栏。',
    source: 'builtin',
    category: 'web',
    risk: 'write',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        ref_or_selector: {
          type: 'string',
          description: '目标输入框引用 ID（如 e1）或 CSS 选择器',
        },
        text: { type: 'string', description: '要输入的文本内容' },
        submit: {
          type: 'boolean',
          description: '输入完成后是否自动触发回车提交（默认 false）',
        },
      },
      required: ['ref_or_selector', 'text'],
    },
  },
  {
    name: 'browser_scroll',
    description: '向上、向下或跳转至顶部/底部滚动当前浏览器视口。',
    source: 'builtin',
    category: 'web',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        direction: {
          type: 'string',
          enum: ['up', 'down', 'top', 'bottom'],
          description: '滚动方向',
        },
        amount: {
          type: 'integer',
          description: '可选滚动像素距离（默认 600）',
          minimum: 1,
        },
      },
      required: ['direction'],
    },
  },
  {
    name: 'browser_screenshot',
    description:
      '截取当前浏览器页面 PNG 画面并实时推送到任务台 Browser 视窗预览。',
    source: 'builtin',
    category: 'web',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        full_page: {
          type: 'boolean',
          description: '是否截取完整滚动长页面（默认 false，仅截取当前视口）',
        },
      },
      required: [],
    },
  },
  {
    name: 'browser_extract',
    description:
      '提取当前浏览器页面全文或指定 CSS 选择器内的结构化文本内容。',
    source: 'builtin',
    category: 'web',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        selector: {
          type: 'string',
          description: '可选 CSS 选择器（默认提取页面主体文本）',
        },
        max_chars: {
          type: 'integer',
          description: '最大返回字符数（默认 16000）',
          minimum: 100,
        },
      },
      required: [],
    },
  },
  {
    name: 'browser_close',
    description: '关闭并清理当前本机隔离 CDP 浏览器会话及临时 Profile。',
    source: 'builtin',
    category: 'web',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
];

/** 判断工具名是否为 Browser Agent 内置工具。 */
export function isBrowserToolName(name: string): name is BrowserToolName {
  return BROWSER_TOOL_NAME_SET.has(name);
}

/** 获取 Browser 工具的审批风险等级（click/type 为 medium，其余只读/关闭为 low）。 */
export function getBrowserToolRisk(name: string): ToolApprovalRisk {
  if (BROWSER_MUTATING_TOOLS.has(name)) return 'medium';
  return 'low';
}
