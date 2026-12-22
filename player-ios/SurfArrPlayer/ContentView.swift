import SurfArrCore
import SwiftUI

private let accent = Color("AccentColor")
private let panel = Color(red: 0.07, green: 0.08, blue: 0.11).opacity(0.92)
private let muted = Color(white: 0.68)

/// The screen: the picture, and what goes over it.
struct ContentView: View {
    @EnvironmentObject private var model: PlayerModel
    @State private var showingInfo = true
    @State private var showingList = false
    @State private var hideTask: Task<Void, Never>?
    @State private var typed = ""
    @FocusState private var typing: Bool

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            PlayerLayerView(player: model.player)
                .ignoresSafeArea()

            // Taps and swipes over the picture
            Color.clear
                .contentShape(Rectangle())
                .ignoresSafeArea()
                .onTapGesture(count: 2) { showingList = true }
                .onTapGesture { showingInfo ? hideInfo() : wake() }
                .gesture(
                    DragGesture(minimumDistance: 40).onEnded { drag in
                        let dx = drag.translation.width
                        let dy = drag.translation.height
                        if abs(dy) > abs(dx) {
                            // Swipe up for the next channel, down for the one before
                            model.change(dy < 0 ? 1 : -1)
                            wake()
                        } else if dx > 80 {
                            showingList = true
                        }
                    }
                )

            if showingInfo, let ch = model.currentChannel {
                VStack {
                    Spacer()
                    HStack(alignment: .bottom, spacing: 12) {
                        Banner(channel: ch, on: model.nowNext(for: ch))
                        Spacer(minLength: 0)
                        Controls(showingList: $showingList, typing: $typing)
                    }
                    .padding(16)
                }
                .transition(.opacity)
            }

            if let status = model.status {
                StatusPanel(status: status) { model.tryAgain() }
            }

            // A number typed on a keyboard (an iPad's, say) goes to that channel
            TextField("", text: $typed)
                .keyboardType(.numberPad)
                .focused($typing)
                .frame(width: 1, height: 1)
                .opacity(0.01)
                .onSubmit { goToTyped() }
                .onChange(of: typed) { value in
                    if value.count >= 4 { goToTyped() }
                }

            if model.watchingWithoutServer {
                ApiTvView().environmentObject(model)
            }
        }
        .animation(.easeInOut(duration: 0.2), value: showingInfo)
        .sheet(isPresented: $showingList) {
            ChannelList { index in
                model.tune(index)
                showingList = false
                wake()
            } chooseServer: {
                showingList = false
                model.chooseServer()
            }
            .environmentObject(model)
            .presentationDetents([.large])
        }
        .fullScreenCover(isPresented: $model.showingSetup) {
            SetupView().environmentObject(model)
        }
        .onChange(of: model.current) { _ in wake() }
        .onAppear { wake() }
    }

    private func wake() {
        showingInfo = true
        hideTask?.cancel()
        hideTask = Task {
            try? await Task.sleep(nanoseconds: 4_500_000_000)
            if !Task.isCancelled { showingInfo = false }
        }
    }

    private func hideInfo() {
        hideTask?.cancel()
        showingInfo = false
    }

    private func goToTyped() {
        let number = typed
        typed = ""
        typing = false
        if !number.isEmpty { model.go(toNumber: number) }
    }
}

/// What is on: the channel, the programme, how far through it is, and what's next.
private struct Banner: View {
    let channel: Channel
    let on: NowNext

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 10) {
                Text(channel.number).font(.title3.bold()).foregroundColor(accent)
                Text(channel.name).font(.subheadline).foregroundColor(muted).lineLimit(1)
            }
            Text(on.now?.title ?? channel.name)
                .font(.headline)
                .foregroundColor(.white)
                .lineLimit(2)
            if on.now != nil {
                ProgressView(value: on.progress).tint(accent)
            }
            if let line = nextLine {
                Text(line).font(.caption).foregroundColor(muted).lineLimit(1)
            }
        }
        .padding(14)
        .frame(maxWidth: 440, alignment: .leading)
        .background(panel, in: RoundedRectangle(cornerRadius: 14))
    }

    private var nextLine: String? {
        let time = { (d: Date) in d.formatted(date: .omitted, time: .shortened) }
        if let now = on.now {
            return "\(time(now.start)) to \(time(now.stop))" + (on.next.map { " · Next: \($0.title)" } ?? "")
        }
        if let next = on.next { return "Next at \(time(next.start)): \(next.title)" }
        return nil
    }
}

private struct Controls: View {
    @EnvironmentObject private var model: PlayerModel
    @Binding var showingList: Bool
    var typing: FocusState<Bool>.Binding

    var body: some View {
        HStack(spacing: 4) {
            button("list.bullet", "Channels") { showingList = true }
            button("chevron.down", "Channel down") { model.change(-1) }
            button("chevron.up", "Channel up") { model.change(1) }
            if UIDevice.current.userInterfaceIdiom == .pad {
                button("number", "Type a channel number") { typing.wrappedValue = true }
            }
            AirPlayButton().frame(width: 44, height: 44)
        }
        .padding(6)
        .background(panel, in: RoundedRectangle(cornerRadius: 14))
    }

    private func button(_ symbol: String, _ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.title3)
                .foregroundColor(.white)
                .frame(width: 44, height: 44)
        }
        .accessibilityLabel(label)
    }
}

