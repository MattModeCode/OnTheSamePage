import SwiftUI

struct SettingsView: View {
    @Environment(Core.self) private var core
    @State private var repo = ""
    @State private var token = ""
    @State private var name = UIDevice.current.name
    @State private var failure: String?
    @State private var isBusy = false
    @State private var isDisconnecting = false

    var body: some View {
        NavigationStack {
            Form {
                if core.state.linked { linked } else { connect }
                Section("This app") {
                    if let expiry = Self.expiry { LabeledContent("Reinstall by", value: expiry.formatted(date: .abbreviated, time: .shortened)) }
                    LabeledContent("Version", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
                }
            }
            .scrollContentBackground(.hidden)
            .background(Color.ground)
            .navigationTitle("Settings")
            .multilineTextAlignment(.trailing)
        }
    }

    @ViewBuilder private var linked: some View {
        Section("Sync") {
            LabeledContent("Repo", value: core.state.repo)
            LabeledContent("Status", value: status)
            if !core.state.sync.lastError.isEmpty { Text(core.state.sync.lastError).foregroundStyle(Color.error) }
            Button("Sync now") { work { try await core.run("syncNow") } }.disabled(isBusy)
            Button("Disconnect", role: .destructive) { isDisconnecting = true }.disabled(isBusy)
                .confirmationDialog("Disconnect this iPhone? Your tickets stay on it but stop syncing.", isPresented: $isDisconnecting, titleVisibility: .visible) {
                    Button("Disconnect", role: .destructive) { work { try await core.run("disconnect") } }
                }
        }
        Section("Other devices, last change") {
            if core.state.devices.isEmpty { Text("No other devices yet").foregroundStyle(Color.muted) }
            ForEach(core.state.devices) { device in
                LabeledContent(device.name, value: ISO.date(device.lastSeenAt).map { $0.formatted(.dateTime.month(.abbreviated).day().hour().minute()) } ?? "")
            }
        }
    }

    private var connect: some View {
        Section {
            LabeledContent("Sync repo") {
                TextField("owner/name", text: $repo).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL).accessibilityLabel("Sync repo")
            }
            LabeledContent("GitHub token") { SecureField("github_pat_…", text: $token).accessibilityLabel("GitHub token") }
            LabeledContent("This iPhone") { TextField("Name", text: $name).accessibilityLabel("Name for this iPhone") }
            if let page = core.state.tokenPage {
                Link(destination: page) { LabeledContent("Create a token on GitHub") { Image(systemName: "arrow.up.right") } }
            }
            if let failure { Text(failure).foregroundStyle(Color.error) }
            Button(isBusy ? "Connecting…" : "Connect") {
                work {
                    try await core.run("connect", ["repo": repo, "token": token, "name": name])
                    token = ""
                }
            }
            .fontWeight(.semibold)
            .disabled(isBusy || repo.isEmpty || token.isEmpty)
        } header: { Text("Connect to your computer") } footer: {
            Text("Enter the same private repo as in Settings, Devices on your computer, and a token that can only read and write it.")
        }
    }

    private var status: String {
        switch core.state.sync.state {
        case "ok": ISO.date(core.state.sync.lastPullAt).map { "Synced at \($0.formatted(date: .omitted, time: .shortened))" } ?? "Synced"
        case "off": "Syncing…"
        case "auth": "Token not accepted"
        default: "Not syncing"
        }
    }

    private func work(_ action: @escaping () async throws -> Void) {
        failure = nil
        isBusy = true
        Task {
            do { try await action() } catch { failure = error.localizedDescription }
            isBusy = false
        }
    }

    /// When a free Apple account's install stops opening. The simulator has no profile, so nothing shows there.
    private static let expiry: Date? = {
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"), let data = try? Data(contentsOf: url),
              let start = data.range(of: Data("<?xml".utf8)), let end = data.range(of: Data("</plist>".utf8)),
              let profile = try? PropertyListSerialization.propertyList(from: data[start.lowerBound..<end.upperBound], format: nil) as? [String: Any]
        else { return nil }
        return profile["ExpirationDate"] as? Date
    }()
}
