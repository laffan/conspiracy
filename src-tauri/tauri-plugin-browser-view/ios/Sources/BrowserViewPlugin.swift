import SwiftRs
import Tauri
import UIKit
import WebKit

// Browser-view plugin: the iPad half of Conspiracy's in-app browser.
//
// The web page draws the modal (address field, back / forward, copy,
// share, close) and reports the rectangle of its body in CSS pixels,
// which are UIKit points in the app's web view; a WKWebView is laid over
// that rectangle. Popup links (window.open, target=_blank) load in the
// same view. Whenever the address, title, loading state or history
// changes, a `state` event goes to the page:
//
//   state { url, title, loading, canGoBack, canGoForward }
//
// `share` presents the system share sheet for an address, as a popover
// pointing at the rectangle given (the share button).
//
// Adapted from the capture-view plugin of laffan/zotero-helper.

class BrowserViewPlugin: Plugin, WKNavigationDelegate, WKUIDelegate {
  private var hostWebView: WKWebView?
  private var browser: WKWebView?
  private var observers: [NSKeyValueObservation] = []

  @objc public override func load(webview: WKWebView) {
    self.hostWebView = webview
  }

  struct UrlRectArgs: Decodable {
    let url: String
    let x: Double
    let y: Double
    let w: Double
    let h: Double
  }

  struct RectArgs: Decodable {
    let x: Double
    let y: Double
    let w: Double
    let h: Double
  }

  struct UrlArgs: Decodable {
    let url: String
  }

  /// The page's rectangle in the parent view's points. The page's (0, 0)
  /// is not always the host's top-left: its scroll view shows the page
  /// below any inset it keeps (the status bar's or a window's controls'),
  /// which shows as a negative content offset. A scroll view's bounds
  /// origin is its content offset, so subtracting it puts the page's (0, 0)
  /// where it is on screen.
  private func frameFor(x: Double, y: Double, w: Double, h: Double) -> CGRect {
    guard let host = hostWebView else {
      return CGRect(x: x, y: y, width: max(w, 50), height: max(h, 50))
    }
    let origin = host.frame.origin
    let offset = host.scrollView.contentOffset
    return CGRect(x: origin.x - offset.x + x, y: origin.y - offset.y + y, width: max(w, 50), height: max(h, 50))
  }

  @objc public func open(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(UrlRectArgs.self)
    guard let target = URL(string: args.url) else {
      invoke.reject("Invalid address: \(args.url)")
      return
    }
    DispatchQueue.main.async {
      self.teardown()
      guard let host = self.hostWebView, let parent = host.superview else {
        invoke.reject("The browser could not attach to the app window")
        return
      }
      let config = WKWebViewConfiguration()
      config.websiteDataStore = .default()
      let wv = WKWebView(frame: self.frameFor(x: args.x, y: args.y, w: args.w, h: args.h), configuration: config)
      wv.navigationDelegate = self
      wv.uiDelegate = self
      wv.allowsBackForwardNavigationGestures = true
      wv.allowsLinkPreview = true
      parent.addSubview(wv)
      self.browser = wv
      self.observe(wv)
      wv.load(URLRequest(url: target))
      invoke.resolve()
    }
  }

  @objc public func setBounds(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(RectArgs.self)
    DispatchQueue.main.async {
      self.browser?.frame = self.frameFor(x: args.x, y: args.y, w: args.w, h: args.h)
    }
    invoke.resolve()
  }

  @objc public func navigate(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(UrlArgs.self)
    guard let target = URL(string: args.url) else {
      invoke.reject("Invalid address: \(args.url)")
      return
    }
    DispatchQueue.main.async { self.browser?.load(URLRequest(url: target)) }
    invoke.resolve()
  }

  @objc public func goBack(_ invoke: Invoke) throws {
    DispatchQueue.main.async { self.browser?.goBack() }
    invoke.resolve()
  }

  @objc public func goForward(_ invoke: Invoke) throws {
    DispatchQueue.main.async { self.browser?.goForward() }
    invoke.resolve()
  }

  @objc public func reload(_ invoke: Invoke) throws {
    DispatchQueue.main.async { self.browser?.reload() }
    invoke.resolve()
  }

  @objc public func close(_ invoke: Invoke) throws {
    DispatchQueue.main.async { self.teardown() }
    invoke.resolve()
  }

  @objc public func share(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(UrlRectArgs.self)
    guard let url = URL(string: args.url) else {
      invoke.reject("Invalid address: \(args.url)")
      return
    }
    DispatchQueue.main.async {
      guard let top = self.topViewController() else {
        invoke.reject("No view controller to present the share sheet from")
        return
      }
      let vc = UIActivityViewController(activityItems: [url], applicationActivities: nil)
      if let popover = vc.popoverPresentationController {
        if let host = self.hostWebView {
          popover.sourceView = host
          popover.sourceRect = CGRect(x: args.x, y: args.y, width: max(args.w, 1), height: max(args.h, 1))
        } else {
          popover.sourceView = top.view
          popover.sourceRect = CGRect(x: top.view.bounds.midX, y: 60, width: 1, height: 1)
        }
        popover.permittedArrowDirections = [.up, .down]
      }
      top.present(vc, animated: true)
      invoke.resolve()
    }
  }

  // MARK: - State

  private func observe(_ wv: WKWebView) {
    let changed: (WKWebView) -> Void = { [weak self] _ in
      DispatchQueue.main.async { self?.emitState() }
    }
    observers = [
      wv.observe(\.url, options: [.new]) { v, _ in changed(v) },
      wv.observe(\.title, options: [.new]) { v, _ in changed(v) },
      wv.observe(\.isLoading, options: [.new]) { v, _ in changed(v) },
      wv.observe(\.canGoBack, options: [.new]) { v, _ in changed(v) },
      wv.observe(\.canGoForward, options: [.new]) { v, _ in changed(v) },
    ]
  }

  private func emitState() {
    guard let wv = browser else { return }
    var payload = JSObject()
    payload["url"] = wv.url?.absoluteString ?? ""
    payload["title"] = wv.title ?? ""
    payload["loading"] = wv.isLoading
    payload["canGoBack"] = wv.canGoBack
    payload["canGoForward"] = wv.canGoForward
    self.trigger("state", data: payload)
  }

  // MARK: - Navigation

  public func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let scheme = navigationAction.request.url?.scheme?.lowercased() ?? ""
    if ["http", "https", "about", "blob", "data"].contains(scheme) {
      decisionHandler(.allow)
    } else {
      // mailto:, app links and the like: not for this view.
      decisionHandler(.cancel)
    }
  }

  // Popups (window.open / target=_blank) load in this view.
  public func webView(
    _ webView: WKWebView,
    createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = navigationAction.request.url {
      webView.load(URLRequest(url: url))
    }
    return nil
  }

  // MARK: - Helpers

  private func topViewController() -> UIViewController? {
    let scene = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .first { $0.activationState == .foregroundActive }
    let window = scene?.windows.first { $0.isKeyWindow } ?? scene?.windows.first
    guard var top = window?.rootViewController else { return nil }
    while let presented = top.presentedViewController {
      top = presented
    }
    return top
  }

  private func teardown() {
    observers.forEach { $0.invalidate() }
    observers = []
    browser?.stopLoading()
    browser?.removeFromSuperview()
    browser = nil
  }
}

@_cdecl("init_plugin_browser_view")
func initPlugin() -> Plugin {
  return BrowserViewPlugin()
}
