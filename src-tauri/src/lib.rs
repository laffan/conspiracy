//! The native shell. Everything the app does lives in the web view; the
//! Rust side only provides plugins:
//!
//! - fs: projects and settings as JSON files in the app data folder,
//!   plus export / import to paths the user picks
//! - http: requests to the AI providers and the reference lookups without
//!   browser CORS rules (scoped to api.anthropic.com, api.openai.com,
//!   api.crossref.org and api.openalex.org)
//! - dialog: save / open panels for export and import
//! - opener: DOI and PDF links open in the system browser
//! - pencil: Apple Pencil double-tap and iPad shell behaviour (iOS only;
//!   a no-op elsewhere)

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_pencil::init())
        .run(tauri::generate_context!())
        .expect("error while running Conspiracy");
}
