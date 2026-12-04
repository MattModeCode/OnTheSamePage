import Foundation
import WidgetKit

// Writes the board snapshot (JSON on stdin) into the App Group container and asks WidgetKit to redraw.
// The Electron app cannot create that container itself, so this signed helper does it.
// Usage: widget-writer <group id> < snapshot.json
guard CommandLine.arguments.count == 2,
      let folder = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: CommandLine.arguments[1]) else {
    FileHandle.standardError.write(Data("No App Group container for this group id.\n".utf8))
    exit(2)
}
let data = FileHandle.standardInput.readDataToEndOfFile()
guard (try? JSONSerialization.jsonObject(with: data)) != nil else {
    FileHandle.standardError.write(Data("stdin is not JSON.\n".utf8))
    exit(3)
}
do {
    try data.write(to: folder.appendingPathComponent("widget-snapshot.json"), options: .atomic)
} catch {
    FileHandle.standardError.write(Data("Could not write the snapshot: \(error.localizedDescription)\n".utf8))
    exit(4)
}
WidgetCenter.shared.reloadAllTimelines()
