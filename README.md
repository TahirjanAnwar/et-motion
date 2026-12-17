# ET-MOTION

A video editor for Windows that runs in its own window, made for wedding films.
It edits 4K HEVC 10-bit footage (Panasonic S1 II, GH5s, GH5, phones) without proxies, colour
grades, mixes the music under the camera sound, adds light leaks and titles, and exports
on the graphics card (NVENC). New tools come as **plugins**. The first plugin is
**Wedding Teaser**: it makes a 1.5 minute teaser from your folders and a song, cut on the beat.

Languages: English, ئۇيغۇرچە, Türkçe, العربية, Nederlands.

## Install (once)

1. Double-click `setup.cmd`. It installs Node.js and FFmpeg (with winget) if they are missing,
   installs the app's packages and puts an **ET-MOTION** shortcut on the desktop.
2. Start ET-MOTION from the desktop shortcut.

Your projects are saved in the `data` folder next to the app (not in the repository).

## The window

It looks and works like a pro editor:

- **Top bar**: Import / Edit / Export pages, plugin pages (💍 Wedding Teaser), the project name,
  the **workspace** (Editing, Assembly, Color, Effects, Audio; `Alt+Shift+1…5`), undo / redo,
  📱 use from my phone, language, full screen and the ⋮ menu.
