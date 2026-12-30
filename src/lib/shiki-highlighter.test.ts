import { beforeEach, describe, expect, it } from 'vitest';

import { buildSafeShikiLineFragments } from '@/components/canvas/canvas-utils';
import {
  highlightCodeToHtml,
  resetShikiHighlighterForTest,
} from '@/lib/shiki-highlighter';

describe('shiki-highlighter (Shiki Core + JS Regex Engine + Curated Langs)', () => {
  beforeEach(() => {
    resetShikiHighlighterForTest();
  });

  it('高亮核心语言（TypeScript / Rust / JSON / Bash）并返回真实 shiki 着色 HTML', async () => {
    const cases: Array<{ lang: string; code: string; tokenText: string }> = [
      {
        lang: 'typescript',
        code: 'export const answer: number = 42;',
        tokenText: 'const',
      },
      {
        lang: 'rust',
        code: 'fn main() {\n    let value: i32 = 42;\n    println!("{}", value);\n}',
        tokenText: 'fn',
      },
      {
        lang: 'json',
        code: '{"name": "claw-client", "enabled": true, "count": 3}',
        tokenText: 'claw-client',
      },
      {
        lang: 'bash',
        code: 'echo "hello $USER" | grep -i hello',
        tokenText: 'echo',
      },
    ];

    for (const item of cases) {
      const htmlLight = await highlightCodeToHtml(item.code, item.lang, 'light');
      expect(htmlLight, `${item.lang} light`).not.toBeNull();
      expect(htmlLight).toContain('<pre class="shiki github-light-default"');
      expect(htmlLight).toContain('<span class="line">');
      expect(htmlLight).toMatch(/<span style="color:#[0-9a-fA-F]{6}"/);
      expect(htmlLight).toContain(item.tokenText);

      const htmlDark = await highlightCodeToHtml(item.code, item.lang, 'dark');
      expect(htmlDark, `${item.lang} dark`).not.toBeNull();
      expect(htmlDark).toContain('<pre class="shiki github-dark-default"');
      expect(htmlDark).toMatch(/<span style="color:#[0-9a-fA-F]{6}"/);
      expect(htmlDark).not.toBe(htmlLight);
    }
  });

  it('支持常见语言别名与 language- 前缀归一化并命中共享缓存', async () => {
    const tsViaAlias = await highlightCodeToHtml('const x = 1;', 'language-TS', 'light');
    const tsCanonical = await highlightCodeToHtml('const x = 1;', 'typescript', 'light');
    expect(tsViaAlias).not.toBeNull();
    expect(tsViaAlias).toBe(tsCanonical);

    const aliasPairs: Array<[string, string, string]> = [
      ['js', 'javascript', 'const a = 1;'],
      ['py', 'python', 'def add(a, b):\n    return a + b'],
      ['rs', 'rust', 'let x = 1;'],
      ['sh', 'bash', 'echo hi'],
      ['zsh', 'bash', 'echo hi'],
      ['yml', 'yaml', 'enabled: true'],
      ['md', 'markdown', '# Heading'],
      ['c++', 'cpp', 'int main() { return 0; }'],
      ['dockerfile', 'docker', 'FROM node:22-alpine'],
      ['golang', 'go', 'package main'],
      ['svg', 'xml', '<svg viewBox="0 0 10 10"></svg>'],
    ];

    for (const [alias, canonical, sample] of aliasPairs) {
      const viaAlias = await highlightCodeToHtml(sample, alias, 'dark');
      const viaCanonical = await highlightCodeToHtml(sample, canonical, 'dark');
      expect(viaAlias, `alias ${alias}`).toContain('<pre class="shiki github-dark-default"');
      expect(viaAlias, `alias ${alias} === ${canonical}`).toBe(viaCanonical);
    }
  });

  it('未收录语言、纯文本、空代码、原型键与超长代码安全回退 null 且不抛错', async () => {
    const fallbackLangs = [
      '',
      'text',
      'txt',
      'plain',
      'plaintext',
      'wolfram',
      'emacs-lisp',
      'unknownlang',
      'definitely-not-a-lang-xyz',
      'toString',
      'constructor',
      '__proto__',
    ];

    for (const lang of fallbackLangs) {
      await expect(highlightCodeToHtml('x = 1', lang, 'light')).resolves.toBeNull();
    }

    await expect(highlightCodeToHtml('', 'typescript', 'light')).resolves.toBeNull();
    await expect(
      highlightCodeToHtml('a'.repeat(200_001), 'typescript', 'light'),
    ).resolves.toBeNull();
  });

  it('严格转义 XSS 载荷（<script> / 事件属性），生成 HTML 与 DOM 净化后均无危险节点', async () => {
    const payload = '<script>alert("xss")</script><img src=x onerror="alert(1)" />';

    for (const lang of ['html', 'xml', 'tsx', 'typescript'] as const) {
      const html = await highlightCodeToHtml(payload, lang, 'light');
      expect(html, `${lang} XSS`).not.toBeNull();
      expect(html).not.toContain('<script>');
      expect(html).not.toContain('<img ');

      const parsed = new DOMParser().parseFromString(html!, 'text/html');
      expect(parsed.querySelector('script')).toBeNull();
      expect(parsed.querySelector('img')).toBeNull();
      expect(parsed.body.textContent).toBe(payload);

      const fragments = buildSafeShikiLineFragments(html!, document);
      expect(fragments).not.toBeNull();
      const host = document.createElement('div');
      fragments?.forEach((frag) => host.appendChild(frag));
      expect(host.querySelector('script')).toBeNull();
      expect(host.querySelector('img')).toBeNull();
      expect(host.textContent).toBe(payload);
    }
  });

  it('并发冷启动加载同一语言与主题保持幂等且超过 LRU 上限正常淘汰', async () => {
    const concurrent = await Promise.all([
      highlightCodeToHtml('const a = 1;', 'ts', 'light'),
      highlightCodeToHtml('const b = 2;', 'typescript', 'light'),
      highlightCodeToHtml('const c = 3;', 'ts', 'dark'),
    ]);
    expect(concurrent[0]).toContain('<pre class="shiki github-light-default"');
    expect(concurrent[1]).toContain('<pre class="shiki github-light-default"');
    expect(concurrent[2]).toContain('<pre class="shiki github-dark-default"');

    // 写入超过 LRU_CACHE_LIMIT (200) 条记录后仍稳定返回正确高亮结果
    for (let i = 0; i < 205; i += 1) {
      const out = await highlightCodeToHtml(`{"id": ${i}}`, 'json', 'light');
      expect(out).toContain(String(i));
    }
  });
});
