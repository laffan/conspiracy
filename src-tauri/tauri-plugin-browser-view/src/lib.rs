//! iOS half of Conspiracy's in-app browser (the desktop uses a child
//! webview instead, see the app's src/browser.rs): a WKWebView laid over
//! the rectangle the modal reports, plus the system share sheet. The
//! Swift side emits `state` { url, title, loading, canGoBack,
//! canGoForward } whenever any of those change.
//!
//! Off iOS every call returns an error, so callers branch cleanly.

use serde::{Deserialize, Serialize};
use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    Manager, Runtime,
};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_browser_view);

pub struct BrowserView<R: Runtime>(Option<PluginHandle<R>>);

#[derive(Serialize, Clone, Copy)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Serialize)]
struct UrlArgs {
    url: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Deserialize)]
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
struct Empty {}

impl<R: Runtime> BrowserView<R> {
    fn call(&self, method: &str, args: impl Serialize) -> Result<(), String> {
        #[cfg(target_os = "ios")]
        {
            match self.0.as_ref() {
                Some(h) => h.run_mobile_plugin::<Empty>(method, args).map(|_| ()).map_err(|e| e.to_string()),
                None => Err("browser-view plugin not initialised".into()),
            }
        }
        #[cfg(not(target_os = "ios"))]
        {
            let _ = (method, args, &self.0);
            Err("the browser view plugin is iOS-only".into())
        }
    }

    pub fn open(&self, url: String, r: Rect) -> Result<(), String> {
        self.call("open", UrlArgs { url, x: r.x, y: r.y, w: r.w, h: r.h })
    }
    pub fn set_bounds(&self, r: Rect) -> Result<(), String> {
        self.call("setBounds", r)
    }
    pub fn navigate(&self, url: String) -> Result<(), String> {
        self.call("navigate", serde_json::json!({ "url": url }))
    }
    pub fn back(&self) -> Result<(), String> {
        self.call("goBack", serde_json::json!({}))
    }
    pub fn forward(&self) -> Result<(), String> {
        self.call("goForward", serde_json::json!({}))
    }
    pub fn reload(&self) -> Result<(), String> {
        self.call("reload", serde_json::json!({}))
    }
    pub fn close(&self) -> Result<(), String> {
        self.call("close", serde_json::json!({}))
    }
    /// The share sheet for `url`, its popover pointing at `anchor`.
    pub fn share(&self, url: String, anchor: Rect) -> Result<(), String> {
        self.call("share", UrlArgs { url, x: anchor.x, y: anchor.y, w: anchor.w, h: anchor.h })
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("browser-view")
        .setup(|app, _api| {
            #[cfg(target_os = "ios")]
            {
                let handle = _api.register_ios_plugin(init_plugin_browser_view)?;
                app.manage(BrowserView::<R>(Some(handle)));
            }
            #[cfg(not(target_os = "ios"))]
            {
                app.manage(BrowserView::<R>(None));
            }
            Ok(())
        })
        .build()
}
