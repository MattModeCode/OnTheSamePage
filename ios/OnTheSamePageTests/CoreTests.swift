import XCTest
@testable import OnTheSamePage

/// Runs the real bridge against the stand-in GitHub from test/support/fake-github.cjs; scripts/test-ios.sh starts it.
/// The merge rules themselves are covered by test/mobile-sync.test.cjs.
@MainActor
final class CoreTests: XCTestCase {
    private var folders: [URL] = []
    private var keychains: [Keychain] = []

    override func tearDown() async throws {
        for keychain in keychains { try keychain.write(nil) }
        for folder in folders { try? FileManager.default.removeItem(at: folder) }
    }

    private func phone() -> (core: Core, reopen: () -> Core) {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        let keychain = Keychain(service: "test.\(UUID().uuidString)")
        folders.append(folder)
        keychains.append(keychain)
        let open = { Core(folder: folder, keychain: keychain) }
        return (open(), open)
    }

    private func link(_ core: Core, name: String) async throws {
        try await core.run("connect", ["repo": "student/sync-data", "token": "github_pat_test_only", "name": name])
        try await core.run("syncNow")
        XCTAssertEqual(core.state.sync.lastError, "")
        XCTAssertEqual(core.state.sync.state, "ok")
    }

    private func card(_ core: Core, _ title: String) throws -> Card {
        try XCTUnwrap(core.state.cards.first { $0.title == title }, "No ticket called \(title)")
    }

    func testTwoPhonesShareTickets() async throws {
        let first = phone().core, second = phone().core
        try await link(first, name: "First")
        try await link(second, name: "Second")
        let title = "Résumé 📄 \(UUID().uuidString)"
        let due = Date(timeIntervalSince1970: 2_000_000_000)
        try first.perform("create", [["title": title, "course": "MATH 1A03", "dueAt": ISO.text(due), "subtasks": [["title": "Draft", "done": false]]]])
        try await first.run("flush")
        try await second.run("syncNow")
        let received = try card(second, title)
        XCTAssertEqual(ISO.date(received.dueAt), due)
        XCTAssertEqual(received.lane, "later")
        XCTAssertTrue(second.state.devices.contains { $0.name == "First" })

        try second.perform("toggleSubtask", [received.id, 0, "Draft"])
        try second.perform("done", [received.id])
        try await second.run("flush")
        try await first.run("syncNow")
        XCTAssertEqual(try card(first, title).lane, "done")
        XCTAssertEqual(try card(first, title).subtasks, [Subtask(title: "Draft", done: true)])
    }

    func testChangesSendThemselves() async throws {
        let first = phone().core, second = phone().core
        try await link(first, name: "First")
        try await link(second, name: "Second")
        let title = "On a timer \(UUID().uuidString)"
        try first.perform("create", [["title": title]])
        try await Task.sleep(for: .seconds(4))
        try await second.run("syncNow")
        XCTAssertNoThrow(try card(second, title))
    }

    func testTicketsAndLinkSurviveARestart() async throws {
        let (core, reopen) = phone()
        try await link(core, name: "Restarted")
        try core.perform("create", [["title": "Kept"]])
        let again = reopen()
        XCTAssertNoThrow(try card(again, "Kept"))
        XCTAssertTrue(again.state.linked)
        XCTAssertEqual(again.state.name, "Restarted")
    }

    func testDamagedFileIsSetAside() throws {
        let (core, reopen) = phone()
        try core.perform("create", [["title": "Kept"]])
        try Data("{\"cards\":[".utf8).write(to: folders[0].appending(path: "board.json"))
        XCTAssertEqual(reopen().state.cards, [])
        XCTAssertTrue(FileManager.default.fileExists(atPath: folders[0].appending(path: "board-unreadable.json").path))
    }

    func testRefusesBadInput() async throws {
        let core = phone().core
        XCTAssertThrowsError(try core.perform("create", [["title": "  "]])) { XCTAssertEqual($0.localizedDescription, "A card needs a title.") }
        do {
            try await core.run("connect", ["repo": "student/sync-data", "token": "github_pat_wrong_token", "name": "Phone"])
            XCTFail("A wrong token was accepted.")
        } catch { XCTAssertEqual(error.localizedDescription, "GitHub did not accept the token.") }
        XCTAssertFalse(core.state.linked)
    }

    func testAnEditNeverOverwritesANewerOne() throws {
        let core = phone().core
        try core.perform("create", [["title": "Old", "subtasks": [["title": "One", "done": false]]]])
        let opened = try card(core, "Old")
        try core.perform("edit", [opened.id, ["title": "New"], ["title": "Old"]])
        XCTAssertThrowsError(try core.perform("edit", [opened.id, ["title": "Mine"], ["title": "Old"]]))
        try core.perform("edit", [opened.id, ["subtasks": []], ["subtasks": opened.subtasks.map(\.json)]])
        XCTAssertEqual(try card(core, "New").subtasks, [])
    }

    func testDueWordsAndUrgency() {
        let now = Calendar.current.date(from: DateComponents(year: 2026, month: 9, day: 14, hour: 9))!
        let hour = 3600.0
        let cases: [(Double, Urgency, String)] = [
            (-49 * hour, .overdue, "Overdue 2 days"), (-60, .overdue, "Overdue 1 hour"), (30 * 60, .red, "In 30 min"),
            (2 * hour, .red, "Today"), (25 * hour, .orange, "Tomorrow"), (4 * 24 * hour, .yellow, "Fri"), (9 * 24 * hour, .grey, "Sep 23"),
        ]
        for (offset, urgency, words) in cases {
            let due = now.addingTimeInterval(offset)
            XCTAssertEqual(Urgency(due: due, now: now), urgency)
            XCTAssertTrue(Urgency.label(due: due, now: now).hasPrefix(words), Urgency.label(due: due, now: now))
        }
    }
}
