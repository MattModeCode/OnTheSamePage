// The Mac menu bar icon, as its own small app inside OnTheSamePage.app. macOS keeps "Allow in the Menu Bar" per bundle
// id. When its preferences service restarts, MenuBarAgent stops hearing that switch until it restarts too, and goes on
// hiding an app that was off at the time. This id is new to it, so the icon shows.
// Usage: OnTheSamePageMenuBar <tooltip>. Prints one JSON line per action and quits when stdin closes,
// so it never outlives the app.
import Cocoa

final class Icon: NSObject, NSApplicationDelegate {
  let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
  let menu = NSMenu()

  func applicationDidFinishLaunching(_: Notification) {
    item.button?.image = NSImage(named: "trayTemplate") // a name ending in Template is tinted by the menu bar
    item.button?.toolTip = CommandLine.arguments[1]
    item.button?.setAccessibilityLabel("OnTheSamePage")
    item.button?.target = self
    item.button?.action = #selector(clicked)
    item.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])
    menu.addItem(withTitle: "Open OnTheSamePage", action: #selector(open), keyEquivalent: "").target = self
    menu.addItem(.separator())
    menu.addItem(withTitle: "Quit", action: #selector(quit), keyEquivalent: "").target = self
    FileHandle.standardInput.readabilityHandler = { if $0.availableData.isEmpty { exit(0) } }
  }

  func send(_ message: [String: Any]) {
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: message) + Data("\n".utf8))
  }

  @objc func clicked() {
    let event = NSApp.currentEvent
    if event?.type == .rightMouseUp || event?.modifierFlags.contains(.control) == true {
      // Attached only while open: a menu left on the item would take over the left click.
      item.menu = menu
      item.button?.performClick(nil)
      item.menu = nil
      return
    }
    guard let frame = item.button?.window?.frame, let main = NSScreen.screens.first else { return }
    // Cocoa measures up from the bottom of the main screen; the app measures down from its top.
    send(["action": "click", "bounds": ["x": frame.minX, "y": main.frame.maxY - frame.maxY, "width": frame.width, "height": frame.height]])
  }

  @objc func open() { send(["action": "open"]) }
  @objc func quit() { send(["action": "quit"]) }
}

guard CommandLine.arguments.count == 2 else { exit(64) }
signal(SIGPIPE, SIG_IGN)
let icon = Icon()
NSApplication.shared.setActivationPolicy(.accessory)
NSApplication.shared.delegate = icon
NSApplication.shared.run()
