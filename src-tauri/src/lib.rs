//! The native shell. Everything the app does lives in the web view; the
//! Rust side only provides plugins:
//!
//! - fs: projects and settings as JSON files in the app data folder,
//!   plus export / import to paths the user picks
//! - http: requests to the AI providers and the reference lookups without
//!   browser CORS rules (scoped to api.anthropic.com, api.openai.com,
//!   api.crossref.org and api.openalex.org)
//! - dialog: save / open panels for export and import
//! - opener: the in-app browser's "open in your browser" button
//! - browser (src/browser.rs) and browser-view: the in-app browser that
//!   DOI, PDF and web links open in — a child webview on the desktop, a
//!   native WKWebView on iPad
//! - pencil: Apple Pencil double-tap and iPad shell behaviour (iOS only;
//!   a no-op elsewhere)

mod browser;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_pencil::init())
        .plugin(tauri_plugin_browser_view::init())
        .invoke_handler(tauri::generate_handler![
            browser::browser_open,
            browser::browser_set_bounds,
            browser::browser_navigate,
            browser::browser_history,
            browser::browser_reload,
            browser::browser_close,
            browser::browser_share,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Conspiracy");
}
