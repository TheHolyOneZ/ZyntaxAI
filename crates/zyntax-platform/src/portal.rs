use crate::hotkey::Hotkey;
use ashpd::desktop::global_shortcuts::{GlobalShortcuts, NewShortcut};
use futures_util::StreamExt;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use thiserror::Error;

static REGISTERED: AtomicBool = AtomicBool::new(false);

const REGISTER_ATTEMPTS: u32 = 6;
const REGISTER_RETRY: Duration = Duration::from_millis(400);

const SHORTCUT_ID: &str = "correct-selection";
const DESCRIPTION: &str = "Correct the selected text with ZyntaxAI";

#[derive(Debug, Error)]
pub enum PortalError {
    #[error("the desktop portal is unavailable: {0}")]
    Unavailable(String),
    #[error("the compositor refused to bind a global shortcut")]
    Refused,
}

#[derive(Debug, Clone)]
pub struct BoundShortcut {
    pub trigger: String,
}

fn data_home(xdg_data_home: Option<OsString>, home: Option<OsString>) -> Option<PathBuf> {
    xdg_data_home
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| home.map(|home| PathBuf::from(home).join(".local").join("share")))
}

fn exec_line(program: &Path) -> String {
    let text = program.to_string_lossy();
    let plain = text
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "/._-+".contains(c));
    if plain {
        return text.into_owned();
    }
    let mut quoted = String::from("\"");
    for c in text.chars() {
        if matches!(c, '"' | '`' | '$' | '\\') {
            quoted.push('\\');
        }
        quoted.push(c);
    }
    quoted.push('"');
    quoted
}

fn desktop_entry(name: &str, program: &Path) -> String {
    format!(
        "[Desktop Entry]\nType=Application\nName={name}\nExec={}\nIcon=zyntax\nTerminal=false\nNoDisplay=true\n",
        exec_line(program)
    )
}

fn ensure_desktop_entry(app_id: &str, name: &str) -> std::io::Result<PathBuf> {
    let dir = data_home(std::env::var_os("XDG_DATA_HOME"), std::env::var_os("HOME"))
        .ok_or_else(|| std::io::Error::other("no home directory"))?
        .join("applications");
    let path = dir.join(format!("{app_id}.desktop"));
    let program = std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .map_or_else(std::env::current_exe, Ok)?;
    let content = desktop_entry(name, &program);

    if std::fs::read_to_string(&path).is_ok_and(|existing| existing == content) {
        return Ok(path);
    }
    std::fs::create_dir_all(&dir)?;
    std::fs::write(&path, content)?;
    Ok(path)
}

async fn register_app(app_id: &str, name: &str) {
    if REGISTERED.load(Ordering::SeqCst) {
        return;
    }
    match ensure_desktop_entry(app_id, name) {
        Ok(path) => {
            tracing::debug!(path = %path.display(), "desktop entry for the portal is in place")
        }
        Err(err) => tracing::warn!(%err, "could not write the desktop entry the portal needs"),
    }
    let id = match ashpd::AppID::try_from(app_id) {
        Ok(id) => id,
        Err(err) => {
            tracing::warn!(%err, app_id, "not a valid app id for the desktop portal");
            return;
        }
    };
    for attempt in 1..=REGISTER_ATTEMPTS {
        match ashpd::register_host_app(id.clone()).await {
            Ok(()) => {
                REGISTERED.store(true, Ordering::SeqCst);
                tracing::info!(app_id, "registered with the desktop portal");
                return;
            }
            Err(err)
                if attempt < REGISTER_ATTEMPTS
                    && err.to_string().contains("App info not found") =>
            {
                tokio::time::sleep(REGISTER_RETRY).await;
            }
            Err(err) => {
                tracing::warn!(%err, app_id, "the desktop portal did not accept the app id");
                return;
            }
        }
    }
}

pub async fn run(
    app_id: &str,
    app_name: &str,
    hotkey: &Hotkey,
    on_bound: impl FnOnce(BoundShortcut) + Send + 'static,
    on_activate: impl Fn() + Send + 'static,
) -> Result<(), PortalError> {
    register_app(app_id, app_name).await;

    let shortcuts = GlobalShortcuts::new()
        .await
        .map_err(|err| PortalError::Unavailable(err.to_string()))?;

    let session = shortcuts
        .create_session()
        .await
        .map_err(|err| PortalError::Unavailable(err.to_string()))?;

    let mut activations = shortcuts
        .receive_activated()
        .await
        .map_err(|err| PortalError::Unavailable(err.to_string()))?;

    let request = shortcuts
        .bind_shortcuts(
            &session,
            &[NewShortcut::new(SHORTCUT_ID, DESCRIPTION)
                .preferred_trigger(Some(hotkey.to_portal_trigger().as_str()))],
            None,
        )
        .await
        .map_err(|err| PortalError::Unavailable(err.to_string()))?;

    let bound = request.response().map_err(|_| PortalError::Refused)?;

    let trigger = bound
        .shortcuts()
        .iter()
        .find(|shortcut| shortcut.id() == SHORTCUT_ID)
        .map(|shortcut| shortcut.trigger_description().to_owned())
        .ok_or(PortalError::Refused)?;

    tracing::info!(%trigger, "global shortcut bound through the desktop portal");
    on_bound(BoundShortcut { trigger });

    while let Some(activation) = activations.next().await {
        if activation.shortcut_id() == SHORTCUT_ID {
            on_activate();
        }
    }

    tracing::warn!("the desktop portal ended the global shortcut session");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shortcut_has_a_stable_id_and_a_description() {
        assert!(!SHORTCUT_ID.is_empty());

        assert!(DESCRIPTION.contains("ZyntaxAI"));
    }

    #[test]
    fn the_desktop_entry_is_hidden_from_menus() {
        let entry = desktop_entry("ZyntaxAI", Path::new("/usr/bin/zyntax"));
        assert!(entry.starts_with("[Desktop Entry]\n"));
        assert!(entry.contains("\nName=ZyntaxAI\n"));
        assert!(entry.contains("\nExec=/usr/bin/zyntax\n"));
        assert!(entry.contains("\nNoDisplay=true\n"));
    }

    #[test]
    fn a_program_path_with_spaces_is_quoted_for_the_exec_line() {
        assert_eq!(
            exec_line(Path::new("/home/me/My Apps/ZyntaxAI.AppImage")),
            "\"/home/me/My Apps/ZyntaxAI.AppImage\""
        );
        assert_eq!(exec_line(Path::new("/opt/a$b")), "\"/opt/a\\$b\"");
        assert_eq!(
            exec_line(Path::new("/opt/zyntax_1.0.3-x86_64")),
            "/opt/zyntax_1.0.3-x86_64"
        );
    }

    #[test]
    fn the_data_directory_follows_xdg_data_home_then_home() {
        assert_eq!(
            data_home(Some("/data".into()), Some("/home/me".into())),
            Some(PathBuf::from("/data"))
        );
        assert_eq!(
            data_home(Some("".into()), Some("/home/me".into())),
            Some(PathBuf::from("/home/me/.local/share"))
        );
        assert_eq!(data_home(None, None), None);
    }

    #[test]
    fn errors_explain_themselves() {
        assert!(!PortalError::Refused.to_string().is_empty());
        assert!(!PortalError::Unavailable("no service".to_owned())
            .to_string()
            .is_empty());
    }
}
