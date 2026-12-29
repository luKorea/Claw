import { describe, expect, it } from 'vitest';

import {
  buildArtifactFromToolInput,
  detectArtifactsFromMarkdown,
  inferArtifactKind,
} from '@/lib/artifacts';
import type { ArtifactItem } from '@/types/workstation';

describe('lib/artifacts', () => {
  it('inferArtifactKind 准确识别各类渲染格式', () => {
    expect(inferArtifactKind('mermaid', 'flowchart TD\nA-->B')).toBe('mermaid');
    expect(inferArtifactKind('tsx', 'export default function App() {}')).toBe('react');
    expect(inferArtifactKind('svg', '<svg viewBox="0 0 10 10"></svg>')).toBe('svg');
    expect(inferArtifactKind('html', '<!DOCTYPE html><html></html>')).toBe('html');
    expect(inferArtifactKind('csv', 'a,b\n1,2')).toBe('csv');
    expect(inferArtifactKind('ts', 'const x = 1;')).toBe('code');
  });

  it('detectArtifactsFromMarkdown 抽取 Mermaid / SVG / HTML 并自动递增版本', () => {
    const existing: ArtifactItem[] = [
      {
        id: 'art_1',
        conversationId: 'c1',
        title: 'System Flow',
        kind: 'mermaid',
        language: 'mermaid',
        content: 'flowchart LR\nA-->B',
        version: 1,
        createdAt: 1,
      },
    ];

    const markdown = [
      '下面更新流程图与徽章：',
      '',
      '```mermaid title="System Flow"',
      'flowchart LR',
      '  A --> B',
      '  B --> C',
      '```',
      '',
      '```svg title="Status Badge"',
      '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="24"><rect width="80" height="24"/></svg>',
      '```',
      '',
      '```ts',
      'const ignoredInlineCode = 42;',
      '```',
    ].join('\n');

    const detected = detectArtifactsFromMarkdown(markdown, {
      conversationId: 'c1',
      messageId: 'm2',
      existingArtifacts: existing,
    });

    expect(detected).toHaveLength(2);
    expect(detected[0]).toMatchObject({
      title: 'System Flow',
      kind: 'mermaid',
      version: 2,
      messageId: 'm2',
    });
    expect(detected[1]).toMatchObject({
      title: 'Status Badge',
      kind: 'svg',
      version: 1,
    });
  });

  it('detectArtifactsFromMarkdown 支持识别独立 React 组件与 CSV 表格', () => {
    const markdown = [
      '```tsx',
      'export default function MetricsCard() {',
      '  return <div className="p-4 rounded border"><h3>Active Agents</h3><p>12 online right now in workspace</p></div>;',
      '}',
      '```',
      '',
      '```csv',
      'model,input,output',
      'claude-sonnet-4-6,3,15',
      'gpt-5,2.5,10',
      '```',
    ].join('\n');

    const detected = detectArtifactsFromMarkdown(markdown, {
      conversationId: 'c2',
    });

    expect(detected.map((a) => ({ kind: a.kind, title: a.title }))).toEqual([
      { kind: 'react', title: 'MetricsCard.tsx' },
      { kind: 'csv', title: 'CSV Table 2' },
    ]);
  });

  it('buildArtifactFromToolInput 校验空内容并自动计算下一版本', () => {
    expect(
      buildArtifactFromToolInput({ title: 'Empty', kind: 'html', content: '   ' }, { conversationId: 'c1' }),
    ).toBeNull();

    const parsed = buildArtifactFromToolInput(
      {
        title: 'Report',
        kind: 'markdown',
        content: '# Weekly Report\nAll green.',
      },
      {
        conversationId: 'c1',
        existingArtifacts: [
          {
            id: 'a1',
            conversationId: 'c1',
            title: 'Report',
            kind: 'markdown',
            content: '# old',
            version: 2,
            createdAt: 1,
          },
        ],
      },
    );
    expect(parsed).toMatchObject({
      title: 'Report',
      kind: 'markdown',
      version: 3,
    });
  });
});
