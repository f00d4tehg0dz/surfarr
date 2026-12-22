import AVFoundation
import Foundation
import SurfArrCore
import UIKit

/// Everything the screen shows, and the player behind it: finding a server,
/// its channels and guide, and tuning.
@MainActor
final class PlayerModel: ObservableObject {
    struct Status: Equatable {
        var title: String
        var detail: String = ""
        var canRetry = false
    }

    // Finding a server
    @Published var showingSetup = true
    /// No server: the public SurfArr channels in a web view (ApiTvView)
    @Published private(set) var watchingWithoutServer = false
    @Published var setupMessage = "Looking for SurfArr on your network…"
    @Published var found: [Scan.Found] = []
    @Published var setupError: String?
    @Published var searching = false
    @Published var address = ""

    // Watching
    @Published private(set) var channels: [Channel] = []
    @Published private(set) var guide: [String: [Programme]] = [:]
    @Published private(set) var current = -1
    @Published private(set) var serverName = "SurfArr"
    @Published var status: Status?
    @Published private(set) var clock = Date()

    let player = AVPlayer()
    private(set) var base = ""
    private var session: String?
    private var attempts = 0
    private var tunedAt = Date()
    private var lastSeconds = -1.0
    private var lastMoved = Date()
    private var tuneTask: Task<Void, Never>?
    private var statusWatch: NSKeyValueObservation?
    private var timers: [Timer] = []
    private var putAwayAt: Date?

    private static let firstPictureSeconds = 75.0 // the channel's first piece can take a while: finding the video, then a keyframe
    private static let stallSeconds = 30.0 // between videos the stream pauses while the next one is found
    private static let maxAttempts = 4

