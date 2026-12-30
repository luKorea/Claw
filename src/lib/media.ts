/**
 * Claw 2.0 AI 视觉与媒体创作工坊 IPC 桥接与浏览器预览演示引擎
 *
 * - Tauri 桌面端 & Vitest 单测：通过 `tauriInvoke` 直连 Rust 6 个媒体命令。
 * - 纯浏览器预览 (`shouldUseBrowserFallback()`)：内置有状态的 SVG 艺术画廊种子、
 *   高质感按比例实时生图器、分阶段进度推进的异步视频任务模拟器与真实浏览器下载。
 */

import { inferModelModality } from '@/components/settings/providerCatalog';
import { runChatTurn } from '@/lib/chat-engine';
import { getApiKey, listConfiguredProviders } from '@/lib/keyring';
import { resolveRuntimeTarget } from '@/lib/model-routing';
import {
  BROWSER_DEMO_API_KEY,
  shouldUseBrowserFallback,
  tauriInvoke,
} from '@/lib/tauri-bridge';
import { now, uuid } from '@/lib/utils';
import { listEnabledCustomProviders } from '@/stores/customProviders';
import { useSettingsStore } from '@/stores/settings';
import type { ChatMessage } from '@/types/claude';
import { makeCustomModelId } from '@/types/providers';
import type {
  GenerateImageInput,
  GenerateVideoInput,
  MediaGeneration,
  MediaKind,
} from '@/types/media';

// ── SVG Editorial Artwork Builders (100% self-contained data URLs) ──────────

function escapeXml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function toSvgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.trim())}`;
}

function aspectDimensions(aspectRatio: string): { w: number; h: number } {
  switch (aspectRatio) {
    case '16:9':
      return { w: 1600, h: 900 };
    case '9:16':
      return { w: 900, h: 1600 };
    case '4:3':
      return { w: 1200, h: 900 };
    case '3:4':
      return { w: 900, h: 1200 };
    case '21:9':
      return { w: 1680, h: 720 };
    case '1:1':
    default:
      return { w: 1024, h: 1024 };
  }
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 种子 1：暗调极简建筑工作室 (16:9) */
function buildArchitecturalStudioSvg(): string {
  return toSvgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" width="1600" height="900">
  <defs>
    <linearGradient id="bg-arch" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0B0F17"/>
      <stop offset="52%" stop-color="#141C2B"/>
      <stop offset="100%" stop-color="#090C12"/>
    </linearGradient>
    <linearGradient id="beam-cobalt" x1="0.15" y1="0" x2="0.72" y2="1">
      <stop offset="0%" stop-color="#93C5FD" stop-opacity="0.72"/>
      <stop offset="38%" stop-color="#3B82F6" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#1D4ED8" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="floor-grad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#162033"/>
      <stop offset="100%" stop-color="#070A10"/>
    </linearGradient>
    <linearGradient id="pillar-l" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#1E293B"/>
      <stop offset="100%" stop-color="#0F172A"/>
    </linearGradient>
  </defs>
  <rect width="1600" height="900" fill="url(#bg-arch)"/>
  <g opacity="0.16" stroke="#94A3B8" stroke-width="1">
    <line x1="0" y1="620" x2="1600" y2="620"/>
    <line x1="360" y1="0" x2="360" y2="620"/>
    <line x1="800" y1="0" x2="800" y2="620"/>
    <line x1="1240" y1="0" x2="1240" y2="620"/>
  </g>
  <polygon points="0,620 1600,620 1600,900 0,900" fill="url(#floor-grad)"/>
  <polygon points="240,0 760,0 1160,620 440,620" fill="url(#beam-cobalt)"/>
  <polygon points="440,620 1160,620 1320,900 320,900" fill="#3B82F6" opacity="0.1"/>
  <rect x="140" y="70" width="168" height="550" fill="url(#pillar-l)"/>
  <rect x="308" y="70" width="6" height="550" fill="#60A5FA" opacity="0.45"/>
  <rect x="1150" y="120" width="210" height="500" fill="#111827"/>
  <rect x="1150" y="120" width="4" height="500" fill="#93C5FD" opacity="0.3"/>
  <path d="M510 620 L510 310 A210 210 0 0 1 930 310 L930 620 Z" fill="#0B1220" stroke="#475569" stroke-width="2" opacity="0.82"/>
  <path d="M580 620 L580 340 A140 140 0 0 1 860 340 L860 620 Z" fill="#1E3A8A" opacity="0.22"/>
  <circle cx="720" cy="360" r="88" fill="#60A5FA" opacity="0.16"/>
  <rect x="652" y="546" width="136" height="74" fill="#1E293B" stroke="#64748B" stroke-opacity="0.45"/>
  <line x1="88" y1="826" x2="360" y2="826" stroke="#93C5FD" stroke-opacity="0.4" stroke-width="1.5"/>
  <text x="88" y="806" fill="#E2E8F0" font-family="ui-sans-serif, system-ui, sans-serif" font-size="18" letter-spacing="5" opacity="0.82">ATELIER 01 · BRUTALIST DAYLIGHT</text>
</svg>`);
}

/** 种子 2：瑞士包豪斯几何海报 (1:1) */
function buildBauhausPosterSvg(): string {
  return toSvgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="paper-bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#F6F3EC"/>
      <stop offset="100%" stop-color="#EAE4D7"/>
    </linearGradient>
    <linearGradient id="klein-arc" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1E4EE6"/>
      <stop offset="100%" stop-color="#12309C"/>
    </linearGradient>
  </defs>
  <rect width="1024" height="1024" fill="url(#paper-bg)"/>
  <g stroke="#18181B" stroke-opacity="0.12" stroke-width="1.5">
    <line x1="96" y1="0" x2="96" y2="1024"/>
    <line x1="512" y1="0" x2="512" y2="1024"/>
    <line x1="928" y1="0" x2="928" y2="1024"/>
    <line x1="0" y1="160" x2="1024" y2="160"/>
    <line x1="0" y1="640" x2="1024" y2="640"/>
  </g>
  <circle cx="424" cy="456" r="248" fill="url(#klein-arc)"/>
  <rect x="512" y="210" width="320" height="320" fill="#E04826"/>
  <path d="M512 210 A248 248 0 0 1 672 456 L512 456 Z" fill="#18181B"/>
  <rect x="176" y="640" width="336" height="172" fill="#18181B"/>
  <circle cx="716" cy="726" r="86" fill="none" stroke="#18181B" stroke-width="26"/>
  <line x1="96" y1="112" x2="928" y2="112" stroke="#18181B" stroke-width="4"/>
  <text x="96" y="92" fill="#18181B" font-family="ui-sans-serif, Helvetica, Arial, sans-serif" font-size="30" font-weight="700" letter-spacing="8">BAUHAUS · FORM 02</text>
  <text x="96" y="924" fill="#18181B" font-family="ui-monospace, SFMono-Regular, monospace" font-size="22" letter-spacing="4" opacity="0.76">SWISS GRID EDITION · 1024×1024</text>
</svg>`);
}

/** 种子 3：磨砂玻璃 3D 折射棱镜雕塑 (3:4) */
function buildGlassPrismSvg(): string {
  return toSvgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 1200" width="900" height="1200">
  <defs>
    <radialGradient id="prism-halo" cx="50%" cy="44%" r="54%">
      <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.34"/>
      <stop offset="45%" stop-color="#6366F1" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#070A12" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="facet-a" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#E0F2FE" stop-opacity="0.88"/>
      <stop offset="48%" stop-color="#60A5FA" stop-opacity="0.48"/>
      <stop offset="100%" stop-color="#312E81" stop-opacity="0.65"/>
    </linearGradient>
    <linearGradient id="facet-b" x1="1" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#F5D0FE" stop-opacity="0.72"/>
      <stop offset="55%" stop-color="#818CF8" stop-opacity="0.38"/>
      <stop offset="100%" stop-color="#0F172A" stop-opacity="0.84"/>
    </linearGradient>
    <linearGradient id="spectrum" x1="0" y1="0.5" x2="1" y2="0.5">
      <stop offset="0%" stop-color="#38BDF8" stop-opacity="0"/>
      <stop offset="30%" stop-color="#38BDF8" stop-opacity="0.65"/>
      <stop offset="58%" stop-color="#A855F7" stop-opacity="0.55"/>
      <stop offset="85%" stop-color="#F472B6" stop-opacity="0.4"/>
      <stop offset="100%" stop-color="#FB923C" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect width="900" height="1200" fill="#070A12"/>
  <rect width="900" height="1200" fill="url(#prism-halo)"/>
  <polygon points="0,660 450,520 900,430 900,565 450,625 0,720" fill="url(#spectrum)" opacity="0.52"/>
  <ellipse cx="450" cy="968" rx="230" ry="34" fill="#38BDF8" opacity="0.16"/>
  <ellipse cx="450" cy="968" rx="140" ry="18" fill="#E0F2FE" opacity="0.22"/>
  <polygon points="450,185 205,760 450,865" fill="url(#facet-a)" stroke="#E0F2FE" stroke-opacity="0.65" stroke-width="2"/>
  <polygon points="450,185 695,760 450,865" fill="url(#facet-b)" stroke="#DDD6FE" stroke-opacity="0.55" stroke-width="2"/>
  <polygon points="450,185 335,710 565,710" fill="#FFFFFF" opacity="0.12"/>
  <line x1="450" y1="185" x2="450" y2="865" stroke="#FFFFFF" stroke-opacity="0.85" stroke-width="2.5"/>
  <circle cx="450" cy="525" r="196" fill="none" stroke="#93C5FD" stroke-opacity="0.2" stroke-width="1.5" stroke-dasharray="6 10"/>
  <text x="72" y="1124" fill="#CBD5E1" font-family="ui-monospace, SFMono-Regular, monospace" font-size="18" letter-spacing="5" opacity="0.72">OPTICAL PRISM · 3:4 MACRO</text>
</svg>`);
}

