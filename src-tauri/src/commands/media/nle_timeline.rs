use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, SqlitePool};
use tokio::process::Command;
use uuid::Uuid;

use crate::commands::web::{is_blocked_ssrf_ip, validate_public_fetch_url_lexical};
use crate::db;
use crate::error::{AppError, AppResult};
use crate::util::{
    apply_configured_proxy, configure_no_window_tokio, enriched_path, is_sensitive_system_path,
    normalize_openai_api_key,
};

use super::ffmpeg_stitch::{
    build_normalize_video_filter, detect_ffmpeg_status, format_srt_timestamp,
    resolve_target_dimensions, XFADE_DURATION_SECS,
};
use super::storage::{decode_data_url, extension_for_mime, sanitize_download_filename};
use super::types::{
    build_http_client, extract_remote_error_message, normalize_media_base_url, now_ms,
    resolve_media_provider, sanitize_error,
};

const MAX_MAIN_CLIPS: usize = 50;
const MAX_BROLL_CLIPS: usize = 24;
const MAX_VOICEOVER_CLIPS: usize = 60;
const MAX_CAPTION_OVERLAYS: usize = 120;
const MAX_REMOTE_VIDEO_BYTES: usize = 300 * 1024 * 1024;
const MAX_REMOTE_AUDIO_BYTES: usize = 50 * 1024 * 1024;
const MAX_CAPTION_PNG_BYTES: usize = 8 * 1024 * 1024;
const FFMPEG_PROBE_TIMEOUT_SECS: u64 = 10;
const FFMPEG_ENCODE_TIMEOUT_SECS: u64 = 360;
const NLE_FETCH_UA: &str = "claw-client/4.0-nle";

// ── Defaults ────────────────────────────────────────────────────────────────

fn default_role_tag() -> String {
    "protagonist".to_string()
}

fn default_aspect_ratio() -> String {
    "16:9".to_string()
}

fn default_resolution() -> String {
    "1080p".to_string()
}

fn default_bgm_volume() -> f64 {
    0.25
}

fn default_true() -> bool {
    true
}

fn default_clip_volume() -> f64 {
    1.0
}

fn default_clip_speed() -> f64 {
    1.0
}

fn default_pip_x() -> f64 {
    0.66
}

fn default_pip_y() -> f64 {
    0.06
}

fn default_pip_scale() -> f64 {
    0.28
}

fn default_caption_preset() -> String {
    "box".to_string()
}

fn default_caption_font_size() -> u32 {
    44
}

fn default_primary_color() -> String {
    "#FFFFFF".to_string()
}

fn default_accent_color() -> String {
    "#38BDF8".to_string()
}

fn default_caption_pos_y() -> f64 {
    0.86
}

// ── Cast Bible DTOs ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CastProfile {
    pub id: String,
    pub name: String,
    pub role_tag: String,
    pub prompt_anchor: String,
    pub reference_images: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voice_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voice_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style_seed: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CastProfileInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default = "default_role_tag")]
    pub role_tag: String,
    #[serde(default)]
    pub prompt_anchor: String,
    #[serde(default)]
    pub reference_images: Vec<String>,
    #[serde(default)]
    pub voice_id: Option<String>,
    #[serde(default)]
    pub voice_model: Option<String>,
    #[serde(default)]
    pub style_seed: Option<i64>,
}

#[derive(Debug, Clone, FromRow)]
struct CastProfileRow {
    id: String,
    name: String,
    role_tag: String,
    prompt_anchor: String,
    reference_images_json: String,
    voice_id: Option<String>,
    voice_model: Option<String>,
    style_seed: Option<i64>,
    created_at: i64,
    updated_at: i64,
}

