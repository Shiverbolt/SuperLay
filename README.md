# SuperLay

A glassy, minimal performance overlay for games on Windows and Linux, with an experimental macOS version. Keep it as one connected bar, split every function (FPS, frame-time graph, GPU, CPU, clock, music and more) into its own tile, or mix the two, and place each anywhere on the screen. It themes itself from each game's cover art, reads frame generation from the frames themselves, and, on Windows, configures OptiScaler for you.

![SuperLay 2.0 over Wuthering Waves with FSR 3 frame generation](docs/screenshots/ingame-wuwa.jpg)
<sub>Live over Wuthering Waves at ~270 fps with FSR 3 frame generation: one connected bar, with the FPS part dragged to the end.</sub>

## What's new in 2.2

- **Linux.** FPS, frame times, pacing, a live frame limiter, sensors, upscaler detection for Proton games and music controls, on X11 and Wayland desktops. AppImage, deb and rpm.
- **macOS, experimental.** An early version for testers. Not yet tried with real games, and SuperLay may stop responding once it finds one.
- **Windows** works as before.

## What's new in 2.1

- **Presets.** Bar, Card, Pill, Corners or Separate tiles in one click, then adjust from there.
- **Move whole panels.** Drag anywhere on a panel to move it; hold a part until it lifts to pull it out.
- **A size for every part.** Make the FPS big and the rest small: drag a part's corner handle, or use the buttons in settings.

## What's new in 2.0

- **Connected, separate, or both.** Every function is its own part. Keep them in one bar, give each its own tile, or pull a part out of the bar to split it off and push it back to rejoin. Arrange it all over the game itself with **Alt+Shift+E**.
- **Glass.** Frosted panels with a light edge, Windows 11 acrylic in the settings window, and animations throughout: page transitions, a sliding nav highlight, panels that fade in.
- **A smoother graph.** The frame-time graph redraws every display frame with a scale that doesn't pump, and stutter spikes stand out.
- **Steady numbers.** Values snap to the real reading on a steady tick, like RTSS, instead of counting up and down.
- **Better frame-gen detection.** Generated frames show up as a repeating rhythm in GPU work; SuperLay now reads that rhythm over a whole second instead of frame by frame, so FSR 3 FG in Wuthering Waves reads 2× steadily instead of flickering off when a frame is late.
- **Less empty space.** The settings sidebar collapses to icons, and a maximized window scales up to fit big screens.

![SuperLay over Forza Horizon 6, themed from its cover art](docs/screenshots/ingame-forza.png)
<sub>Over Forza Horizon 6 (1.x). The pink palette and backdrop come from the game's cover art, and FSR 4 is detected as active.</sub>

![The connected bar](docs/screenshots/overlay-bar.png)

![The same functions as separate tiles](docs/screenshots/overlay-separate.png)

![A mix placed around the screen: FPS and graph top left, clock top centre, a GPU/CPU column top right, game and music at the bottom](docs/screenshots/overlay-mixed.png)