/** 种子 4：电影感钨丝雨夜城市宽银幕 (16:9) */
function buildTungstenCityscapeSvg(): string {
  return toSvgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" width="1600" height="900">
  <defs>
    <linearGradient id="night-sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#070C18"/>
      <stop offset="56%" stop-color="#132238"/>
      <stop offset="100%" stop-color="#1D2A3F"/>
    </linearGradient>
    <linearGradient id="wet-road" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0D1626"/>
      <stop offset="100%" stop-color="#05080F"/>
    </linearGradient>
    <linearGradient id="amber-trail" x1="0" y1="0.5" x2="1" y2="0.5">
      <stop offset="0%" stop-color="#F59E0B" stop-opacity="0"/>
      <stop offset="50%" stop-color="#FBBF24" stop-opacity="0.92"/>
      <stop offset="100%" stop-color="#FEF3C7" stop-opacity="0.95"/>
    </linearGradient>
    <linearGradient id="cyan-trail" x1="1" y1="0.5" x2="0" y2="0.5">
      <stop offset="0%" stop-color="#22D3EE" stop-opacity="0"/>
      <stop offset="55%" stop-color="#38BDF8" stop-opacity="0.8"/>
      <stop offset="100%" stop-color="#E0F2FE" stop-opacity="0.88"/>
    </linearGradient>
  </defs>
  <rect width="1600" height="900" fill="url(#night-sky)"/>
  <circle cx="1180" cy="240" r="240" fill="#F59E0B" opacity="0.14"/>
  <circle cx="410" cy="310" r="260" fill="#0EA5E9" opacity="0.14"/>
  <g fill="#0A1220">
    <rect x="40" y="210" width="150" height="410"/>
    <rect x="215" y="130" width="180" height="490"/>
    <rect x="425" y="250" width="165" height="370"/>
    <rect x="625" y="170" width="220" height="450"/>
    <rect x="880" y="110" width="190" height="510"/>
    <rect x="1105" y="220" width="185" height="400"/>
    <rect x="1325" y="155" width="210" height="465"/>
  </g>
  <g fill="#FBBF24" opacity="0.82">
    <rect x="245" y="175" width="44" height="8"/><rect x="315" y="175" width="44" height="8"/>
    <rect x="245" y="215" width="70" height="8"/><rect x="665" y="210" width="90" height="8"/>
    <rect x="920" y="155" width="52" height="10"/><rect x="990" y="155" width="42" height="10"/>
    <rect x="920" y="205" width="108" height="8"/><rect x="1145" y="268" width="96" height="8"/>
    <rect x="1360" y="205" width="110" height="8"/>
  </g>
  <g fill="#38BDF8" opacity="0.72">
    <rect x="70" y="265" width="84" height="8"/><rect x="458" y="302" width="95" height="8"/>
    <rect x="665" y="275" width="130" height="8"/><rect x="1360" y="268" width="76" height="8"/>
  </g>
  <rect x="0" y="618" width="1600" height="282" fill="url(#wet-road)"/>
  <path d="M0 645 Q740 605 1600 662 L1600 688 Q740 632 0 676 Z" fill="#1E293B" opacity="0.9"/>
  <path d="M120 715 Q820 670 1560 742" fill="none" stroke="url(#amber-trail)" stroke-width="10" stroke-linecap="round"/>
  <path d="M40 778 Q780 725 1490 806" fill="none" stroke="url(#cyan-trail)" stroke-width="6" stroke-linecap="round"/>
  <g stroke="#FBBF24" stroke-opacity="0.22" stroke-width="18">
    <line x1="960" y1="640" x2="960" y2="870"/>
    <line x1="1190" y1="640" x2="1190" y2="850"/>
  </g>
  <text x="86" y="844" fill="#FDE68A" font-family="ui-sans-serif, system-ui, sans-serif" font-size="18" letter-spacing="6" opacity="0.78">TOKYO OVERPASS · TUNGSTEN 2.39:1</text>
</svg>`);
}

/** 种子视频动态海报 SVG */
function buildVideoPosterSvg(params: {
  title: string;
  subtitle: string;
  accentA: string;
  accentB: string;
  bgA: string;
  bgB: string;
  aspectRatio: string;
  durationSecs: number;
}): string {
  const { w, h } = aspectDimensions(params.aspectRatio);
  const cx = Math.round(w * 0.5);
  const cy = Math.round(h * 0.48);
  const r1 = Math.round(Math.min(w, h) * 0.24);
  const r2 = Math.round(Math.min(w, h) * 0.38);
  return toSvgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
  <defs>
    <linearGradient id="vid-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${params.bgA}"/>
      <stop offset="100%" stop-color="${params.bgB}"/>
    </linearGradient>
    <radialGradient id="vid-glow" cx="50%" cy="48%" r="52%">
      <stop offset="0%" stop-color="${params.accentA}" stop-opacity="0.52"/>
      <stop offset="60%" stop-color="${params.accentB}" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="${params.bgA}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#vid-bg)"/>
  <rect width="${w}" height="${h}" fill="url(#vid-glow)"/>
  <g opacity="0.22" stroke="${params.accentA}" stroke-width="1.5" fill="none">
    <circle cx="${cx}" cy="${cy}" r="${r2}"/>
    <circle cx="${cx}" cy="${cy}" r="${r1}" stroke-dasharray="10 10"/>
    <line x1="0" y1="${cy}" x2="${w}" y2="${cy}"/>
    <line x1="${cx}" y1="0" x2="${cx}" y2="${h}"/>
  </g>
  <path d="M ${Math.round(w * 0.14)} ${Math.round(h * 0.72)} Q ${cx} ${Math.round(h * 0.28)} ${Math.round(w * 0.86)} ${Math.round(h * 0.62)}" fill="none" stroke="${params.accentA}" stroke-width="5" stroke-opacity="0.82"/>
  <path d="M ${Math.round(w * 0.14)} ${Math.round(h * 0.78)} Q ${cx} ${Math.round(h * 0.42)} ${Math.round(w * 0.86)} ${Math.round(h * 0.68)}" fill="none" stroke="${params.accentB}" stroke-width="2.5" stroke-opacity="0.65"/>
  <rect x="${Math.round(w * 0.05)}" y="${Math.round(h * 0.06)}" width="128" height="36" rx="18" fill="#0F172A" fill-opacity="0.72" stroke="${params.accentA}" stroke-opacity="0.55"/>
  <text x="${Math.round(w * 0.05) + 22}" y="${Math.round(h * 0.06) + 24}" fill="#F8FAFC" font-family="ui-monospace, SFMono-Regular, monospace" font-size="16" letter-spacing="2">REC · ${params.durationSecs}s</text>
  <text x="${Math.round(w * 0.05)}" y="${Math.round(h * 0.88)}" fill="#F8FAFC" font-family="ui-sans-serif, system-ui, sans-serif" font-size="24" font-weight="600" letter-spacing="3">${escapeXml(params.title)}</text>
  <text x="${Math.round(w * 0.05)}" y="${Math.round(h * 0.93)}" fill="#CBD5E1" font-family="ui-monospace, SFMono-Regular, monospace" font-size="15" letter-spacing="2" opacity="0.78">${escapeXml(params.subtitle)}</text>
</svg>`);
}