impl From<CastProfileRow> for CastProfile {
    fn from(row: CastProfileRow) -> Self {
        let reference_images =
            serde_json::from_str::<Vec<String>>(&row.reference_images_json).unwrap_or_default();
        Self {
            id: row.id,
            name: row.name,
            role_tag: row.role_tag,
            prompt_anchor: row.prompt_anchor,
            reference_images,
            voice_id: row.voice_id,
            voice_model: row.voice_model,
            style_seed: row.style_seed,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

// ── Multi-Track NLE Timeline DTOs ───────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NleClip {
    pub id: String,
    pub track_kind: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_url: Option<String>,
    #[serde(default)]
    pub start_secs: f64,
    #[serde(default)]
    pub duration_secs: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trim_start_secs: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trim_end_secs: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volume: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cast_profile_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pip_x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pip_y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pip_scale: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption_png_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NleTrack {
    pub id: String,
    pub kind: String,
    pub name: String,
    #[serde(default)]
    pub muted: bool,
    #[serde(default = "default_clip_volume")]
    pub volume: f64,
    #[serde(default)]
    pub clips: Vec<NleClip>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NleCaptionStyle {
    #[serde(default = "default_caption_preset")]
    pub preset: String,
    #[serde(default = "default_caption_font_size")]
    pub font_size: u32,
    #[serde(default = "default_primary_color")]
    pub primary_color: String,
    #[serde(default = "default_accent_color")]
    pub accent_color: String,
    #[serde(default = "default_caption_pos_y")]
    pub position_y: f64,
}

impl Default for NleCaptionStyle {
    fn default() -> Self {
        Self {
            preset: default_caption_preset(),
            font_size: default_caption_font_size(),
            primary_color: default_primary_color(),
            accent_color: default_accent_color(),
            position_y: default_caption_pos_y(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NleTimeline {
    pub id: String,
    pub storyboard_id: String,
    pub tracks: Vec<NleTrack>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bgm_url: Option<String>,
    pub bgm_volume: f64,
    pub ducking_enabled: bool,
    pub caption_style: NleCaptionStyle,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub export_path: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveNleTimelineInput {
    #[serde(default)]
    pub id: Option<String>,
    pub storyboard_id: String,
    #[serde(default)]
    pub tracks: Vec<NleTrack>,
    #[serde(default)]
    pub bgm_url: Option<String>,
    #[serde(default = "default_bgm_volume")]
    pub bgm_volume: f64,
    #[serde(default = "default_true")]
    pub ducking_enabled: bool,
    #[serde(default)]
    pub caption_style: Option<NleCaptionStyle>,
    #[serde(default)]
    pub export_path: Option<String>,
}

#[derive(Debug, Clone, FromRow)]
struct NleTimelineRow {
    id: String,
    storyboard_id: String,
    tracks_json: String,
    bgm_url: Option<String>,
    bgm_volume: f64,
    ducking_enabled: i64,
    caption_style_json: String,
    export_path: Option<String>,
    updated_at: i64,
}

impl From<NleTimelineRow> for NleTimeline {
    fn from(row: NleTimelineRow) -> Self {
        let tracks = serde_json::from_str::<Vec<NleTrack>>(&row.tracks_json).unwrap_or_default();
        let caption_style =
            serde_json::from_str::<NleCaptionStyle>(&row.caption_style_json).unwrap_or_default();
        Self {
            id: row.id,
            storyboard_id: row.storyboard_id,
            tracks,
            bgm_url: row.bgm_url,
            bgm_volume: row.bgm_volume,
            ducking_enabled: row.ducking_enabled != 0,
            caption_style,
            export_path: row.export_path,
            updated_at: row.updated_at,
        }
    }
}

// ── Multi-Track Render & Lip-Sync DTOs ──────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NleCaptionOverlayFrame {
    pub start_secs: f64,
    pub end_secs: f64,
    pub png_data_url: String,
    #[serde(default)]
    pub text: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderNleTimelineInput {
    pub title: String,
    #[serde(default)]
    pub storyboard_id: Option<String>,
    pub tracks: Vec<NleTrack>,
    #[serde(default = "default_aspect_ratio")]
    pub aspect_ratio: String,
    #[serde(default = "default_resolution")]
    pub resolution: String,
    #[serde(default)]
    pub bgm_url: Option<String>,
    #[serde(default = "default_bgm_volume")]
    pub bgm_volume: f64,
    #[serde(default = "default_true")]
    pub ducking_enabled: bool,
    #[serde(default)]
    pub caption_overlays: Vec<NleCaptionOverlayFrame>,
    #[serde(default = "default_true")]
    pub burn_subtitles: bool,
    #[serde(default)]
    pub output_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RenderNleTimelineResult {
    pub output_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub srt_path: Option<String>,
    pub duration_secs: f64,
    pub file_size_bytes: u64,
    pub width: u32,
    pub height: u32,
    pub main_clip_count: usize,
    pub broll_count: usize,
    pub voiceover_count: usize,
    pub has_bgm: bool,
    pub ducking_applied: bool,
    pub caption_mode: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LipSyncJobInput {
    pub adapter: String,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub endpoint_url: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    pub portrait_or_video_url: String,
    pub audio_url: String,
    #[serde(default)]
    pub cast_profile_id: Option<String>,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub resolution: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LipSyncJobResult {
    pub job_id: String,
    pub adapter: String,
    pub status: String,
    pub endpoint_used: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_video_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub created_at: i64,
}

// ── Pure Filtergraph Spec & Builders (Unit-Testable Without FFmpeg Binary) ──

#[derive(Debug, Clone, PartialEq)]
pub struct BrollOverlaySpec {
    pub input_index: usize,
    pub start_secs: f64,
    pub end_secs: f64,
    pub x_px: u32,
    pub y_px: u32,
    pub width_px: u32,
    pub height_px: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct VoiceoverMixSpec {
    pub input_index: usize,
    pub start_secs: f64,
    pub volume: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CaptionPngOverlaySpec {
    pub input_index: usize,
    pub start_secs: f64,
    pub end_secs: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BgmMixSpec {
    pub input_index: usize,
    pub volume: f64,
    pub ducking_enabled: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NleFilterPlan {
    pub filter_complex: String,
    pub video_map: String,
    pub audio_map: Option<String>,
    pub total_duration: f64,
    pub ducking_applied: bool,
}

/// 将 B-Roll 归一化坐标 `(pip_x, pip_y, pip_scale)` 转换为偶数像素画中画几何矩形。
pub fn compute_pip_geometry(
    canvas_w: u32,
    canvas_h: u32,
    pip_x: Option<f64>,
    pip_y: Option<f64>,
    pip_scale: Option<f64>,
) -> (u32, u32, u32, u32) {
    let scale = pip_scale
        .filter(|v| v.is_finite())
        .unwrap_or_else(default_pip_scale)
        .clamp(0.12, 0.95);
    let raw_w = ((canvas_w as f64) * scale).round() as u32;
    let raw_h = ((canvas_h as f64) * scale).round() as u32;
    let w = (raw_w.max(64) - (raw_w.max(64) % 2)).min(canvas_w);
    let h = (raw_h.max(64) - (raw_h.max(64) % 2)).min(canvas_h);

    let max_x = canvas_w.saturating_sub(w);
    let max_y = canvas_h.saturating_sub(h);
    let nx = pip_x
        .filter(|v| v.is_finite())
        .unwrap_or_else(default_pip_x)
        .clamp(0.0, 1.0);
    let ny = pip_y
        .filter(|v| v.is_finite())
        .unwrap_or_else(default_pip_y)
        .clamp(0.0, 1.0);

    let x = (((canvas_w as f64) * nx).round() as u32).min(max_x);
    let y = (((canvas_h as f64) * ny).round() as u32).min(max_y);
    (x, y, w, h)
}

/// 按时间区间 `(start_secs, end_secs, text)` 生成标准 `.srt` 字幕内容（供软字幕 `mov_text` 与伴随 `.srt` 兜底）。
pub fn build_timed_srt_content(cues: &[(f64, f64, String)]) -> String {
    let mut sorted: Vec<&(f64, f64, String)> = cues
        .iter()
        .filter(|(_, _, text)| !text.trim().is_empty())
        .collect();
    sorted.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

    let mut out = String::new();
    for (idx, (start, end, text)) in sorted.into_iter().enumerate() {
        let s = if start.is_finite() && *start >= 0.0 {
            *start
        } else {
            0.0
        };
        let e = if end.is_finite() && *end > s + 0.1 {
            *end
        } else {
            s + 1.5
        };
        let cleaned = text.trim().replace("\r\n", "\n").replace('\r', "\n");
        out.push_str(&format!(
            "{}\n{} --> {}\n{}\n\n",
            idx + 1,
            format_srt_timestamp(s),
            format_srt_timestamp(e),
            cleaned
        ));
    }
    out
}

/// 构建多轨 NLE 完整 FFmpeg `filter_complex`：
/// - 主视频轨拼接（`cut` 或 `fade` xfade）
/// - B-Roll 画中画定时叠加（`overlay=x:y:enable='between(t,s,e)'`）
/// - 无 `libass` 依赖的 Canvas 透明 PNG 花字字幕定时叠加（`overlay=0:0:enable='between(t,s,e)'`）
/// - 多角色对白混音（`adelay` + `volume` + `amix`）
/// - BGM 自动闪避（`sidechaincompress` 对对白/主音频总线侧链压限）
#[allow(clippy::too_many_arguments)]
pub fn build_nle_filtergraph(
    main_durations: &[f64],
    main_transitions: &[String],
    main_has_audio: bool,
    canvas_w: u32,
    canvas_h: u32,
    brolls: &[BrollOverlaySpec],
    voiceovers: &[VoiceoverMixSpec],
    bgm: Option<&BgmMixSpec>,
    caption_pngs: &[CaptionPngOverlaySpec],
) -> AppResult<NleFilterPlan> {
    if main_durations.is_empty() {
        return Err(AppError::InvalidInput("主视频轨至少需要 1 个片段".into()));
    }

    let safe_durs: Vec<f64> = main_durations
        .iter()
        .map(|d| if d.is_finite() { d.clamp(0.3, 300.0) } else { 5.0 })
        .collect();
    let n = safe_durs.len();
    let mut parts: Vec<String> = Vec::new();

    // 1. Main video track stitching
    let any_fade = n >= 2
        && main_transitions
            .iter()
            .skip(1)
            .any(|t| t.trim().eq_ignore_ascii_case("fade"));

    let (mut current_v, main_audio_label, total_duration) = if n == 1 {
        let v_lbl = if brolls.is_empty() && caption_pngs.is_empty() {
            "0:v:0".to_string()
        } else {
            parts.push("[0:v]null[vbase]".to_string());
            "[vbase]".to_string()
        };
        let a_lbl = if main_has_audio {
            Some("[0:a]".to_string())
        } else {
            None
        };
        (v_lbl, a_lbl, safe_durs[0])
    } else if any_fade {
        let min_dur = safe_durs.iter().copied().fold(f64::INFINITY, f64::min);
        let xfade = XFADE_DURATION_SECS.min((min_dur * 0.4).max(0.1));
        let mut running = safe_durs[0];
        let mut prev_v = "[0:v]".to_string();
        for (idx, dur) in safe_durs.iter().enumerate().skip(1) {
            let offset = (running - xfade).max(0.0);
            let next_v = if idx + 1 == n {
                "[vbase]".to_string()
            } else {
                format!("[vm{idx}]")
            };
            parts.push(format!(
                "{prev_v}[{idx}:v]xfade=transition=fade:duration={xfade:.3}:offset={offset:.3}{next_v}"
            ));
            running = offset + *dur;
            prev_v = next_v;
        }
        let a_lbl = if main_has_audio {
            let mut prev_a = "[0:a]".to_string();
            for idx in 1..n {
                let next_a = if idx + 1 == n {
                    "[amain]".to_string()
                } else {
                    format!("[am{idx}]")
                };
                parts.push(format!(
                    "{prev_a}[{idx}:a]acrossfade=d={xfade:.3}:c1=tri:c2=tri{next_a}"
                ));
                prev_a = next_a;
            }
            Some("[amain]".to_string())
        } else {
            None
        };
        ("[vbase]".to_string(), a_lbl, running)
    } else {
        let mut inputs = String::new();
        for idx in 0..n {
            inputs.push_str(&format!("[{idx}:v]"));
            if main_has_audio {
                inputs.push_str(&format!("[{idx}:a]"));
            }
        }
        if main_has_audio {
            parts.push(format!("{inputs}concat=n={n}:v=1:a=1[vbase][amain]"));
            (
                "[vbase]".to_string(),
                Some("[amain]".to_string()),
                safe_durs.iter().sum(),
            )
        } else {
            parts.push(format!("{inputs}concat=n={n}:v=1:a=0[vbase]"));
            ("[vbase]".to_string(), None, safe_durs.iter().sum())
        }
    };

    // 2. B-Roll Picture-in-Picture overlays
    for (idx, broll) in brolls.iter().enumerate() {
        let start = broll.start_secs.max(0.0);
        let end = broll.end_secs.max(start + 0.1).min(total_duration.max(start + 0.1));
        let prep_lbl = format!("[broll_p{idx}]");
        let next_v = format!("[vbr{idx}]");
        parts.push(format!(
            "[{inp}:v]scale={w}:{h}:force_original_aspect_ratio=decrease,\
             pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black,\
             setsar=1,format=yuva420p,setpts=PTS-STARTPTS+{start:.3}/TB{prep_lbl}",
            inp = broll.input_index,
            w = broll.width_px,
            h = broll.height_px,
        ));
        parts.push(format!(
            "{current_v}{prep_lbl}overlay=x={x}:y={y}:enable='between(t,{start:.3},{end:.3})':eof_action=pass{next_v}",
            x = broll.x_px,
            y = broll.y_px,
        ));
        current_v = next_v;
    }

    // 3. Libass-free Canvas Transparent PNG Caption Overlays
    for (idx, cap) in caption_pngs.iter().enumerate() {
        let start = cap.start_secs.max(0.0);
        let end = cap.end_secs.max(start + 0.1);
        let cap_lbl = format!("[cap_p{idx}]");
        let next_v = format!("[vcap{idx}]");
        parts.push(format!(
            "[{inp}:v]scale={canvas_w}:{canvas_h}:flags=lanczos,format=rgba{cap_lbl}",
            inp = cap.input_index,
        ));
        parts.push(format!(
            "{current_v}{cap_lbl}overlay=0:0:enable='between(t,{start:.3},{end:.3})':eof_action=pass{next_v}"
        ));
        current_v = next_v;
    }

    let video_map = if parts.is_empty() {
        current_v
    } else {
        if current_v != "[vout]" {
            parts.push(format!("{current_v}format=yuv420p[vout]"));
        }
        "[vout]".to_string()
    };

    // 4. Multi-character Voiceover Dialogue + Main Audio Bus
    let mut speech_inputs: Vec<String> = Vec::new();
    if let Some(main_a) = main_audio_label {
        parts.push(format!(
            "{main_a}aresample=48000,aformat=channel_layouts=stereo[sp_main]"
        ));
        speech_inputs.push("[sp_main]".to_string());
    }

    for (idx, vo) in voiceovers.iter().enumerate() {
        let delay_ms = (vo.start_secs.max(0.0) * 1000.0).round() as u64;
        let vol = vo.volume.clamp(0.0, 2.5);
        let vo_lbl = format!("[vo_{idx}]");
        parts.push(format!(
            "[{inp}:a]aresample=48000,aformat=channel_layouts=stereo,\
             volume={vol:.3},adelay={delay_ms}|{delay_ms}{vo_lbl}",
            inp = vo.input_index,
        ));
        speech_inputs.push(vo_lbl);
    }

    let speech_bus = match speech_inputs.len() {
        0 => None,
        1 => Some(speech_inputs[0].clone()),
        count => {
            let joined = speech_inputs.join("");
            parts.push(format!(
                "{joined}amix=inputs={count}:duration=longest:dropout_transition=0:normalize=0,\
                 apad=whole_dur={total_duration:.3},atrim=0:{total_duration:.3}[speech_bus]"
            ));
            Some("[speech_bus]".to_string())
        }
    };

    // 5. BGM Track + FFmpeg sidechaincompress Auto-Ducking
    let mut ducking_applied = false;
    let audio_map = match (speech_bus, bgm) {
        (None, None) => None,
        (Some(sp), None) => {
            parts.push(format!(
                "{sp}apad=whole_dur={total_duration:.3},atrim=0:{total_duration:.3}[aout]"
            ));
            Some("[aout]".to_string())
        }
        (None, Some(bgm_spec)) => {
            let vol = bgm_spec.volume.clamp(0.0, 2.0);
            parts.push(format!(
                "[{inp}:a]aresample=48000,aformat=channel_layouts=stereo,\
                 aloop=loop=-1:size=2e+09,atrim=0:{total_duration:.3},volume={vol:.3}[aout]",
                inp = bgm_spec.input_index,
            ));
            Some("[aout]".to_string())
        }
        (Some(sp), Some(bgm_spec)) => {
            let vol = bgm_spec.volume.clamp(0.0, 2.0);
            parts.push(format!(
                "[{inp}:a]aresample=48000,aformat=channel_layouts=stereo,\
                 aloop=loop=-1:size=2e+09,atrim=0:{total_duration:.3},volume={vol:.3}[bgm_raw]",
                inp = bgm_spec.input_index,
            ));
            if bgm_spec.ducking_enabled {
                ducking_applied = true;
                parts.push(format!("{sp}asplit=2[sp_sc][sp_mix]"));
                parts.push(
                    "[bgm_raw][sp_sc]sidechaincompress=threshold=0.03:ratio=6:attack=40:release=350:makeup=1[bgm_ducked]"
                        .to_string(),
                );
                parts.push(
                    "[sp_mix][bgm_ducked]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,\
                     atrim=0:"
                        .to_string()
                        + &format!("{total_duration:.3}[aout]"),
                );
            } else {
                parts.push(format!(
                    "{sp}[bgm_raw]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,\
                     atrim=0:{total_duration:.3}[aout]"
                ));
            }
            Some("[aout]".to_string())
        }
    };

    Ok(NleFilterPlan {
        filter_complex: parts.join(";"),
        video_map,
        audio_map,
        total_duration,
        ducking_applied,
    })
}

/// 构造可插拔唇形同步 / 数字人适配器的请求地址与规范化 JSON 负载。
pub fn build_lipsync_request(
    adapter: &str,
    base_or_endpoint: &str,
    model: Option<&str>,
    portrait_or_video_url: &str,
    audio_url: &str,
    prompt: Option<&str>,
    resolution: Option<&str>,
) -> AppResult<(String, Value)> {
    let norm_adapter = adapter.trim().to_ascii_lowercase();
    let trimmed_url = base_or_endpoint.trim().trim_end_matches('/');
    if trimmed_url.is_empty() {
        return Err(AppError::InvalidInput("唇形同步服务端点 URL 不能为空".into()));
    }

    let endpoint = match norm_adapter.as_str() {
        "kling" => {
            if trimmed_url.contains("/lipsync") {
                trimmed_url.to_string()
            } else {
                format!("{trimmed_url}/videos/lipsync")
            }
        }
        "wan" => {
            if trimmed_url.contains("/lipsync") || trimmed_url.contains("/video-synthesis") {
                trimmed_url.to_string()
            } else {
                format!("{trimmed_url}/videos/generations")
            }
        }
        "omnihuman" => {
            if trimmed_url.contains("/omnihuman") || trimmed_url.contains("/lipsync") {
                trimmed_url.to_string()
            } else {
                format!("{trimmed_url}/digital-human/lipsync")
            }
        }
        "openai_relay" | "custom" => {
            if trimmed_url.ends_with("/v1") {
                format!("{trimmed_url}/videos/lipsync")
            } else {
                trimmed_url.to_string()
            }
        }
        other => {
            return Err(AppError::InvalidInput(format!(
                "不支持的唇形同步适配器: {other}（可选 kling / wan / omnihuman / openai_relay / custom）"
            )));
        }
    };

    let resolved_model = model
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(match norm_adapter.as_str() {
            "kling" => "kling-lipsync-v1",
            "wan" => "wan-lipsync-2.1",
            "omnihuman" => "omnihuman-1.5",
            _ => "lipsync-v1",
        });

    let mut payload = json!({
        "adapter": norm_adapter,
        "model": resolved_model,
        "video_url": portrait_or_video_url,
        "portrait_url": portrait_or_video_url,
        "audio_url": audio_url,
    });
    if let Some(p) = prompt.map(str::trim).filter(|s| !s.is_empty()) {
        payload["prompt"] = json!(p);
    }
    if let Some(res) = resolution.map(str::trim).filter(|s| !s.is_empty()) {
        payload["resolution"] = json!(res);
    }

    Ok((endpoint, payload))
}

// ── SQLite CRUD Pool Functions (Unit-Testable With In-Memory SQLite) ────────

pub async fn list_cast_profiles_in_pool(pool: &SqlitePool) -> AppResult<Vec<CastProfile>> {
    let rows = sqlx::query_as::<_, CastProfileRow>(
        "SELECT id, name, role_tag, prompt_anchor, reference_images_json,
                voice_id, voice_model, style_seed, created_at, updated_at
         FROM director_cast_profiles
         ORDER BY updated_at DESC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(CastProfile::from).collect())
}

pub async fn upsert_cast_profile_in_pool(
    pool: &SqlitePool,
    input: CastProfileInput,
) -> AppResult<CastProfile> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::InvalidInput("角色名称不能为空".into()));
    }
    let id = input
        .id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("cast_{}", Uuid::new_v4().simple()));
    let role_tag = if input.role_tag.trim().is_empty() {
        default_role_tag()
    } else {
        input.role_tag.trim().to_string()
    };
    let reference_images: Vec<String> = input
        .reference_images
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .take(12)
        .collect();
    let voice_id = input
        .voice_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let voice_model = input
        .voice_model
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let now = now_ms();
    let existing_created: Option<i64> =
        sqlx::query_scalar("SELECT created_at FROM director_cast_profiles WHERE id = ?1")
            .bind(&id)
            .fetch_optional(pool)
            .await?;
    let created_at = existing_created.unwrap_or(now);
    let ref_json = serde_json::to_string(&reference_images)?;

    sqlx::query(
        "INSERT INTO director_cast_profiles
         (id, name, role_tag, prompt_anchor, reference_images_json, voice_id, voice_model, style_seed, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          role_tag = excluded.role_tag,
          prompt_anchor = excluded.prompt_anchor,
          reference_images_json = excluded.reference_images_json,
          voice_id = excluded.voice_id,
          voice_model = excluded.voice_model,
          style_seed = excluded.style_seed,
          updated_at = excluded.updated_at",
    )
    .bind(&id)
    .bind(&name)
    .bind(&role_tag)
    .bind(input.prompt_anchor.trim())
    .bind(&ref_json)
    .bind(&voice_id)
    .bind(&voice_model)
    .bind(input.style_seed)
    .bind(created_at)
    .bind(now)
    .execute(pool)
    .await?;

    Ok(CastProfile {
        id,
        name,
        role_tag,
        prompt_anchor: input.prompt_anchor.trim().to_string(),
        reference_images,
        voice_id,
        voice_model,
        style_seed: input.style_seed,
        created_at,
        updated_at: now,
    })
}

pub async fn delete_cast_profile_in_pool(pool: &SqlitePool, id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM director_cast_profiles WHERE id = ?1")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn get_nle_timeline_in_pool(
    pool: &SqlitePool,
    storyboard_id: &str,
) -> AppResult<Option<NleTimeline>> {
    let row = sqlx::query_as::<_, NleTimelineRow>(
        "SELECT id, storyboard_id, tracks_json, bgm_url, bgm_volume,
                ducking_enabled, caption_style_json, export_path, updated_at
         FROM nle_timelines
         WHERE storyboard_id = ?1
         ORDER BY updated_at DESC
         LIMIT 1",
    )
    .bind(storyboard_id.trim())
    .fetch_optional(pool)
    .await?;
    Ok(row.map(NleTimeline::from))
}

pub async fn save_nle_timeline_in_pool(
    pool: &SqlitePool,
    input: SaveNleTimelineInput,
) -> AppResult<NleTimeline> {
    let storyboard_id = input.storyboard_id.trim().to_string();
    if storyboard_id.is_empty() {
        return Err(AppError::InvalidInput("storyboardId 不能为空".into()));
    }

    let existing_id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM nle_timelines WHERE storyboard_id = ?1 ORDER BY updated_at DESC LIMIT 1",
    )
    .bind(&storyboard_id)
    .fetch_optional(pool)
    .await?;

    let id = input
        .id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or(existing_id)
        .unwrap_or_else(|| format!("nle_{}", Uuid::new_v4().simple()));

    let bgm_url = input
        .bgm_url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let bgm_volume = if input.bgm_volume.is_finite() {
        input.bgm_volume.clamp(0.0, 2.0)
    } else {
        default_bgm_volume()
    };
    let caption_style = input.caption_style.unwrap_or_default();
    let export_path = input
        .export_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let now = now_ms();

    let tracks_json = serde_json::to_string(&input.tracks)?;
    let caption_style_json = serde_json::to_string(&caption_style)?;

    sqlx::query(
        "INSERT INTO nle_timelines
         (id, storyboard_id, tracks_json, bgm_url, bgm_volume, ducking_enabled, caption_style_json, export_path, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(storyboard_id) DO UPDATE SET
          tracks_json = excluded.tracks_json,
          bgm_url = excluded.bgm_url,
          bgm_volume = excluded.bgm_volume,
          ducking_enabled = excluded.ducking_enabled,
          caption_style_json = excluded.caption_style_json,
          export_path = excluded.export_path,
          updated_at = excluded.updated_at",
    )
    .bind(&id)
    .bind(&storyboard_id)
    .bind(&tracks_json)
    .bind(&bgm_url)
    .bind(bgm_volume)
    .bind(if input.ducking_enabled { 1_i64 } else { 0_i64 })
    .bind(&caption_style_json)
    .bind(&export_path)
    .bind(now)
    .execute(pool)
    .await?;

    Ok(NleTimeline {
        id,
        storyboard_id,
        tracks: input.tracks,
        bgm_url,
        bgm_volume,
        ducking_enabled: input.ducking_enabled,
        caption_style,
        export_path,
        updated_at: now,
    })
}

// ── SSRF-Safe Materialization & FFmpeg Subprocess Helpers ───────────────────

struct TempWorkDir {
    path: PathBuf,
}

impl TempWorkDir {
    async fn create(prefix: &str) -> AppResult<Self> {
        let path = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
        tokio::fs::create_dir_all(&path).await?;
        Ok(Self { path })
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempWorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

async fn validate_remote_url_ssrf(raw: &str, allow_localhost: bool) -> AppResult<reqwest::Url> {
    let parsed = reqwest::Url::parse(raw.trim())
        .map_err(|e| AppError::InvalidInput(format!("URL 无效: {e}")))?;
    let host = parsed
        .host_str()
        .unwrap_or_default()
        .trim_matches(|c| c == '[' || c == ']');

    if allow_localhost
        && matches!(host, "localhost" | "127.0.0.1" | "::1")
        && matches!(parsed.scheme(), "http" | "https")
    {
        return Ok(parsed);
    }

    let checked = validate_public_fetch_url_lexical(raw)?;
    let port = checked.port_or_known_default().unwrap_or(443);
    if host.parse::<IpAddr>().is_err() {
        let lookup = tokio::time::timeout(
            Duration::from_secs(5),
            tokio::net::lookup_host((host, port)),
        )
        .await
        .map_err(|_| AppError::Other(format!("域名 DNS 解析超时: {host}")))?
        .map_err(|e| AppError::Other(format!("域名 DNS 解析失败 ({host}): {e}")))?;

        for addr in lookup {
            if is_blocked_ssrf_ip(addr.ip()) {
                return Err(AppError::InvalidInput(format!(
                    "安全限制：域名 {host} 解析到受限内网或元数据地址 ({})",
                    addr.ip()
                )));
            }
        }
    }
    Ok(checked)
}

fn nle_ext_for_mime(mime: &str, fallback_ext: &str) -> String {
    let base = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let mapped = match base.as_str() {
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/wav" | "audio/x-wav" | "audio/wave" => "wav",
        "audio/ogg" | "audio/opus" => "ogg",
        "audio/aac" => "aac",
        "audio/flac" => "flac",
        "audio/mp4" | "audio/m4a" | "audio/x-m4a" => "m4a",
        "image/png" => "png",
        _ => match extension_for_mime(&base) {
            "bin" => fallback_ext,
            other => other,
        },
    };
    mapped.to_string()
}

async fn materialize_nle_source(
    source: &str,
    work_dir: &Path,
    stem: &str,
    max_bytes: usize,
    fallback_ext: &str,
) -> AppResult<PathBuf> {
    let trimmed = source.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("媒体素材路径或链接不能为空".into()));
    }

    if trimmed.starts_with("data:") {
        let (bytes, mime) = decode_data_url(trimmed)?;
        if bytes.is_empty() {
            return Err(AppError::InvalidInput("data URL 媒体内容为空".into()));
        }
        if bytes.len() > max_bytes {
            return Err(AppError::InvalidInput(format!(
                "data URL 媒体体积超过上限 ({} MB)",
                max_bytes / (1024 * 1024)
            )));
        }
        let ext = nle_ext_for_mime(&mime, fallback_ext);
        let dest = work_dir.join(format!("{stem}.{ext}"));
        tokio::fs::write(&dest, &bytes).await?;
        return Ok(dest);
    }

    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        let parsed = validate_remote_url_ssrf(trimmed, false).await?;
        let redirect_policy = reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 5 {
                return attempt.error("too many redirects");
            }
            if let Err(err) = validate_public_fetch_url_lexical(attempt.url().as_str()) {
                return attempt.error(err.to_string());
            }
            attempt.follow()
        });
        let client = apply_configured_proxy(reqwest::Client::builder())
            .user_agent(NLE_FETCH_UA)
            .timeout(Duration::from_secs(180))
            .redirect(redirect_policy)
            .build()
            .map_err(|e| AppError::Other(format!("构建媒体下载 HTTP 客户端失败: {e}")))?;

        let mut resp = client
            .get(parsed)
            .send()
            .await
            .map_err(|e| AppError::Other(format!("下载媒体素材失败: {e}")))?;
        if !resp.status().is_success() {
            return Err(AppError::Other(format!(
                "下载媒体素材返回 HTTP {}",
                resp.status()
            )));
        }
        let _ = validate_public_fetch_url_lexical(resp.url().as_str())?;
        let ext = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|ct| nle_ext_for_mime(ct, fallback_ext))
            .unwrap_or_else(|| fallback_ext.to_string());

        let dest = work_dir.join(format!("{stem}.{ext}"));
        let mut bytes = Vec::new();
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| AppError::Other(format!("读取媒体数据流失败: {e}")))?
        {
            if bytes.len() + chunk.len() > max_bytes {
                return Err(AppError::InvalidInput(format!(
                    "远端媒体体积超过安全上限 ({} MB)",
                    max_bytes / (1024 * 1024)
                )));
            }
            bytes.extend_from_slice(&chunk);
        }
        if bytes.is_empty() {
            return Err(AppError::Other("下载的媒体内容为空".into()));
        }
        tokio::fs::write(&dest, &bytes).await?;
        return Ok(dest);
    }

    let local_path = PathBuf::from(trimmed);
    if is_sensitive_system_path(&local_path) {
        return Err(AppError::InvalidInput(
            "安全限制：拒绝访问系统敏感路径".into(),
        ));
    }
    if !local_path.is_file() {
        return Err(AppError::NotFound(format!(
            "找不到本地媒体文件: {}",
            local_path.display()
        )));
    }
    let meta = tokio::fs::metadata(&local_path).await?;
    if meta.len() > max_bytes as u64 {
        return Err(AppError::InvalidInput(format!(
            "本地媒体文件超过上限 ({} MB)",
            max_bytes / (1024 * 1024)
        )));
    }
    Ok(local_path)
}

async fn run_ffmpeg_cmd(
    program: &Path,
    args: &[String],
    timeout_secs: u64,
) -> AppResult<std::process::Output> {
    let mut cmd = Command::new(program);
    configure_no_window_tokio(&mut cmd);
    cmd.args(args)
        .env("PATH", enriched_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    tokio::time::timeout(Duration::from_secs(timeout_secs), cmd.output())
        .await
        .map_err(|_| AppError::Other(format!("执行 FFmpeg 超时（>{timeout_secs}s）")))?
        .map_err(|e| AppError::Other(format!("启动 {} 失败: {e}", program.display())))
}

async fn probe_nle_media(ffprobe: Option<&Path>, path: &Path) -> (Option<f64>, bool) {
    let Some(probe_bin) = ffprobe else {
        return (None, false);
    };
    let dur_args = [
        "-v".to_string(),
        "error".to_string(),
        "-show_entries".to_string(),
        "format=duration".to_string(),
        "-of".to_string(),
        "default=noprint_wrappers=1:nokey=1".to_string(),
        path.to_string_lossy().to_string(),
    ];
    let duration = run_ffmpeg_cmd(probe_bin, &dur_args, FFMPEG_PROBE_TIMEOUT_SECS)
        .await
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| {
            String::from_utf8_lossy(&o.stdout)
                .trim()
                .parse::<f64>()
                .ok()
                .filter(|d| d.is_finite() && *d > 0.05)
        });

    let audio_args = [
        "-v".to_string(),
        "error".to_string(),
        "-select_streams".to_string(),
        "a:0".to_string(),
        "-show_entries".to_string(),
        "stream=codec_type".to_string(),
        "-of".to_string(),
        "default=noprint_wrappers=1:nokey=1".to_string(),
        path.to_string_lossy().to_string(),
    ];
    let has_audio = run_ffmpeg_cmd(probe_bin, &audio_args, FFMPEG_PROBE_TIMEOUT_SECS)
        .await
        .ok()
        .filter(|o| o.status.success())
        .map(|o| !String::from_utf8_lossy(&o.stdout).trim().is_empty())
        .unwrap_or(false);

    (duration, has_audio)
}

fn unique_output_path(dir: &Path, filename: &str) -> PathBuf {
    let initial = dir.join(filename);
    if !initial.exists() {
        return initial;
    }
    let (stem, ext) = match filename.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), Some(e.to_string())),
        _ => (filename.to_string(), None),
    };
    for idx in 1..=999 {
        let candidate = match &ext {
            Some(e) => dir.join(format!("{stem}-{idx}.{e}")),
            None => dir.join(format!("{stem}-{idx}")),
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem}-{}.mp4", now_ms()))
}

fn build_atempo_chain(speed: f64) -> String {
    let mut remaining = speed.clamp(0.25, 4.0);
    let mut filters = Vec::new();
    while remaining > 2.0 {
        filters.push("atempo=2.0".to_string());
        remaining /= 2.0;
    }
    while remaining < 0.5 {
        filters.push("atempo=0.5".to_string());
        remaining /= 0.5;
    }
    filters.push(format!("atempo={remaining:.3}"));
    filters.join(",")
}

// ── Tauri Commands ──────────────────────────────────────────────────────────

#[tauri::command]
pub async fn list_cast_profiles() -> AppResult<Vec<CastProfile>> {
    let pool = db::pool()?;
    list_cast_profiles_in_pool(&pool).await
}

#[tauri::command]
pub async fn upsert_cast_profile(input: CastProfileInput) -> AppResult<CastProfile> {
    let pool = db::pool()?;
    upsert_cast_profile_in_pool(&pool, input).await
}

#[tauri::command]
pub async fn delete_cast_profile(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    delete_cast_profile_in_pool(&pool, &id).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn get_nle_timeline(storyboard_id: String) -> AppResult<Option<NleTimeline>> {
    let pool = db::pool()?;
    get_nle_timeline_in_pool(&pool, &storyboard_id).await
}

#[tauri::command]
pub async fn save_nle_timeline(input: SaveNleTimelineInput) -> AppResult<NleTimeline> {
    let pool = db::pool()?;
    save_nle_timeline_in_pool(&pool, input).await
}

#[tauri::command]
pub async fn render_nle_timeline(
    input: RenderNleTimelineInput,
) -> AppResult<RenderNleTimelineResult> {
    let status = detect_ffmpeg_status().await?;
    let Some(ffmpeg_str) = status.ffmpeg_path.filter(|_| status.available) else {
        return Err(AppError::NotFound(format!(
            "本机未检测到 FFmpeg，无法渲染多轨时间轴。安装命令：{}",
            status.install_hint
        )));
    };
    let ffmpeg_bin = PathBuf::from(ffmpeg_str);
    let ffprobe_bin = status.ffprobe_path.map(PathBuf::from);

    let mut main_clips: Vec<NleClip> = Vec::new();
    let mut broll_clips: Vec<NleClip> = Vec::new();
    let mut voiceover_clips: Vec<(NleClip, f64)> = Vec::new();
    let mut caption_clips: Vec<NleClip> = Vec::new();
    let mut bgm_clip_url: Option<String> = input
        .bgm_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let mut bgm_effective_vol = if input.bgm_volume.is_finite() {
        input.bgm_volume.clamp(0.0, 2.0)
    } else {
        default_bgm_volume()
    };

    for track in &input.tracks {
        if track.muted {
            continue;
        }
        let kind = track.kind.trim().to_ascii_lowercase();
        let track_vol = if track.volume.is_finite() {
            track.volume.clamp(0.0, 2.0)
        } else {
            1.0
        };
        match kind.as_str() {
            "video" => {
                for clip in &track.clips {
                    if clip
                        .source_url
                        .as_deref()
                        .map(str::trim)
                        .is_some_and(|s| !s.is_empty())
                    {
                        main_clips.push(clip.clone());
                    }
                }
            }
            "broll" => {
                for clip in &track.clips {
                    if clip
                        .source_url
                        .as_deref()
                        .map(str::trim)
                        .is_some_and(|s| !s.is_empty())
                    {
                        broll_clips.push(clip.clone());
                    }
                }
            }
            "voiceover" => {
                for clip in &track.clips {
                    if clip
                        .source_url
                        .as_deref()
                        .map(str::trim)
                        .is_some_and(|s| !s.is_empty())
                    {
                        voiceover_clips.push((clip.clone(), track_vol));
                    }
                }
            }
            "bgm" => {
                if bgm_clip_url.is_none() {
                    if let Some(first) = track.clips.iter().find(|c| {
                        c.source_url
                            .as_deref()
                            .map(str::trim)
                            .is_some_and(|s| !s.is_empty())
                    }) {
                        bgm_clip_url = first.source_url.clone();
                        let clip_vol = first.volume.unwrap_or(1.0).clamp(0.0, 2.0);
                        bgm_effective_vol = (track_vol * clip_vol).clamp(0.0, 2.0);
                    }
                }
            }
            "caption" => {
                caption_clips.extend(track.clips.iter().cloned());
            }
            _ => {}
        }
    }

    main_clips.sort_by(|a, b| {
        a.start_secs
            .partial_cmp(&b.start_secs)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    if main_clips.is_empty() {
        return Err(AppError::InvalidInput(
            "多轨时间轴的主视频轨至少需要 1 个有效视频片段".into(),
        ));
    }
    if main_clips.len() > MAX_MAIN_CLIPS {
        return Err(AppError::InvalidInput(format!(
            "主视频轨最多支持 {MAX_MAIN_CLIPS} 个片段"
        )));
    }
    broll_clips.truncate(MAX_BROLL_CLIPS);
    voiceover_clips.truncate(MAX_VOICEOVER_CLIPS);

    let out_dir = match input
        .output_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => {
            let p = PathBuf::from(raw);
            if is_sensitive_system_path(&p) {
                return Err(AppError::InvalidInput(
                    "安全限制：不允许导出到系统敏感目录".into(),
                ));
            }
            p
        }
        None => dirs::download_dir()
            .or_else(dirs::home_dir)
            .ok_or_else(|| AppError::Other("无法定位本机 Downloads 目录".into()))?,
    };
    tokio::fs::create_dir_all(&out_dir).await?;

    let (width, height) = resolve_target_dimensions(&input.aspect_ratio, &input.resolution);
    let vf_norm = build_normalize_video_filter(width, height);
    let work_dir = TempWorkDir::create("claw-nle").await?;

    // 1. Materialize & normalize main video clips
    struct NormMainClip {
        path: PathBuf,
        duration_secs: f64,
        transition: String,
    }
    let mut main_raw: Vec<(PathBuf, f64, bool, f64, f64, String)> = Vec::new();
    for (idx, clip) in main_clips.iter().enumerate() {
        let src = clip.source_url.as_deref().unwrap_or_default();
        let path = materialize_nle_source(
            src,
            work_dir.path(),
            &format!("main_{idx}"),
            MAX_REMOTE_VIDEO_BYTES,
            "mp4",
        )
        .await?;
        let (probed_dur, has_audio) = probe_nle_media(ffprobe_bin.as_deref(), &path).await;
        let trim_start = clip.trim_start_secs.unwrap_or(0.0).max(0.0);
        let speed = clip
            .speed
            .unwrap_or_else(default_clip_speed)
            .clamp(0.25, 4.0);
        let raw_dur = clip
            .trim_end_secs
            .map(|e| (e - trim_start).max(0.3))
            .unwrap_or_else(|| {
                if clip.duration_secs.is_finite() && clip.duration_secs > 0.2 {
                    clip.duration_secs
                } else {
                    probed_dur.unwrap_or(5.0)
                }
            });
        let eff_dur = (raw_dur / speed).clamp(0.3, 300.0);
        let transition = clip
            .transition
            .clone()
            .unwrap_or_else(|| "cut".to_string());
        main_raw.push((path, eff_dur, has_audio, trim_start, speed, transition));
    }

    let main_has_audio = main_raw.iter().any(|item| item.2);
    let mut norm_mains: Vec<NormMainClip> = Vec::with_capacity(main_raw.len());
    for (idx, (path, eff_dur, clip_has_audio, trim_start, speed, transition)) in
        main_raw.into_iter().enumerate()
    {
        let norm_out = work_dir.path().join(format!("main_norm_{idx}.mp4"));
        let mut args: Vec<String> = vec!["-y".to_string()];
        if trim_start > 0.01 {
            args.extend(["-ss".to_string(), format!("{trim_start:.3}")]);
        }
        args.extend(["-i".to_string(), path.to_string_lossy().to_string()]);

        let speed_vf = if (speed - 1.0).abs() > 0.01 {
            format!("setpts=PTS/{speed:.3},{vf_norm}")
        } else {
            vf_norm.clone()
        };

        if main_has_audio && clip_has_audio {
            let atempo = if (speed - 1.0).abs() > 0.01 {
                format!("{},", build_atempo_chain(speed))
            } else {
                String::new()
            };
            args.extend([
                "-map".to_string(),
                "0:v:0".to_string(),
                "-map".to_string(),
                "0:a:0".to_string(),
                "-vf".to_string(),
                speed_vf,
                "-af".to_string(),
                format!(
                    "{atempo}aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur={eff_dur:.3},atrim=0:{eff_dur:.3}"
                ),
                "-t".to_string(),
                format!("{eff_dur:.3}"),
                "-c:v".to_string(),
                "libx264".to_string(),
                "-preset".to_string(),
                "veryfast".to_string(),
                "-crf".to_string(),
                "19".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
                "-c:a".to_string(),
                "aac".to_string(),
                "-b:a".to_string(),
                "192k".to_string(),
                norm_out.to_string_lossy().to_string(),
            ]);
        } else if main_has_audio {
            args.extend([
                "-f".to_string(),
                "lavfi".to_string(),
                "-t".to_string(),
                format!("{eff_dur:.3}"),
                "-i".to_string(),
                "anullsrc=channel_layout=stereo:sample_rate=48000".to_string(),
                "-map".to_string(),
                "0:v:0".to_string(),
                "-map".to_string(),
                "1:a:0".to_string(),
                "-vf".to_string(),
                speed_vf,
                "-t".to_string(),
                format!("{eff_dur:.3}"),
                "-c:v".to_string(),
                "libx264".to_string(),
                "-preset".to_string(),
                "veryfast".to_string(),
                "-crf".to_string(),
                "19".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
                "-c:a".to_string(),
                "aac".to_string(),
                "-b:a".to_string(),
                "192k".to_string(),
                norm_out.to_string_lossy().to_string(),
            ]);
        } else {
            args.extend([
                "-map".to_string(),
                "0:v:0".to_string(),
                "-vf".to_string(),
                speed_vf,
                "-t".to_string(),
                format!("{eff_dur:.3}"),
                "-c:v".to_string(),
                "libx264".to_string(),
                "-preset".to_string(),
                "veryfast".to_string(),
                "-crf".to_string(),
                "19".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
                "-an".to_string(),
                norm_out.to_string_lossy().to_string(),
            ]);
        }

        let out = run_ffmpeg_cmd(&ffmpeg_bin, &args, FFMPEG_ENCODE_TIMEOUT_SECS).await?;
        if !out.status.success() || !norm_out.is_file() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            let tail: String = stderr
                .chars()
                .rev()
                .take(360)
                .collect::<String>()
                .chars()
                .rev()
                .collect();
            return Err(AppError::Other(format!(
                "主轨片段 #{} 标准化失败: {tail}",
                idx + 1
            )));
        }
        norm_mains.push(NormMainClip {
            path: norm_out,
            duration_secs: eff_dur,
            transition,
        });
    }

    // 2. Collect FFmpeg inputs: mains -> brolls -> voiceovers -> bgm -> caption PNGs
    let mut ffmpeg_inputs: Vec<PathBuf> = norm_mains.iter().map(|m| m.path.clone()).collect();
    let mut broll_specs: Vec<BrollOverlaySpec> = Vec::new();
    for (idx, clip) in broll_clips.iter().enumerate() {
        let src = clip.source_url.as_deref().unwrap_or_default();
        let path = materialize_nle_source(
            src,
            work_dir.path(),
            &format!("broll_{idx}"),
            MAX_REMOTE_VIDEO_BYTES,
            "mp4",
        )
        .await?;
        let input_index = ffmpeg_inputs.len();
        ffmpeg_inputs.push(path);
        let (x_px, y_px, width_px, height_px) =
            compute_pip_geometry(width, height, clip.pip_x, clip.pip_y, clip.pip_scale);
        let start = clip.start_secs.max(0.0);
        let dur = if clip.duration_secs.is_finite() && clip.duration_secs > 0.1 {
            clip.duration_secs
        } else {
            3.0
        };
        broll_specs.push(BrollOverlaySpec {
            input_index,
            start_secs: start,
            end_secs: start + dur,
            x_px,
            y_px,
            width_px,
            height_px,
        });
    }

    let mut vo_specs: Vec<VoiceoverMixSpec> = Vec::new();
    for (idx, (clip, track_vol)) in voiceover_clips.iter().enumerate() {
        let src = clip.source_url.as_deref().unwrap_or_default();
        let path = materialize_nle_source(
            src,
            work_dir.path(),
            &format!("vo_{idx}"),
            MAX_REMOTE_AUDIO_BYTES,
            "mp3",
        )
        .await?;
        let input_index = ffmpeg_inputs.len();
        ffmpeg_inputs.push(path);
        let vol = (clip.volume.unwrap_or(1.0) * *track_vol).clamp(0.0, 2.5);
        vo_specs.push(VoiceoverMixSpec {
            input_index,
            start_secs: clip.start_secs.max(0.0),
            volume: vol,
        });
    }

    let bgm_spec = if let Some(ref bgm_url) = bgm_clip_url {
        let path = materialize_nle_source(
            bgm_url,
            work_dir.path(),
            "bgm_track",
            MAX_REMOTE_AUDIO_BYTES,
            "mp3",
        )
        .await?;
        let input_index = ffmpeg_inputs.len();
        ffmpeg_inputs.push(path);
        Some(BgmMixSpec {
            input_index,
            volume: bgm_effective_vol,
            ducking_enabled: input.ducking_enabled,
        })
    } else {
        None
    };

    // 3. Collect Canvas transparent PNG overlays + SRT cues (libass-free!)
    let mut caption_png_frames: Vec<NleCaptionOverlayFrame> = input.caption_overlays.clone();
    let mut srt_cues: Vec<(f64, f64, String)> = Vec::new();

    for frame in &input.caption_overlays {
        if let Some(ref txt) = frame.text {
            if !txt.trim().is_empty() {
                srt_cues.push((frame.start_secs, frame.end_secs, txt.clone()));
            }
        }
    }

    for clip in &caption_clips {
        let start = clip.start_secs.max(0.0);
        let end = start + clip.duration_secs.max(0.5);
        if let Some(ref txt) = clip.text {
            if !txt.trim().is_empty() {
                srt_cues.push((start, end, txt.clone()));
            }
        }
        if let Some(ref png) = clip.caption_png_data_url {
            if png.trim().starts_with("data:image/png") {
                caption_png_frames.push(NleCaptionOverlayFrame {
                    start_secs: start,
                    end_secs: end,
                    png_data_url: png.clone(),
                    text: clip.text.clone(),
                });
            }
        }
    }

    caption_png_frames.truncate(MAX_CAPTION_OVERLAYS);

    let mut caption_png_specs: Vec<CaptionPngOverlaySpec> = Vec::new();
    if input.burn_subtitles {
        for (idx, frame) in caption_png_frames.iter().enumerate() {
            let png_path = materialize_nle_source(
                &frame.png_data_url,
                work_dir.path(),
                &format!("caption_{idx}"),
                MAX_CAPTION_PNG_BYTES,
                "png",
            )
            .await?;
            let input_index = ffmpeg_inputs.len();
            ffmpeg_inputs.push(png_path);
            caption_png_specs.push(CaptionPngOverlaySpec {
                input_index,
                start_secs: frame.start_secs.max(0.0),
                end_secs: frame.end_secs.max(frame.start_secs + 0.1),
            });
        }
    }

    let main_durations: Vec<f64> = norm_mains.iter().map(|m| m.duration_secs).collect();
    let main_transitions: Vec<String> = norm_mains.iter().map(|m| m.transition.clone()).collect();
    let plan = build_nle_filtergraph(
        &main_durations,
        &main_transitions,
        main_has_audio,
        width,
        height,
        &broll_specs,
        &vo_specs,
        bgm_spec.as_ref(),
        &caption_png_specs,
    )?;

    let srt_content = build_timed_srt_content(&srt_cues);
    let temp_srt_path = if !srt_content.trim().is_empty() {
        let p = work_dir.path().join("nle_captions.srt");
        tokio::fs::write(&p, &srt_content).await?;
        Some(p)
    } else {
        None
    };

    let mux_soft_srt =
        input.burn_subtitles && caption_png_specs.is_empty() && temp_srt_path.is_some();

    let safe_filename = sanitize_download_filename(&input.title, "mp4");
    let final_mp4 = unique_output_path(&out_dir, &safe_filename);

    let mut render_args: Vec<String> = vec!["-y".to_string()];
    for path in &ffmpeg_inputs {
        render_args.push("-i".to_string());
        render_args.push(path.to_string_lossy().to_string());
    }

    let soft_srt_input_idx = if mux_soft_srt {
        if let Some(ref srt_p) = temp_srt_path {
            let idx = ffmpeg_inputs.len();
            render_args.push("-i".to_string());
            render_args.push(srt_p.to_string_lossy().to_string());
            Some(idx)
        } else {
            None
        }
    } else {
        None
    };

    if !plan.filter_complex.is_empty() {
        render_args.push("-filter_complex".to_string());
        render_args.push(plan.filter_complex.clone());
    }
    render_args.extend(["-map".to_string(), plan.video_map.clone()]);
    if let Some(ref amap) = plan.audio_map {
        render_args.extend([
            "-map".to_string(),
            amap.clone(),
            "-c:a".to_string(),
            "aac".to_string(),
            "-b:a".to_string(),
            "192k".to_string(),
        ]);
    } else {
        render_args.push("-an".to_string());
    }
    if let Some(srt_idx) = soft_srt_input_idx {
        render_args.extend([
            "-map".to_string(),
            format!("{srt_idx}:0"),
            "-c:s".to_string(),
            "mov_text".to_string(),
            "-metadata:s:s:0".to_string(),
            "language=zho".to_string(),
        ]);
    }

    render_args.extend([
        "-c:v".to_string(),
        "libx264".to_string(),
        "-preset".to_string(),
        "medium".to_string(),
        "-crf".to_string(),
        "20".to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        final_mp4.to_string_lossy().to_string(),
    ]);

    let final_out = run_ffmpeg_cmd(&ffmpeg_bin, &render_args, FFMPEG_ENCODE_TIMEOUT_SECS).await?;
    if !final_out.status.success() || !final_mp4.is_file() {
        let stderr = String::from_utf8_lossy(&final_out.stderr);
        let tail: String = stderr
            .chars()
            .rev()
            .take(400)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        return Err(AppError::Other(format!("FFmpeg 多轨 NLE 渲染失败: {tail}")));
    }

    let srt_output_path = if !srt_content.trim().is_empty() {
        let srt_dest = final_mp4.with_extension("srt");
        tokio::fs::write(&srt_dest, &srt_content).await?;
        Some(srt_dest.to_string_lossy().to_string())
    } else {
        None
    };

    if let Some(sb_id) = input
        .storyboard_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Ok(pool) = db::pool() {
            let _ = sqlx::query(
                "UPDATE nle_timelines SET export_path = ?1, updated_at = ?2 WHERE storyboard_id = ?3",
            )
            .bind(final_mp4.to_string_lossy().to_string())
            .bind(now_ms())
            .bind(sb_id)
            .execute(&pool)
            .await;
        }
    }

    let meta = tokio::fs::metadata(&final_mp4).await?;
    let caption_mode = if !caption_png_specs.is_empty() {
        "canvas_png"
    } else if soft_srt_input_idx.is_some() {
        "mov_text"
    } else if srt_output_path.is_some() {
        "srt_only"
    } else {
        "none"
    }
    .to_string();

    Ok(RenderNleTimelineResult {
        output_path: final_mp4.to_string_lossy().to_string(),
        srt_path: srt_output_path,
        duration_secs: plan.total_duration,
        file_size_bytes: meta.len(),
        width,
        height,
        main_clip_count: norm_mains.len(),
        broll_count: broll_specs.len(),
        voiceover_count: vo_specs.len(),
        has_bgm: bgm_spec.is_some(),
        ducking_applied: plan.ducking_applied,
        caption_mode,
    })
}

#[tauri::command]
pub async fn submit_lipsync_job(input: LipSyncJobInput) -> AppResult<LipSyncJobResult> {
    if input.portrait_or_video_url.trim().is_empty() {
        return Err(AppError::InvalidInput("人像或源视频 URL 不能为空".into()));
    }
    if input.audio_url.trim().is_empty() {
        return Err(AppError::InvalidInput("驱动音频 URL 不能为空".into()));
    }

    // Validate media sources if they are remote HTTP(S) URLs
    for media_url in [input.portrait_or_video_url.trim(), input.audio_url.trim()] {
        if media_url.starts_with("http://") || media_url.starts_with("https://") {
            let _ = validate_remote_url_ssrf(media_url, false).await?;
        }
    }

    let pool = db::pool()?;
    let (base_or_endpoint, api_key) = if let Some(provider_id) = input
        .provider
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Ok(resolved) =
            resolve_media_provider(&pool, provider_id, input.endpoint_url.as_deref()).await
        {
            (
                input
                    .endpoint_url
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .unwrap_or(resolved.base_url),
                Some(resolved.api_key),
            )
        } else {
            let key = crate::commands::settings::get_api_key_from_pool(&pool, provider_id)
                .await?
                .map(|k| normalize_openai_api_key(&k))
                .filter(|k| !k.is_empty());
            let ep = input
                .endpoint_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AppError::InvalidInput("未解析到服务地址，请提供唇形同步中转端点 URL".into())
                })?;
            (normalize_media_base_url(ep)?, key)
        }
    } else {
        let ep = input
            .endpoint_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::InvalidInput(
                    "请配置唇形同步中转端点 URL，或选择已配置的 Provider".into(),
                )
            })?;
        (ep.to_string(), None)
    };

    let mut effective_prompt = input
        .prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    if effective_prompt.is_none() {
        if let Some(cast_id) = input
            .cast_profile_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let anchor: Option<String> = sqlx::query_scalar(
                "SELECT prompt_anchor FROM director_cast_profiles WHERE id = ?1",
            )
            .bind(cast_id)
            .fetch_optional(&pool)
            .await
            .ok()
            .flatten();
            effective_prompt = anchor
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
        }
    }

