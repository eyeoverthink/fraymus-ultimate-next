//! Fraymus desktop and mobile app (step 16): one window that opens your box, and nothing else.
//!
//! The app keeps one thing, the box's address (https only), in its config folder. Its window may show
//! the app's own connect page and pages from that one address; any other link is refused. The box's
//! pages run as they do in a browser: no app commands reach them (capabilities/connect.json grants the
//! three commands to the local connect page only, and each command checks where it was called from).
//! The box's certificate is checked by the system, so the box's CA must be installed on the computer,
//! as for a browser (the box's Devices page shows how, with the fingerprint to compare).

use std::{fs, path::PathBuf, sync::Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, State, Url, Webview, WebviewUrl, WebviewWindowBuilder};

#[derive(Default)]
struct BoxState {
    origin: Mutex<Option<Url>>,
}

#[derive(Serialize, Deserialize)]
struct Saved {
    url: String,
}

/// The box's address as typed: `https://host[:port]`, nothing else. Returns it as an origin (`https://host:port/`).
pub fn check_box_url(text: &str) -> Result<Url, String> {
    let text = text.trim();
    let url = Url::parse(text).map_err(|_| "That is not an address. Type it the way the box's Devices page shows it, like https://box.local:8443".to_string())?;
    if url.scheme() != "https" {
        return Err("The box is reached over https only. Use the https address from the box's Devices page.".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Leave the name and password out of the address; you sign in on the box's page.".into());
    }
    if url.query().is_some() || url.fragment().is_some() || url.path() != "/" {
        return Err("Type only the box's address, without a page after it.".into());
    }
    let host = url.host_str().filter(|h| !h.is_empty()).ok_or_else(|| "The address has no host name.".to_string())?;
    let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
    Url::parse(&format!("https://{host}{port}/")).map_err(|e| e.to_string())
}

pub fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme() && a.host_str() == b.host_str() && a.port_or_known_default() == b.port_or_known_default()
}

/// The app's own bundled pages: tauri://localhost on macOS and Linux, http(s)://tauri.localhost on Windows and Android.
pub fn is_local(url: &Url) -> bool {
    matches!((url.scheme(), url.host_str()), ("tauri", Some("localhost")) | ("http", Some("tauri.localhost")) | ("https", Some("tauri.localhost")))
}

/// Where the window may go: the app's own page, or the box.
pub fn navigation_allowed(url: &Url, box_origin: Option<&Url>) -> bool {
    is_local(url) || box_origin.is_some_and(|o| same_origin(url, o))
}

fn local_page() -> Url {
    #[cfg(any(windows, target_os = "android"))]
    let base = "http://tauri.localhost/index.html";
    #[cfg(not(any(windows, target_os = "android")))]
    let base = "tauri://localhost/index.html";
    Url::parse(base).expect("a fixed address")
}

fn config_file<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("box.json"))
}

fn load_saved<R: Runtime>(app: &AppHandle<R>) -> Option<Url> {
    let text = fs::read_to_string(config_file(app).ok()?).ok()?;
    let saved: Saved = serde_json::from_str(&text).ok()?;
    check_box_url(&saved.url).ok()
}

fn require_local<R: Runtime>(webview: &Webview<R>) -> Result<(), String> {
    let url = webview.url().map_err(|e| e.to_string())?;
    if is_local(&url) {
        Ok(())
    } else {
        Err("Only the app's own page may change the box's address.".into())
    }
}

#[tauri::command]
fn connect<R: Runtime>(webview: Webview<R>, app: AppHandle<R>, state: State<'_, BoxState>, url: String) -> Result<String, String> {
    require_local(&webview)?;
    let origin = check_box_url(&url)?;
    let text = serde_json::to_string_pretty(&Saved { url: origin.to_string() }).map_err(|e| e.to_string())?;
    fs::write(config_file(&app)?, text + "\n").map_err(|e| e.to_string())?;
    *state.origin.lock().map_err(|e| e.to_string())? = Some(origin.clone());
    webview.navigate(origin.clone()).map_err(|e| e.to_string())?;
    Ok(origin.to_string())
}

#[tauri::command]
fn saved_box<R: Runtime>(webview: Webview<R>, state: State<'_, BoxState>) -> Result<Option<String>, String> {
    require_local(&webview)?;
    Ok(state.origin.lock().map_err(|e| e.to_string())?.as_ref().map(|u| u.to_string()))
}

