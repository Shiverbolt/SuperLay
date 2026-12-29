// A minimal Metal "game" for test/e2e.js on macOS: a window that presents 60 frames a second.
// METAL_GAME=none (default) | blit | render: what each frame does. Virtual Macs, such as GitHub's, crash inside Apple's
// HUD when a program starts a render pass; presenting alone is enough to be counted.
import AppKit
import Metal
import QuartzCore

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 100, y: 100, width: 800, height: 500), styleMask: [.titled], backing: .buffered, defer: false)
let device = MTLCreateSystemDefaultDevice()!
let queue = device.makeCommandQueue()!
let mode = ProcessInfo.processInfo.environment["METAL_GAME"] ?? "none"
let buffer = device.makeBuffer(length: 1 << 20, options: .storageModePrivate)!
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
    if mode == "render" {
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = drawable.texture
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].storeAction = .store
        pass.colorAttachments[0].clearColor = MTLClearColor(red: 0.5 + 0.5 * sin(frame / 40), green: 0.2, blue: 0.4, alpha: 1)
        commands.makeRenderCommandEncoder(descriptor: pass)!.endEncoding()
    } else if mode == "blit" {
        let blit = commands.makeBlitCommandEncoder()!
        blit.fill(buffer: buffer, range: 0..<buffer.length, value: UInt8(Int(frame) % 256))
        blit.endEncoding()
    }
    commands.present(drawable)
    commands.commit()
}
RunLoop.main.add(timer, forMode: .common)
app.run()
