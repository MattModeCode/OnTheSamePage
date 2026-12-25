import SwiftUI

// Colours from src/renderer/styles.css. Colour appears only where time presses; see DESIGN.md.

extension Color {
    init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { UIColor(hex: $0.userInterfaceStyle == .dark ? dark : light) })
    }

    static let ground = Color(light: 0xEFEEE5, dark: 0x0F0F10)
    static let surface = Color(light: 0xFFFFFF, dark: 0x161617)
    static let edge = Color(light: 0xE2E1D8, dark: 0x262628)
    static let edgeStrong = Color(light: 0xCFCEC3, dark: 0x36363A)
    static let ink = Color(light: 0x1C1C1C, dark: 0xEDEDE8)
    static let inkSoft = Color(light: 0x3A3A37, dark: 0xD2D2CC)
    static let muted = Color(light: 0x5F5E57, dark: 0xA2A19A)
    static let onInk = Color(light: 0xF7F6F0, dark: 0x111112)
    static let error = Color(light: 0xA3221E, dark: 0xFF9B94)
    static let overdueTicket = Color(light: 0xFADCD9, dark: 0x2C1515)
    static let overdueEdge = Color(light: 0xEBA9A3, dark: 0x5A2626)
    static let overdueInk = Color(light: 0x5A1512, dark: 0xFFC9C4)
}

private extension UIColor {
    convenience init(hex: UInt32) {
        self.init(red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

/// How close a deadline is, with the wording and steps of src/renderer/tickets.js.
enum Urgency {
    case grey, yellow, orange, red, overdue

    private static let hour: TimeInterval = 3600
    private static let day: TimeInterval = 24 * hour

    init(due: Date, now: Date) {
        let left = due.timeIntervalSince(now)
        self = left < 0 ? .overdue : left < Self.day ? .red : left < 3 * Self.day ? .orange : left <= 7 * Self.day ? .yellow : .grey
    }

    var background: Color {
        switch self {
        case .grey: Color(light: 0xE6E5DC, dark: 0x2A2A2D)
        case .yellow: Color(light: 0xF5DE6E, dark: 0xD4AF37)
        case .orange: Color(light: 0xF2A257, dark: 0xE07B32)
        case .red: Color(light: 0xD93A3F, dark: 0xC7343A)
        case .overdue: Color(light: 0x1C1C1C, dark: 0x0F0F10)
        }
    }

    var foreground: Color {
        switch self {
        case .grey: Color(light: 0x33332F, dark: 0xDADAD4)
        case .yellow: Color(light: 0x3A2F00, dark: 0x1F1800)
        case .orange: Color(light: 0x3A1C00, dark: 0x1F0D00)
        case .red: .white
        case .overdue: Color(light: 0xFFFFFF, dark: 0xFFC9C4)
        }
    }

    static func label(due: Date, now: Date, calendar: Calendar = .current) -> String {
        let left = due.timeIntervalSince(now)
        func plural(_ count: Int, _ word: String) -> String { "\(count) \(word)\(count == 1 ? "" : "s")" }
        if left < 0 {
            return -left < day ? "Overdue \(plural(max(1, Int(-left / hour)), "hour"))" : "Overdue \(plural(Int(-left / day), "day"))"
        }
        let time = due.formatted(date: .omitted, time: .shortened)
        if calendar.isDate(due, inSameDayAs: now) { return left < hour ? "In \(max(1, Int((left / 60).rounded()))) min" : "Today \(time)" }
        if calendar.isDate(due, inSameDayAs: now.addingTimeInterval(day)) { return "Tomorrow \(time)" }
        // A weekday alone is clear only inside the coming six days; a week out it would name today.
        return left < 6 * day ? "\(due.formatted(.dateTime.weekday(.abbreviated))) \(time)" : "\(due.formatted(.dateTime.month(.abbreviated).day())), \(time)"
    }
}

struct Pill: View {
    let text: String
    var background = Color.surface
    var foreground = Color.inkSoft
    var edge = Color.edge

    var body: some View {
        Text(text)
            .font(.caption.weight(.medium))
            .foregroundStyle(foreground)
            .padding(.horizontal, 10).padding(.vertical, 4)
            .background(background, in: .capsule)
            .overlay(Capsule().strokeBorder(edge))
    }
}

/// Lays pills out in rows, wrapping like text.
struct Flow: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(subviews, width: proposal.width ?? .infinity).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, point) in zip(subviews, arrange(subviews, width: bounds.width).points) {
            view.place(at: CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y), proposal: ProposedViewSize(width: bounds.width, height: nil))
        }
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> (size: CGSize, points: [CGPoint]) {
        var points: [CGPoint] = [], x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if x > 0, x + size.width > width { x = 0; y += row + spacing; row = 0 }
            points.append(CGPoint(x: x, y: y))
            x += size.width + spacing
            row = max(row, size.height)
            widest = max(widest, x - spacing)
        }
        return (CGSize(width: widest, height: y + row), points)
    }
}

extension View {
    /// The white ticket on the cream ground.
    func ticket(overdue: Bool = false) -> some View {
        padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(overdue ? Color.overdueTicket : .surface, in: .rect(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(overdue ? Color.overdueEdge : .edge))
    }
}