private struct StatusPanel: View {
    let status: PlayerModel.Status
    let retry: () -> Void

    var body: some View {
        VStack(spacing: 8) {
            if !status.canRetry, status.title.hasPrefix("Tuning") {
                ProgressView().tint(.white)
            }
            Text(status.title).font(.title3.bold()).foregroundColor(.white)
            if !status.detail.isEmpty {
                Text(status.detail).font(.subheadline).foregroundColor(muted).multilineTextAlignment(.center)
            }
            if status.canRetry {
                Button("Try again", action: retry)
                    .buttonStyle(.borderedProminent)
                    .tint(accent)
                    .padding(.top, 6)
            }
        }
        .padding(20)
        .frame(maxWidth: 420)
        .background(panel, in: RoundedRectangle(cornerRadius: 14))
        .padding(24)
        .allowsHitTesting(status.canRetry)
    }
}

/// Every channel, with what is on it now.
private struct ChannelList: View {
    @EnvironmentObject private var model: PlayerModel
    let pick: (Int) -> Void
    let chooseServer: () -> Void
    @State private var filter = ""

    var body: some View {
        NavigationStack {
            ScrollViewReader { scroller in
                List {
                    ForEach(Array(model.channels.enumerated()).filter { matches($0.element) }, id: \.element.id) { index, ch in
                        Button { pick(index) } label: {
                            HStack(spacing: 12) {
                                Text(ch.number)
                                    .font(.body.bold().monospacedDigit())
                                    .foregroundColor(accent)
                                    .frame(minWidth: 48, alignment: .leading)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(ch.name).font(.body.bold()).foregroundColor(.primary).lineLimit(1)
                                    if let now = model.nowNext(for: ch).now {
                                        Text(now.title).font(.subheadline).foregroundColor(.secondary).lineLimit(1)
                                    }
                                }
                                Spacer(minLength: 0)
                                if index == model.current {
                                    Image(systemName: "play.fill").foregroundColor(accent)
                                }
                            }
                        }
                        .id(ch.id)
                        .listRowBackground(index == model.current ? accent.opacity(0.15) : nil)
                    }
                }
                .listStyle(.plain)
                .searchable(text: $filter, prompt: "Channel name or number")
                .onAppear {
                    if let ch = model.currentChannel { scroller.scrollTo(ch.id, anchor: .center) }
                }
            }
            .navigationTitle("\(model.serverName) · \(model.channels.count) channels")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarLeading) {
                    Button("Server", action: chooseServer)
                }
            }
        }
    }

    private func matches(_ ch: Channel) -> Bool {
        let want = filter.trimmingCharacters(in: .whitespaces).lowercased()
        return want.isEmpty || ch.number.hasPrefix(want) || ch.name.lowercased().contains(want)
    }
}

/// Finding the server.
private struct SetupView: View {
    @EnvironmentObject private var model: PlayerModel

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                Image("Logo")
                    .resizable()
                    .frame(width: 76, height: 76)
                    .clipShape(RoundedRectangle(cornerRadius: 16))
                    .padding(.top, 40)
                Text("SurfArr Player").font(.title.bold())
                Text(model.setupMessage)
                    .font(.subheadline)
                    .foregroundColor(muted)
                    .multilineTextAlignment(.center)
                if model.searching { ProgressView() }
                ForEach(model.found, id: \.baseUrl) { tuner in
                    Button { model.connect(tuner.baseUrl) } label: {
                        VStack(spacing: 2) {
                            Text(tuner.name).font(.headline)
                            Text(tuner.baseUrl.replacingOccurrences(of: "http://", with: ""))
                                .font(.caption)
                                .foregroundColor(muted)
                        }
                        .frame(maxWidth: 320)
                        .padding(.vertical, 6)
                    }
                    .buttonStyle(.bordered)
                }
                TextField("192.168.1.50:8888", text: $model.address)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)
                    .frame(maxWidth: 320)
                    .submitLabel(.go)
                    .onSubmit { model.connectTyped() }
                    .padding(.top, 8)
                HStack(spacing: 12) {
                    Button("Connect") { model.connectTyped() }
                        .buttonStyle(.borderedProminent)
                        .tint(accent)
                    Button("Search again") { model.search() }
                        .buttonStyle(.bordered)
                        .disabled(model.searching)
                }
                if let error = model.setupError {
                    Text(error)
                        .font(.subheadline)
                        .foregroundColor(Color(red: 1, green: 0.48, blue: 0.48))
                        .multilineTextAlignment(.center)
                }
                if !model.channels.isEmpty {
                    Button("Back to watching") { model.closeSetup() }
                        .padding(.top, 8)
                }
                Divider().frame(maxWidth: 320).padding(.top, 16)
                Text("**No server?** Watch the SurfArr channels straight from the internet. Nothing to install.")
                    .font(.subheadline)
                    .foregroundColor(muted)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 320)
                Button("Watch without a server") { model.watchWithoutServer() }
                    .buttonStyle(.borderedProminent)
                    .tint(accent)
            }
            .padding(24)
            .frame(maxWidth: .infinity)
        }
        .background(Color(red: 0.043, green: 0.047, blue: 0.067).ignoresSafeArea())
        .preferredColorScheme(.dark)
    }
}
