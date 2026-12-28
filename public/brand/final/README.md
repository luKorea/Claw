# Claw Logo Kit

Final concept: **Provider Triad（三叶汇流）** — three curved directional blades converging toward a calm central nexus, representing multi-provider AI models routed seamlessly inside one desktop workspace.

## Colors

### Provider Triad (Light Surfaces)

- Triad light blade: `#5A92FF`
- Triad primary blade (brand primary): `#044AE9`
- Triad deep blade: `#052882`
- App icon tile: `#FFFFFF` with `1px` / `3%` `#E2E8F0` border (`rx="22"` on `100×100` viewBox)

### Provider Triad (Dark Wordmark Surfaces)

- Dark triad light blade: `#93B8FF`
- Dark triad primary blade: `#4A83FF`
- Dark triad deep blade: `#1D4ED8`
- Dark wordmark text: `#F8FAFC`

### Supporting Surfaces & Neutrals

- Soft blue: `#EAF2FF`
- Surface blue: `#F4F8FF`
- Ink: `#0F172A`
- Muted: `#44617F`
- White: `#FFFFFF`

## Source Files

- `claw-ui-mark.svg`: transparent-background Provider Triad mark (`100×100` viewBox) for in-app UI containers (`/brand/final/claw-ui-mark.svg`, consumed by `Sidebar.tsx` and `AboutTab.tsx`).
- `claw-app-icon.svg`: white rounded-squircle (`#FFFFFF` + `#E2E8F0` stroke) app icon with `0.84` centered Provider Triad scale.
- `claw-wordmark-horizontal.svg`: Provider Triad + `Claw` wordmark (`#0F172A`) for light backgrounds.
- `claw-wordmark-white.svg`: dark-surface Provider Triad + `Claw` wordmark (`#F8FAFC`) for dark backgrounds.
- `claw-mark-mono.svg`: `#0F172A` monochrome opacity-stepped (`0.45` / `1.0` / `0.72`) mark for light backgrounds.
- `claw-mark-white.svg`: `#FFFFFF` monochrome opacity-stepped (`0.55` / `1.0` / `0.78`) mark for dark backgrounds.
- `brand-tokens.json`: brand color palette and asset usage metadata.
- `preview.html`: visual preview sheet for final assets.

## In-App UI Usage Contract

- Keep `/brand/final/claw-ui-mark.svg` as the canonical path referenced by `src/components/sidebar/Sidebar.tsx` and `src/components/settings/AboutTab.tsx`.
- Because the deep blade uses `#052882`, mount `claw-ui-mark.svg` on a bright clean tile (`#FFFFFF` with subtle `#E2E8F0` border in light mode, `#F4F8FF` with `rgba(255,255,255,0.15)` border in dark mode) without heavy drop shadows or edge clipping.

## Desktop Bundle Icons

Tauri desktop bundle icons are generated from the Provider Triad app icon and written to `src-tauri/icons/`:

- `src-tauri/icons/icon.png`
- `src-tauri/icons/32x32.png`
- `src-tauri/icons/128x128.png`
- `src-tauri/icons/128x128@2x.png`
- `src-tauri/icons/icon.icns`
- `src-tauri/icons/icon.ico`
- `src-tauri/icons/Square*Logo.png` & `StoreLogo.png`

## Website & PWA

- `website/favicon.svg`
- `website/favicon-16.png`
- `website/favicon-32.png`
- `website/apple-touch-icon-180.png`
- `website/pwa-icon-192.png`
- `website/pwa-icon-512.png`
- `website/logo-wordmark-horizontal.png`
- `website/logo-wordmark-white.png`
- `website/og-logo.svg`
- `website/og-logo-1200x630.png`

Use the square app icon for launcher and avatar surfaces. Use the horizontal wordmark in wide header or marketing layouts.