    let (endpoint, payload) = build_lipsync_request(
        &input.adapter,
        &base_or_endpoint,
        input.model.as_deref(),
        input.portrait_or_video_url.trim(),
        input.audio_url.trim(),
        effective_prompt.as_deref(),
        input.resolution.as_deref(),
    )?;

    let validated_endpoint = validate_remote_url_ssrf(&endpoint, true).await?;
    let client = build_http_client()?;
    let mut req = client.post(validated_endpoint.clone()).json(&payload);
    if let Some(ref key) = api_key {
        req = req.bearer_auth(key);
    }

    let resp = req.send().await.map_err(|e| {
        let msg = format!("提交唇形同步任务失败: {e}");
        AppError::Other(match api_key.as_deref() {
            Some(k) => sanitize_error(&msg, k),
            None => msg,
        })
    })?;

    let status_code = resp.status();
    let body_text = resp.text().await.unwrap_or_default();
    let body: Value = serde_json::from_str(&body_text).unwrap_or_else(|_| json!({ "raw": body_text }));

    if !status_code.is_success() {
        let err_msg = extract_remote_error_message(&body, Some(status_code.as_u16()));
        return Err(AppError::Other(match api_key.as_deref() {
            Some(k) => sanitize_error(&err_msg, k),
            None => err_msg,
        }));
    }

