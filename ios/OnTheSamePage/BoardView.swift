import SwiftUI

struct BoardView: View {
    @Environment(Core.self) private var core
    let connect: () -> Void
    @State private var lane = "next7"
    @State private var course: String?
    @State private var editing: Card?
    @State private var isAdding = false

    private static let lanes = [("next7", "Next 7 days", "Nothing due this week"), ("later", "Later", "Nothing further out"), ("done", "Done", "Nothing finished yet")]

    private var cards: [Card] {
        let shown = core.state.cards.filter { $0.lane == lane && (course == nil || $0.course == course) }
        return lane == "done" ? shown.sorted { ($0.doneAt ?? "") > ($1.doneAt ?? "") } : shown
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(spacing: 10) {
                    Picker("Show", selection: $lane) {
                        ForEach(Self.lanes, id: \.0) { Text($0.1).tag($0.0) }
                    }
                    .pickerStyle(.segmented)
                    .padding(.bottom, 4)
                    ForEach(cards) { card in TicketRow(card: card) { editing = card } }
                    if cards.isEmpty { empty }
                }
                .padding(.horizontal, 16).padding(.bottom, 24)
                .animation(.snappy, value: cards)
            }
            .background(Color.ground)
            .refreshable { try? await core.run("syncNow") }
            .navigationTitle("Board")
            .toolbar {
                if !core.state.courses.isEmpty {
                    ToolbarItem(placement: .topBarLeading) {
                        Menu {
                            Picker("Course", selection: $course) {
                                Text("All courses").tag(String?.none)
                                ForEach(core.state.courses, id: \.self) { Text($0).tag(String?.some($0)) }
                            }
                        } label: {
                            Label(course ?? "All courses", systemImage: course == nil ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
                        }
                        .accessibilityLabel("Course: \(course ?? "all")")
                    }
                }
                ToolbarItem(placement: .primaryAction) {
                    Button("Add ticket", systemImage: "plus") { isAdding = true }
                }
            }
            .sheet(isPresented: $isAdding) { TicketSheet(card: nil) }
            .sheet(item: $editing) { TicketSheet(card: $0) }
            // A course whose last ticket went away would leave the filter stuck on an empty board.
            .onChange(of: core.state.courses) { _, courses in if let course, !courses.contains(course) { self.course = nil } }
        }
    }

    @ViewBuilder private var empty: some View {
        if !core.state.linked && core.state.cards.isEmpty {
            ContentUnavailableView {
                Label("No tickets yet", systemImage: "rectangle.split.3x1")
            } description: {
                Text("Connect this iPhone to see the tickets from your computer.")
            } actions: {
                Button("Connect", action: connect).buttonStyle(.borderedProminent).foregroundStyle(Color.onInk)
            }
            .padding(.top, 60)
        } else {
            Text(Self.lanes.first { $0.0 == lane }?.2 ?? "").font(.subheadline).foregroundStyle(Color.muted).padding(.top, 40)
        }
    }
}

struct TicketRow: View {
    @Environment(Core.self) private var core
    let card: Card
    let edit: () -> Void

    private static let sources = ["avenue": "Brightspace", "childsmath": "Child’s Math", "loncapa": "LON-CAPA", "ai": "Imported", "echo": "Echo360"]

    var body: some View {
        let now = Date.now
        let due = ISO.date(card.dueAt)
        let urgency = card.isOpen ? due.map { Urgency(due: $0, now: now) } : nil
        let isOverdue = urgency == .overdue
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 8) {
                Button(action: edit) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(card.course.isEmpty ? "No course" : card.course).font(.caption).foregroundStyle(isOverdue ? Color.overdueInk : .muted)
                        Text(card.title).font(.body.weight(.semibold)).foregroundStyle(isOverdue ? Color.overdueInk : card.isOpen ? .ink : .muted)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Edits the ticket")
                Flow { pills(due: due, urgency: urgency, now: now) }
                if !card.subtasks.isEmpty { checklist(isOverdue: isOverdue) }
            }
            checkButton(isOverdue: isOverdue)
        }
        .ticket(overdue: isOverdue)
    }

    @ViewBuilder private func pills(due: Date?, urgency: Urgency?, now: Date) -> some View {
        let edge = urgency == .overdue ? Color.overdueEdge : .edge
        let ink = urgency == .overdue ? Color.overdueInk : .inkSoft
        let surface = urgency == .overdue ? Color.clear : .surface
        if let due, let urgency {
            Pill(text: Urgency.label(due: due, now: now), background: urgency.background, foreground: urgency.foreground, edge: .clear)
        } else {
            Pill(text: due.map { $0.formatted(.dateTime.month(.abbreviated).day()) } ?? "No date", background: Urgency.grey.background, foreground: Urgency.grey.foreground, edge: .clear)
        }
        Pill(text: Self.sources[card.source] ?? "Manual", background: surface, foreground: ink, edge: edge)
        if card.source == "avenue", card.submittedAt != nil { Pill(text: "Submitted on Brightspace", background: surface, foreground: ink, edge: edge) }
        if let total = card.progressTotal, total > 0, let done = card.progressDone {
            Pill(text: done >= total ? "Complete on \(Self.sources[card.source] ?? "the site")" : "\(done) of \(total) complete", background: surface, foreground: ink, edge: edge)
        }
        if !card.subtasks.isEmpty {
            let done = card.subtasks.filter(\.done).count
            Pill(text: "\(done)/\(card.subtasks.count) subtask\(card.subtasks.count == 1 ? "" : "s")", background: surface, foreground: ink, edge: edge)
        }
    }

    private func checklist(isOverdue: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(card.subtasks.enumerated()), id: \.offset) { index, task in
                Button { core.act("toggleSubtask", card.id, index, task.title) } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Image(systemName: task.done ? "checkmark.square.fill" : "square").foregroundStyle(isOverdue ? Color.overdueInk : .ink)
                        Text(task.title).font(.subheadline).strikethrough(task.done).foregroundStyle(task.done ? Color.muted : isOverdue ? .overdueInk : .inkSoft)
                    }
                    .frame(maxWidth: .infinity, minHeight: 40, alignment: .leading)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(task.title)
                .accessibilityValue(task.done ? "Done" : "Not done")
            }
        }
    }

    private func checkButton(isOverdue: Bool) -> some View {
        Button { core.act(card.isOpen ? "done" : "reopen", card.id) } label: {
            Image(systemName: card.isOpen ? "checkmark" : "arrow.uturn.backward")
                .font(.footnote.weight(.bold))
                .foregroundStyle(isOverdue ? Color.overdueInk : .muted)
                .frame(width: 32, height: 32)
                .overlay(Circle().strokeBorder(isOverdue ? Color.overdueEdge : .edgeStrong, lineWidth: 1.5))
                .frame(width: 44, height: 44)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(-6)
        .accessibilityLabel(card.isOpen ? "Mark \(card.title) done" : "Move \(card.title) back to the board")
        .sensoryFeedback(.success, trigger: card.isOpen)
    }
}
