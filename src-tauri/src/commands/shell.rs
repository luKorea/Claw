use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::oneshot;

use crate::error::{AppError, AppResult};
use crate::util::{enriched_path, Utf8StreamDecoder};

const DEFAULT_TIMEOUT_SECS: u64 = 120;
const MAX_TIMEOUT_SECS: u64 = 600;
const MAX_STREAM_CAPTURE_BYTES: usize = 512 * 1024;

static SHELL_CANCEL_MAP: OnceLock<Mutex<HashMap<String, oneshot::Sender<()>>>> = OnceLock::new();

fn cancel_map() -> &'static Mutex<HashMap<String, oneshot::Sender<()>>> {
    SHELL_CANCEL_MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunShellInput {
    pub run_id: String,
    pub command: String,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellOutputEvent {
    pub run_id: String,
    pub stream: String,
    pub chunk: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellExecResult {
    pub run_id: String,
    pub command: String,
    pub cwd: String,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u64,
    pub timed_out: bool,
    pub cancelled: bool,
}

fn resolve_cwd(cwd: Option<&str>) -> AppResult<PathBuf> {
    if let Some(raw) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
        let expanded = if raw == "~" {
            dirs::home_dir().unwrap_or_else(|| PathBuf::from(raw))
        } else if let Some(rest) = raw.strip_prefix("~/") {
            dirs::home_dir()
                .map(|h| h.join(rest))
                .unwrap_or_else(|| PathBuf::from(raw))
        } else {
            PathBuf::from(raw)
        };
        if !expanded.exists() || !expanded.is_dir() {
            return Err(AppError::InvalidInput(format!(
                "工作目录不存在或不是目录: {}",
                expanded.display()
            )));
        }
        return Ok(expanded.canonicalize().unwrap_or(expanded));
    }

    dirs::home_dir()
        .or_else(|| std::env::current_dir().ok())
        .ok_or_else(|| AppError::Other("无法确定默认工作目录".into()))
}

#[cfg(unix)]
fn resolve_unix_shell() -> String {
    if let Ok(shell) = std::env::var("SHELL") {
        let trimmed = shell.trim();
        if !trimmed.is_empty() && std::path::Path::new(trimmed).is_file() {
            return trimmed.to_string();
        }
    }
    "/bin/sh".to_string()
}

#[cfg(unix)]
async fn terminate_process_group(pid: Option<u32>, child: &mut tokio::process::Child) {
    extern "C" {
        fn killpg(pgrp: i32, sig: i32) -> i32;
    }
    const SIGTERM: i32 = 15;
    const SIGKILL: i32 = 9;

    if let Some(raw_pid) = pid {
        if let Ok(pgid) = i32::try_from(raw_pid) {
            if pgid > 0 {
                // SAFETY: `pgid` is the positive process group ID created by `.process_group(0)`.
                unsafe {
                    killpg(pgid, SIGTERM);
                }
                let _ = tokio::time::timeout(Duration::from_millis(80), child.wait()).await;
                // SAFETY: Force-kill any remaining descendants in the dedicated process group.
                unsafe {
                    killpg(pgid, SIGKILL);
                }
            }
        }
    }
    let _ = child.kill().await;
    let _ = child.wait().await;
}

#[cfg(not(unix))]
async fn terminate_process_group(_pid: Option<u32>, child: &mut tokio::process::Child) {
    let _ = child.kill().await;
    let _ = child.wait().await;
}

fn build_shell_command(command: &str, cwd: &PathBuf) -> Command {
    #[cfg(unix)]
    let mut cmd = {
        let shell = resolve_unix_shell();
        let mut c = Command::new(shell);
        c.arg("-lc").arg(command);
        c.process_group(0);
        c
    };

    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("cmd");
        crate::util::configure_no_window_tokio(&mut c);
        c.arg("/C").arg(command);
        c
    };

    cmd.current_dir(cwd)
        .env("PATH", enriched_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    cmd
}

fn register_cancel(run_id: &str) -> oneshot::Receiver<()> {
    let (tx, rx) = oneshot::channel();
    if let Ok(mut guard) = cancel_map().lock() {
        guard.insert(run_id.to_string(), tx);
    }
    rx
}

fn clear_cancel(run_id: &str) {
    if let Ok(mut guard) = cancel_map().lock() {
        guard.remove(run_id);
    }
}

pub fn trigger_cancel(run_id: &str) -> bool {
    let sender = cancel_map()
        .lock()
        .ok()
        .and_then(|mut guard| guard.remove(run_id));
    if let Some(tx) = sender {
        tx.send(()).is_ok()
    } else {
        false
    }
}

fn append_bounded(acc: &mut String, chunk: &str, truncated: &mut bool) {
    if acc.len() >= MAX_STREAM_CAPTURE_BYTES {
        *truncated = true;
        return;
    }
    let remaining = MAX_STREAM_CAPTURE_BYTES - acc.len();
    if chunk.len() <= remaining {
        acc.push_str(chunk);
    } else {
        let mut cut = remaining;
        while cut > 0 && !chunk.is_char_boundary(cut) {
            cut -= 1;
        }
        acc.push_str(&chunk[..cut]);
        *truncated = true;
    }
}

pub(crate) async fn run_shell_core<F>(input: RunShellInput, emit: F) -> AppResult<ShellExecResult>
where
    F: Fn(ShellOutputEvent) + Send + Sync + 'static,
{
    let trimmed_cmd = input.command.trim();
    if trimmed_cmd.is_empty() {
        return Err(AppError::InvalidInput("执行命令不能为空".into()));
    }
    if input.run_id.trim().is_empty() {
        return Err(AppError::InvalidInput("runId 不能为空".into()));
    }

    let cwd_path = resolve_cwd(input.cwd.as_deref())?;
    let cwd_str = cwd_path.to_string_lossy().to_string();
    let timeout_secs = input
        .timeout_secs
        .unwrap_or(DEFAULT_TIMEOUT_SECS)
        .clamp(1, MAX_TIMEOUT_SECS);

    let mut child = build_shell_command(trimmed_cmd, &cwd_path)
        .spawn()
        .map_err(|e| AppError::Other(format!("启动 Shell 失败: {e}")))?;

    let child_pid = child.id();
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let mut cancel_rx = register_cancel(&input.run_id);

    let emit = std::sync::Arc::new(emit);
    let run_id_out = input.run_id.clone();
    let emit_out = emit.clone();
    let stdout_task = tokio::spawn(async move {
        let mut acc = String::new();
        let mut truncated = false;
        let mut decoder = Utf8StreamDecoder::new();
        if let Some(mut pipe) = stdout_pipe {
            let mut buf = [0u8; 4096];
            loop {
                match pipe.read(&mut buf).await {
                    Ok(0) => break,
                    Ok(n) => {
                        let chunk = decoder.push(&buf[..n]);
                        if !chunk.is_empty() {
                            append_bounded(&mut acc, &chunk, &mut truncated);
                            emit_out(ShellOutputEvent {
                                run_id: run_id_out.clone(),
                                stream: "stdout".to_string(),
                                chunk,
                            });
                        }
                    }
                    Err(_) => break,
                }
            }
            let tail = decoder.finish();
            if !tail.is_empty() {
                append_bounded(&mut acc, &tail, &mut truncated);
                emit_out(ShellOutputEvent {
                    run_id: run_id_out.clone(),
                    stream: "stdout".to_string(),
                    chunk: tail,
                });
            }
        }
        if truncated {
            acc.push_str("\n...[stdout truncated]");
        }
        acc
    });

    let run_id_err = input.run_id.clone();
    let emit_err = emit.clone();
    let stderr_task = tokio::spawn(async move {
        let mut acc = String::new();
        let mut truncated = false;
        let mut decoder = Utf8StreamDecoder::new();
        if let Some(mut pipe) = stderr_pipe {
            let mut buf = [0u8; 4096];
            loop {
                match pipe.read(&mut buf).await {
                    Ok(0) => break,
                    Ok(n) => {
                        let chunk = decoder.push(&buf[..n]);
                        if !chunk.is_empty() {
                            append_bounded(&mut acc, &chunk, &mut truncated);
                            emit_err(ShellOutputEvent {
                                run_id: run_id_err.clone(),
                                stream: "stderr".to_string(),
                                chunk,
                            });
                        }
                    }
                    Err(_) => break,
                }
            }
            let tail = decoder.finish();
            if !tail.is_empty() {
                append_bounded(&mut acc, &tail, &mut truncated);
                emit_err(ShellOutputEvent {
                    run_id: run_id_err.clone(),
                    stream: "stderr".to_string(),
                    chunk: tail,
                });
            }
        }
        if truncated {
            acc.push_str("\n...[stderr truncated]");
        }
        acc
    });

    let started = Instant::now();
    let mut timed_out = false;
    let mut cancelled = false;
    let mut exit_code: Option<i32> = None;

    tokio::select! {
        status_res = child.wait() => {
            if let Ok(status) = status_res {
                exit_code = status.code();
            }
        }
        _ = tokio::time::sleep(Duration::from_secs(timeout_secs)) => {
            timed_out = true;
            terminate_process_group(child_pid, &mut child).await;
            emit(ShellOutputEvent {
                run_id: input.run_id.clone(),
                stream: "system".to_string(),
                chunk: format!("\n[Command timed out after {timeout_secs}s]\n"),
            });
        }
        _ = &mut cancel_rx => {
            cancelled = true;
            terminate_process_group(child_pid, &mut child).await;
            emit(ShellOutputEvent {
                run_id: input.run_id.clone(),
                stream: "system".to_string(),
                chunk: "\n[Command cancelled by user]\n".to_string(),
            });
        }
    }

    clear_cancel(&input.run_id);

    let stdout = tokio::time::timeout(Duration::from_secs(2), stdout_task)
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or_default();
    let stderr = tokio::time::timeout(Duration::from_secs(2), stderr_task)
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or_default();

    Ok(ShellExecResult {
        run_id: input.run_id,
        command: input.command,
        cwd: cwd_str,
        exit_code,
        stdout,
        stderr,
        duration_ms: started.elapsed().as_millis() as u64,
        timed_out,
        cancelled,
    })
}

#[tauri::command]
pub async fn run_shell_command(
    app: AppHandle,
    input: RunShellInput,
) -> AppResult<ShellExecResult> {
    run_shell_core(input, move |event| {
        let _ = app.emit("shell-output", &event);
    })
    .await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn cancel_shell_command(run_id: String) -> AppResult<bool> {
    Ok(trigger_cancel(&run_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[tokio::test]
    async fn run_shell_core_streams_stdout_and_captures_exit_code() {
        let dir = tempfile::tempdir().unwrap();
        let events = Arc::new(Mutex::new(Vec::<ShellOutputEvent>::new()));
        let events_clone = events.clone();

        let res = run_shell_core(
            RunShellInput {
                run_id: "shell_test_echo".to_string(),
                command: "echo claw-hello".to_string(),
                cwd: Some(dir.path().to_string_lossy().to_string()),
                timeout_secs: Some(10),
            },
            move |ev| {
                events_clone.lock().unwrap().push(ev);
            },
        )
        .await
        .unwrap();

        assert_eq!(res.exit_code, Some(0));
        assert!(res.stdout.contains("claw-hello"));
        assert!(!res.timed_out);
        assert!(!res.cancelled);
        assert!(events
            .lock()
            .unwrap()
            .iter()
            .any(|e| e.stream == "stdout" && e.chunk.contains("claw-hello")));
    }

    #[tokio::test]
    async fn run_shell_core_supports_cancellation_and_cleans_process_group() {
        let dir = tempfile::tempdir().unwrap();
        let run_id = "shell_test_cancel".to_string();
        let cancel_id = run_id.clone();

        let handle = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(120)).await;
            trigger_cancel(&cancel_id)
        });

        let started = Instant::now();
        let res = run_shell_core(
            RunShellInput {
                run_id,
                command: "sleep 10 & wait".to_string(),
                cwd: Some(dir.path().to_string_lossy().to_string()),
                timeout_secs: Some(15),
            },
            |_| {},
        )
        .await
        .unwrap();

        let signalled = handle.await.unwrap();
        assert!(signalled);
        assert!(res.cancelled);
        assert!(!res.timed_out);
        // Should finish promptly instead of hanging on grandchild sleep 10 holding stdout open
        assert!(started.elapsed() < Duration::from_secs(4));
    }
}
