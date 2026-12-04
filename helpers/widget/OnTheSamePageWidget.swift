import AppKit
import SwiftUI
import WidgetKit

// Desktop widgets for the OnTheSamePage board. The app writes widget-snapshot.json into the App Group
// container (see src/widgets/snapshot.cjs); this extension only reads it. Urgency rules and colours
// mirror src/renderer/tickets.js and DESIGN.md.

private let hour: TimeInterval = 3600
private let day: TimeInterval = 24 * hour
private let refreshEvery: TimeInterval = 15 * 60

struct Card: Codable, Identifiable {
    let id: String
    let course: String
    let title: String
    let dueAt: String?

    var due: Date? {
        guard let dueAt else { return nil }
        return Card.isoFractional.date(from: dueAt) ?? Card.iso.date(from: dueAt)
    }
    private static let isoFractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f
    }()
    private static let iso = ISO8601DateFormatter()
}

struct Snapshot: Codable {
    let generatedAt: String
    let total: Int?
    let cards: [Card]
}

struct BoardEntry: TimelineEntry {
    let date: Date
    let cards: [Card]
    let missing: Bool
    var total: Int = 0
}

private func loadSnapshot() -> Snapshot? {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "OTSGroupID") as? String,
          let folder = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group),
          let data = try? Data(contentsOf: folder.appendingPathComponent("widget-snapshot.json")) else { return nil }
    return try? JSONDecoder().decode(Snapshot.self, from: data)
}

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> BoardEntry { BoardEntry(date: Date(), cards: Provider.sample, missing: false) }

    func getSnapshot(in context: Context, completion: @escaping (BoardEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : entry(at: Date()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<BoardEntry>) -> Void) {
        let now = Date()
        completion(Timeline(entries: [entry(at: now)], policy: .after(now.addingTimeInterval(refreshEvery))))
    }

    private func entry(at date: Date) -> BoardEntry {
        guard let snapshot = loadSnapshot() else { return BoardEntry(date: date, cards: [], missing: true) }
        // Done cards leave the snapshot; one that went overdue stays until the app rewrites it.
        let cards = snapshot.cards.filter { $0.due != nil }.sorted { ($0.due ?? .distantFuture) < ($1.due ?? .distantFuture) }
        return BoardEntry(date: date, cards: cards, missing: false, total: snapshot.total ?? cards.count)
    }

    static let sample = [
        Card(id: "1", course: "PHYSICS 1D03", title: "Lab 5 report", dueAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(5 * hour))),
        Card(id: "2", course: "MATH 1ZC3", title: "Assignment 4", dueAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(2 * day))),
        Card(id: "3", course: "CHEM 1E03", title: "Quiz 3", dueAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(5 * day))),
    ]
}

// MARK: urgency

enum Urgency {
    case overdue, red, orange, yellow, grey

    init(due: Date, now: Date) {
        let left = due.timeIntervalSince(now)
        if left < 0 { self = .overdue }
        else if left < day { self = .red }
        else if left < 3 * day { self = .orange }
        else if left <= 7 * day { self = .yellow }
        else { self = .grey }
    }

    var background: Color {
        switch self {
        case .overdue: return Color(light: 0x1C1C1C, dark: 0x0F0F10)
        case .red: return Color(light: 0xD93A3F, dark: 0xC7343A)
        case .orange: return Color(light: 0xF2A257, dark: 0xE07B32)
        case .yellow: return Color(light: 0xF5DE6E, dark: 0xD4AF37)
        case .grey: return Color(light: 0xE6E5DC, dark: 0x2A2A2D)
        }
    }

    var foreground: Color {
        switch self {
        case .overdue: return Color(light: 0xFFFFFF, dark: 0xFFC9C4)
        case .red: return Color(light: 0xFFFFFF, dark: 0xFFFFFF)
        case .orange: return Color(light: 0x3A1C00, dark: 0x1F0D00)
        case .yellow: return Color(light: 0x3A2F00, dark: 0x1F1800)
        case .grey: return Color(light: 0x33332F, dark: 0xDADAD4)
        }
    }
}