interface DemoPalette {
  bgA: string;
  bgB: string;
  accentA: string;
  accentB: string;
  ink: string;
  tag: string;
}

const DEMO_PALETTES: readonly DemoPalette[] = [
  { bgA: '#0B1120', bgB: '#162447', accentA: '#3B82F6', accentB: '#38BDF8', ink: '#E2E8F0', tag: 'COBALT STUDIO' },
  { bgA: '#17111A', bgB: '#2D1B36', accentA: '#F472B6', accentB: '#A855F7', ink: '#F8FAFC', tag: 'NOIR SPECTRUM' },
  { bgA: '#091A16', bgB: '#10322B', accentA: '#34D399', accentB: '#2DD4BF', ink: '#ECFDF5', tag: 'EMERALD GLASS' },
  { bgA: '#1B140C', bgB: '#322011', accentA: '#F59E0B', accentB: '#FB923C', ink: '#FEF3C7', tag: 'TUNGSTEN CINEMA' },
  { bgA: '#F4F1EA', bgB: '#E6DFD1', accentA: '#1E4EE6', accentB: '#E04826', ink: '#18181B', tag: 'SWISS EDITION' },
] as const;

function buildGeneratedArtworkSvg(
  prompt: string,
  aspectRatio: string,
  model: string,
  variantIndex: number,
): string {
  const { w, h } = aspectDimensions(aspectRatio);
  const seed = hashSeed(`${prompt}:${model}:${variantIndex}`);
  const palette = DEMO_PALETTES[seed % DEMO_PALETTES.length]!;
  const cx1 = Math.round(w * (0.28 + ((seed >> 3) % 44) / 100));
  const cy1 = Math.round(h * (0.28 + ((seed >> 8) % 38) / 100));
  const cx2 = Math.round(w * (0.52 + ((seed >> 13) % 34) / 100));
  const cy2 = Math.round(h * (0.42 + ((seed >> 17) % 36) / 100));
  const radius = Math.round(Math.min(w, h) * (0.22 + ((seed >> 21) % 12) / 100));
  const snippet = prompt.trim().slice(0, 34);

  return toSvgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
  <defs>
    <linearGradient id="g-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${palette.bgA}"/>
      <stop offset="100%" stop-color="${palette.bgB}"/>
    </linearGradient>
    <radialGradient id="g-orb" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="${palette.accentA}" stop-opacity="0.72"/>
      <stop offset="65%" stop-color="${palette.accentB}" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="${palette.bgA}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="g-slab" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${palette.accentA}" stop-opacity="0.78"/>
      <stop offset="100%" stop-color="${palette.accentB}" stop-opacity="0.28"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#g-bg)"/>
  <circle cx="${cx1}" cy="${cy1}" r="${Math.round(radius * 1.9)}" fill="url(#g-orb)"/>
  <g stroke="${palette.ink}" stroke-opacity="0.12" stroke-width="1.5">
    <line x1="${Math.round(w * 0.08)}" y1="0" x2="${Math.round(w * 0.08)}" y2="${h}"/>
    <line x1="${Math.round(w * 0.92)}" y1="0" x2="${Math.round(w * 0.92)}" y2="${h}"/>
    <line x1="0" y1="${Math.round(h * 0.78)}" x2="${w}" y2="${Math.round(h * 0.78)}"/>
  </g>
  <circle cx="${cx1}" cy="${cy1}" r="${radius}" fill="url(#g-slab)" stroke="${palette.ink}" stroke-opacity="0.28" stroke-width="2"/>
  <polygon points="${cx2},${Math.round(cy2 - radius * 0.85)} ${Math.round(cx2 + radius * 0.9)},${Math.round(cy2 + radius * 0.7)} ${Math.round(cx2 - radius * 0.75)},${Math.round(cy2 + radius * 0.7)}" fill="${palette.accentB}" fill-opacity="0.45" stroke="${palette.ink}" stroke-opacity="0.4" stroke-width="2"/>
  <rect x="${Math.round(w * 0.08)}" y="${Math.round(h * 0.08)}" width="160" height="32" rx="16" fill="${palette.ink}" fill-opacity="0.1"/>
  <text x="${Math.round(w * 0.08) + 18}" y="${Math.round(h * 0.08) + 21}" fill="${palette.ink}" font-family="ui-monospace, SFMono-Regular, monospace" font-size="13" letter-spacing="2" opacity="0.88">${escapeXml(palette.tag)}</text>
  <text x="${Math.round(w * 0.08)}" y="${Math.round(h * 0.86)}" fill="${palette.ink}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="22" font-weight="600" opacity="0.92">${escapeXml(snippet)}</text>
  <text x="${Math.round(w * 0.08)}" y="${Math.round(h * 0.92)}" fill="${palette.ink}" font-family="ui-monospace, SFMono-Regular, monospace" font-size="14" letter-spacing="2" opacity="0.68">${escapeXml(model)} · ${escapeXml(aspectRatio)} · #${variantIndex + 1}</text>
</svg>`);
}

// ── Stateful Browser Preview Demo Store ─────────────────────────────────────

function createInitialDemoMedia(): MediaGeneration[] {
  const now = Date.now();
  const archSvg = buildArchitecturalStudioSvg();
  const bauhausSvg = buildBauhausPosterSvg();
  const prismSvg = buildGlassPrismSvg();
  const citySvg = buildTungstenCityscapeSvg();

  const videoArchPoster = buildVideoPosterSvg({
    title: 'ORBITAL ATELIER · DAWN SWEEP',
    subtitle: 'MiniMax-Hailuo-02 · 16:9 · 1080p · 环绕航拍',
    accentA: '#60A5FA',
    accentB: '#F59E0B',
    bgA: '#080D18',
    bgB: '#162338',
    aspectRatio: '16:9',
    durationSecs: 5,
  });

  const videoPrismPoster = buildVideoPosterSvg({
    title: 'PRISM KINETICS · I2V SEQUENCE',
    subtitle: 'sora-2 · 16:9 · 1080p · 首帧推进运镜',
    accentA: '#38BDF8',
    accentB: '#C084FC',
    bgA: '#070A14',
    bgB: '#1E1B4B',
    aspectRatio: '16:9',
    durationSecs: 8,
  });

  return [
    {
      id: 'demo_img_arch_01',
      kind: 'image',
      mode: 't2i',
      provider: 'openai',
      model: 'gpt-image-1',
      prompt: '极简混凝土建筑美术馆中庭，午后斜射钴蓝天光穿透几何天窗，水磨石倒影，建筑摄影，8K 超清质感',
      aspectRatio: '16:9',
      resolution: '2K',
      status: 'succeeded',
      progress: 100,
      outputUrls: [archSvg],
      thumbnailUrl: archSvg,
      createdAt: now - 1000 * 60 * 8,
      updatedAt: now - 1000 * 60 * 8,
    },
    {
      id: 'demo_img_bauhaus_02',
      kind: 'image',
      mode: 't2i',
      provider: 'openai',
      model: 'flux-pro-1.1',
      prompt: '瑞士国际主义包豪斯展览海报，冷白纸面质感，国际克莱因蓝圆弧与朱红几何方块构成黄金分割构图，极简排版',
      aspectRatio: '1:1',
      resolution: '2K',
      status: 'succeeded',
      progress: 100,
      outputUrls: [bauhausSvg],
      thumbnailUrl: bauhausSvg,
      createdAt: now - 1000 * 60 * 24,
      updatedAt: now - 1000 * 60 * 24,
    },
    {
      id: 'demo_img_prism_03',
      kind: 'image',
      mode: 't2i',
      provider: 'minimaxi',
      model: 'image-01',
      prompt: '悬浮在深空哑光黑台面上的折射水晶三棱镜雕塑，虹彩光谱色散，微距棚拍布光，精致磨砂玻璃质感',
      aspectRatio: '3:4',
      resolution: '1K',
      status: 'succeeded',
      progress: 100,
      outputUrls: [prismSvg],
      thumbnailUrl: prismSvg,
      createdAt: now - 1000 * 60 * 46,
      updatedAt: now - 1000 * 60 * 46,
    },
    {
      id: 'demo_img_city_04',
      kind: 'image',
      mode: 'i2i',
      provider: 'openai',
      model: 'gemini-3-pro-image-preview',
      prompt: '雨夜东京高架桥霓虹电影感广角镜头，暖钨丝车灯拉丝与冷青色雨幕反射，宽银幕电影调色',
      aspectRatio: '16:9',
      resolution: '2K',
      status: 'succeeded',
      progress: 100,
      outputUrls: [citySvg],
      thumbnailUrl: citySvg,
      sourceImageUrl: archSvg,
      createdAt: now - 1000 * 60 * 75,
      updatedAt: now - 1000 * 60 * 75,
    },
    {
      id: 'demo_vid_atelier_01',
      kind: 'video',
      mode: 't2v',
      provider: 'minimaxi',
      model: 'MiniMax-Hailuo-02',
      prompt: '环绕航拍极简深色玻璃美术馆，金色晨光沿建筑立面缓缓移动，电影级平稳推镜，1080p 丝滑质感',
      aspectRatio: '16:9',
      resolution: '1080p',
      durationSecs: 5,
      status: 'succeeded',
      progress: 100,
      remoteTaskId: 'hailuo_demo_task_01',
      outputUrls: [videoArchPoster],
      thumbnailUrl: videoArchPoster,
      createdAt: now - 1000 * 60 * 15,
      updatedAt: now - 1000 * 60 * 14,
    },
    {
      id: 'demo_vid_prism_02',
      kind: 'video',
      mode: 'i2v',
      provider: 'openai',
      model: 'sora-2',
      prompt: '缓慢推近悬浮折射棱镜，光线随镜头推进展开虹彩折射波纹，浅景深微距运镜，胶片质感',
      aspectRatio: '16:9',
      resolution: '1080p',
      durationSecs: 8,
      status: 'succeeded',
      progress: 100,
      remoteTaskId: 'sora_demo_task_02',
      outputUrls: [videoPrismPoster],
      thumbnailUrl: videoPrismPoster,
      sourceImageUrl: prismSvg,
      createdAt: now - 1000 * 60 * 52,
      updatedAt: now - 1000 * 60 * 50,
    },
  ];
}

let demoMediaItems: MediaGeneration[] | null = null;
let demoSequence = 1;

function ensureDemoItems(): MediaGeneration[] {
  if (!demoMediaItems) {
    demoMediaItems = createInitialDemoMedia();
  }
  return demoMediaItems;
}

function cloneItem(item: MediaGeneration): MediaGeneration {
  return {
    ...item,
    outputUrls: [...item.outputUrls],
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function sanitizeBrowserFilename(name: string, fallbackExt: string): string {
  const base = name.split(/[/\\]/).pop() ?? '';
  const cleaned = base
    .replaceAll('..', '')
    .replace(/[<>:"/\\|?*]/g, '-')
    .replace(/^\.+/, '')
    .trim();
  const safeBase = cleaned || `claw-media-${Date.now()}`;
  if (/\.[a-zA-Z0-9]{2,5}$/.test(safeBase)) {
    return safeBase;
  }
  return `${safeBase}.${fallbackExt}`;
}

function inferExtFromUrlOrData(urlOrData: string): string {
  if (urlOrData.startsWith('data:image/svg+xml')) return 'svg';
  if (urlOrData.startsWith('data:image/png')) return 'png';
  if (urlOrData.startsWith('data:image/jpeg')) return 'jpg';
  if (urlOrData.startsWith('data:image/webp')) return 'webp';
  if (urlOrData.startsWith('data:video/mp4')) return 'mp4';
  if (urlOrData.startsWith('data:video/webm')) return 'webm';
  const match = /\.([a-zA-Z0-9]{2,5})(?:$|\?)/.exec(urlOrData);
  return match?.[1]?.toLowerCase() ?? 'png';
}

function dataUrlToBlob(dataUrl: string): Blob {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) {
    return new Blob([dataUrl], { type: 'application/octet-stream' });
  }
  const header = dataUrl.slice(5, commaIdx);
  const payload = dataUrl.slice(commaIdx + 1);
  const isBase64 = header.includes(';base64');
  const mime = header.split(';')[0] || 'application/octet-stream';

  if (isBase64) {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  }
  return new Blob([decodeURIComponent(payload)], { type: mime });
}

async function triggerBrowserDownload(urlOrData: string, suggestedName: string): Promise<string> {
  const ext = inferExtFromUrlOrData(urlOrData);
  const filename = sanitizeBrowserFilename(suggestedName, ext);

  if (typeof document !== 'undefined') {
    let href = urlOrData;
    let objectUrl: string | null = null;
    try {
      if (urlOrData.startsWith('data:')) {
        const blob = dataUrlToBlob(urlOrData);
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          objectUrl = URL.createObjectURL(blob);
          href = objectUrl;
        }
      }
      const anchor = document.createElement('a');
      anchor.href = href;
      anchor.download = filename;
      anchor.rel = 'noopener';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
    } finally {
      if (objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(objectUrl);
      }
    }
  }

  return `Downloads/${filename}`;
}

function normalizeBrowserMediaBaseUrl(raw: string): string {
  let base = raw.trim().replace(/\/+$/, '');
  const suffixes = [
    '/chat/completions',
    '/messages',
    '/models',
    '/images/generations',
    '/video/generations',
    '/videos/generations',
    '/videos',
  ];
  const lower = base.toLowerCase();
  for (const suffix of suffixes) {
    if (lower.endsWith(suffix)) {
      base = base.slice(0, -suffix.length).replace(/\/+$/, '');
      break;
    }
  }
  try {
    const parsed = new URL(base);
    if (parsed.pathname.replace(/^\/+|\/+$/g, '').length === 0) {
      return `${base}/v1`;
    }
  } catch {
    // keep raw base
  }
  return base;
}

function mapBrowserImageSize(aspectRatio: string, resolution: string, model: string): string {
  const highRes = /2K|HD/i.test(resolution);
  const isDalle3 = /dall-e-3/i.test(model);
  switch (aspectRatio.trim()) {
    case '16:9':
      return isDalle3 || highRes ? '1792x1024' : '1536x1024';
    case '21:9':
      return '1792x1024';
    case '4:3':
      return isDalle3 ? '1792x1024' : '1536x1024';
    case '9:16':
      return isDalle3 || highRes ? '1024x1792' : '1024x1536';
    case '3:4':
      return isDalle3 ? '1024x1792' : '1024x1536';
    case '1:1':
    default:
      return '1024x1024';
  }
}

function isBrowserWan3Model(model: string): boolean {
  return /(?:^|[-_/])wanx?-?3/i.test(model.trim());
}

function isValidHttpOrDataUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('data:')
  );
}

async function resolveLiveBrowserMediaProvider(
  providerId: string,
): Promise<{ baseUrl: string; apiKey: string } | null> {
  if (!providerId.startsWith('custom:') || typeof fetch !== 'function') return null;
  const { getBrowserApiKey, getBrowserCustomProvider } = await import(
    '@/lib/browser-fallback'
  );
  const provider = getBrowserCustomProvider(providerId);
  const apiKey = getBrowserApiKey(providerId);
  if (!provider || !apiKey || apiKey === BROWSER_DEMO_API_KEY) return null;
  return {
    baseUrl: normalizeBrowserMediaBaseUrl(provider.baseUrl),
    apiKey,
  };
}

function readNested(obj: unknown, path: readonly string[]): unknown {
  let cur: unknown = obj;
  for (const key of path) {
    if (!cur || typeof cur !== 'object' || !(key in cur)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

function extractBrowserRemoteError(body: unknown, status?: number): string {
  const candidates = [
    readNested(body, ['error', 'message']),
    readNested(body, ['data', 'fail_reason']),
    readNested(body, ['fail_reason']),
    readNested(body, ['message']),
  ];
  for (const cand of candidates) {
    if (typeof cand === 'string' && cand.trim()) {
      return status ? `上游返回 HTTP ${status}: ${cand.trim()}` : cand.trim();
    }
  }
  const fallback = typeof body === 'string' ? body : JSON.stringify(body ?? {});
  return status ? `上游返回 HTTP ${status}: ${fallback.slice(0, 240)}` : fallback.slice(0, 240);
}

function extractBrowserVideoUrls(body: unknown): string[] {
  const paths: ReadonlyArray<readonly string[]> = [
    ['video_url'],
    ['url'],
    ['output_url'],
    ['result_url'],
    ['metadata', 'url'],
    ['metadata', 'video_url'],
    ['data', 'video_url'],
    ['data', 'url'],
    ['data', 'result_url'],
    ['data', 'output', 'video_url'],
    ['data', 'data', 'video_url'],
    ['data', 'data', 'url'],
    ['data', 'data', 'output', 'video_url'],
    ['output', 'video_url'],
  ];
  const urls: string[] = [];
  for (const p of paths) {
    const val = readNested(body, p);
    if (isValidHttpOrDataUrl(val) && !urls.includes(val.trim())) {
      urls.push(val.trim());
    }
  }
  return urls;
}

const NON_RETRYABLE_BROWSER_VIDEO_STATUS = new Set([401, 402, 403, 429]);
const RETRYABLE_BROWSER_VIDEO_STATUS = new Set([
  400, 404, 405, 422, 500, 501, 502, 503,
]);
const BROWSER_VIDEO_AUTH_OR_BILLING_RE =
  /insufficient|balance|quota|invalid_api_key|unauthorized|rate_limit|余额不足|额度不足|密钥无效/i;

function shouldTryNextBrowserVideoEndpoint(status: number, errMsg: string): boolean {
  if (NON_RETRYABLE_BROWSER_VIDEO_STATUS.has(status)) return false;
  if (BROWSER_VIDEO_AUTH_OR_BILLING_RE.test(errMsg)) return false;
  return RETRYABLE_BROWSER_VIDEO_STATUS.has(status);
}

function attachMediaBaseUrlOverride<
  T extends { provider: string; baseUrlOverride?: string },
>(input: T): T {
  const explicit = input.baseUrlOverride?.trim();
  if (explicit) {
    return explicit === input.baseUrlOverride
      ? input
      : { ...input, baseUrlOverride: explicit };
  }
  const override = useSettingsStore
    .getState()
    .providerBaseUrlOverrides[input.provider]?.trim();
  if (!override) return input;
  return { ...input, baseUrlOverride: override };
}

/** 仅供单元测试重置浏览器预览演示状态。 */
export function resetBrowserMediaDemoStateForTest(): void {
  demoMediaItems = null;
  demoSequence = 1;
}

// ── Public Media IPC Wrappers ───────────────────────────────────────────────

/** 列出历史媒体生成记录（可按 image / video 过滤）。 */
export async function listMediaGenerations(
  kind?: MediaKind,
  limit?: number,
): Promise<MediaGeneration[]> {
  if (shouldUseBrowserFallback()) {
    const all = ensureDemoItems();
    const filtered = kind ? all.filter((item) => item.kind === kind) : all;
    const cap = limit !== undefined && limit > 0 ? limit : 50;
    return filtered.slice(0, cap).map(cloneItem);
  }

  if (kind === undefined && limit === undefined) {
    return tauriInvoke<MediaGeneration[]>('list_media_generations');
  }
  const args: Record<string, unknown> = {};
  if (kind !== undefined) args.kind = kind;
  if (limit !== undefined) args.limit = limit;
  return tauriInvoke<MediaGeneration[]>('list_media_generations', args);
}

/** 提交 AI 生图任务（支持文生图与图生图）。 */
export async function generateImage(input: GenerateImageInput): Promise<MediaGeneration> {
  if (shouldUseBrowserFallback()) {
    const items = ensureDemoItems();
    const live = await resolveLiveBrowserMediaProvider(input.provider);
    if (live) {
      const now = Date.now();
      const id = `live_img_${now}_${demoSequence++}`;
      const count = Math.max(1, Math.min(4, Math.round(input.count || 1)));
      const payload: Record<string, unknown> = {
        model: input.model.trim(),
        prompt: input.prompt.trim(),
        n: count,
        size: mapBrowserImageSize(input.aspectRatio, input.resolution, input.model),
      };
      if (input.negativePrompt?.trim()) {
        payload.negative_prompt = input.negativePrompt.trim();
      }
      if (input.mode === 'i2i' && input.sourceImageDataUrl) {
        payload.image = input.sourceImageDataUrl;
        payload.reference_image = input.sourceImageDataUrl;
        if (input.strength !== undefined) {
          payload.strength = Math.max(0.1, Math.min(1, input.strength));
        }
      }
      const record: MediaGeneration = {
        id,
        kind: 'image',
        mode: input.mode,
        provider: input.provider,
        model: input.model.trim(),
        prompt: input.prompt.trim(),
        negativePrompt: input.negativePrompt?.trim() || undefined,
        aspectRatio: input.aspectRatio,
        resolution: input.resolution,
        status: 'running',
        progress: 10,
        outputUrls: [],
        sourceImageUrl: input.sourceImageDataUrl,
        createdAt: now,
        updatedAt: now,
      };
      try {
        const resp = await fetch(`${live.baseUrl}/images/generations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${live.apiKey}`,
          },
          body: JSON.stringify(payload),
        });
        const text = await resp.text();
        let jsonBody: unknown = text;
        try {
          jsonBody = JSON.parse(text);
        } catch {
          // keep text
        }
        if (!resp.ok) {
          record.status = 'failed';
          record.progress = 0;
          record.errorMessage = extractBrowserRemoteError(jsonBody, resp.status);
        } else {
          const urls: string[] = [];
          const dataArr = readNested(jsonBody, ['data']);
          if (Array.isArray(dataArr)) {
            for (const entry of dataArr as Array<Record<string, unknown>>) {
              if (typeof entry.b64_json === 'string' && entry.b64_json.trim()) {
                const raw = entry.b64_json.trim();
                urls.push(raw.startsWith('data:') ? raw : `data:image/png;base64,${raw}`);
              } else if (isValidHttpOrDataUrl(entry.url)) {
                urls.push(entry.url.trim());
              }
            }
          }
          if (urls.length === 0) {
            record.status = 'failed';
            record.progress = 0;
            record.errorMessage = extractBrowserRemoteError(jsonBody);
          } else {
            record.status = 'succeeded';
            record.progress = 100;
            record.outputUrls = urls;
            record.thumbnailUrl = urls[0];
          }
        }
      } catch (err) {
        record.status = 'failed';
        record.progress = 0;
        record.errorMessage = err instanceof Error ? err.message : String(err);
      }
      record.updatedAt = Date.now();
      items.unshift(record);
      return cloneItem(record);
    }

    await sleep(450);
    const count = Math.max(1, Math.min(4, Math.round(input.count || 1)));
    const now = Date.now();
    const id = `demo_img_${now}_${demoSequence++}`;
    const outputs = Array.from({ length: count }, (_, idx) =>
      buildGeneratedArtworkSvg(input.prompt, input.aspectRatio, input.model, idx),
    );
    const created: MediaGeneration = {
      id,
      kind: 'image',
      mode: input.mode,
      provider: input.provider,
      model: input.model,
      prompt: input.prompt.trim(),
      negativePrompt: input.negativePrompt?.trim() || undefined,
      aspectRatio: input.aspectRatio,
      resolution: input.resolution,
      status: 'succeeded',
      progress: 100,
      outputUrls: outputs,
      thumbnailUrl: outputs[0],
      sourceImageUrl: input.sourceImageDataUrl,
      createdAt: now,
      updatedAt: now,
    };
    items.unshift(created);
    return cloneItem(created);
  }

  return tauriInvoke<MediaGeneration>('generate_image', {
    input: attachMediaBaseUrlOverride(input),
  });
}

/** 提交异步 AI 生视频任务（支持文生视频与首尾帧图生视频）。 */
export async function generateVideo(input: GenerateVideoInput): Promise<MediaGeneration> {
  if (shouldUseBrowserFallback()) {
    const items = ensureDemoItems();
    const live = await resolveLiveBrowserMediaProvider(input.provider);
    if (live) {
      const now = Date.now();
      const id = `live_vid_${now}_${demoSequence++}`;
      const prompt = input.cameraMotion && !input.prompt.includes(input.cameraMotion)
        ? `${input.prompt.trim()}，运镜：${input.cameraMotion}`
        : input.prompt.trim();
      const record: MediaGeneration = {
        id,
        kind: 'video',
        mode: input.mode,
        provider: input.provider,
        model: input.model.trim(),
        prompt: input.prompt.trim(),
        aspectRatio: input.aspectRatio,
        resolution: input.resolution,
        durationSecs: input.durationSecs,
        status: 'queued',
        progress: 10,
        outputUrls: [],
        thumbnailUrl: input.firstFrameDataUrl,
        sourceImageUrl: input.firstFrameDataUrl,
        createdAt: now,
        updatedAt: now,
      };

      const endpoints = [
        `${live.baseUrl}/video/generations`,
        `${live.baseUrl}/videos`,
        `${live.baseUrl}/videos/generations`,
      ];
      const payload: Record<string, unknown> = {
        model: input.model.trim(),
        prompt,
        aspect_ratio: input.aspectRatio,
        duration: input.durationSecs,
        resolution: input.resolution,
      };
      if (input.firstFrameDataUrl) {
        if (isBrowserWan3Model(input.model)) {
          const media: Array<{ type: string; url: string }> = [
            { type: 'first_frame', url: input.firstFrameDataUrl },
          ];
          if (input.lastFrameDataUrl) {
            media.push({ type: 'last_frame', url: input.lastFrameDataUrl });
          }
          payload.metadata = { input: { media } };
        } else {
          payload.image = input.firstFrameDataUrl;
          payload.first_frame_image = input.firstFrameDataUrl;
          if (input.lastFrameDataUrl) payload.last_frame_image = input.lastFrameDataUrl;
        }
      }

      let lastErr = '视频任务提交失败';
      let submitted = false;
      for (let i = 0; i < endpoints.length; i += 1) {
        try {
          const resp = await fetch(endpoints[i]!, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${live.apiKey}`,
            },
            body: JSON.stringify(payload),
          });
          const text = await resp.text();
          let jsonBody: unknown = text;
          try {
            jsonBody = JSON.parse(text);
          } catch {
            // keep text
          }
          if (resp.ok) {
            const immediate = extractBrowserVideoUrls(jsonBody);
            if (immediate.length > 0) {
              record.status = 'succeeded';
              record.progress = 100;
              record.outputUrls = immediate;
              submitted = true;
              break;
            }
            const tid =
              readNested(jsonBody, ['task_id']) ??
              readNested(jsonBody, ['id']) ??
              readNested(jsonBody, ['data', 'task_id']) ??
              readNested(jsonBody, ['data', 'id']);
            if (typeof tid === 'string' && tid.trim()) {
              record.remoteTaskId = tid.trim();
              record.status = 'running';
              record.progress = 15;
              submitted = true;
              break;
            }
            lastErr = extractBrowserRemoteError(jsonBody);
            break;
          }
          lastErr = extractBrowserRemoteError(jsonBody, resp.status);
          if (
            i + 1 < endpoints.length &&
            shouldTryNextBrowserVideoEndpoint(resp.status, lastErr)
          ) {
            continue;
          }
          break;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
          break;
        }
      }
      if (!submitted) {
        record.status = 'failed';
        record.progress = 0;
        record.errorMessage = lastErr;
      }
      record.updatedAt = Date.now();
      items.unshift(record);
      return cloneItem(record);
    }

    await sleep(220);
    const now = Date.now();
    const seq = demoSequence++;
    const id = `demo_vid_${now}_${seq}`;
    const poster = buildVideoPosterSvg({
      title: input.prompt.trim().slice(0, 26) || 'CLAW DIRECTOR CUT',
      subtitle: `${input.model} · ${input.aspectRatio} · ${input.resolution}${input.cameraMotion ? ` · ${input.cameraMotion}` : ''}`,
      accentA: '#3B82F6',
      accentB: '#38BDF8',
      bgA: '#090F1C',
      bgB: '#172554',
      aspectRatio: input.aspectRatio,
      durationSecs: input.durationSecs,
    });
    const created: MediaGeneration = {
      id,
      kind: 'video',
      mode: input.mode,
      provider: input.provider,
      model: input.model,
      prompt: input.prompt.trim(),
      aspectRatio: input.aspectRatio,
      resolution: input.resolution,
      durationSecs: input.durationSecs,
      status: 'running',
      progress: 25,
      remoteTaskId: `demo_video_task_${seq}`,
      outputUrls: [],
      thumbnailUrl: input.firstFrameDataUrl ?? poster,
      sourceImageUrl: input.firstFrameDataUrl,
      createdAt: now,
      updatedAt: now,
    };
    items.unshift(created);
    return cloneItem(created);
  }

  return tauriInvoke<MediaGeneration>('generate_video', {
    input: attachMediaBaseUrlOverride(input),
  });
}