    private let defaults = UserDefaults.standard
    private let http: URLSession = {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 90 // a channel's first piece is waited for
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: config)
    }()

    init() {
        player.automaticallyWaitsToMinimizeStalling = true
        player.allowsExternalPlayback = true
        address = (defaults.string(forKey: "tuner") ?? "").replacingOccurrences(of: "http://", with: "")
        NotificationCenter.default.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: nil, queue: .main) { [weak self] note in
            let item = note.object as? AVPlayerItem
            Task { @MainActor in
                guard let self, item === self.player.currentItem else { return }
                self.retry("The stream broke off.")
            }
        }
        NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: nil, queue: .main) { [weak self] note in
            let item = note.object as? AVPlayerItem
            Task { @MainActor in
                guard let self, item === self.player.currentItem else { return }
                self.retry("The stream ended.")
            }
        }
        timers.append(Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.watchdog() }
        })
        timers.append(Timer.scheduledTimer(withTimeInterval: 20, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.clock = Date() }
        })
        timers.append(Timer.scheduledTimer(withTimeInterval: 600, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.loadGuide() }
        })

        if defaults.string(forKey: "mode") == "api" {
            showingSetup = false
            watchingWithoutServer = true
        } else if let saved = defaults.string(forKey: "tuner"), !saved.isEmpty {
            connect(saved)
        } else {
            search(autoConnect: true)
        }
    }

    var currentChannel: Channel? { channels.indices.contains(current) ? channels[current] : nil }

    func nowNext(for channel: Channel) -> NowNext {
        Guide.nowNext(guide[channel.number], at: clock)
    }

    // MARK: finding and connecting

    func search(autoConnect: Bool = false) {
        guard !searching else { return }
        searching = true
        setupMessage = "Looking for SurfArr on your network…"
        found = []
        Task {
            let tuners = await scanForTuners()
            searching = false
            guard showingSetup else { return }
            found = tuners
            setupMessage = tuners.isEmpty
                ? "No server answered. Type its address below: the one you open the SurfArr dashboard at. If iOS asked about your local network, it needs to be allowed (Settings, SurfArr, Local Network)."
                : "Pick your server:"
            if autoConnect, tuners.count == 1 { connect(tuners[0].baseUrl) }
        }
    }

    func connectTyped() {
        let typed = address.trimmingCharacters(in: .whitespaces)
        if !typed.isEmpty { connect(typed) }
    }

    private func fetch(_ url: String, timeout: TimeInterval = 15) async throws -> Data {
        guard let u = URL(string: url) else { throw Failure("That isn't an address: \(url)") }
        var request = URLRequest(url: u)
        request.timeoutInterval = timeout
        let (data, response) = try await http.data(for: request)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else {
            let said = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw Failure(said ?? "The server answered \(code)")
        }
        return data
    }

    struct Failure: LocalizedError {
        let message: String
        init(_ message: String) { self.message = message }
        var errorDescription: String? { message }
    }

    func connect(_ typed: String) {
        guard let parsed = Addr.parseBase(typed) else {
            showSetup("That isn't an address: \(typed)")
            return
        }
        setupError = nil
        setupMessage = "Connecting to \(parsed.url.replacingOccurrences(of: "http://", with: ""))…"
        Task {
            do {
                let info = try? await fetch("\(parsed.url)/discover.json")
                let lineup = Guide.parseLineup(try await fetch("\(parsed.url)/lineup.json"), baseUrl: parsed.url)
                guard !lineup.isEmpty else { throw Failure("That server has no channels switched on yet.") }
                let name = info.flatMap { Scan.readDiscover($0, baseUrl: parsed.url)?.name } ?? "SurfArr"
                base = parsed.url
                serverName = name
                channels = lineup
                guide = [:]
                defaults.set(base, forKey: "tuner")
                address = base.replacingOccurrences(of: "http://", with: "")
                showingSetup = false
                loadGuide()
                let last = Guide.findByNumber(channels, defaults.string(forKey: "channel") ?? "")
                tune(last ?? 0)
            } catch {
                showSetup("Could not connect to \(parsed.url.replacingOccurrences(of: "http://", with: "")): \(error.localizedDescription)")
            }
        }
    }

    func showSetup(_ error: String?) {
        stop()
        showingSetup = true
        setupError = error
        status = nil
    }

    func chooseServer() {
        showSetup(nil)
        search()
    }

    // MARK: no server

    func watchWithoutServer() {
        stop()
        defaults.set("api", forKey: "mode")
        showingSetup = false
        status = nil
        watchingWithoutServer = true
    }

    func leaveApiMode() {
        defaults.set("server", forKey: "mode")
        watchingWithoutServer = false
        chooseServer()
    }

    /// Back from choosing a server, to what was on
    func closeSetup() {
        guard !channels.isEmpty, !base.isEmpty else { return }
        showingSetup = false
        tune(Guide.findByNumber(channels, defaults.string(forKey: "channel") ?? "") ?? 0)
    }

    func loadGuide() {
        let from = base
        let lineup = channels
        guard !from.isEmpty else { return }
        Task {
            guard let data = try? await fetch("\(from)/epg.xml", timeout: 30) else { return } // the channels still play without a guide
            let text = String(decoding: data, as: UTF8.self)
            let matched = await Task.detached(priority: .utility) { Guide.matchGuide(lineup, Guide.parseXmltv(text)) }.value
            guard from == base else { return }
            guide = matched
            clock = Date()
        }
    }

    // MARK: playing

    private func endSession() {
        guard let id = session, !base.isEmpty, let url = URL(string: "\(base)/hls/s/\(id)") else { return }
        session = nil
        // Lets go of the tuner now, rather than when the server notices nobody is asking
        var request = URLRequest(url: url)
        request.httpMethod = "DELETE"
        request.timeoutInterval = 5
        http.dataTask(with: request).resume()
    }

    private func stop() {
        tuneTask?.cancel()
        tuneTask = nil
        statusWatch = nil
        player.pause()
        player.replaceCurrentItem(with: nil)
        endSession()
        UIApplication.shared.isIdleTimerDisabled = false
    }

    func tune(_ index: Int, keepAttempts: Bool = false) {
        guard channels.indices.contains(index) else { return }
        stop()
        let ch = channels[index]
        current = index
        if !keepAttempts { attempts = 0 }
        tunedAt = Date()
        lastSeconds = -1
        lastMoved = Date()
        defaults.set(ch.number, forKey: "channel")
        guard let master = Guide.hlsUrl(for: ch, base: base) else {
            status = Status(title: "This channel can't play on iPhone", detail: "\(ch.number) \(ch.name) comes from a tuner that only sends MPEG-TS. SurfArr's own channels play.")
            return
        }
        status = Status(title: "Tuning…", detail: "\(ch.number) \(ch.name)")
        UIApplication.shared.isIdleTimerDisabled = true
        tuneTask = Task {
            do {
                // The master playlist starts a viewing on the server and
                // answers once it has a first piece; it says which viewing
                let text = String(decoding: try await fetch(master, timeout: 90), as: UTF8.self)
                guard !Task.isCancelled else { return }
                guard let id = Guide.hlsSession(inMaster: text), let live = URL(string: "\(base)/hls/s/\(id)/live.m3u8") else {
                    throw Failure("The server's answer wasn't a playlist.")
                }
                session = id
                let item = AVPlayerItem(url: live)
                item.preferredForwardBufferDuration = 8
                statusWatch = item.observe(\.status, options: [.new]) { [weak self] item, _ in
                    guard item.status == .failed else { return }
                    let why = item.error?.localizedDescription ?? "The player gave up."
                    Task { @MainActor in
                        guard let self, item === self.player.currentItem else { return }
                        self.retry(why)
                    }
                }
                player.replaceCurrentItem(with: item)
                player.play()
            } catch is CancellationError {
                return
            } catch {
                if Task.isCancelled { return }
                if (error as? URLError)?.code == .cancelled { return }
                retry(error.localizedDescription)
            }
        }
    }

    private func retry(_ why: String) {
        guard channels.indices.contains(current) else { return }
        stop()
        attempts += 1
        let ch = channels[current]
        if attempts > Self.maxAttempts {
            status = Status(title: "This channel isn't answering", detail: "\(ch.number) \(ch.name). \(why)", canRetry: true)
            return
        }
        status = Status(title: "Tuning…", detail: "\(ch.number) \(ch.name)")
        let at = current
        let wait = 1.5 * Double(attempts)
        tuneTask = Task {
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            guard !Task.isCancelled, current == at else { return }
            tune(at, keepAttempts: true)
        }
    }

    func tryAgain() {
        if current >= 0 { tune(current) }
    }

    /// Is the picture moving? If not for a while, tune again: the server puts
    /// a new viewing back where the guide is.
    private func watchdog() {
        guard player.currentItem != nil else { return }
        let now = Date()
        let seconds = player.currentTime().seconds
        if player.timeControlStatus == .playing, seconds.isFinite, seconds > lastSeconds + 0.2 {
            lastSeconds = seconds
            lastMoved = now
            attempts = 0
            if status != nil, status?.canRetry == false { status = nil }
            return
        }
        let started = lastSeconds >= 0
        if started ? now.timeIntervalSince(lastMoved) > Self.stallSeconds : now.timeIntervalSince(tunedAt) > Self.firstPictureSeconds {
            retry("The stream stopped.")
        }
    }

    func change(_ delta: Int) {
        guard !channels.isEmpty else { return }
        tune(Guide.step(count: channels.count, index: current, delta: delta))
    }

    func go(toNumber typed: String) {
        if let index = Guide.findByNumber(channels, typed) { tune(index) }
    }

    // MARK: the app going away and coming back

    /// Nobody is watching: let go of the tuner
    func putAway() {
        guard !showingSetup, current >= 0 else { return }
        putAwayAt = Date()
        stop()
    }

    func resume() {
        guard putAwayAt != nil else { return }
        putAwayAt = nil
        if !showingSetup, current >= 0 { tune(current) }
    }
}
