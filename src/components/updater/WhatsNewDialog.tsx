import {
  CloudIcon,
  FileDownIcon,
  GlobeIcon,
  KeyRoundIcon,
  LanguagesIcon,
  MicIcon,
  PaletteIcon,
  RocketIcon,
  Share2Icon,
  ShieldCheckIcon,
  SparklesIcon,
  ZapIcon,
} from 'lucide-react';

import { Badge } from '@/components/ui/badge';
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

export const OPEN_WHATS_NEW_EVENT = 'claw:open-whats-new';
export const APP_RELEASE_VERSION = '4.0.0';

const BRAND_ICON_SRC = '/brand/final/claw-ui-mark.svg';

interface WhatsNewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface HighlightItem {
  id: string;
  icon: typeof ShieldCheckIcon;
  category: Record<ResolvedLocale, string>;
  title: Record<ResolvedLocale, string>;
  description: Record<ResolvedLocale, string>;
}

const RELEASE_HIGHLIGHTS: readonly HighlightItem[] = [
  {
    id: 'os-jarvis-computer-use',
    icon: MicIcon,
    category: { 'zh-CN': 'Jarvis 桌面操控', 'en-US': 'Computer Use' },
    title: {
      'zh-CN': 'OS 级混合桌面操控与实时看屏语音（Jarvis）',
      'en-US': 'Hybrid OS Computer Use & Jarvis Live Voice',
    },
    description: {
      'zh-CN':
        '融合原生无障碍树与视觉坐标兜底操控任意桌面应用，配备双模全双工语音、分应用权限沙箱与全局紧急急停热键（⌘⇧⎋）。',
      'en-US':
        'Controls native desktop apps via Accessibility Tree + vision fallback with dual-mode live voice, per-app sandbox policies, and global kill-switch.',
    },
  },
  {
    id: 'im-bridge-triggers',
    icon: Share2Icon,
    category: { 'zh-CN': '远程遥控', 'en-US': 'IM Remote' },
    title: {
      'zh-CN': '7×24 事件代理与零公网手机 IM 双向遥控',
      'en-US': '24/7 Event Triggers & Zero-Server IM Remote Control',
    },
    description: {
      'zh-CN':
        '原生出站长连接直连飞书 WS / 钉钉 Stream / Telegram / Discord，支持手机发任务、卡片审批高危操作及文件/网页变更自动触发。',
      'en-US':
        'Outbound connections for Feishu, DingTalk, Telegram, and Discord to trigger missions, approve risky actions, and monitor files/webpages 24/7.',
    },
  },
  {
    id: 'remote-mcp-daemon-hub',
    icon: CloudIcon,
    category: { 'zh-CN': '开放生态', 'en-US': 'Ecosystem Hub' },
    title: {
      'zh-CN': '远程 MCP 2025 OAuth、GitHub 市场与本机 Daemon/CLI',
      'en-US': 'Remote MCP 2025 OAuth, Skill Hub & Local Daemon/CLI',
    },
    description: {
      'zh-CN':
        '支持 Streamable HTTP/SSE + OAuth 2.1 PKCE 一键接入云端 MCP、GitHub 安全 Diff 市场及 127.0.0.1 分级 Token 本机 API 与 claw CLI。',
      'en-US':
        'Connect cloud MCPs over HTTP/SSE with OAuth 2.1 PKCE, audit GitHub skills with pre-install diffs, and drive Claw via local 127.0.0.1 API & CLI.',
    },
  },
  {
    id: 'nle-graphrag-worktree',
    icon: PaletteIcon,
    category: { 'zh-CN': '超级大脑', 'en-US': 'NLE & Superbrain' },
    title: {
      'zh-CN': '多轨 NLE 剪辑台 2.0、Worktree 沙箱与 GraphRAG',
      'en-US': 'Multi-Track NLE 2.0, Git Worktree Sandbox & GraphRAG',
    },
    description: {
      'zh-CN':
        '新增 BGM 自动闪避与无 libass Canvas PNG 花字字幕、角色定妆库与唇形同步，以及 Swarm 独立 Worktree 编码、纯 SQLite 知识图谱与回放评测。',
      'en-US':
        'Adds multi-track NLE with BGM ducking, libass-free Canvas PNG captions, Cast Bible/Lip-Sync, isolated Git Worktrees, SQLite GraphRAG & Eval Lab.',
    },
  },
  {
    id: 'agi-missions-swarm',
    icon: RocketIcon,
    category: { 'zh-CN': 'AGI 任务台', 'en-US': 'AGI Missions' },
    title: {
      'zh-CN': 'DAG 自主长程引擎与 5 角色 Swarm 编队',
      'en-US': 'Autonomous DAG Mission Engine & 5-Role Swarm',
    },
    description: {
      'zh-CN':
        '新增独立「AGI 任务台」与 `/mission` 一键升级，支持无环 DAG 规划、并发调度、3 档审批、步数/费用熔断与 5 角色协同泳道。',
      'en-US':
        'New Missions workstation and `/mission` upgrade with DAG planning, concurrent execution, 3-tier approvals, cost circuit breakers, and 5-role Swarm lanes.',
    },
  },
  {
    id: 'long-video-director',
    icon: SparklesIcon,
    category: { 'zh-CN': '长视频导演台', 'en-US': 'Video Director' },
    title: {
      'zh-CN': '全链路尾帧续写、AI 拆镜与 FFmpeg 合成',
      'en-US': 'Last-Frame Continuation, AI Storyboard & FFmpeg Stitch',
    },
    description: {
      'zh-CN':
        '单段时长放宽至 5–15s，支持零依赖秒提尾帧续写、AI 拆镜队列、定妆锚点、TTS 旁白与 FFmpeg xfade/字幕合成（无 FFmpeg 自动优雅连播）。',
      'en-US':
        '5–15s clips, zero-dep last-frame continuation, AI shot breakdown, style anchor, TTS voiceover, and FFmpeg xfade/subtitle stitching with seamless fallback playback.',
    },
  },
  {
    id: 'native-cdp-browser',
    icon: GlobeIcon,
    category: { 'zh-CN': '浏览器操控', 'en-US': 'Browser Agent' },
    title: {
      'zh-CN': '零重型依赖本机 Chrome / Edge CDP 引擎',
      'en-US': 'Zero-Dep Local Chrome / Edge CDP Agent',
    },
    description: {
      'zh-CN':
        '直连本机隔离浏览器实例，提供 8 项自主网页操控工具、实时截屏回传视窗与 SSRF / localhost 白名单安全护栏。',
      'en-US':
        'Direct CDP control over isolated local Chrome/Edge with 8 autonomous browser tools, live screenshot viewport, and strict SSRF + localhost guards.',
    },
  },
  {
    id: 'at-rest-security',
    icon: ShieldCheckIcon,
    category: { 'zh-CN': '安全加固', 'en-US': 'Security' },
    title: {
      'zh-CN': 'AES-256-GCM 静态加密与 CSP 加固',
      'en-US': 'AES-256-GCM At-Rest Encryption & Hardened CSP',
    },
    description: {
      'zh-CN':
        '本机 SQLite API Key 全面升级 AES-256-GCM 加密与 0600 主密钥；移除 script-src unsafe-inline 并收紧资产协议白名单。',
      'en-US':
        'Local SQLite API keys are encrypted at rest with AES-256-GCM and a 0600 master key, paired with a strict CSP and asset protocol allowlist.',
    },
  },
  {
    id: 'bundle-perf',
    icon: ZapIcon,
    category: { 'zh-CN': '极致性能', 'en-US': 'Performance' },
    title: {
      'zh-CN': '主包瘦身 79% 与长对话窗口化',
      'en-US': '79% Lighter Bundle & Windowed Long Chats',
    },
    description: {
      'zh-CN':
        '工作台视图与弹窗按需懒加载，入口 JS 体积缩减 79%；200+ 轮超长对话分页窗口渲染，保持 60fps 流畅滚动。',
      'en-US':
        'Lazy-loaded workbench views and dialogs cut the entry bundle by 79%, while windowed message rendering keeps 200+ turn chats at 60fps.',
    },
  },
  {
    id: 'byok-onboarding',
    icon: KeyRoundIcon,
    category: { 'zh-CN': '快速上手', 'en-US': 'Onboarding' },
    title: {
      'zh-CN': '纯 BYOK 2 步首次启动引导',
      'en-US': 'Pure BYOK 2-Step Onboarding',
    },
    description: {
      'zh-CN':
        '无内置账号锁定，2 步接入官方平台、兼容中转站或本机 Ollama / LM Studio，并自动分配默认对话与多媒体模型。',
      'en-US':
        'Zero account lock-in: connect official providers, compatible relays, or local Ollama / LM Studio in 2 steps with smart default routing.',
    },
  },
  {
    id: 'share-codes',
    icon: Share2Icon,
    category: { 'zh-CN': '团队协作', 'en-US': 'Sharing' },
    title: {
      'zh-CN': '无密钥中转站分享码',
      'en-US': 'Keyless Relay Share Codes',
    },
    description: {
      'zh-CN':
        'claw-provider://v1 严格按白名单字段编解码，物理剥离 API Key 与凭据，一键复制与导入中转站模板。',
      'en-US':
        'claw-provider://v1 encodes only public preset fields and physically strips API keys for safe one-click relay sharing.',
    },
  },
  {
    id: 'network-proxy',
    icon: GlobeIcon,
    category: { 'zh-CN': '网络引擎', 'en-US': 'Networking' },
    title: {
      'zh-CN': '全局网络代理引擎',
      'en-US': 'Global Network Proxy',
    },
    description: {
      'zh-CN':
        'Rust 后端统一管理 reqwest 代理，支持跟随系统代理、自定义 HTTP(S) 代理、NO_PROXY 例外与连通性延迟测速。',
      'en-US':
        'Unified Rust reqwest proxy supporting OS auto-detection, custom HTTP/HTTPS endpoints, NO_PROXY rules, and latency probing.',
    },
  },
  {
    id: 'cloud-sync',
    icon: CloudIcon,
    category: { 'zh-CN': '多端同步', 'en-US': 'Cloud Sync' },
    title: {
      'zh-CN': 'E2EE WebDAV / S3 多设备云同步',
      'en-US': 'E2EE WebDAV / S3 Cloud Sync',
    },
    description: {
      'zh-CN':
        '客户端侧 PBKDF2 + AES-256-GCM 端到端加密，支持坚果云、Nextcloud、阿里云 OSS、Cloudflare R2 与 MinIO 增量双向合并。',
      'en-US':
        'Client-side PBKDF2 + AES-256-GCM encrypted bidirectional sync across WebDAV and S3-compatible object storage.',
    },
  },
  {
    id: 'export-tags',
    icon: FileDownIcon,
    category: { 'zh-CN': '导出与整理', 'en-US': 'Export & Tags' },
    title: {
      'zh-CN': 'Retina PNG / HTML / Markdown 导出与标签',
      'en-US': 'Retina PNG / HTML / MD Export & Tags',
    },
    description: {
      'zh-CN':
        '纯前端 Canvas 2D 生成 2x Retina 高清长图分享卡片、单文件 HTML 与结构化 Markdown，支持会话标签分组与筛选。',
      'en-US':
        'Export full chats or selected turns as 2x Retina PNG cards, standalone HTML, or Markdown, and organize conversations with tags.',
    },
  },
  {
    id: 'voice-engine',
    icon: MicIcon,
    category: { 'zh-CN': '语音交互', 'en-US': 'Voice' },
    title: {
      'zh-CN': '双引擎语音输入与朗读（STT / TTS）',
      'en-US': 'Dual-Engine Voice STT / TTS',
    },
    description: {
      'zh-CN':
        '语音转文字支持 Whisper / SenseVoice 等 API 并自动降级至浏览器语音识别；消息朗读支持系统语音与 AI 高清 TTS。',
      'en-US':
        'Transcribe speech via Whisper / SenseVoice APIs with Web Speech fallback, and play responses with system or AI neural TTS.',
    },
  },
  {
    id: 'bilingual-i18n',
    icon: LanguagesIcon,
    category: { 'zh-CN': '国际化', 'en-US': 'Localization' },
    title: {
      'zh-CN': '中英双语界面（zh-CN / en-US）',
      'en-US': 'Bilingual UI (zh-CN / en-US)',
    },
    description: {
      'zh-CN':
        '强类型零依赖双语系统，支持跟随系统语言或在设置与引导页即时切换简体中文与 English。',
      'en-US':
        'Strictly typed zero-dependency localization supporting system locale detection and instant Chinese / English switching.',
    },
  },
  {
    id: 'cobalt-theme',
    icon: PaletteIcon,
    category: { 'zh-CN': '视觉升级', 'en-US': 'Design' },
    title: {
      'zh-CN': '默认工程钴蓝（Cobalt Blue）配色',
      'en-US': 'Cobalt Blue Default Accent',
    },
    description: {
      'zh-CN':
        '默认强调色升级为工程钴蓝，搭配中性纸感浅色与石墨深色主题及首屏防闪烁引导脚本。',
      'en-US':
        'Refined Cobalt Blue accent preset paired with neutral paper-light and graphite-dark themes plus flash-free boot styling.',
    },
  },
];

