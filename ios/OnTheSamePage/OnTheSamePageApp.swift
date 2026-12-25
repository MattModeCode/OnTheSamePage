import SwiftUI

@main
struct OnTheSamePageApp: App {
    @State private var core = Core()
    @State private var tab = Tab.board
    @Environment(\.scenePhase) private var phase

    enum Tab { case board, notices, settings }

    var body: some Scene {
        WindowGroup {
            TabView(selection: $tab) {
                BoardView(connect: { tab = .settings })
                    .tabItem { Label("Board", systemImage: "rectangle.split.3x1") }.tag(Tab.board)
                NoticesView()
                    .tabItem { Label("Notices", systemImage: "bell") }.tag(Tab.notices)
                    .badge(core.state.notices.filter { $0.status == "unread" }.count)
                SettingsView()
                    .tabItem { Label("Settings", systemImage: "slider.horizontal.3") }.tag(Tab.settings)
            }
            .tint(.ink)
            .environment(core)
            .alert("Something went wrong", isPresented: Binding(get: { core.problem != nil }, set: { if !$0 { core.problem = nil } })) {
                Button("OK", role: .cancel) {}
            } message: { Text(core.problem ?? "") }
            .onReceive(Timer.publish(every: 60, on: .main, in: .common).autoconnect()) { _ in core.refresh() }
        }
        .onChange(of: phase) { _, phase in
            switch phase {
            case .active: Task { try? await core.run("syncNow") }
            case .background: sendBeforeLeaving()
            default: break
            }
        }
    }

    /// iOS stops the app moments after it leaves the screen, so ask for enough time to send the last change.
    private func sendBeforeLeaving() {
        var task = UIBackgroundTaskIdentifier.invalid
        let end = { UIApplication.shared.endBackgroundTask(task); task = .invalid }
        task = UIApplication.shared.beginBackgroundTask { end() }
        Task { try? await core.run("flush"); if task != .invalid { end() } }
    }
}
