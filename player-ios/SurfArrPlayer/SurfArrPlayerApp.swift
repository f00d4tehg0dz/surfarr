import AVFoundation
import SwiftUI

@main
struct SurfArrPlayerApp: App {
    @StateObject private var model = PlayerModel()
    @Environment(\.scenePhase) private var scenePhase

    init() {
        // Plays with the ring/silent switch on, like any video app
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(model)
                .preferredColorScheme(.dark)
                .statusBarHidden(true)
                .persistentSystemOverlays(.hidden)
        }
        .onChange(of: scenePhase) { phase in
            switch phase {
            case .active: model.resume()
            case .background: model.putAway()
            default: break
            }
        }
    }
}
