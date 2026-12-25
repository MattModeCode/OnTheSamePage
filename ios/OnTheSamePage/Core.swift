import CryptoKit
import Foundation
@preconcurrency import JavaScriptCore
import Observation
import OSLog

struct CoreError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

/// Runs core.js, the desktop app's own sync code, and lends it the phone's storage, keychain, timers and network.
/// Everything happens on the main thread, so the script never sees two calls at once.
@MainActor @Observable
final class Core {
    private(set) var state = BoardState()
    /// The last action that failed, for an alert.
    var problem: String?

    @ObservationIgnored private let context = JSContext()!
    @ObservationIgnored private let folder: URL
    @ObservationIgnored private let keychain: Keychain
    @ObservationIgnored private let session: URLSession
    @ObservationIgnored private var timers: [Int32: Timer] = [:]
    @ObservationIgnored private var lastTimer: Int32 = 0
    @ObservationIgnored private var refreshPending = false
    @ObservationIgnored private let logger = Logger(subsystem: "app.onthesamepage.mobile", category: "sync")

    init(folder: URL = .applicationSupportDirectory, keychain: Keychain = Keychain(service: "app.onthesamepage.mobile")) {
        self.folder = folder
        self.keychain = keychain
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.timeoutIntervalForRequest = 20
        session = URLSession(configuration: configuration)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        load()
        call("start")
        refresh()
    }

    /// Runs an action and shows its error, if any.
    func act(_ name: String, _ arguments: Any...) {
        do { try perform(name, arguments) } catch { problem = error.localizedDescription }
    }

    /// Runs an action for a screen that shows the error itself.
    func perform(_ name: String, _ arguments: [Any]) throws {
        let answer = context.objectForKeyedSubscript("core").invokeMethod("call", withArguments: [name, try json(arguments)])
        _ = try value(answer?.toString())
        refresh()
    }

    /// Runs an action that waits on the network.
    func run(_ name: String, _ arguments: [String: Any]? = nil) async throws {
        let text = try json(arguments.map { [$0] } ?? [])
        let answer: String = await withCheckedContinuation { continuation in
            let done: @convention(block) (String) -> Void = { continuation.resume(returning: $0) }
            context.objectForKeyedSubscript("core").invokeMethod("run", withArguments: [name, text, JSValue(object: done, in: context)!])
        }
        _ = try value(answer)
        refresh()
    }

    /// Lanes depend on the time, so screens also call this once a minute.
    func refresh() {
        let answer = context.objectForKeyedSubscript("core").invokeMethod("call", withArguments: ["view", "[]"])
        do {
            let next = try JSONDecoder().decode(Answer<BoardState>.self, from: Data((answer?.toString() ?? "").utf8)).value
            if let next, next != state { state = next }
        } catch { logger.error("Could not read the board: \(error, privacy: .public)") }
    }

    // MARK: - Answers

    private struct Answer<Value: Decodable>: Decodable {
        let value: Value?
        let error: String?
    }

