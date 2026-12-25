use std::sync::atomic::{AtomicBool, Ordering};

use tauri::webview::WebviewWindow;
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};

#[cfg(desktop)]
use tauri_plugin_updater::UpdaterExt;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const GIT_SHA: &str = env!("GIT_SHA");
const GIT_DIRTY: &str = env!("GIT_DIRTY");

static LAUNCH_CHECKED: AtomicBool = AtomicBool::new(false);

pub fn version() -> &'static str {
    VERSION
}

pub fn build_label() -> String {
    let sha = short_sha(GIT_SHA);
    if is_dirty() {
        format!("{sha}*")
    } else {
        sha.to_string()
    }
}

#[cfg(test)]
pub fn github_repo(remote: &str) -> Option<(String, String)> {
    let trimmed = remote.trim().trim_end_matches(".git");
    let path = if let Some(rest) = trimmed.strip_prefix("git@github.com:") {
        rest
    } else if let Some(rest) = trimmed.strip_prefix("ssh://git@github.com/") {
        rest
    } else if let Some(rest) = trimmed.strip_prefix("https://github.com/") {
        rest
    } else if let Some(rest) = trimmed.strip_prefix("http://github.com/") {
        rest
    } else {
        return None;
    };
    let mut parts = path.split('/');
    let owner = parts.next()?.trim();
    let repo = parts.next()?.trim();
    if owner.is_empty() || repo.is_empty() {
        return None;
    }
    Some((owner.to_string(), repo.to_string()))
}

fn short_sha(sha: &str) -> &str {
    if sha.len() >= 7 {
        &sha[..7]
    } else {
        sha
    }
}

fn is_dirty() -> bool {
    GIT_DIRTY == "1"
}

fn show_message(app: &AppHandle, window: &WebviewWindow, message: impl Into<String>) {
    app.dialog()
        .message(message.into())
        .kind(MessageDialogKind::Info)
        .title("MD File Reader")
        .parent(window)
        .blocking_show();
}

fn confirm_install(app: &AppHandle, window: &WebviewWindow, message: impl Into<String>) -> bool {
    let result = app
        .dialog()
        .message(message.into())
        .kind(MessageDialogKind::Info)
        .title("MD File Reader")
        .parent(window)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Install".into(),
            "Later".into(),
        ))
        .blocking_show_with_result();
    match result {
        MessageDialogResult::Ok => true,
        MessageDialogResult::Custom(label) if label == "Install" => true,
        _ => false,
    }
}

fn update_notes(body: Option<&str>) -> String {
    let notes = body.unwrap_or("").trim();
    if notes.is_empty() {
        String::new()
    } else {
        format!("\n\n{notes}")
    }
}

#[tauri::command]
pub async fn check_for_update(
    app: AppHandle,
    window: WebviewWindow,
    silent: Option<bool>,
) -> Result<(), String> {
    let silent = silent.unwrap_or(false);
    if silent && LAUNCH_CHECKED.swap(true, Ordering::SeqCst) {
        return Ok(());
    }

    #[cfg(not(desktop))]
    {
        if !silent {
            show_message(
                &app,
                &window,
                format!(
                    "This build is {VERSION} ({sha}). Automatic updates are available on desktop installs.",
                    sha = build_label()
                ),
            );
        }
        return Ok(());
    }

    #[cfg(desktop)]
    {
        check_desktop_update(app, window, silent).await
    }
}

#[cfg(desktop)]
async fn check_desktop_update(
    app: AppHandle,
    window: WebviewWindow,
    silent: bool,
) -> Result<(), String> {
    let updater = match app.updater() {
        Ok(updater) => updater,
        Err(err) => {
            if !silent {
                show_message(
                    &app,
                    &window,
                    format!(
                        "This build is {VERSION} ({sha}). It cannot check for updates yet.\n\n{err}",
                        sha = build_label()
                    ),
                );
            }
            return Ok(());
        }
    };

    match updater.check().await {
        Ok(Some(update)) => {
            let notes = update_notes(update.body.as_deref());
            let message = format!(
                "MD File Reader {next} is available.\n\nThis install is {VERSION} ({sha}).{notes}\n\nInstall the update and relaunch?",
                next = update.version,
                sha = build_label()
            );
            if !confirm_install(&app, &window, message) {
                return Ok(());
            }
            if crate::has_dirty(&app) {
                show_message(
                    &app,
                    &window,
                    "Save your open files first, then check for updates again.",
                );
                return Ok(());
            }
            update
                .download_and_install(|_, _| {}, || {})
                .await
                .map_err(|err| err.to_string())?;
            app.restart();
        }
        Ok(None) => {
            if !silent {
                let extra = if is_dirty() {
                    " This install also includes local changes that were not committed when it was built."
                } else {
                    ""
                };
                show_message(
                    &app,
                    &window,
                    format!(
                        "You’re up to date.\n\nThis install is {VERSION} ({sha}).{extra}",
                        sha = build_label()
                    ),
                );
            }
        }
        Err(err) => {
            if !silent {
                show_message(
                    &app,
                    &window,
                    format!(
                        "Could not check for updates.\n\nThis install is {VERSION} ({sha}).\n\n{err}",
                        sha = build_label()
                    ),
                );
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::github_repo;

    #[test]
    fn parses_https_and_ssh_remotes() {
        assert_eq!(
            github_repo("https://github.com/letsroc21/MD_File_Reader.git"),
            Some(("letsroc21".into(), "MD_File_Reader".into()))
        );
        assert_eq!(
            github_repo("git@github.com:letsroc21/MD_File_Reader.git"),
            Some(("letsroc21".into(), "MD_File_Reader".into()))
        );
    }
}