| Overlay & tiles: presets, drag and resize | Collapsible icon sidebar |
|---|---|
| ![Overlay settings with the layout editor](docs/screenshots/overlay.png) | ![Settings with the sidebar collapsed to icons](docs/screenshots/overlay-collapsed.png) |
| **Frame gen and upscaling: every number shows its source** | **Per-game themes from cover art** |
| ![Frame generation settings explaining measured, Reflex, estimated, Lossless Scaling and manual sources](docs/screenshots/framegen.png) | ![Games page with each game's cover-art palette](docs/screenshots/games.png) |
| **Theme presets and cover-art mode** | **Overview** |
| ![Theme settings with presets](docs/screenshots/themes.png) | ![Overview with the live preview](docs/screenshots/home.png) |

Regenerate the screenshots with `npm run shots`.

## Panels and tiles

Every function is its own part: FPS (with the frame-gen multiplier and rendered rate), the frame-time graph, frame time, 1% low, PC latency, pacing, GPU load, GPU temperature, GPU clock, VRAM, CPU load, RAM, upscaler, frame-gen name, frame cap, clock, music and the game (cover, name, play time). Parts sit in glass panels, in a row or a column:

- **Bar**: everything in one row. **Card**: everything in one column.
- **Pill**: just FPS and the frame cap. Picking another preset brings the other parts back.
- **Corners**: frames top left, hardware top right, game and clock bottom left, music bottom right.
- **Separate tiles**: every part in a panel of its own.

These presets are starting points: switch parts on and set each one's size under **Settings → Overlay & tiles**, and arrange them on the miniature screen there, or press **Alt+Shift+E** in game to arrange them over the game itself.

- **Move a panel**: drag it anywhere. It snaps to the screen edges, the centre line and other panels (hold **Alt** to place freely).
- **Pull a part out**: press and hold it until it lifts, then drag (or **Ctrl**+drag). Drop it on a panel, or push it against the end, to join it there.
- **Resize a part**: drag its corner handle (double-click the handle for normal size), or select it and press **+** / **-**.
- **Row or column**: double-click a panel, or press **R**.

Arrow keys nudge, **Enter** or **Done** saves, **Esc** cancels. Panels you haven't placed line up from a corner. A part with nothing to show (no music playing, no cap set) hides itself, and so does a panel of them.

Settings from 1.x carry over: Bar becomes a connected row, Card a connected column, Pill just FPS and the cap.

## Platforms

| | Windows | Linux | macOS (experimental) |
|---|---|---|---|
| FPS, frame times, 1% low, pacing | PresentMon | MangoHud | Apple's Metal HUD log |
| Which games | any | started with the launch option | Metal games started with the launch option |
| Frame generation | measured or estimated | multiplier you set | multiplier you set |
| Upscaler detection | yes | yes (Proton and Wine games) | no |
| Frame limiter | RTSS | MangoHud | no |
| GPU load and VRAM | yes | AMD, NVIDIA; partly Intel | load and memory in use |
| GPU temperature | yes | AMD, NVIDIA | no (Apple silicon) |
| Music controls | any player | any MPRIS player | Spotify, Apple Music |
| OptiScaler setup | yes | no | no |

The macOS version has not been tried with real games yet. It follows Apple's documentation for the Metal HUD log, which couldn't be checked on a physical Mac. In an automated test on macOS 26, SuperLay found the test program and then stopped responding. Reports are welcome.

## Install

### Windows

Download `SuperLay-Setup-x.y.z.exe` (or the portable `.exe`) from [Releases](https://github.com/Shiverbolt/SuperLay/releases/latest). The build isn't code-signed yet, so Windows SmartScreen may warn: choose **More info → Run anyway**.

### Linux

1. Install MangoHud from your distribution: `sudo apt install mangohud`, `sudo pacman -S mangohud` or `sudo dnf install mangohud`.
2. Install the `.deb` or `.rpm`, or make the `.AppImage` executable and run it. If the AppImage doesn't start on Ubuntu 24.04 or later, use the `.deb`: Ubuntu blocks the browser sandbox of apps that aren't installed.
3. In SuperLay's **Overview**, choose **Copy launch option**. In Steam, paste it under the game's **Properties → Launch options**. In Heroic or Lutris, add the file as a wrapper command.

Works on X11 desktops and, through XWayland, on Wayland ones (tested on KWin and Mutter). Steam from Flatpak or Snap can't start SuperLay's launcher from inside its sandbox; use your distribution's Steam package. Gamescope sessions such as the Steam Deck's game mode aren't supported.

### macOS

Open the `.dmg` for your Mac (`arm64` for Apple silicon, `x64` for Intel) and drag SuperLay to Applications. It isn't notarized, so the first start is blocked: allow it under **System Settings → Privacy & Security → Open Anyway**. Then use the launch option from **Overview** as on Linux. Reading the frame log needs an administrator account.

## Build from source

```
npm install
npm start          # run
npm test           # frame-statistics tests
npm run dist       # Windows: installer + portable exe in dist/
npm run dist:linux # AppImage, deb, rpm
npm run dist:mac   # dmg, zip (on a Mac)
node test/e2e.js vkcube   # Linux: the whole app against a real 3D program
```

SuperLay runs from the tray. Open settings by clicking the tray icon or pressing **Alt+Shift+S**.

### Components

On Windows, **Settings → Components** installs and updates the programs SuperLay works with:

| Component | Needed for | Installed from |
|---|---|---|
| **PresentMon** (required) | FPS, frame times, frame-generation reporting | Intel's GitHub releases, into SuperLay's data folder |
| **RTSS** (optional) | Frame limiter | Guru3D's package via Windows Package Manager (winget), checksum-verified |

Frame capture works without admin if your account is in *Performance Log Users*; otherwise use **Diagnostics → Relaunch as administrator**.

| Hotkey | Action |
|---|---|
| Alt+Shift+O | Show / hide overlay |
| Alt+Shift+E | Arrange the overlay on screen |
| Alt+Shift+S | Settings |
| Ctrl+Alt+Space | Music: play / pause |
| Ctrl+Alt+→ / ← (Linux: Ctrl+Alt+. / ,) | Music: next / previous track |

## How frame generation is reported

Most overlays count *presents*, so FG either doesn't show or gets double-counted. SuperLay shows two numbers:

- **Displayed FPS**: frames that actually changed the screen (`MsBetweenDisplayChange`), including generated frames. Dropped frames aren't counted.
- **Rendered FPS**: real game frames. Each value is tagged with how it was worked out:
  - **measured**: PresentMon tagged each frame as generated (AMD AFMF, Intel XeSS FG).
  - **reflex timing**: the game emits Reflex/PCL markers, so the simulation rate is measured directly.
  - **estimated**: an FG library is loaded and per-present GPU time repeats every N+1 frames (one rendered, N generated). SuperLay looks for that period with autocorrelation over each second, with a heavy/light split as a second opinion. Several windows must agree before this is trusted, and only a clear absence of the rhythm turns it off again: a hitch or a few dropped frames leave it on. A real Wuthering Waves capture is part of the tests.
  - **lossless scaling**: Lossless Scaling's output rate compared with the game's own present rate.
  - **manual**: a multiplier you set (useful for DLSS Multi Frame Gen).

## Music controls

The music hotkeys control whatever Windows shows as playing (Spotify, browser tabs, Apple Music, Media Player and others), through Windows' media session API. In game, the Music part shows what is playing and flashes the action when you use a music hotkey; without it, a short notice shows the track you switched to. Change the keys or turn the controls off under **Settings → Hotkeys**.


## OptiScaler

**Settings → OptiScaler** installs [OptiScaler](https://github.com/optiscaler/OptiScaler) into a game and removes it exactly. **Configure** sets it up from SuperLay instead of the in-game menu, writing the game's `OptiScaler.ini`:

- **Upscaler:** FSR 4 (Radeon RX 9000), FSR 3.1, XeSS, FSR 2.2, or DLSS on NVIDIA, with the FSR 4 model or DLSS preset (K, or DLSS 4.5's M and L).
- **Render resolution** override and **sharpening**.
- **Frame generation:** built on the game's DLSS or FSR 3 frame gen, or OptiFG for games without it; generated by FSR frame gen or XeSS frame gen (2× to 4×).
- **OptiScaler's own menu** can take SuperLay's colours (or each game's theme) and font, a different hotkey, and no startup message.

Changes apply the next time the game starts. Single-player games only: SuperLay blocks games where it finds anti-cheat.

## Frame limiter

On Linux, MangoHud applies the cap inside the game, with front edge and back edge modes; changes apply live, and the numbers pause for about a second. The rest of this section is about Windows and RTSS.

SuperLay doesn't inject anything into games. It sets per-game caps in [RivaTuner Statistics Server](https://www.guru3d.com/download/rtss-rivatuner-statistics-server-download/), using RTSS's own profile API (the one MSI Afterburner uses), and RTSS does the in-game limiting. RTSS is free; install it separately.

- **Modes:** async, front edge sync and back edge sync. Changes apply live, mid-game.
- **Recommended cap:**
  - starts a few fps under your refresh rate on VRR displays (180 Hz → 177)
  - caps the *base* rate when driver frame generation such as AFMF is on, because that runs after RTSS
  - drops to the frame rate your system actually sustains, so frame times stay flat
- **On the overlay:** a cap chip, the cap's target frame time drawn on the graph, and an optional **Pacing** metric (average frame-to-frame change; lower is smoother).
- **Admin rights:** RTSS stores profiles under Program Files, so applying a cap asks for administrator permission unless SuperLay already runs as admin.

![Frame limiter page](docs/screenshots/limiter.png)

## Upscaler detection

SuperLay reads the game's loaded modules: DLSS (with transformer/CNN generation from the DLL version), DLSS RR/FG, FSR 2/3.1/4 (including AMD's driver FSR 4 `amdxcffx64.dll`), XeSS, XeSS FG and OptiScaler. Anti-cheat protected games block module reads. For those it checks which of the game's own DLLs are mapped as images (a mapped DLL can't be opened for writing), so it still finds the active upscaler without touching the process. DLSS presets and AMD's driver-side FSR 4 upgrade aren't visible to other apps, so they're shown as capabilities.

## Themes

On a game's first launch, SuperLay looks up its cover art. It uses the Steam `appmanifest` if the game is in a Steam library, otherwise a Steam store search, and falls back to the exe icon. It then extracts a palette with k-means in OKLab. Themes are cached in `games.json` in SuperLay's data folder (**General → Open data folder**) and can be overridden per game.

## Limits

- On Windows, exclusive-fullscreen DX9/DX11 games draw over every desktop window, including this overlay. Use borderless. DX12/Vulkan "fullscreen" is fine.
- On Windows, GPU temperature and clocks come from the same D3DKMT counters Task Manager uses. AMD doesn't report power there.
- OBS **Game Capture** records only the game, not windows on top of it. To record the overlay, add a **Window Capture** of `[SuperLay.exe]: SuperLay Overlay` (capture method *Windows 10 (1903 and up)*) above the Game Capture, or use Display Capture.

## Layout

- `src/main/presentmon.js`: CSV parsing, displayed vs rendered FPS, 1% lows, FG cadence analysis
- `src/main/helper.ps1`: sensors, foreground window, module and mapped-DLL probes (in-box PowerShell + C#)
- `src/main/platform.js`: picks the capture, sensors, limiter and music backend for the system
- `src/main/linux/`, `src/main/mac/`: those backends for Linux and macOS
- `src/main/detect.js`: upscaler / FG library detection
- `src/main/theme.js`: game identification, cover art lookup, palette extraction
- `src/renderer/panels.js`: the panel model (connect, separate, split, join), shared by the overlay, settings and main
- `src/renderer/`: overlay and settings UI
- `test/run.js`: frame statistics, panels and settings migration tests (`npm test`)
