import SurfArrCore
import SwiftUI
import WebKit

/// No server: the public SurfArr channels in a web view. Surfing (tap for
/// CH −, Channels, CH +, Mute; a keyboard's arrows and numbers) is the page's.
struct ApiTvView: View {
    @EnvironmentObject private var model: PlayerModel
    @State private var failed = false
    @State private var reload = 0

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Color.black.ignoresSafeArea()
            WatchPage(failed: $failed, reload: reload)
                .ignoresSafeArea()
            if failed {
                VStack(spacing: 14) {
                    Text("Can't reach the SurfArr channels. Check the internet connection.")
                        .multilineTextAlignment(.center)
                        .foregroundColor(.white)
                    Button("Try again") { failed = false; reload += 1 }
                        .buttonStyle(.borderedProminent)
                        .tint(Color("AccentColor"))
                }
                .padding(32)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color.black)
            }
            Button("Use my server") { model.leaveApiMode() }
                .font(.caption.bold())
                .buttonStyle(.bordered)
                .tint(.white)
                .opacity(0.7)
                .padding(12)
        }
        .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
        .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
    }
}

private struct WatchPage: UIViewRepresentable {
    @Binding var failed: Bool
    let reload: Int

    func makeCoordinator() -> Coordinator { Coordinator(failed: $failed) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        // Channels start playing on their own, with sound, in the page, like a TV
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let web = WKWebView(frame: .zero, configuration: config)
        web.isOpaque = false
        web.backgroundColor = .black
        web.scrollView.backgroundColor = .black
        web.scrollView.isScrollEnabled = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.navigationDelegate = context.coordinator
        web.load(URLRequest(url: ApiTv.url))
        context.coordinator.loaded = reload
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        if context.coordinator.loaded != reload {
            context.coordinator.loaded = reload
            web.load(URLRequest(url: ApiTv.url))
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        @Binding var failed: Bool
        var loaded = 0

        init(failed: Binding<Bool>) { _failed = failed }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            // The page's own frames (YouTube, archive.org) load inside it; the page itself stays on surfarr.tv
            let mainFrame = action.targetFrame?.isMainFrame ?? true
            decisionHandler(!mainFrame || ApiTv.isOwnPage(action.request.url?.host) ? .allow : .cancel)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            failed = true
        }
    }
}
