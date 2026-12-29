use std::sync::OnceLock;

use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::SqlitePool;
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};

static POOL: OnceLock<SqlitePool> = OnceLock::new();

pub async fn init(app: &AppHandle) -> AppResult<SqlitePool> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Other(format!("app_data_dir: {e}")))?;
    std::fs::create_dir_all(&dir)?;

    let db_path = dir.join("claw.db");
    let url = format!("sqlite://{}?mode=rwc", db_path.display());

    let opts: SqliteConnectOptions = url
        .parse::<SqliteConnectOptions>()
        .map_err(|e| AppError::Other(format!("sqlite url: {e}")))?
        .create_if_missing(true)
        .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
        .busy_timeout(std::time::Duration::from_secs(5));

    let pool = SqlitePoolOptions::new()
        .max_connections(5)
        .connect_with(opts)
        .await?;

    tighten_db_file_permissions(&db_path);

    POOL.set(pool.clone())
        .map_err(|_| AppError::Other("db pool already initialized".into()))?;

    Ok(pool)
}

#[cfg(unix)]
pub(crate) fn tighten_db_file_permissions(db_path: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;

    let mut targets = vec![db_path.to_path_buf()];
    if let Some(name) = db_path.file_name().and_then(|n| n.to_str()) {
        if let Some(parent) = db_path.parent() {
            targets.push(parent.join(format!("{name}-wal")));
            targets.push(parent.join(format!("{name}-shm")));
        }
    }

    for path in targets {
        if !path.exists() {
            continue;
        }
        if let Err(err) = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)) {
            log::warn!(
                "failed to tighten sqlite permissions to 0600 for {}: {err}",
                path.display()
            );
        }
    }
}

#[cfg(not(unix))]
pub(crate) fn tighten_db_file_permissions(_db_path: &std::path::Path) {}

pub fn pool() -> AppResult<SqlitePool> {
    POOL.get()
        .cloned()
        .ok_or_else(|| AppError::Other("db pool not ready".into()))
}

#[cfg(test)]
pub fn set_test_pool(pool: SqlitePool) {
    let _ = POOL.set(pool);
}
