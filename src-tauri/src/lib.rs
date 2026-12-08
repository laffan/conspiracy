//! The native shell. Everything the app does lives in the web view; the
//! Rust side only provides plugins:
//!
//! - fs: projects and settings as JSON files in the app data folder,
//!   plus export / import to paths the user picks
//! - http: requests to the AI providers without browser CORS rules
//!   (scoped to api.anthropic.com and api.openai.com)
//! - dialog: save / open panels for export and import
//! - pencil: Apple Pencil double-tap and iPad shell behaviour (iOS only;
//!   a no-op elsewhere)

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_pencil::init())
        .run(tauri::generate_context!())
        .expect("error while running Conspiracy");
}