/** 轮询异步视频任务状态；浏览器预览模式对真实自定义中转执行远端轮询，其余按 25% -> 65% -> 100% 仿真推进。 */
export async function pollVideoGeneration(id: string): Promise<MediaGeneration> {
  if (shouldUseBrowserFallback()) {
    const items = ensureDemoItems();
    const idx = items.findIndex((item) => item.id === id);
    if (idx < 0) {
      throw new Error(`未找到媒体生成记录: ${id}`);
    }
    const current = items[idx]!;
    if (current.status === 'succeeded' || current.status === 'failed') {
      return cloneItem(current);
    }

    const live = await resolveLiveBrowserMediaProvider(current.provider);
    if (live && current.remoteTaskId && !current.remoteTaskId.startsWith('demo_video_task_')) {
      const endpoints = [
        `${live.baseUrl}/videos/${encodeURIComponent(current.remoteTaskId)}`,
        `${live.baseUrl}/video/generations/${encodeURIComponent(current.remoteTaskId)}`,
        `${live.baseUrl}/videos/generations/${encodeURIComponent(current.remoteTaskId)}`,
      ];
      for (let i = 0; i < endpoints.length; i += 1) {
        const resp = await fetch(endpoints[i]!, {
          method: 'GET',
          headers: { Authorization: `Bearer ${live.apiKey}` },
        });
        if (!resp.ok) {
          if (i + 1 < endpoints.length && [404, 405, 501].includes(resp.status)) continue;
          return cloneItem(current);
        }
        const jsonBody: unknown = await resp.json().catch(() => ({}));
        const rawStatus = String(
          readNested(jsonBody, ['status']) ??
            readNested(jsonBody, ['data', 'status']) ??
            'running',
        )
          .trim()
          .toLowerCase();
        const rawProgress =
          readNested(jsonBody, ['progress']) ?? readNested(jsonBody, ['data', 'progress']);
        let nextProgress = current.progress;
        if (typeof rawProgress === 'number' && Number.isFinite(rawProgress)) {
          nextProgress = Math.round(rawProgress <= 1 ? rawProgress * 100 : rawProgress);
        } else if (typeof rawProgress === 'string') {
          const parsed = Number.parseFloat(rawProgress.replace('%', ''));
          if (Number.isFinite(parsed)) nextProgress = Math.round(parsed);
        }
        const urls = extractBrowserVideoUrls(jsonBody);
        const now = Date.now();
        let next: MediaGeneration;
        if (['completed', 'complete', 'succeeded', 'succeed', 'success', 'done', 'finished'].includes(rawStatus)) {
          if (urls.length === 0 && i + 1 < endpoints.length) continue;
          next = {
            ...current,
            status: 'succeeded',
            progress: 100,
            outputUrls: urls,
            updatedAt: now,
          };
        } else if (['failed', 'failure', 'error', 'cancelled', 'canceled', 'expired', 'rejected'].includes(rawStatus)) {
          next = {
            ...current,
            status: 'failed',
            errorMessage: extractBrowserRemoteError(jsonBody),
            updatedAt: now,
          };
        } else {
          next = {
            ...current,
            status: ['queued', 'queue', 'pending', 'submitted', 'not_start'].includes(rawStatus)
              ? 'queued'
              : 'running',
            progress: Math.max(current.progress, Math.min(95, nextProgress || current.progress + 10)),
            updatedAt: now,
          };
        }
        items[idx] = next;
        return cloneItem(next);
      }
      return cloneItem(current);
    }

    const now = Date.now();
    let updated: MediaGeneration;
    if (current.progress < 65) {
      updated = {
        ...current,
        status: 'running',
        progress: 65,
        updatedAt: now,
      };
    } else {
      const completedPoster = buildVideoPosterSvg({
        title: current.prompt.slice(0, 26) || 'CLAW DIRECTOR CUT',
        subtitle: `${current.model} · ${current.aspectRatio} · ${current.resolution} · READY`,
        accentA: '#38BDF8',
        accentB: '#818CF8',
        bgA: '#090F1C',
        bgB: '#1E1B4B',
        aspectRatio: current.aspectRatio,
        durationSecs: current.durationSecs ?? 5,
      });
      updated = {
        ...current,
        status: 'succeeded',
        progress: 100,
        outputUrls: [completedPoster],
        thumbnailUrl: current.thumbnailUrl ?? completedPoster,
        updatedAt: now,
      };
    }
    items[idx] = updated;
    return cloneItem(updated);
  }

  return tauriInvoke<MediaGeneration>('poll_video_generation', { id });
}