    private func json(_ arguments: [Any]) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: arguments), as: UTF8.self)
    }

    private func value(_ answer: String?) throws -> Any? {
        let parsed = try JSONSerialization.jsonObject(with: Data((answer ?? "").utf8)) as? [String: Any]
        if let message = parsed?["error"] as? String { throw CoreError(message: message) }
        return parsed?["value"]
    }

    private func call(_ name: String) {
        context.objectForKeyedSubscript("core").invokeMethod("call", withArguments: [name, "[]"])
    }

    // MARK: - What the script needs from the phone

    private func load() {
        context.exceptionHandler = { [logger] _, exception in
            logger.error("Script error: \(exception?.toString() ?? "unknown", privacy: .public)")
        }
        let native = JSValue(newObjectIn: context)!
        func provide(_ name: String, _ block: Any) { native.setObject(block, forKeyedSubscript: name as NSString) }

        let deviceId = savedDeviceId()
        provide("deviceId", { deviceId } as @convention(block) () -> String)
        provide("randomId", { UUID().uuidString.lowercased() } as @convention(block) () -> String)
        provide("sha256", { SHA256.hash(data: Data($0.utf8)).map { String(format: "%02x", $0) }.joined() } as @convention(block) (String) -> String)
        provide("toBase64", { Data($0.utf8).base64EncodedString() } as @convention(block) (String) -> String)
        // GitHub breaks base64 into lines.
        provide("fromBase64", { String(decoding: Data(base64Encoded: $0, options: .ignoreUnknownCharacters) ?? Data(), as: UTF8.self) } as @convention(block) (String) -> String)
        provide("byteLength", { Int32($0.utf8.count) } as @convention(block) (String) -> Int32)

        provide("load", { [unowned self] in MainActor.assumeIsolated { savedState() } } as @convention(block) () -> String?)
        provide("save", { [unowned self] text in MainActor.assumeIsolated { orThrow { try write(text) } } } as @convention(block) (String) -> Void)
        provide("token", { [keychain] in keychain.read() } as @convention(block) () -> String?)
        provide("saveToken", { [unowned self] token in MainActor.assumeIsolated { orThrow { try keychain.write(token.isNull ? nil : token.toString()) } } } as @convention(block) (JSValue) -> Void)
        provide("log", { [logger] text in logger.info("\(text, privacy: .public)") } as @convention(block) (String) -> Void)
        provide("changed", { [unowned self] in MainActor.assumeIsolated { refreshSoon() } } as @convention(block) () -> Void)
        provide("setTimer", { [unowned self] work, milliseconds in MainActor.assumeIsolated { setTimer(work, milliseconds) } } as @convention(block) (JSValue, Double) -> Int32)
        provide("clearTimer", { [unowned self] id in MainActor.assumeIsolated { _ = timers.removeValue(forKey: id)?.invalidate() } } as @convention(block) (Int32) -> Void)
        provide("fetch", { [unowned self] url, method, headers, body, done in
            MainActor.assumeIsolated { fetch(url, method: method, headers: headers, body: body.isNull ? nil : body.toString(), done: done) }
        } as @convention(block) (String, String, String, JSValue, JSValue) -> Void)

        context.setObject(native, forKeyedSubscript: "native" as NSString)
        let script = Bundle.main.url(forResource: "core", withExtension: "js")!
        context.evaluateScript(try! String(contentsOf: script, encoding: .utf8), withSourceURL: script)
    }

    private func refreshSoon() {
        guard !refreshPending else { return }
        refreshPending = true
        Task { refreshPending = false; refresh() }
    }

    private func setTimer(_ work: JSValue, _ milliseconds: Double) -> Int32 {
        lastTimer += 1
        let id = lastTimer
        timers[id] = Timer.scheduledTimer(withTimeInterval: milliseconds / 1000, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.timers[id] = nil
                work.call(withArguments: [])
            }
        }
        return id
    }

    private func fetch(_ address: String, method: String, headers: String, body: String?, done: JSValue) {
        var address = address
        #if DEBUG
        // Tests and the simulator use the stand-in from test/support/fake-github.cjs.
        if let stand = ProcessInfo.processInfo.environment["OTS_GITHUB_API"] { address = address.replacing("https://api.github.com", with: stand) }
        #endif
        guard let url = URL(string: address) else { done.call(withArguments: ["That address is not valid."]); return }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpBody = body.map { Data($0.utf8) }
        for (name, value) in (try? JSONDecoder().decode([String: String].self, from: Data(headers.utf8))) ?? [:] { request.setValue(value, forHTTPHeaderField: name) }
        Task {
            do {
                let (data, response) = try await session.data(for: request)
                let http = response as! HTTPURLResponse
                let received = Dictionary(uniqueKeysWithValues: http.allHeaderFields.map { (String(describing: $0).lowercased(), String(describing: $1)) })
                let headers = String(decoding: try JSONEncoder().encode(received), as: UTF8.self)
                done.call(withArguments: [NSNull(), http.statusCode, headers, String(decoding: data, as: UTF8.self)])
            } catch { done.call(withArguments: [error.localizedDescription]) }
        }
    }

    // MARK: - Storage

    private var stateFile: URL { folder.appending(path: "board.json") }

    private func savedState() -> String? {
        guard FileManager.default.fileExists(atPath: stateFile.path) else { return nil }
        if let data = try? Data(contentsOf: stateFile), (try? JSONSerialization.jsonObject(with: data)) != nil { return String(decoding: data, as: UTF8.self) }
        // Set aside rather than overwritten; the next sync brings the tickets back.
        logger.error("The saved board could not be read.")
        let aside = folder.appending(path: "board-unreadable.json")
        try? FileManager.default.removeItem(at: aside)
        try? FileManager.default.moveItem(at: stateFile, to: aside)
        return nil
    }

    private func write(_ text: String) throws {
        do { try Data(text.utf8).write(to: stateFile, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]) }
        catch { throw CoreError(message: "This change could not be saved on your iPhone. \(error.localizedDescription)") }
    }

    /// Left out of backups: a phone restored from this one must sync as a device of its own.
    private func savedDeviceId() -> String {
        var file = folder.appending(path: "device-id")
        if let id = try? String(contentsOf: file, encoding: .utf8), UUID(uuidString: id) != nil { return id }
        let id = UUID().uuidString.lowercased()
        try? Data(id.utf8).write(to: file, options: .atomic)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? file.setResourceValues(values)
        return id
    }

    /// Turns a Swift error into a JavaScript one, so the script stops and reports it.
    private func orThrow(_ work: () throws -> Void) {
        do { try work() } catch { context.exception = JSValue(newErrorFromMessage: error.localizedDescription, in: context) }
    }
}
