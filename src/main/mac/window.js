// Runs under osascript (JavaScript for Automation). Prints the front-most ordinary window as one JSON line per
// tick. Window owner, pid and bounds need no permission; titles would need Screen Recording, so they're left out.
ObjC.import('CoreGraphics');
ObjC.import('Foundation');
ObjC.import('stdlib');

function run(argv) {
  const every = Number(argv[0] || 500) / 1000, parent = Number(argv[1] || 0);
  const out = $.NSFileHandle.fileHandleWithStandardOutput;
  const SKIP = ['Window Server', 'Dock', 'Control Center', 'Notification Center', 'Spotlight', 'WindowManager', 'loginwindow', 'SuperLay'];
  // Scripts can't free what each look at the window list allocates, so stop now and then; helper.js starts a new one.
  for (let i = 0; i < 1200; i++) {
    let fg = null;
    try {
      // on screen only (1) without desktop elements (16), front to back
      const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(17, 0))) || [];
      const w = list.find((x) => {
        const b = x.kCGWindowBounds;
        // layer 0: normal windows; very high layers: games that capture the display
        return b && b.Width > 200 && b.Height > 150 && x.kCGWindowAlpha > 0 && (x.kCGWindowLayer === 0 || x.kCGWindowLayer > 100000) && !SKIP.includes(x.kCGWindowOwnerName);
      });
      if (w) fg = { pid: w.kCGWindowOwnerPID, title: w.kCGWindowOwnerName || '', minimized: false, x: w.kCGWindowBounds.X, y: w.kCGWindowBounds.Y, w: w.kCGWindowBounds.Width, h: w.kCGWindowBounds.Height };
    } catch (e) { /* no window server session */ }
    out.writeData($.NSString.alloc.initWithUTF8String(JSON.stringify({ fg }) + '\n').dataUsingEncoding(4));
    if (parent && $.getppid && $.getppid() !== parent) return;   // SuperLay is gone
    $.NSThread.sleepForTimeInterval(every);
  }
}