/** 删除一条媒体生成记录。 */
export async function deleteMediaGeneration(id: string): Promise<void> {
  if (shouldUseBrowserFallback()) {
    const items = ensureDemoItems();
    const idx = items.findIndex((item) => item.id === id);
    if (idx >= 0) {
      items.splice(idx, 1);
    }
    return;
  }

  return tauriInvoke<void>('delete_media_generation', { id });
}

/** 将生成的图片或视频保存到本地 Downloads 目录（浏览器模式触发 blob 下载）。 */
export async function saveMediaToDisk(urlOrData: string, suggestedName: string): Promise<string> {
  if (shouldUseBrowserFallback()) {
    return triggerBrowserDownload(urlOrData, suggestedName);
  }

  return tauriInvoke<string>('save_media_to_disk', { urlOrData, suggestedName });
}

/** 媒体提示词 AI 润色风格档位。 */
export type MediaPolishStyle = 'auto' | 'cinematic' | 'commercial' | 'concept' | 'concise';

const LOCAL_IMAGE_POLISH_SUFFIX =
  '，电影级柔光棚拍布光，精致材质纹理细节，黄金分割克制构图，85mm 光学景深，高动态范围色彩分级，8K 锐利画质';
const LOCAL_VIDEO_POLISH_SUFFIX =
  '，电影级 35mm 变形宽银幕镜头，自然物理运动连续性，柔和体积光与细腻景深过渡，专业色彩分级，稳定 24fps 电影节奏';
