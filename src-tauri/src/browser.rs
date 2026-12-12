//! The in-app browser: links (DOI pages, PDFs, open-access copies) open
//! in a modal inside the app instead of the system browser.
//!
//! The web page draws the modal's chrome (address field, back / forward,
//! copy, share, close) and reports the rectangle of its body; a native web
//! view is laid over that rectangle:
//!
//! - desktop: a child webview of the main window (Tauri's multiwebview
//!   API, behind the `unstable` feature)
//! - iOS: a WKWebView over the app's web view, from the local
//!   `tauri-plugin-browser-view` (Tauri cannot add child webviews there)
//!
//! The rectangle is measured in the page's CSS pixels. On the desktop the
//! page also reports its height (`vh`, window.innerHeight): where WebKit
//! lays the page out below the title bar of a window whose content view
//! takes the whole window, the main webview is taller than the page by
//! that much, and a child webview, which is placed from the top of the
//! content view, would otherwise sit that much too high, over the
//! modal's address bar. On iOS the plugin works this out from the app's
//! web view itself.
//!
//! The commands are the same on both. What the browser is showing comes
//! back as events: `browser-state` from the desktop webview, the plugin's
//! `state` event on iOS. Both carry `{ url, title?, loading?, canGoBack?,
//! canGoForward? }`; the desktop cannot see the page's history, so its
//! back / forward buttons stay enabled.
//!
//! Adapted from the PDF capture browser in laffan/zotero-helper.

use tauri::{AppHandle, Runtime};

const LABEL: &str = "browser";

/// Popup-style links (window.open, target=_blank) open in the same view:
/// the modal has no tabs, and a remote page may not open windows.
#[cfg(desktop)]
const SAME_VIEW_POPUPS: &str = r#"
(function () {
  var go = function (u) { try { if (u) window.location.href = String(u); } catch (e) {} };
  try { window.open = function (u) { go(u); return null; }; } catch (e) {}
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest("a[target]") : null;
    if (a && a.href && a.getAttribute("target") !== "_self") { e.preventDefault(); go(a.href); }
  }, true);
})();
"#;

fn parse(url: &str) -> Result<tauri::Url, String> {
    let u: tauri::Url = url.parse().map_err(|e| format!("Invalid address {url}: {e}"))?;
    match u.scheme() {
        "http" | "https" => Ok(u),
        s => Err(format!("Only web addresses open here, not {s}:")),
    }
}

#[cfg(desktop)]
mod imp {
    use super::*;
    use serde_json::json;
    use tauri::{Emitter, LogicalPosition, LogicalSize, Manager};

    fn emit_state<R: Runtime>(app: &AppHandle<R>, url: &str, title: Option<&str>, loading: bool) {
        let _ = app.emit(
            "browser-state",
            json!({ "url": url, "title": title, "loading": loading }),
        );
    }

    /// How far below the top of the window's content view the app's page
    /// starts: the main webview's height less the page's. Nothing when the
    /// page fills the webview; never more than a title bar and toolbar.
    fn page_top<R: Runtime>(app: &AppHandle<R>, vh: Option<f64>) -> f64 {
        let (Some(vh), Some(main)) = (vh, app.get_webview("main")) else { return 0.0 };
        let Ok(size) = main.size() else { return 0.0 };
        let scale = main.window().scale_factor().unwrap_or(1.0);
        let height = size.to_logical::<f64>(scale).height;
        (height - vh).clamp(0.0, 64.0)
    }

    pub fn open<R: Runtime>(app: &AppHandle<R>, url: &str, x: f64, y: f64, w: f64, h: f64, vh: Option<f64>) -> Result<(), String> {
        let target = parse(url)?;
        let y = y + page_top(app, vh);
        close(app);
        let window = app.get_window("main").ok_or("The main window is not open")?;
        let app_load = app.clone();
        let app_title = app.clone();
        let app_new = app.clone();
        let builder = tauri::webview::WebviewBuilder::new(LABEL, tauri::WebviewUrl::External(target))
            .initialization_script(SAME_VIEW_POPUPS)
            // Only web pages; anything else (mailto:, app links) is refused.
            .on_navigation(|u| matches!(u.scheme(), "http" | "https" | "about" | "blob" | "data"))
            .on_new_window(move |u, _features| {
                if matches!(u.scheme(), "http" | "https") {
                    if let Some(wv) = app_new.get_webview(LABEL) {
                        let _ = wv.navigate(u);
                    }
                }
                tauri::webview::NewWindowResponse::Deny
            })
            .on_page_load(move |_wv, payload| {
                let loading = matches!(payload.event(), tauri::webview::PageLoadEvent::Started);
                emit_state(&app_load, payload.url().as_str(), None, loading);
            })
            .on_document_title_changed(move |wv, title| {
                if let Ok(u) = wv.url() {
                    emit_state(&app_title, u.as_str(), Some(&title), false);
                }
            });
        window
            .add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(w.max(50.0), h.max(50.0)))
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn view<R: Runtime>(app: &AppHandle<R>) -> Result<tauri::Webview<R>, String> {
        app.get_webview(LABEL).ok_or_else(|| "The browser is not open".to_string())
    }

