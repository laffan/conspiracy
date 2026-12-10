import UIKit
import WebKit

// Trackpad pinch → the page.
//
// On iPadOS a Magic Keyboard / Magic Trackpad pinch reaches web content
// neither as WebKit `gesture*` events nor as ctrl+wheel (WebKit sends
// pinch-as-wheel only on macOS), so a canvas that zooms itself never
// hears it. A UIPinchGestureRecognizer limited to indirect-pointer input
// does recognise it (WWDC20 "Handle trackpad and mouse input"; the app
// opts into indirect input with UIApplicationSupportsIndirectInputEvents).
// Finger pinches are touches, not indirect pointers, so they are left to
// the page's own pointer handling.
//
// Each step calls `window.__trackpadPinch(phase, scale, x, y)`: phase is
// "begin" | "change" | "end", scale is cumulative since "begin", and x/y
// are the pinch centre in the web view's coordinates (CSS pixels).

final class TrackpadPinch: UIPinchGestureRecognizer, UIGestureRecognizerDelegate {
    private weak var webView: WKWebView?

    static func attach(to webView: WKWebView) {
        if webView.gestureRecognizers?.contains(where: { $0 is TrackpadPinch }) == true { return }
        let pinch = TrackpadPinch(target: nil, action: nil)
        pinch.addTarget(pinch, action: #selector(TrackpadPinch.pinched(_:)))
        pinch.webView = webView
        pinch.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)]
        pinch.cancelsTouchesInView = false
        pinch.delaysTouchesBegan = false
        pinch.delaysTouchesEnded = false
        pinch.delegate = pinch
        webView.addGestureRecognizer(pinch)
        NSLog("[TrackpadPinch] attached")
    }

    @objc private func pinched(_ g: UIPinchGestureRecognizer) {
        guard let web = webView else { return }
        let phase: String
        switch g.state {
        case .began: phase = "begin"
        case .changed: phase = "change"
        case .ended, .cancelled, .failed: phase = "end"
        default: return
        }
        let p = g.location(in: web)
        let scale = g.scale.isFinite && g.scale > 0 ? g.scale : 1
        web.evaluateJavaScript(
            "window.__trackpadPinch && window.__trackpadPinch('\(phase)', \(Double(scale)), \(Double(p.x)), \(Double(p.y)))",
            completionHandler: nil
        )
    }

    // Never stand in the way of WebKit's own recognisers.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        return true
    }
}
