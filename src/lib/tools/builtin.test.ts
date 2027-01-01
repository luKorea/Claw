import { describe, expect, it } from 'vitest';

import {
  BUILTIN_TOOLS,
  filterEnabled,
  getToolRisk,
  isReadOnlyTool,
  isWriteOrShellTool,
} from '@/lib/tools/builtin';
import { BROWSER_TOOL_NAMES } from '@/lib/agi/browser-tools';
import { DESKTOP_TOOL_NAMES } from '@/lib/v4/computer-use';
import type { ToolDefinition } from '@/types/tool';

describe('lib/tools/builtin', () => {
  describe('BUILTIN_TOOLS', () => {
    it('至少包含 read_file / list_dir / write_file 三个工具', () => {
      const names = BUILTIN_TOOLS.map((t) => t.name);
      expect(names).toContain('read_file');
      expect(names).toContain('list_dir');
      expect(names).toContain('write_file');
    });

    it('每个 tool 都有 source=builtin 和合法 JSON Schema', () => {
      for (const t of BUILTIN_TOOLS) {
        expect(t.source).toBe('builtin');
        expect(t.description.length).toBeGreaterThan(0);
        expect(t.parameters.type).toBe('object');
        expect(typeof t.parameters.properties).toBe('object');
        expect(Array.isArray(t.parameters.required)).toBe(true);
      }
    });

    it('完整注册 8 个 CDP 浏览器工具且风险等级划分正确', () => {
      const names = BUILTIN_TOOLS.map((t) => t.name);
      for (const browserTool of BROWSER_TOOL_NAMES) {
        expect(names).toContain(browserTool);
      }
      expect(isReadOnlyTool('browser_navigate')).toBe(true);
      expect(isReadOnlyTool('browser_snapshot')).toBe(true);
      expect(isReadOnlyTool('browser_screenshot')).toBe(true);
      expect(isReadOnlyTool('browser_click')).toBe(false);
      expect(isWriteOrShellTool('browser_click')).toBe(true);
      expect(isWriteOrShellTool('browser_type')).toBe(true);
      expect(getToolRisk('browser_click')).toBe('medium');
      expect(getToolRisk('browser_snapshot')).toBe('low');
    });

    it('完整注册 6 个 OS Computer Use 桌面工具（总计 27 工具）且高危操控分级准确', () => {
      expect(BUILTIN_TOOLS).toHaveLength(27);
      const names = BUILTIN_TOOLS.map((t) => t.name);
      for (const desktopTool of DESKTOP_TOOL_NAMES) {
        expect(names).toContain(desktopTool);
      }
      expect(isReadOnlyTool('desktop_list_windows')).toBe(true);
      expect(isReadOnlyTool('desktop_capture_screen')).toBe(true);
      expect(isReadOnlyTool('desktop_ui_tree')).toBe(true);
      expect(getToolRisk('desktop_list_windows')).toBe('low');

      expect(isReadOnlyTool('desktop_click')).toBe(false);
      expect(isWriteOrShellTool('desktop_click')).toBe(true);
      expect(isWriteOrShellTool('desktop_type')).toBe(true);
      expect(isWriteOrShellTool('desktop_hotkey')).toBe(true);
      expect(getToolRisk('desktop_click')).toBe('high');
      expect(getToolRisk('desktop_type')).toBe('high');
      expect(getToolRisk('desktop_hotkey')).toBe('high');
    });

    it('read_file 的 max_bytes 是 integer + minimum: 1', () => {
      const rf = BUILTIN_TOOLS.find((t) => t.name === 'read_file') as ToolDefinition;
      expect(rf).toBeDefined();
      const props = rf.parameters.properties as Record<string, { type: string; minimum?: number }>;
      expect(props.max_bytes?.type).toBe('integer');
      expect(props.max_bytes?.minimum).toBe(1);
    });

    it('read_file 明确提示目录应使用 list_dir', () => {
      const rf = BUILTIN_TOOLS.find((t) => t.name === 'read_file') as ToolDefinition;
      const props = rf.parameters.properties as Record<string, { description?: string }>;

      expect(rf.description).toContain('目录必须改用 list_dir');
      expect(props.path?.description).toContain('不要传目录');
      expect(props.path?.description).toContain('$HOME');
    });

    it('list_dir 明确支持读取目录和 home 别名', () => {
      const listDir = BUILTIN_TOOLS.find((t) => t.name === 'list_dir') as ToolDefinition;
      const props = listDir.parameters.properties as Record<string, { description?: string }>;

      expect(listDir.description).toContain('读取目录内容');
      expect(props.path?.description).toContain('/home');
    });

    it('tool name 唯一', () => {
      const names = BUILTIN_TOOLS.map((t) => t.name);
      expect(new Set(names).size).toBe(names.length);
    });
  });

  describe('filterEnabled', () => {
    it('空 disabled 列表 → 返回全部', () => {
      expect(filterEnabled([])).toHaveLength(BUILTIN_TOOLS.length);
    });

    it('disabled 包含 read_file → 过滤掉', () => {
      const r = filterEnabled(['read_file']);
      expect(r.find((t) => t.name === 'read_file')).toBeUndefined();
      expect(r.find((t) => t.name === 'list_dir')).toBeDefined();
    });

    it('disabled 包含全部 → 空数组', () => {
      const allNames = BUILTIN_TOOLS.map((t) => t.name);
      expect(filterEnabled(allNames)).toEqual([]);
    });

    it('disabled 包含未知 name → 忽略', () => {
      const r = filterEnabled(['unknown-tool']);
      expect(r).toHaveLength(BUILTIN_TOOLS.length);
    });

    it('不修改原数组', () => {
      const disabled = ['read_file'];
      const r = filterEnabled(disabled);
      expect(disabled).toEqual(['read_file']);
      // 内部 filter 也不应改变 BUILTIN_TOOLS
      expect(BUILTIN_TOOLS.find((t) => t.name === 'read_file')).toBeDefined();
      expect(r).not.toBe(BUILTIN_TOOLS);
    });
  });
});
