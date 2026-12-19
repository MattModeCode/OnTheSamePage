import EventKit
import Foundation

// One JSON request on stdin, one JSON reply on stdout. Commands:
//   status                                          -> { status }
//   access                                          -> { granted }          (may show the system prompt)
//   ensureCalendar { name }                         -> { calendarId, created }
//   list { calendar, from, to }                     -> { events: [{ id, title, start, end, managed }] }
//   upsert { calendar, eventId?, title, start, end, notes? } -> { eventId }
//   remove { eventId }                              -> { removed }

let store = EKEventStore()
let formatter = ISO8601DateFormatter()
formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
let plain = ISO8601DateFormatter()

func parseDate(_ value: Any?) -> Date? {
    guard let text = value as? String else { return nil }
    return formatter.date(from: text) ?? plain.date(from: text)
}

func reply(_ payload: [String: Any]) -> Never {
    let data = try! JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
    exit(payload["error"] == nil ? 0 : 1)
}

func fail(_ message: String) -> Never { reply(["error": message]) }

func statusName(_ status: EKAuthorizationStatus) -> String {
    switch status {
    case .fullAccess: return "granted"
    case .writeOnly: return "write-only"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "not-determined"
    @unknown default: return "unknown"
    }
}

func requestAccess() -> Bool {
    let done = DispatchSemaphore(value: 0)
    var granted = false
    store.requestFullAccessToEvents { ok, _ in granted = ok; done.signal() }
    done.wait()
    return granted
}

func requireAccess() {
    if EKEventStore.authorizationStatus(for: .event) == .fullAccess { return }
    fail("Calendar access is \(statusName(EKEventStore.authorizationStatus(for: .event))). Allow OnTheSamePage in System Settings > Privacy & Security > Calendars.")
}

func calendar(named name: String) -> EKCalendar? {
    if name.hasPrefix("id:") {
        guard let found = store.calendar(withIdentifier: String(name.dropFirst(3))), found.allowsContentModifications else { return nil }
        return found
    }
    return store.calendars(for: .event).first { $0.title == name && $0.allowsContentModifications }
}

func ensureCalendar(_ name: String) -> (EKCalendar, Bool) {
    if let found = calendar(named: name) { return (found, false) }
    if name.hasPrefix("id:") { fail("The selected calendar is unavailable or read-only.") }
    let created = EKCalendar(for: .event, eventStore: store)
    created.title = name
    // New calendars go where the user's other calendars live: iCloud first, then the default.
    let source = store.sources.first { $0.sourceType == .calDAV && $0.title == "iCloud" }
        ?? store.defaultCalendarForNewEvents?.source
        ?? store.sources.first { $0.sourceType == .local }
    guard let source = source else { fail("No calendar account can hold a new calendar.") }
    created.source = source
    do { try store.saveCalendar(created, commit: true) } catch { fail("Could not create calendar \(name): \(error.localizedDescription)") }
    return (created, true)
}

let input = FileHandle.standardInput.readDataToEndOfFile()
guard let request = (try? JSONSerialization.jsonObject(with: input)) as? [String: Any], let command = request["cmd"] as? String else {
    fail("Expected a JSON object with a cmd.")
}

func isManaged(_ event: EKEvent) -> Bool {
    let notes = event.notes ?? ""
    return notes.hasPrefix("Added by OnTheSamePage.")
}

switch command {
case "status":
    reply(["status": statusName(EKEventStore.authorizationStatus(for: .event))])

case "access":
    reply(["granted": requestAccess()])

case "choices":
    requireAccess()
    let calendars = store.calendars(for: .event).filter { $0.allowsContentModifications }.map {
        ["id": "id:" + $0.calendarIdentifier, "name": $0.title + " · " + $0.source.title]
    }
    reply(["calendars": calendars])

case "ensureCalendar":
    requireAccess()
    guard let name = request["name"] as? String, !name.isEmpty else { fail("name is required.") }
    let (found, created) = ensureCalendar(name)
    reply(["calendarId": found.calendarIdentifier, "created": created])

case "list":
    requireAccess()
    guard let name = request["calendar"] as? String, let from = parseDate(request["from"]), let to = parseDate(request["to"]) else {
        fail("calendar, from and to are required.")
    }
    guard let target = calendar(named: name) else { reply(["events": []]) }
    let events = store.events(matching: store.predicateForEvents(withStart: from, end: to, calendars: [target])).map { event -> [String: Any] in
        ["id": event.eventIdentifier ?? "", "title": event.title ?? "", "start": formatter.string(from: event.startDate), "end": formatter.string(from: event.endDate), "managed": isManaged(event)]
    }
    reply(["events": events])

case "upsert":
    requireAccess()
    guard let name = request["calendar"] as? String, let title = request["title"] as? String,
          let start = parseDate(request["start"]), let end = parseDate(request["end"]) else {
        fail("calendar, title, start and end are required.")
    }
    let (target, _) = ensureCalendar(name)
    var found: EKEvent? = nil
    if let id = request["eventId"] as? String, !id.isEmpty { found = store.event(withIdentifier: id) }
    if let existing = found, !isManaged(existing) {
        // Never move a personal event. A previously adopted event at a different time
        // needs its own app-managed counterpart when the ticket changes.
        if existing.startDate == start { reply(["eventId": existing.eventIdentifier ?? ""]) }
        found = nil
    }
    let record = found ?? EKEvent(eventStore: store)
    record.calendar = target
    record.title = title
    record.startDate = start
    record.endDate = end
    record.notes = request["notes"] as? String
    do { try store.save(record, span: .thisEvent, commit: true) } catch { fail("Could not save the event: \(error.localizedDescription)") }
    reply(["eventId": record.eventIdentifier ?? ""])

case "remove":
    requireAccess()
    guard let id = request["eventId"] as? String, let event = store.event(withIdentifier: id) else { reply(["removed": false]) }
    // An event the user or Vega entered is never deleted, only ones this app made.
    if !isManaged(event) { reply(["removed": false, "kept": "not created by this app"]) }
    do { try store.remove(event, span: .thisEvent, commit: true) } catch { fail("Could not remove the event: \(error.localizedDescription)") }
    reply(["removed": true])

default:
    fail("Unknown command \(command).")
}