const DEFAULT_IMAGE_INSPIRATION =
  '极简包豪斯建筑美术馆中庭，清晨斜射柔和自然光，清水混凝土与磨砂玻璃材质，中画幅静物摄影，干净高级灰调';
const DEFAULT_VIDEO_INSPIRATION =
  '黄昏时刻东京涩谷高层玻璃幕墙反射落日余晖，云层与城市车流缓慢流动，电影级 35mm 镜头，冷暖光影对比';

const STYLE_LOCAL_SUFFIXES: Record<
  Exclude<MediaPolishStyle, 'auto' | 'concise'>,
  { image: string; video: string }
> = {
  cinematic: {
    image:
      '，35mm 变形宽银幕电影质感，戏剧性体积光与冷暖光影对比，细腻胶片颗粒，浅景深层次，大师级电影调色',
    video:
      '，35mm 变形宽银幕电影运镜，缓慢推进伴随自然物理动态与大气体积光，胶片质感与高动态范围电影调色，24fps 电影节奏',
  },
  commercial: {
    image:
      '，高端商业广告棚拍柔光，精准材质微距高光与表面肌理，干净克制留白构图，85mm 商业摄影景深，8K 超清锐度',
    video:
      '，高端商业广告级微距平顺滑轨运镜，柔和轮廓光掠过产品精致材质，干净极简背景与丝滑高帧率动态呈现',
  },
  concept: {
    image:
      '，电影级概念原画设计，史诗级宏大空间比例与大气透视，丰富环境叙事细节，极具张力的光影与艺术笔触质感',
    video:
      '，史诗级概念艺术动态场景，广角航拍穿越宏伟奇观世界，云雾与光束流动伴随丰富环境动态，强烈视觉张力',
  },
};

