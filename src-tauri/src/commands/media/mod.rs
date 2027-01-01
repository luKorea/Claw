pub mod ffmpeg_stitch;
mod image;
pub mod nle_timeline;
mod storage;
mod types;
mod video;
mod video_protocol;

#[cfg(test)]
mod tests;

use crate::db;
use crate::error::{AppError, AppResult};

#[allow(unused_imports)]
pub(crate) use image::{build_openai_image_edits_multipart, OpenAiImageEditMultipart};
#[allow(unused_imports)]
pub use image::{
    is_minimax_image_target, map_openai_image_size, normalize_minimax_aspect_ratio,
    parse_minimax_image_outputs, parse_openai_image_outputs,
};
#[allow(unused_imports)]
pub use storage::{
    decode_base64, decode_data_url, delete_media_generation_from_pool, extension_for_mime,
    get_media_generation_by_id, insert_media_generation, list_media_generations_from_pool,
    sanitize_download_filename, save_media_to_dir, update_media_generation_state,
};
#[allow(unused_imports)]
pub use types::{
    normalize_media_base_url, resolve_media_provider, GenerateImageInput, GenerateVideoInput,
    MediaGeneration, ResolvedMediaProvider, VideoPollOutcome, VideoSubmitOutcome,
};
#[allow(unused_imports)]
pub use ffmpeg_stitch::{
    detect_ffmpeg_status, extract_video_last_frame, stitch_storyboard_video, FfmpegStatus,
    StitchShotInput, StitchStoryboardInput, StitchStoryboardResult,
};
#[allow(unused_imports)]
pub use nle_timeline::{
    delete_cast_profile, get_nle_timeline, list_cast_profiles, render_nle_timeline,
    save_nle_timeline, submit_lipsync_job, upsert_cast_profile, CastProfile, CastProfileInput,
    LipSyncJobInput, LipSyncJobResult, NleCaptionOverlayFrame, NleCaptionStyle, NleClip,
    NleTimeline, NleTrack, RenderNleTimelineInput, RenderNleTimelineResult, SaveNleTimelineInput,
};
#[allow(unused_imports)]
pub use video_protocol::{
    is_minimax_video_target, is_missing_video_route_error, is_wan3_video_model,
    map_video_aspect_to_size, map_video_size_for_model, map_wan3_video_size,
    normalize_minimax_duration, normalize_minimax_resolution, normalize_video_duration_for_target,
    parse_video_poll_response, parse_video_submit_response, record_video_route_error,
    should_try_next_video_endpoint,
};

#[tauri::command]
pub async fn list_media_generations(
    kind: Option<String>,
    limit: Option<i64>,
) -> AppResult<Vec<MediaGeneration>> {
    let pool = db::pool()?;
    list_media_generations_from_pool(&pool, kind.as_deref(), limit).await
}

#[tauri::command]
pub async fn generate_image(input: GenerateImageInput) -> AppResult<MediaGeneration> {
    image::generate_image_exec(input).await
}

#[tauri::command]
pub async fn generate_video(input: GenerateVideoInput) -> AppResult<MediaGeneration> {
    video::generate_video_exec(input).await
}

#[tauri::command]
pub async fn poll_video_generation(id: String) -> AppResult<MediaGeneration> {
    video::poll_video_generation_exec(id).await
}

#[tauri::command]
pub async fn delete_media_generation(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    delete_media_generation_from_pool(&pool, &id).await
}

#[tauri::command]
pub async fn save_media_to_disk(url_or_data: String, suggested_name: String) -> AppResult<String> {
    let target_dir = dirs::download_dir()
        .or_else(dirs::home_dir)
        .ok_or_else(|| AppError::Other("无法定位本机 Downloads 目录".to_string()))?;
    save_media_to_dir(&target_dir, &url_or_data, &suggested_name).await
}