- **Program monitor**: timecode (click it to type one), zoom, scrub bar with In/Out and markers,
  play controls, Exact preview and **Export frame** (PNG into the project's `exports` folder).
- **Source** monitor: double-click a file in the Project panel, mark In/Out (`I`, `O`),
  then **Insert** (`,`) or **Overwrite** (`.`) at the playhead.
- **Effect Controls**: Motion (position, scale, rotation, push-in, fill or fit the frame), Opacity
  and **blend mode**, Time Remapping (speed), the clip's **video effects**, its transition in and
  out, Volume, the title or light leak. **＋ Add effect** puts an effect on the clip; each effect
  has an on/off switch, reset, ▲ ▼ to change the order and ✕ to remove it. With nothing
  selected: the sequence settings. Blue numbers can be dragged or
  clicked to type; double-click resets.
- **Keyframes**: click the ⏱ stopwatch of Position, Scale, Rotation, Opacity or Volume to animate
  it. Changing the value at another time adds a key there; ◀ ◆ ▶ go to the previous key, add or
  remove a key, go to the next. When the panel is wide, the keys show on lanes at the right: drag
  a key to move it, right-click it for Linear, Ease in and out, Ease in, Ease out or Hold, select
  it and press `Delete` to remove it. Keys also show as small diamonds on the clip in the timeline.
  Click the name of an animated value to open its **value graph**: drag a key to change its time
  and value; choose **Bezier** (right-click) and drag the handles to shape the curve
  (`Alt` moves one side only).
- **Video tracks**: V1 plus as many tracks above it as you like (the **+** button in the timeline
  bar, or right-click a track → Add video track / Add audio track / Delete track). Clips on V2 and
  up are drawn over the tracks below, with their opacity and one of 27 **blend modes** (Normal,
  Dissolve, Darken, Multiply, Color Burn, Linear Burn, Darker Color, Lighten, Screen, Color Dodge,
  Linear Dodge, Lighter Color, Overlay, Soft Light, Hard Light, Vivid Light, Linear Light,
  Pin Light, Hard Mix, Difference, Exclusion, Subtract, Divide, Hue, Saturation, Color,
  Luminosity). Drag a clip up or down to move it to another video track (or another sound track).
- **Color** (right): Basic Correction (input LUT, white balance, tone), Creative (8 looks +
  intensity, custom .cube, faded film, sharpen, vibrance), RGB **Curves**, **Color Wheels**
  (shadows, midtones, highlights), **Hue / Saturation curves** (Hue vs Sat, Hue vs Hue,
  Hue vs Luma, Luma vs Sat, Sat vs Sat), **HSL Secondary** (pick a colour range with hue,
  saturation and brightness limits, see it as a grey mask, then change only that range) and
  **Vignette**, each with an on/off switch. It grades the selected clip, or all clips (the look on
  top of every clip).
- **Effects** (right): presets, looks, **27 video effects**, 22 **video transitions**, light leaks
  and titles. Video effects: Brightness & Contrast, Levels, Hue/Saturation, Color Balance, Photo
  Filter, Black & White, Tint, Sepia, Leave Color, Change Color, Posterize, Threshold, Solarize,
  Invert, Gaussian Blur, Directional Blur, Lens Distortion, Mirror, RGB Split, Glow, Noise,
  Mosaic, Find Edges, Emboss, Flip, Crop and Edge Feather. The preview and the export give the same
  picture.
- **Transitions** work on every video track (V1, V2, V3…). Click one: it goes on the nearest edit
  to the playhead on the selected clip (or on any unlocked video track). Between two touching clips it is a
  cut transition; at a clip start or end with nothing next to it, the clip fades or wipes in from
  (or out to) the tracks below, or black on V1. Select a transition in the timeline to change its
  type and length or delete it. `Ctrl+D` adds a Cross Dissolve.
- **Color Scopes**: waveform, RGB parade, vectorscope and histogram, live.
- **Audio Track Mixer**: volume, mute and solo per track; loudness meter (LUFS) next to the timeline.
- **Project / Info / Markers / History** panels: bins by folder, list or icon view, search,
  drag files onto the timeline; markers with colours and CSV export; click a history step to go back.
- **Tools**: Selection `V`, Ripple `B`, Roll `N`, Rate stretch `R`, Razor `C`, Slip `Y`, Slide `U`,
  Hand `H`, Type `T`. Track headers: lock, eye, mute (M), solo (S).
- **Keys**: `Space`, `J K L`, `← →`, `↑ ↓` (cuts), `I O X`, `M`, `;` lift, `'` extract,
  `Ctrl+K` add edit, `Q W` ripple trim, `Delete` / `Shift+Delete`, `S` snapping, `+ − \`,
  `` ` `` maximize the panel, `F` match frame. All in ⋮ → Keyboard shortcuts.
- **Export**: 4K (HEVC 10-bit), 1080p or 720p MP4, loudness set to −14 LUFS for YouTube.
- **📱 Use from my phone**: shows a QR code. Scan it with the phone on the same Wi-Fi to watch
  and edit from the phone. The heavy work stays on the PC.
- **⋮ → Check for updates**: pulls the newest version from GitHub and restarts.

## Wedding Teaser plugin

Open the **💍 Wedding Teaser** tab, add the footage folders (one per camera), choose the song,
type the names, date and studio line, and press **Make the teaser**. It:

1. scans all clips and drops dark, flat, blown-out and blurry moments;
2. puts the moments in time-of-day order and splits the day into parts at the long pauses;
3. shortens the song to the length you want with one jump on the beat;
4. builds the teaser: flash intro (8 quick shots with burns), opening shot with the studio
   monogram, the story on the beat (1, 2 or 3 beats by how loud the music is), the party at
   real speed with fast cuts, white flashes on big music hits, and the end card with the
   names over a rose light leak; 50p/60p shots play in slow motion; 9% cinema bars and the
   warm wedding look.

Everything stays editable. Select any shot of the teaser: Effect Controls shows **Other moments**
from the same part of the day; click one to swap it. `Ctrl+Z` undoes the whole teaser.

## Plugins

Each folder in `plugins/` is one plugin:

```
plugins/<id>/
  plugin.json        { "id", "version", "icon", "name": {en, ug, tr, ar, nl}, "description": {...}, "server", "ui" }
  server.js          export function register(api)   // routes and background jobs
  ui.js              export default function (ui)    // panels, buttons, inspector sections
  locales/<lang>.json
```

`api` (server) gives `route(method, path, handler)`, `jobs`, `projects`, `importFiles`,
`media` (probe, scan, loadScan, levelAt, listMediaFiles), `music` (analyzeMusic, fitMusic) and `util`.
`ui` (page) gives `addPanel` (a Project panel tab and a top-bar page), `addToolbarButton`, `addInspectorSection` (a section in Effect Controls), `store` (the open project,
with undo), `viewer`, `timeline`, `api`, `waitJob`, `browse`, `modal`, `toast` and `t` (the plugin's texts).
A new plugin only needs a new folder; ET-MOTION finds it at start.

## For development

```
node server/main.js --no-window --port 7871 --data <a test folder>
```

`--data` (or `ET_MOTION_HOME`) keeps test projects away from the real `data` folder.