const STYLE_DEFAULT_INSPIRATIONS: Record<
  MediaPolishStyle,
  { image: string; video: string }
> = {
  auto: {
    image: DEFAULT_IMAGE_INSPIRATION,
    video: DEFAULT_VIDEO_INSPIRATION,
  },
  cinematic: {
    image:
      '雨夜霓虹街角咖啡馆橱窗，暖钨丝室内灯光穿透潮湿玻璃，35mm 变形宽银幕电影摄影，细腻胶片颗粒与深邃暗部层次',
    video:
      '雨夜东京高架桥车流穿梭，镜头沿湿润路面低角度缓慢推进，暖色尾灯与冷青雨雾形成电影级光影反差，35mm 胶片质感',
  },
  commercial: {
    image:
      '极简哑光黑石台面上的透明磨砂玻璃香水瓶，斜射高光勾勒折射轮廓，高端商业静物棚拍，85mm 浅景深，纯净构图',
    video:
      '高端磨砂金属与水晶质感耳机悬浮在极简暗灰棚拍空间，柔和光带沿曲面缓缓扫过，平滑微距环绕运镜，广告级质感',
  },
  concept: {
    image:
      '悬浮于云海之上的巨型几何生态方舟，晨光穿透多层透明穹顶与瀑布花园，宏大科幻建筑概念原画，大气透视与史诗比例',
    video:
      '镜头穿破翻涌云海俯瞰悬浮生态遗迹，瀑布从巨型石环倾泻而下，晨光云影流动，史诗级奇幻概念艺术航拍运镜',
  },
  concise: {
    image: '极简清水混凝土美术馆中庭，斜射晨光，中画幅建筑摄影，冷灰高质感',
    video: '黄昏城市玻璃幕墙倒映落日与流云，平稳推镜，35mm 电影质感',
  },
};

function compactConcisePrompt(raw: string): string {
  const cleaned = raw
    .replace(/\r\n|\r|\n/g, '，')
    .replace(/\s+/g, ' ')
    .replace(/[，,、;；]+/g, '，')
    .replace(/^，+|，+$/g, '')
    .trim();
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const seg of cleaned.split('，')) {
    const piece = seg.trim();
    if (!piece) continue;
    const key = piece.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(piece);
  }
  const joined = parts.join('，');
  if (joined.length <= 100) return joined;
  return joined.slice(0, 100).replace(/[，,、\s]+$/, '');
}

function fallbackLocalEnrichPrompt(
  raw: string,
  kind: 'image' | 'video',
  style: MediaPolishStyle = 'auto',
): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return STYLE_DEFAULT_INSPIRATIONS[style][kind];
  }
  if (style === 'concise') {
    return compactConcisePrompt(trimmed);
  }
  if (style === 'auto') {
    if (kind === 'image') {
      if (trimmed.includes('电影级柔光棚拍布光') || trimmed.includes('8K 锐利画质')) {
        return trimmed;
      }
      return `${trimmed.replace(/[，,。.!！]+$/, '')}${LOCAL_IMAGE_POLISH_SUFFIX}`;
    }
    if (trimmed.includes('35mm 变形宽银幕镜头') || trimmed.includes('稳定 24fps')) {
      return trimmed;
    }
    return `${trimmed.replace(/[，,。.!！]+$/, '')}${LOCAL_VIDEO_POLISH_SUFFIX}`;
  }
  const suffix = STYLE_LOCAL_SUFFIXES[style][kind];
  const probe = suffix.slice(1, 10);
  if (probe && trimmed.includes(probe)) {
    return trimmed;
  }
  return `${trimmed.replace(/[，,。.!！]+$/, '')}${suffix}`;
}

