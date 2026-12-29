// A minimal Metal "game" for test/e2e.js on macOS: a window that clears to a moving colour, 60 frames a second.
import AppKit
import Metal
import QuartzCore

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 100, y: 100, width: 800, height: 500), styleMask: [.titled], backing: .buffered, defer: false)
let device = MTLCreateSystemDefaultDevice()!
let queue = device.makeCommandQueue()!
let layer = CAMetalLayer()
layer.device = device
layer.pixelFormat = .bgra8Unorm
layer.drawableSize = CGSize(width: 800, height: 500)
window.contentView!.wantsLayer = true
window.contentView!.layer = layer
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)

var frame = 0.0
let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { _ in
    guard let drawable = layer.nextDrawable(), let commands = queue.makeCommandBuffer() else { return }
    frame += 1
    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].texture = drawable.texture
    pass.colorAttachments[0].loadAction = .clear
    pass.colorAttachments[0].storeAction = .store
    pass.colorAttachments[0].clearColor = MTLClearColor(red: 0.5 + 0.5 * sin(frame / 40), green: 0.2, blue: 0.4, alpha: 1)
    commands.makeRenderCommandEncoder(descriptor: pass)!.endEncoding()
    commands.present(drawable)
    commands.commit()
}
RunLoop.main.add(timer, forMode: .common)
app.run()