extension Color {
    init(light: UInt32, dark: UInt32) {
        self.init(nsColor: NSColor(name: nil) { appearance in
            let hex = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light
            return NSColor(srgbRed: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
        })
    }
    static let ground = Color(light: 0xEFEEE5, dark: 0x0F0F10)
    static let ink = Color(light: 0x1C1C1C, dark: 0xEDEDE8)
    static let muted = Color(light: 0x5F5E57, dark: 0xA2A19A)
}

// Same wording as dueLabel in tickets.js; words carry the urgency, colour is only a second signal.
func dueLabel(_ due: Date, now: Date) -> String {
    let left = due.timeIntervalSince(now)
    let calendar = Calendar.current
    if left < 0 {
        let late = -left
        if late < day { let n = max(1, Int(late / hour)); return "Overdue \(n) hour\(n == 1 ? "" : "s")" }
        let n = Int(late / day); return "Overdue \(n) day\(n == 1 ? "" : "s")"
    }
    let time = due.formatted(date: .omitted, time: .shortened)
    if calendar.isDate(due, inSameDayAs: now) {
        if left < hour { return "In \(max(1, Int((left / 60).rounded()))) min" }
        return "Today \(time)"
    }
    if calendar.isDateInTomorrow(due) { return "Tomorrow \(time)" }
    if left < 6 * day { return "\(due.formatted(.dateTime.weekday(.abbreviated))) \(time)" }
    return "\(due.formatted(.dateTime.month(.abbreviated).day())), \(time)"
}

// MARK: views

struct DuePill: View {
    let due: Date
    let now: Date
    var body: some View {
        let urgency = Urgency(due: due, now: now)
        Text(dueLabel(due, now: now))
            .font(.system(size: 11, weight: .semibold))
            .lineLimit(1)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(urgency.background, in: Capsule())
            .foregroundStyle(urgency.foreground)
    }
}

struct Empty: View {
    let missing: Bool
    var body: some View {
        VStack(spacing: 4) {
            Text(missing ? "Open OnTheSamePage" : "Nothing due")
                .font(.system(size: 13, weight: .semibold))
            Text(missing ? "to load your board" : "in the next 7 days")
                .font(.system(size: 12))
                .foregroundStyle(Color.muted)
        }
        .foregroundStyle(Color.ink)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct Row: View {
    let card: Card
    let now: Date
    var body: some View {
        HStack(alignment: .center, spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                Text(card.title).font(.system(size: 13, weight: .semibold)).lineLimit(1)
                Text(card.course).font(.system(size: 11)).foregroundStyle(Color.muted).lineLimit(1)
            }
            Spacer(minLength: 4)
            if let due = card.due { DuePill(due: due, now: now) }
        }
        .foregroundStyle(Color.ink)
    }
}

struct SmallView: View {
    let entry: BoardEntry
    var body: some View {
        if let card = entry.cards.first, let due = card.due {
            VStack(alignment: .leading, spacing: 6) {
                Text("NEXT DUE").font(.system(size: 10, weight: .semibold)).tracking(0.6).foregroundStyle(Color.muted)
                Spacer(minLength: 0)
                Text(card.course).font(.system(size: 11)).foregroundStyle(Color.muted).lineLimit(1)
                Text(card.title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Color.ink).lineLimit(3).minimumScaleFactor(0.85)
                DuePill(due: due, now: entry.date)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        } else {
            Empty(missing: entry.missing)
        }
    }
}

struct ListView: View {
    let entry: BoardEntry
    let limit: Int
    var body: some View {
        if entry.cards.isEmpty {
            Empty(missing: entry.missing)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("NEXT 7 DAYS").font(.system(size: 10, weight: .semibold)).tracking(0.6).foregroundStyle(Color.muted)
                    Spacer()
                    if entry.total > limit { Text("+\(entry.total - limit) more").font(.system(size: 10)).foregroundStyle(Color.muted) }
                }
                ForEach(entry.cards.prefix(limit)) { Row(card: $0, now: entry.date) }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }
}

struct WidgetRoot: View {
    @Environment(\.widgetFamily) private var family
    let entry: BoardEntry
    var body: some View {
        Group {
            switch family {
            case .systemSmall: SmallView(entry: entry)
            case .systemMedium: ListView(entry: entry, limit: 3)
            default: ListView(entry: entry, limit: 7)
            }
        }
        .containerBackground(Color.ground, for: .widget)
    }
}

@main
struct OnTheSamePageWidgets: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "app.onthesamepage.board", provider: Provider()) { WidgetRoot(entry: $0) }
            .configurationDisplayName("Deadlines")
            .description("The next deadline, or the whole Next 7 days list.")
            .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}