    let job_id = ["/task_id", "/id", "/data/task_id", "/data/id", "/job_id"]
        .iter()
        .find_map(|ptr| body.pointer(ptr).and_then(Value::as_str))
        .map(ToString::to_string)
        .unwrap_or_else(|| format!("lipsync_{}", Uuid::new_v4().simple()));

    let output_video_url = [
        "/video_url",
        "/output_url",
        "/data/video_url",
        "/data/output/video_url",
        "/data/0/url",
    ]
    .iter()
    .find_map(|ptr| body.pointer(ptr).and_then(Value::as_str))
    .map(ToString::to_string);

    let status = if output_video_url.is_some() {
        "succeeded".to_string()
    } else {
        ["/status", "/data/status"]
            .iter()
            .find_map(|ptr| body.pointer(ptr).and_then(Value::as_str))
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_else(|| "queued".to_string())
    };

    Ok(LipSyncJobResult {
        job_id,
        adapter: input.adapter.trim().to_ascii_lowercase(),
        status,
        endpoint_used: validated_endpoint.to_string(),
        output_video_url,
        message: body
            .pointer("/message")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        created_at: now_ms(),
    })
}

// ── Unit Tests ──────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn setup_test_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        crate::db::apply_migrations(&pool).await.unwrap();
        pool
    }

    #[test]
    fn computes_even_pip_geometry_clamped_to_canvas() {
        let (x, y, w, h) = compute_pip_geometry(1920, 1080, Some(0.66), Some(0.06), Some(0.28));
        assert_eq!(w % 2, 0);
        assert_eq!(h % 2, 0);
        assert!(x + w <= 1920);
        assert!(y + h <= 1080);

        // Edge clamp when pip_x / pip_y are 1.0
        let (ex, ey, ew, eh) = compute_pip_geometry(1280, 720, Some(1.0), Some(1.0), Some(0.3));
        assert_eq!(ex + ew, 1280);
        assert_eq!(ey + eh, 720);
    }

    #[test]
    fn builds_multitrack_nle_filtergraph_with_broll_vo_ducking_and_canvas_png_captions() {
        let plan = build_nle_filtergraph(
            &[5.0, 6.0],
            &["cut".to_string(), "fade".to_string()],
            true,
            1920,
            1080,
            &[BrollOverlaySpec {
                input_index: 2,
                start_secs: 1.5,
                end_secs: 4.5,
                x_px: 1260,
                y_px: 64,
                width_px: 536,
                height_px: 302,
            }],
            &[
                VoiceoverMixSpec {
                    input_index: 3,
                    start_secs: 0.5,
                    volume: 1.1,
                },
                VoiceoverMixSpec {
                    input_index: 4,
                    start_secs: 5.2,
                    volume: 0.95,
                },
            ],
            Some(&BgmMixSpec {
                input_index: 5,
                volume: 0.28,
                ducking_enabled: true,
            }),
            &[
                CaptionPngOverlaySpec {
                    input_index: 6,
                    start_secs: 0.5,
                    end_secs: 3.5,
                },
                CaptionPngOverlaySpec {
                    input_index: 7,
                    start_secs: 5.2,
                    end_secs: 8.8,
                },
            ],
        )
        .unwrap();

        assert_eq!(plan.video_map, "[vout]");
        assert_eq!(plan.audio_map.as_deref(), Some("[aout]"));
        assert!(plan.ducking_applied);
        assert!((plan.total_duration - 10.65).abs() < 0.01);

        // Main xfade + B-roll PiP + libass-free PNG caption overlays
        assert!(plan.filter_complex.contains("xfade=transition=fade:duration=0.350"));
        assert!(plan
            .filter_complex
            .contains("overlay=x=1260:y=64:enable='between(t,1.500,4.500)':eof_action=pass"));
        assert!(plan
            .filter_complex
            .contains("[6:v]scale=1920:1080:flags=lanczos,format=rgba[cap_p0]"));
        assert!(plan
            .filter_complex
            .contains("overlay=0:0:enable='between(t,0.500,3.500)':eof_action=pass"));
        assert!(plan
            .filter_complex
            .contains("overlay=0:0:enable='between(t,5.200,8.800)':eof_action=pass"));
        // Zero libass subtitles filter dependency!
        assert!(!plan.filter_complex.contains("subtitles="));

        // Voiceover adelay + multi-role mix + BGM sidechaincompress auto-ducking
        assert!(plan.filter_complex.contains("adelay=500|500"));
        assert!(plan.filter_complex.contains("adelay=5200|5200"));
        assert!(plan.filter_complex.contains("sidechaincompress=threshold=0.03:ratio=6"));
    }

    #[test]
    fn builds_nle_filtergraph_without_ducking_when_disabled_or_no_speech() {
        let plan = build_nle_filtergraph(
            &[4.0, 4.0],
            &["cut".to_string(), "cut".to_string()],
            false,
            1280,
            720,
            &[],
            &[],
            Some(&BgmMixSpec {
                input_index: 2,
                volume: 0.3,
                ducking_enabled: true,
            }),
            &[],
        )
        .unwrap();

        assert!(!plan.ducking_applied);
        assert!(plan.filter_complex.contains("concat=n=2:v=1:a=0[vbase]"));
        assert!(plan.filter_complex.contains("aloop=loop=-1"));
        assert!(!plan.filter_complex.contains("sidechaincompress"));
    }

    #[test]
    fn builds_timed_srt_content_sorted_by_start() {
        let srt = build_timed_srt_content(&[
            (4.0, 7.5, "第二句台词".to_string()),
            (0.5, 3.2, "第一句开场".to_string()),
        ]);
        assert!(srt.starts_with("1\n00:00:00,500 --> 00:00:03,200\n第一句开场"));
        assert!(srt.contains("2\n00:00:04,000 --> 00:00:07,500\n第二句台词"));
    }

    #[test]
    fn builds_pluggable_lipsync_request_for_adapters() {
        let (ep, body) = build_lipsync_request(
            "kling",
            "https://relay.example.com/v1",
            None,
            "https://cdn.example.com/hero.mp4",
            "https://cdn.example.com/vo.mp3",
            Some("自然口型微笑"),
            Some("1080p"),
        )
        .unwrap();
        assert_eq!(ep, "https://relay.example.com/v1/videos/lipsync");
        assert_eq!(body["model"], "kling-lipsync-v1");
        assert_eq!(body["audio_url"], "https://cdn.example.com/vo.mp3");

        let err = build_lipsync_request(
            "unknown_vendor",
            "https://relay.example.com/v1",
            None,
            "https://cdn.example.com/hero.mp4",
            "https://cdn.example.com/vo.mp3",
            None,
            None,
        );
        assert!(err.is_err());
    }

    #[tokio::test]
    async fn cast_profile_and_nle_timeline_crud_roundtrip() {
        let pool = setup_test_pool().await;

        let created = upsert_cast_profile_in_pool(
            &pool,
            CastProfileInput {
                id: None,
                name: "林岚".to_string(),
                role_tag: "protagonist".to_string(),
                prompt_anchor: "28岁东亚女性，干练短发，米白色风衣".to_string(),
                reference_images: vec!["https://cdn.example.com/linlan-front.png".to_string()],
                voice_id: Some("female-shaonv".to_string()),
                voice_model: Some("speech-02-hd".to_string()),
                style_seed: Some(20260412),
            },
        )
        .await
        .unwrap();

        let list = list_cast_profiles_in_pool(&pool).await.unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "林岚");
        assert_eq!(list[0].style_seed, Some(20260412));

        let saved_tl = save_nle_timeline_in_pool(
            &pool,
            SaveNleTimelineInput {
                id: None,
                storyboard_id: "sb_demo_01".to_string(),
                tracks: vec![NleTrack {
                    id: "trk_v1".to_string(),
                    kind: "video".to_string(),
                    name: "主视频轨".to_string(),
                    muted: false,
                    volume: 1.0,
                    clips: vec![NleClip {
                        id: "clip_1".to_string(),
                        track_kind: "video".to_string(),
                        label: "开场空镜".to_string(),
                        source_url: Some("https://cdn.example.com/s1.mp4".to_string()),
                        start_secs: 0.0,
                        duration_secs: 5.0,
                        trim_start_secs: None,
                        trim_end_secs: None,
                        speed: Some(1.0),
                        volume: Some(1.0),
                        transition: Some("fade".to_string()),
                        cast_profile_id: Some(created.id.clone()),
                        text: None,
                        pip_x: None,
                        pip_y: None,
                        pip_scale: None,
                        caption_png_data_url: None,
                    }],
                }],
                bgm_url: Some("https://cdn.example.com/bgm.mp3".to_string()),
                bgm_volume: 0.22,
                ducking_enabled: true,
                caption_style: Some(NleCaptionStyle {
                    preset: "karaoke".to_string(),
                    font_size: 48,
                    primary_color: "#FFFFFF".to_string(),
                    accent_color: "#F59E0B".to_string(),
                    position_y: 0.84,
                }),
                export_path: None,
            },
        )
        .await
        .unwrap();

        let fetched = get_nle_timeline_in_pool(&pool, "sb_demo_01")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(fetched.id, saved_tl.id);
        assert_eq!(fetched.tracks.len(), 1);
        assert_eq!(fetched.caption_style.preset, "karaoke");
        assert!(fetched.ducking_enabled);

        delete_cast_profile_in_pool(&pool, &created.id).await.unwrap();
        assert!(list_cast_profiles_in_pool(&pool).await.unwrap().is_empty());
    }
}
