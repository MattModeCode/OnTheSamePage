import Foundation

// What core.js returns from view(). See src/mobile/core.cjs.

struct BoardState: Decodable, Equatable {
    var repo = ""
    var name = ""
    var linked = false
    var tokenPage: URL?
    var sync = SyncStatus()
    var devices: [Device] = []
    var courses: [String] = []
    var cards: [Card] = []
    var notices: [Notice] = []
}

struct SyncStatus: Decodable, Equatable {
    var state = "off"
    var lastPullAt: String?
    var lastError = ""
}

struct Device: Decodable, Equatable, Identifiable {
    let id: String
    let name: String
    let lastSeenAt: String?
}

struct Subtask: Decodable, Equatable {
    var title: String
    var done: Bool

    var json: [String: Any] { ["title": title, "done": done] }
}

struct Card: Decodable, Equatable, Identifiable {
    let id: String
    let source: String
    let course: String
    let title: String
    let kind: String
    let dueAt: String?
    let status: String
    let doneAt: String?
    let submittedAt: String?
    let progressDone: Int?
    let progressTotal: Int?
    let subtasks: [Subtask]
    let lane: String

    var isOpen: Bool { status == "todo" }
}

struct Notice: Decodable, Equatable, Identifiable {
    let id: String
    let course: String
    let title: String
    let summary: String?
    let postedAt: String?
    let url: URL?
    let status: String
}

/// The core keeps every time as a UTC string from JavaScript's toISOString().
enum ISO {
    private static let style = Date.ISO8601FormatStyle(includingFractionalSeconds: true)

    static func date(_ text: String?) -> Date? { text.flatMap { try? style.parse($0) } }
    static func text(_ date: Date) -> String { date.formatted(style) }
}
