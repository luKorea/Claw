import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

// Tauri 期望固定端口并暴露 host，否则 dev 模式会找不到入口
const host = process.env.TAURI_DEV_HOST;

function getNodeModulePackageName(id: string): string | null {
  const normalized = id.replace(/\\/g, '/');
  const marker = '/node_modules/';
  const idx = normalized.lastIndexOf(marker);
  if (idx === -1) return null;
  const rest = normalized.slice(idx + marker.length);
  const parts = rest.split('/');
  const first = parts[0]?.split('?')[0];
  if (!first) return null;
  if (first.startsWith('@') && parts.length >= 2) {
    const second = parts[1]?.split('?')[0];
    return second ? `${first}/${second}` : null;
  }
  return first;
}

function resolveManualChunk(id: string): string | undefined {
  // 把 Vite 动态 import 预加载辅助模块固定在 vendor-react，防止 Rollup 把它归入懒加载的
  // vendor-mermaid 从而导致主入口静态 import 整个 Mermaid 包。
  if (id.includes('vite/preload-helper')) {
    return 'vendor-react';
  }

  const pkg = getNodeModulePackageName(id);
  if (!pkg) return undefined;

  if (
    pkg === 'react' ||
    pkg === 'react-dom' ||
    pkg === 'scheduler' ||
    pkg === 'zustand'
  ) {
    return 'vendor-react';
  }

  if (
    pkg.startsWith('@radix-ui/') ||
    pkg.startsWith('@floating-ui/') ||
    pkg === 'aria-hidden' ||
    pkg === 'react-remove-scroll' ||
    pkg === 'react-remove-scroll-bar' ||
    pkg === 'react-style-singleton' ||
    pkg === 'use-callback-ref' ||
    pkg === 'use-sidecar' ||
    pkg === 'detect-node-es' ||
    pkg === 'get-nonce'
  ) {
    return 'vendor-radix';
  }

  if (
    pkg === 'tailwind-merge' ||
    pkg === 'clsx' ||
    pkg === 'class-variance-authority' ||
    pkg === 'react-hotkeys-hook'
  ) {
    return 'vendor-ui';
  }

  if (pkg.startsWith('@tauri-apps/')) {
    return 'vendor-tauri';
  }

  if (pkg === 'katex') {
    return 'vendor-katex';
  }

  if (
    pkg === 'react-markdown' ||
    pkg === 'unified' ||
    pkg === 'bail' ||
    pkg === 'trough' ||
    pkg === 'is-plain-obj' ||
    pkg === 'property-information' ||
    pkg === 'space-separated-tokens' ||
    pkg === 'comma-separated-tokens' ||
    pkg === 'decode-named-character-reference' ||
    pkg === 'character-entities' ||
    pkg === 'character-entities-html4' ||
    pkg === 'character-entities-legacy' ||
    pkg === 'zwitch' ||
    pkg === 'ccount' ||
    pkg === 'devlop' ||
    pkg === 'trim-lines' ||
    pkg === 'html-url-attributes' ||
    pkg === 'parse-entities' ||
    pkg === 'stringify-entities' ||
    pkg === 'longest-streak' ||
    pkg === 'markdown-table' ||
    pkg === 'escape-string-regexp' ||
    pkg === 'estree-util-is-identifier-name' ||
    pkg === 'style-to-js' ||
    pkg === 'inline-style-parser' ||
    pkg.startsWith('remark-') ||
    pkg.startsWith('rehype-') ||
    pkg.startsWith('micromark') ||
    pkg.startsWith('mdast') ||
    pkg.startsWith('hast') ||
    pkg.startsWith('vfile') ||
    pkg.startsWith('unist')
  ) {
    return 'vendor-markdown';
  }

  if (
    pkg === 'mermaid' ||
    pkg === 'cytoscape' ||
    pkg === 'elkjs' ||
    pkg === 'khroma' ||
    pkg === 'stylis' ||
    pkg === 'dompurify' ||
    pkg === 'lodash-es' ||
    pkg.startsWith('dagre') ||
    pkg.startsWith('d3') ||
    pkg.startsWith('@mermaid-js/') ||
    pkg.startsWith('cytoscape-')
  ) {
    return 'vendor-mermaid';
  }

  if (pkg === '@anthropic-ai/sdk') {
    return 'vendor-anthropic';
  }

  if (pkg === 'lucide-react') {
    return 'vendor-icons';
  }

  return undefined;
}

export default defineConfig({
  plugins: [react(), tailwindcss()],

  // Tauri 移动端调试可能需要，但桌面端一般用不到 LAN
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },

  // 预构建优化
  optimizeDeps: {
    exclude: ['@tauri-apps/api'],
  },

  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },

  // Tauri 2 build 配置
  envPrefix: ['VITE_', 'TAURI_'],
  build: {
    target: 'es2022',
    minify: process.env.TAURI_DEBUG ? false : 'esbuild',
    sourcemap: !!process.env.TAURI_DEBUG,
    rollupOptions: {
      output: {
        manualChunks: resolveManualChunk,
      },
    },
  },
});
