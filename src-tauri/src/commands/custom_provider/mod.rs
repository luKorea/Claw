mod chat;
mod models;
mod parser;
mod probe;
mod types;

#[cfg(test)]
mod tests;

use tauri::ipc::Channel;

use crate::commands::minimax::MiniMaxStreamEvent;
use crate::db;
use crate::error::{AppError, AppResult};

#[cfg(test)]
pub use chat::{is_custom_stream_cancelled, register_custom_stream};
#[allow(unused_imports)]
pub use chat::{clear_custom_stream, mark_custom_stream_cancelled};
#[allow(unused_imports)]
pub use models::parse_custom_model_ids;
#[allow(unused_imports)]
pub use types::{
    validate_custom_base_url, CustomProviderChatTestInput, CustomProviderChatTestResult,
    CustomProviderConfig, CustomProviderConfigInput, CustomProviderConfigPatch,
    CustomProviderModelsInput, CustomProviderProtocol, CustomProviderStreamInput,
    CustomProviderStreamMode,
};

#[tauri::command]
pub async fn stream_custom_provider(
    input: CustomProviderStreamInput,
    on_event: Channel<MiniMaxStreamEvent>,
) -> AppResult<()> {
    chat::stream_custom_provider_exec(input, on_event).await
}

#[tauri::command]
pub async fn cancel_custom_provider_stream(request_id: String) -> AppResult<()> {
    mark_custom_stream_cancelled(&request_id)
}

#[tauri::command]
pub async fn test_custom_provider_chat(
    input: CustomProviderChatTestInput,
) -> AppResult<CustomProviderChatTestResult> {
    probe::test_custom_provider_chat_inner(&input)
        .await
        .map_err(|err| AppError::Other(types::sanitize_error(&err.to_string(), &input.api_key)))
}

#[tauri::command]
pub async fn list_custom_providers() -> AppResult<Vec<CustomProviderConfig>> {
    let pool = db::pool()?;
    models::list_custom_providers_from_pool(&pool).await
}

#[tauri::command]
pub async fn create_custom_provider(
    input: CustomProviderConfigInput,
) -> AppResult<CustomProviderConfig> {
    let pool = db::pool()?;
    let config = models::config_from_input(input);
    models::upsert_custom_provider(&pool, &config).await?;
    Ok(config)
}

#[tauri::command]
pub async fn update_custom_provider(
    id: String,
    patch: CustomProviderConfigPatch,
) -> AppResult<CustomProviderConfig> {
    let pool = db::pool()?;
    let current = models::get_custom_provider_from_pool(&pool, &id)
        .await?
        .ok_or_else(|| AppError::NotFound("自定义 Provider 不存在".to_string()))?;
    let next = models::apply_config_patch(current, patch);
    models::upsert_custom_provider(&pool, &next).await?;
    Ok(next)
}

#[tauri::command]
pub async fn delete_custom_provider(id: String) -> AppResult<()> {
    let pool = db::pool()?;
    models::delete_custom_provider_from_pool(&pool, &id).await
}

#[tauri::command]
pub async fn list_custom_provider_models(
    input: CustomProviderModelsInput,
) -> AppResult<Vec<String>> {
    models::list_custom_provider_models_inner(&input)
        .await
        .map_err(|err| AppError::Other(types::sanitize_error(&err.to_string(), &input.api_key)))
}