/**
 * Claw v2.2.0 / GA 1.0 更新亮点弹窗（支持中英双语，按需懒加载）。
 */
export function WhatsNewDialog({ open, onOpenChange }: WhatsNewDialogProps) {
  const locale = useSettingsStore((s) => s.locale);
  const resolvedLocale = resolveLocale(locale);
  const isEn = resolvedLocale === 'en-US';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="whats-new-dialog"
        className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
      >
        <DialogHeader className="border-b border-border/80 bg-surface-subtle/50 px-6 pt-5 pb-4 text-left">
          <div className="flex items-center gap-3 pr-8">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-card shadow-2xs dark:border-white/12 dark:bg-neutral-900">
              <img
                src={BRAND_ICON_SRC}
                alt="Claw"
                className="size-6 select-none"
                draggable={false}
              />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <DialogTitle className="text-base font-semibold tracking-tight text-foreground">
                  {isEn
                    ? `What's New in Claw v${APP_RELEASE_VERSION}`
                    : `Claw v${APP_RELEASE_VERSION} 更新亮点`}
                </DialogTitle>
                <Badge
                  variant="secondary"
                  className="gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-[11px] font-medium text-primary"
                >
                  <SparklesIcon className="size-3" />
                  GA 1.0
                </Badge>
              </div>
              <DialogDescription className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {isEn
                  ? 'Full-stack security hardening, 79% lighter startup bundle, E2EE cloud sync, dual-engine voice, and bilingual workstation polish.'
                  : '全链路安全加固、79% 主包瘦身、端到端加密云同步、双引擎语音与中英双语工作台正式发布。'}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {RELEASE_HIGHLIGHTS.map((item) => {
              const Icon = item.icon;
              return (
                <li
                  key={item.id}
                  data-testid={`whats-new-item-${item.id}`}
                  className="flex flex-col gap-1.5 rounded-xl border border-border/80 bg-card/80 p-3.5 transition-colors hover:border-primary/30"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-surface-subtle text-primary">
                      <Icon className="size-3.5" strokeWidth={1.9} />
                    </span>
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                      {item.category[resolvedLocale]}
                    </span>
                  </div>
                  <h3 className="text-xs font-semibold leading-snug text-foreground">
                    {item.title[resolvedLocale]}
                  </h3>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {item.description[resolvedLocale]}
                  </p>
                </li>
              );
            })}
          </ul>
        </div>

        <DialogFooter className="flex-row items-center justify-between border-t border-border/80 bg-surface-subtle/35 px-6 py-3.5 sm:justify-between">
          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <RocketIcon className="size-3.5 shrink-0 text-primary" />
            <span>
              {isEn
                ? 'Press ⌘/ (Ctrl+/) anytime to view keyboard shortcuts.'
                : '随时按 ⌘/（Ctrl+/）打开快捷键速查面板。'}
            </span>
          </p>
          <Button
            type="button"
            size="sm"
            data-testid="whats-new-close-btn"
            onClick={() => onOpenChange(false)}
          >
            {isEn ? 'Got it' : '开始体验'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