function buildMediaPolishSystemPrompt(
  kind: 'image' | 'video',
  style: MediaPolishStyle,
): string {
  if (style === 'concise') {
    return kind === 'image'
      ? '你是 AI 生图提示词精炼专家。请去除用户输入中的冗余口语与重复修饰，保留核心主体、场景、构图、光影与视觉风格关键词，提炼为一段紧凑高效的中文生图提示词。只输出最终提示词正文，不要解释、不加标题或引号，长度控制在 30-80 字。'
      : '你是 AI 生视频提示词精炼专家。请去除用户输入中的冗余描述，保留核心主体、动作变化、镜头运动与氛围关键词，提炼为一段紧凑高效的中文视频分镜提示词。只输出最终提示词正文，不要解释、不加标题或引号，长度控制在 30-80 字。';
  }
  if (style === 'cinematic') {
    return kind === 'image'
      ? '你是资深电影摄影指导与 AI 生图提示词专家。请以「电影写实」风格重写用户输入：保留核心主体与意图，强化 35mm/变形宽银幕电影构图、戏剧性体积光影、胶片颗粒、浅景深层次与电影级调色。只输出最终提示词正文，不要解释、不加标题或引号，长度控制在 60-180 字。'
      : '你是资深电影导演与 AI 生视频分镜专家。请以「电影写实」风格重写用户输入：明确电影机运镜（推/拉/摇/移/环绕）、真实物理动态连续性、戏剧性光影变化与 35mm 胶片质感。只输出最终提示词正文，不要解释、不加标题或引号，长度控制在 60-180 字。';
  }
  if (style === 'commercial') {
    return kind === 'image'
      ? '你是资深商业广告摄影师与 AI 生图提示词专家。请以「商业摄影」风格重写用户输入：突出高端棚拍布光、精准材质与微距肌理高光、干净高级的背景留白、85mm 光学景深与商业成片质感。只输出最终提示词正文，不要解释、不加标题或引号，长度控制在 60-180 字。'
      : '你是资深商业广告导演与 AI 生视频提示词专家。请以「商业摄影」风格重写用户输入：强调平滑微距或滑轨运镜、柔和轮廓光对产品材质的勾勒、极简高级场景与丝滑广告级动态节奏。只输出最终提示词正文，不要解释、不加标题或引号，长度控制在 60-180 字。';
  }
  if (style === 'concept') {
    return kind === 'image'
      ? '你是资深影视游戏概念美术指导与 AI 生图提示词专家。请以「概念原画」风格重写用户输入：强化宏大世界观空间比例、大气透视、叙事性环境细节与极具张力的艺术光影质感。只输出最终提示词正文，不要解释、不加标题或引号，长度控制在 60-180 字。'
      : '你是资深视觉特效艺术指导与 AI 生视频分镜专家。请以「概念原画」风格重写用户输入：构建具有强烈视觉张力的奇观场景动态、广角穿越或航拍运镜、大气光影流动与史诗级环境氛围。只输出最终提示词正文，不要解释、不加标题或引号，长度控制在 60-180 字。';
  }
  return kind === 'image'
    ? '你是资深商业视觉艺术指导与 AI 生图提示词专家。请基于用户输入重写为一段可直接用于高端生图模型的中文精炼提示词：保留核心主体与意图，补充构图、镜头焦段、材质纹理、光影层次与色彩质感。只输出最终提示词正文，不要解释、不加标题或引号，长度控制在 60-180 字。'
    : '你是资深电影摄影指导与 AI 生视频分镜提示词专家。请基于用户输入重写为一段可直接用于高端视频生成模型的中文分镜提示词：保留核心主体与场景，明确镜头运动（推/拉/摇/移/环绕）、主体物理动态、光影变化与电影质感。只输出最终提示词正文，不要解释、不加标题或引号，长度控制在 60-180 字。';
}

function cleanLlmEnrichedPrompt(raw: string): string {
  let cleaned = raw.trim();
  // 去掉包裹的代码块或首尾引号
  cleaned = cleaned.replace(/^```[\w-]*\s*\n?/, '').replace(/\n?```\s*$/, '').trim();
  cleaned = cleaned.replace(/^(?:润色后的提示词|优化后的提示词|Prompt)\s*[:：]\s*/i, '').trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith('“') && cleaned.endsWith('”'))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

/**
 * 调用真实 LLM（`quickModel || defaultModel`，单轮无工具）润色图片或视频生成提示词；
 * 支持指定风格档位（`auto` / `cinematic` / `commercial` / `concept` / `concise`），
 * 若未配置可用模型、处于浏览器 Demo 演示模式或网络异常，则平滑回退对应风格的本地规则增强并返回 `usedLlm: false`。
 */
export async function enrichMediaPromptWithLlm(
  prompt: string,
  kind: 'image' | 'video',
  style: MediaPolishStyle = 'auto',
): Promise<{ prompt: string; usedLlm: boolean }> {
  const trimmed = prompt.trim();
  const fallback = fallbackLocalEnrichPrompt(trimmed, kind, style);

  try {
    const settings = useSettingsStore.getState();
    const preferredModel = settings.quickModel.trim() || settings.defaultModel.trim();
    const configured = await listConfiguredProviders().catch(() => []);
    const candidates: Array<NonNullable<ReturnType<typeof resolveRuntimeTarget>>> = [];
    const seenKeys = new Set<string>();
    const pushCandidate = (
      candidate: ReturnType<typeof resolveRuntimeTarget>,
    ) => {
      if (!candidate) return;
      const dedupeKey = `${candidate.provider}::${candidate.requestModel}`;
      if (seenKeys.has(dedupeKey)) return;
      seenKeys.add(dedupeKey);
      candidates.push(candidate);
    };

    pushCandidate(resolveRuntimeTarget(preferredModel, configured));
    for (const customProvider of listEnabledCustomProviders()) {
      const chatModelId =
        [customProvider.selectedModelId, ...customProvider.modelIds].find(
          (id) => Boolean(id) && inferModelModality(id) === 'chat',
        ) ?? '';
      if (chatModelId) {
        pushCandidate(
          resolveRuntimeTarget(
            makeCustomModelId(customProvider.id, chatModelId),
            [],
          ),
        );
      }
    }

    if (candidates.length === 0) {
      return { prompt: fallback, usedLlm: false };
    }

    const systemPrompt = buildMediaPolishSystemPrompt(kind, style);
    const styleLabelMap: Record<MediaPolishStyle, string> = {
      auto: '综合优化',
      cinematic: '电影写实',
      commercial: '商业摄影',
      concept: '概念原画',
      concise: '精简提炼',
    };
    const styleLabel = styleLabelMap[style];

    const userText = trimmed
      ? `请按「${styleLabel}」风格润色以下${kind === 'image' ? '生图' : '生视频'}提示词：\n${trimmed}`
      : `请按「${styleLabel}」风格原创一条高质感、富有视觉张力的${kind === 'image' ? '生图' : '生视频'}提示词。`;

    const history: ChatMessage[] = [
      {
        id: uuid(),
        role: 'user',
        content: [{ type: 'text', text: userText }],
        createdAt: now(),
      },
    ];

    for (const target of candidates.slice(0, 3)) {
      let apiKey: string;
      try {
        apiKey = await getApiKey(target.provider);
      } catch {
        continue;
      }
      if (!apiKey || (shouldUseBrowserFallback() && apiKey === BROWSER_DEMO_API_KEY)) {
        continue;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25_000);
      let output = '';
      let failed = false;
      try {
        const gen = runChatTurn({
          provider: target.provider,
          apiKey,
          model: target.requestModel,
          system: systemPrompt,
          thinking: null,
          maxTokens: 512,
          tools: [],
          maxRounds: 1,
          history: () => history,
          nextAssistantId: () => uuid(),
          signal: controller.signal,
        });

        for await (const ev of gen) {
          if (ev.type === 'text_delta') {
            output += ev.text;
          } else if (ev.type === 'error' || ev.type === 'aborted') {
            failed = true;
            break;
          }
        }
      } catch {
        failed = true;
      } finally {
        clearTimeout(timer);
      }

      if (failed) continue;
      const cleaned = cleanLlmEnrichedPrompt(output);
      if (cleaned) {
        return { prompt: cleaned, usedLlm: true };
      }
    }

    return { prompt: fallback, usedLlm: false };
  } catch {
    return { prompt: fallback, usedLlm: false };
  }
}
