import SwiftUI

/// Adds a ticket, or edits one when `card` is set.
struct TicketSheet: View {
    @Environment(Core.self) private var core
    @Environment(\.dismiss) private var dismiss
    let card: Card?

    private struct Step: Identifiable { let id = UUID(); var title = ""; var done = false }

    @State private var title: String
    @State private var course: String
    @State private var kind: String
    @State private var hasDue: Bool
    @State private var due: Date
    @State private var steps: [Step]
    @State private var failure: String?
    @FocusState private var focus: UUID?
    @FocusState private var isTitleFocused: Bool

    private static let kinds = [("assignment", "Assignment"), ("midterm", "Midterm"), ("exam", "Exam"), ("lab", "Lab"), ("quiz", "Quiz"), ("other", "Other")]

    init(card: Card?) {
        self.card = card
        _title = State(initialValue: card?.title ?? "")
        _course = State(initialValue: card?.course ?? "")
        _kind = State(initialValue: card?.kind ?? "assignment")
        _hasDue = State(initialValue: card?.dueAt != nil)
        let tomorrow = Calendar.current.date(byAdding: .day, value: 1, to: .now)!
        _due = State(initialValue: ISO.date(card?.dueAt) ?? Calendar.current.date(bySettingHour: 23, minute: 59, second: 0, of: tomorrow)!)
        _steps = State(initialValue: (card?.subtasks ?? []).map { Step(title: $0.title, done: $0.done) })
    }

    var body: some View {
        NavigationStack {
            Form {
                if let failure { Text(failure).foregroundStyle(Color.error) }
                Section {
                    TextField("Title", text: $title, axis: .vertical).focused($isTitleFocused)
                    HStack {
                        TextField("Course", text: $course).autocorrectionDisabled()
                        if !core.state.courses.isEmpty {
                            Menu("Choose a course", systemImage: "chevron.up.chevron.down") {
                                ForEach(core.state.courses, id: \.self) { name in Button(name) { course = name } }
                            }
                            .labelStyle(.iconOnly)
                        }
                    }
                    Picker("Type", selection: $kind) { ForEach(Self.kinds, id: \.0) { Text($0.1).tag($0.0) } }
                }
                Section {
                    Toggle("Due date", isOn: $hasDue.animation()).tint(.green)
                    if hasDue { DatePicker("Due", selection: $due) }
                }
                Section("Subtasks") {
                    ForEach($steps) { $step in
                        HStack {
                            Button { step.done.toggle() } label: { Image(systemName: step.done ? "checkmark.square.fill" : "square") }
                                .buttonStyle(.plain)
                                .accessibilityLabel(step.title.isEmpty ? "Subtask" : step.title)
                                .accessibilityValue(step.done ? "Done" : "Not done")
                            TextField("Subtask", text: $step.title).focused($focus, equals: step.id)
                        }
                    }
                    .onDelete { steps.remove(atOffsets: $0) }
                    .onMove { steps.move(fromOffsets: $0, toOffset: $1) }
                    Button("Add subtask", systemImage: "plus") {
                        let step = Step()
                        steps.append(step)
                        focus = step.id
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Color.ground)
            .navigationTitle(card == nil ? "Add ticket" : "Edit ticket")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(card == nil ? "Add" : "Save", action: save).disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .onAppear { isTitleFocused = card == nil }
            // A stray swipe must not throw away what was typed.
            .interactiveDismissDisabled(!changes().isEmpty)
        }
    }

    /// Only what was edited, so a field another device changed in the meantime is left alone.
    private func changes() -> [String: Any] {
        let subtasks = steps.filter { !$0.title.trimmingCharacters(in: .whitespaces).isEmpty }.map { Subtask(title: $0.title, done: $0.done) }
        let dueAt = hasDue ? due : nil
        var changes: [String: Any] = [:]
        if title != card?.title ?? "" { changes["title"] = title }
        if course != card?.course ?? "" { changes["course"] = course }
        if kind != card?.kind ?? "assignment" { changes["kind"] = kind }
        if dueAt != ISO.date(card?.dueAt) { changes["dueAt"] = dueAt.map(ISO.text) ?? NSNull() }
        if subtasks != card?.subtasks ?? [] { changes["subtasks"] = subtasks.map(\.json) }
        return changes
    }

    private func save() {
        let changes = changes()
        do {
            if let card {
                let previous: [String: Any] = [
                    "title": card.title, "course": card.course, "kind": card.kind, "dueAt": card.dueAt ?? NSNull(), "subtasks": card.subtasks.map(\.json),
                ]
                if !changes.isEmpty { try core.perform("edit", [card.id, changes, previous]) }
            } else {
                try core.perform("create", [changes])
            }
            dismiss()
        } catch { failure = error.localizedDescription }
    }
}