#[tauri::command]
fn forget_box<R: Runtime>(webview: Webview<R>, app: AppHandle<R>, state: State<'_, BoxState>) -> Result<(), String> {
    require_local(&webview)?;
    let file = config_file(&app)?;
    if file.exists() {
        fs::remove_file(file).map_err(|e| e.to_string())?;
    }
    *state.origin.lock().map_err(|e| e.to_string())? = None;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(BoxState::default())
        .invoke_handler(tauri::generate_handler![connect, saved_box, forget_box])
        .setup(|app| {
            let handle = app.handle().clone();
            let saved = load_saved(&handle);
            *app.state::<BoxState>().origin.lock().unwrap() = saved.clone();
            // Desktop opens the box straight away; a phone shows the connect page with the box filled in.
            let start = match (&saved, cfg!(desktop)) {
                (Some(origin), true) => WebviewUrl::External(origin.clone()),
                _ => WebviewUrl::App("index.html".into()),
            };
            let guard = handle.clone();
            let builder = WebviewWindowBuilder::new(app, "main", start)
                .title("Fraymus")
                .on_navigation(move |url| {
                    let state = guard.state::<BoxState>();
                    let origin = state.origin.lock().ok().and_then(|o| o.clone());
                    navigation_allowed(url, origin.as_ref())
                });
            #[cfg(desktop)]
            let builder = builder.inner_size(1200.0, 800.0).min_inner_size(400.0, 500.0);
            builder.build()?;

            #[cfg(desktop)]
            {
                use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
                let change = MenuItem::with_id(app, "change_box", "Change box…", true, None::<&str>)?;
                let reload = MenuItem::with_id(app, "reload", "Reload", true, Some("CmdOrCtrl+R"))?;
                let fraymus = Submenu::with_items(app, "Fraymus", true, &[&change, &reload, &PredefinedMenuItem::separator(app)?, &PredefinedMenuItem::quit(app, None)?])?;
                let edit = Submenu::with_items(
                    app,
                    "Edit",
                    true,
                    &[
                        &PredefinedMenuItem::undo(app, None)?,
                        &PredefinedMenuItem::redo(app, None)?,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::cut(app, None)?,
                        &PredefinedMenuItem::copy(app, None)?,
                        &PredefinedMenuItem::paste(app, None)?,
                        &PredefinedMenuItem::select_all(app, None)?,
                    ],
                )?;
                app.set_menu(Menu::with_items(app, &[&fraymus, &edit])?)?;
                app.on_menu_event(|app, event| {
                    if let Some(w) = app.get_webview_window("main") {
                        match event.id().as_ref() {
                            "change_box" => {
                                let _ = w.navigate(local_page());
                            }
                            "reload" => {
                                if let Ok(url) = w.url() {
                                    let _ = w.navigate(url);
                                }
                            }
                            _ => {}
                        }
                    }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running the Fraymus app");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_the_box_address_only_as_https_origin() {
        assert_eq!(check_box_url(" https://box.local:8443 ").unwrap().as_str(), "https://box.local:8443/");
        assert_eq!(check_box_url("https://192.168.1.20:8443/").unwrap().as_str(), "https://192.168.1.20:8443/");
        assert_eq!(check_box_url("https://[fd00::20]:8443").unwrap().as_str(), "https://[fd00::20]:8443/");
        for bad in ["http://box.local:8443", "box.local:8443", "https://user:pw@box.local:8443", "https://box.local:8443/chat", "https://box.local:8443/?x=1", "https://box.local/#a", "javascript:alert(1)", "file:///etc/passwd", ""] {
            assert!(check_box_url(bad).is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn the_window_goes_only_to_the_app_and_the_box() {
        let origin = check_box_url("https://box.local:8443").unwrap();
        let ok = |u: &str| navigation_allowed(&Url::parse(u).unwrap(), Some(&origin));
        assert!(ok("tauri://localhost/index.html"));
        assert!(ok("http://tauri.localhost/index.html"));
        assert!(ok("https://box.local:8443/chat"));
        assert!(!ok("https://box.local:9443/"), "another port is another site");
        assert!(!ok("http://box.local:8443/"), "plain http is another site");
        assert!(!ok("https://evil.example/"));
        assert!(!ok("https://box.local.evil.example:8443/"));
        assert!(!navigation_allowed(&Url::parse("https://box.local:8443/").unwrap(), None), "no box saved: only the app's page");
    }

    #[test]
    fn local_pages_are_recognised_and_box_pages_are_not() {
        assert!(is_local(&local_page()));
        assert!(!is_local(&Url::parse("https://box.local:8443/").unwrap()));
        assert!(!is_local(&Url::parse("https://localhost/").unwrap()));
    }
}
