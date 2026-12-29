// Stand-in for a Metal game in test/e2e.js on macOS. It opens a window and once a second logs 60 frames in the format
// Apple documents for the Metal HUD (MTL_HUD_LOG_ENABLED). A real Metal program can't be used on virtual Macs such
// as GitHub's: Apple's HUD crashes with their graphics driver. So this checks everything from the system log to the
// overlay, but not that a real game's log looks like this.
import AppKit
import os

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 100, y: 100, width: 800, height: 500), styleMask: [.titled], backing: .buffered, defer: false)
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)

let log = OSLog(subsystem: "app.superlay.test", category: "hud")
var frame = 0
let timer = Timer(timeInterval: 1, repeats: true) { _ in
    let pairs = (0..<60).map { _ in "16.67,4.20" }.joined(separator: ",")
    os_log("%{public}s", log: log, type: .default, "metal-HUD: \(frame),45.20,310.50,\(pairs)")
    frame += 60
}
RunLoop.main.add(timer, forMode: .common)
app.run()