    pub fn set_bounds<R: Runtime>(app: &AppHandle<R>, x: f64, y: f64, w: f64, h: f64, vh: Option<f64>) -> Result<(), String> {
        let wv = view(app)?;
        let y = y + page_top(app, vh);
        wv.set_position(LogicalPosition::new(x, y)).map_err(|e| e.to_string())?;
        wv.set_size(LogicalSize::new(w.max(50.0), h.max(50.0))).map_err(|e| e.to_string())
    }

    pub fn navigate<R: Runtime>(app: &AppHandle<R>, url: &str) -> Result<(), String> {
        view(app)?.navigate(parse(url)?).map_err(|e| e.to_string())
    }

    pub fn history<R: Runtime>(app: &AppHandle<R>, step: i32) -> Result<(), String> {
        let js = if step < 0 { "history.back()" } else { "history.forward()" };
        view(app)?.eval(js).map_err(|e| e.to_string())
    }

    pub fn reload<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
        view(app)?.reload().map_err(|e| e.to_string())
    }

    pub fn close<R: Runtime>(app: &AppHandle<R>) {
        if let Some(wv) = app.get_webview(LABEL) {
            let _ = wv.close();
        }
    }
}

#[cfg(not(desktop))]
mod imp {
    use super::*;
    use tauri::Manager;
    use tauri_plugin_browser_view::{BrowserView, Rect};

    fn plugin<R: Runtime>(app: &AppHandle<R>) -> tauri::State<'_, BrowserView<R>> {
        app.state::<BrowserView<R>>()
    }

    pub fn open<R: Runtime>(app: &AppHandle<R>, url: &str, x: f64, y: f64, w: f64, h: f64, _vh: Option<f64>) -> Result<(), String> {
        let url = parse(url)?.to_string();
        plugin(app).open(url, Rect { x, y, w, h })
    }
    pub fn set_bounds<R: Runtime>(app: &AppHandle<R>, x: f64, y: f64, w: f64, h: f64, _vh: Option<f64>) -> Result<(), String> {
        plugin(app).set_bounds(Rect { x, y, w, h })
    }
    pub fn navigate<R: Runtime>(app: &AppHandle<R>, url: &str) -> Result<(), String> {
        plugin(app).navigate(parse(url)?.to_string())
    }
    pub fn history<R: Runtime>(app: &AppHandle<R>, step: i32) -> Result<(), String> {
        if step < 0 { plugin(app).back() } else { plugin(app).forward() }
    }
    pub fn reload<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
        plugin(app).reload()
    }
    pub fn close<R: Runtime>(app: &AppHandle<R>) {
        let _ = plugin(app).close();
    }
}

#[tauri::command]
pub async fn browser_open<R: Runtime>(
    app: AppHandle<R>, url: String, x: f64, y: f64, w: f64, h: f64, vh: Option<f64>,
) -> Result<(), String> {
    imp::open(&app, &url, x, y, w, h, vh)
}

#[tauri::command]
pub async fn browser_set_bounds<R: Runtime>(
    app: AppHandle<R>, x: f64, y: f64, w: f64, h: f64, vh: Option<f64>,
) -> Result<(), String> {
    imp::set_bounds(&app, x, y, w, h, vh)
}

#[tauri::command]
pub async fn browser_navigate<R: Runtime>(app: AppHandle<R>, url: String) -> Result<(), String> {
    imp::navigate(&app, &url)
}

/// `step` < 0 goes back, otherwise forward.
#[tauri::command]
pub async fn browser_history<R: Runtime>(app: AppHandle<R>, step: i32) -> Result<(), String> {
    imp::history(&app, step)
}

#[tauri::command]
pub async fn browser_reload<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    imp::reload(&app)
}

#[tauri::command]
pub async fn browser_close<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    imp::close(&app);
    Ok(())
}

/// The iPad share sheet for `url`, anchored at a rectangle of the page
/// (the share button). Elsewhere the web page uses the Web Share API.
#[tauri::command]
pub async fn browser_share<R: Runtime>(app: AppHandle<R>, url: String, x: f64, y: f64, w: f64, h: f64) -> Result<(), String> {
    #[cfg(not(desktop))]
    {
        use tauri::Manager;
        let url = parse(&url)?.to_string();
        app.state::<tauri_plugin_browser_view::BrowserView<R>>()
            .share(url, tauri_plugin_browser_view::Rect { x, y, w, h })
    }
    #[cfg(desktop)]
    {
        let _ = (app, url, x, y, w, h);
        Err("Sharing goes through the Web Share API on this platform".into())
    }
}
