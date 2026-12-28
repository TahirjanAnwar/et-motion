# ET-MOTION

A video editor for Windows that runs in its own window, made for wedding films.
It edits 4K HEVC 10-bit footage (Panasonic S1 II, GH5s, GH5, phones) without proxies, colour
grades, mixes the music under the camera sound, adds light leaks and titles, and exports
on the graphics card (NVENC). New tools come as **plugins**. The first plugin is
**Wedding Teaser**: it makes a 1.5 minute teaser from your folders and a song, cut on the beat.

Languages: English, ئۇيغۇرچە, Türkçe, العربية, Nederlands.

## Install with the installer (Windows and Mac)

Download from the [Releases page](https://github.com/TahirjanAnwar/et-motion/releases):

- **Windows** (10 or 11, 64-bit): `ET-MOTION-Setup-…-win-x64.exe`. Run it; no admin rights needed.
  It installs for you only, with a Start menu and (if you want) a desktop shortcut.
- **Mac** (macOS 13.5 or newer): `ET-MOTION-…-mac-arm64.dmg` for Apple chips (M1…M5),
  `…-mac-x64.dmg` for Intel. Open it and drag ET-MOTION to Applications. The app is not signed by
  Apple, so the first time right-click it → **Open** (or System Settings → Privacy & Security →
  **Open Anyway**). Exports use the processor on a Mac (no NVIDIA card).

Both have their own Node.js and **FFmpeg 8.0.1** inside: nothing else to install. Google Chrome
(or Edge) gives the app its own window and plays HEVC camera files; without it the app opens in
your default browser. Projects and settings are kept in `%LOCALAPPDATA%\ET-MOTION` (Windows) or
`~/Library/Application Support/ET-MOTION` (Mac), so they stay when you install a newer version.
**Updates:** the app looks for a newer version on GitHub when it starts (and every 6 hours);
then a blue **Update** button shows at the top (or use **Help → Check for updates**). On Windows it
downloads the new installer, checks it, installs it and starts again by itself; your open window
reloads. On a Mac it downloads the new dmg into Downloads and opens it: quit ET-MOTION, drag the new one
onto Applications and choose Replace.

## Install from the source (Windows, once)

1. Double-click `setup.cmd`. It installs Node.js and FFmpeg (with winget) if they are missing,
   installs the app's packages and puts an **ET-MOTION** shortcut on the desktop.
2. Start ET-MOTION from the desktop shortcut.

Your projects are saved in the `data` folder next to the app (not in the repository).

**Older NVIDIA cards (GTX 10xx):** FFmpeg 8.1 and newer need NVIDIA driver 610 or newer for GPU
export, which these cards may not get. Put FFmpeg 8.0.1 (the "essentials" build from
github.com/GyanD/codexffmpeg) in `tools\ffmpeg-8.0.1`. The app tries the builds in `tools\ffmpeg-*`,
then the PATH, then winget, and uses the first one that can encode on the GPU (the server window
prints which one). The `tools\ffmpeg-*` folders are not in the repository.

## The window

Program monitor: the **mouse wheel** zooms in and out around the pointer (the zoom button shows the
size, e.g. 17%); **hold the wheel and drag** to move the picture; zoom → **Fit** puts it back.

It looks and works like a pro editor (dark panels with black gaps, Inter and JetBrains Mono
fonts, blue values):

- **Top bar**: home, the **Import / Edit / Color / Sound / VFX / Export** pages (`Shift+4…8`), the
  **File, Edit, View, Window, Help** menus (plugins such as Wedding Teaser are in the Edit menu),
  the project name in the middle ("- Edited" until it is saved),
  then the **workspace** switcher, language, 📱 use from my phone, quick export, progress (the jobs
  that run), search (opens Effects), listening volume and full screen.
- **Text size and font** (View menu): **Text size** 80–140 % for every text of the window (menus,
  panels, timeline, meters) and **Interface font** (Inter, system font, Arial, Verdana, Tahoma,
  Trebuchet MS, Georgia, JetBrains Mono; in Uyghur also the font of the Uyghur letters:
  Microsoft Uighur, the built-in UKIJ Tuz, or the interface font). Kept on each computer or phone;
  titles in the video don't change.
- **Home** (the house button, File → Projects): a window over the editor with **New project**, the
  recent projects (each with how far its plan is), **Inspiration** (your board of notes, links to
  videos you like, pictures and colour palettes, plus ideas to try; "+ Plan" puts any of them in
  the open project's plan) and **Plan** (a to-do list per project with due dates; start from the
  wedding film steps, tick what is done and see the progress). `Esc` goes back to editing.
- **Workspaces**: Editing, Assembly, Color, Effects, Audio, Captions and Graphics
  (`Alt+Shift+1…6`). Each is a set of panels in groups with tabs. Drag the black gaps to resize
  (double-click one to reset), click a tab to show its panel, use the panel's ≡ menu or `` ` `` to
  maximize it, the ✕ on a tab (or "Close panel" in its ≡ menu) to close it, and Window → any panel
  to bring it back. **Drag a tab** to move its panel: onto another tab bar, into a panel, or to a
  panel's edge to split it in two (a blue box shows where it goes; `Esc` cancels). The mouse wheel
  over a tab bar slides tabs that don't fit. **Save as new workspace…** (Window menu or the
  switcher) keeps your layout under your own name; your workspaces can be updated (Save changes),
  renamed and deleted. Reset the workspace from the switcher.
- **Program monitor**: timecode (click it to type one), zoom (Fit, 25–200 %), playback resolution
  (Full, 1/2, 1/4), the wrench menu (Exact preview, safe margins, loop), a ruler with In/Out and
  markers, and the buttons: marker, In, Out, go to In, frame back, play, frame forward, go to Out,
  lift, extract, **Export frame** (PNG into the project's `exports` folder). The **+** at the right
  adds or hides more buttons (previous / next cut, loop).
- **Source** monitor: double-click a file in the Project panel, mark In/Out (`I`, `O`),
  then **Insert** (`,`) or **Overwrite** (`.`) at the playhead.
- **Properties**: the selected clip's position, scale, rotation and opacity (◆ adds keys), crop,
  the title's text and style, volume and speed — the short version of Effect Controls.
- **Essential Graphics**: title templates (basic title, lower third, script names, classic serif,
  monogram, end title) drawn live; click one to add it at the playhead or drag it onto the
  timeline. Its Edit tab changes the selected title.
- **Text (captions)**: a caption track (C1) above the video. Add a caption at the playhead, type the
  words, click a timecode to jump there, search, delete. Import **SRT / VTT** files and export SRT
  or VTT. The Style tab sets font, size, colour, background box and height, and whether the
  captions are burned into the video. Uyghur and Arabic captions run right to left. Captions look
  the same in the preview and the export.
- **Essential Sound**: tell the app what a clip is (dialogue, music, sound effect, ambience).
  Auto-match sets its loudness. Dialogue: noise reduction (export), clarity, even out the level,
  reverb. Music: lower it under the camera sound (ducking), bass and treble. Sound effects and
  ambience: reverb and left / right. You hear the effects while you edit, and the export uses the
  same settings.
- **Effect Controls**: Motion (position, scale, rotation, push-in, fill or fit the frame), Opacity
  and **blend mode**, Time Remapping (speed), the clip's **video effects**, its transition in and
  out, Volume, the title or light leak. **＋ Add effect** puts an effect on the clip; each effect
  has an on/off switch, reset, ▲ ▼ to change the order and ✕ to remove it. Click the **fx** badge
  in front of an effect's name to switch it off or on (Motion and Opacity too: their settings stay). With nothing
  selected: the sequence settings. Blue numbers can be dragged or
  clicked to type; double-click resets.
- **Keyframes**: click the ⏱ stopwatch of Position, Scale, Rotation, Opacity, Volume or any number
  of a video effect (blur amount, hue, crop …) to animate it; turning it off again asks first and
  deletes the keys. Changing the value at another time adds a key there; ◀ ◆ ▶ go to the previous
  key, add or remove a key, go to the next. Once a value has a key, changing it anywhere else (type
  or drag the number) adds a new key at the playhead by itself. The **keyframe timeline** on the right of Effect
  Controls (◆ button at the top shows or hides it; drag its left edge to make it wider) has a lane
  per value and the keys of a whole effect together on its title row. Click a key to select it
  (`Shift` / `Ctrl` + click adds more), or drag a box around keys, also over several lanes; drag
  selected keys to move them together; `Ctrl+C` / `Ctrl+V` copy them and paste them at the
  playhead (also onto another clip); `Delete` removes them. Right-click keys for **Linear, Bezier,
  Auto Bezier, Continuous Bezier, Hold, Ease in or Ease out**. Click the name of an animated value
  to open its **value graph**: drag a key to change its time and value, drag a handle to shape the
  curve (a Bezier key's handles move one by one, others move together; `Alt` breaks them apart).
  Animated effects export exactly as they play. Keys also show as small diamonds on the clip in
  the timeline.
- **Level line on clips** (Classic timeline): the line across a clip is its volume (sound) or
  opacity (pictures). Drag it up or down (hold `Shift` for fine steps); `Ctrl` + click on it adds a
  keyframe; drag a keyframe dot to change its time and level; between two keyframes the line moves
  both. The pointer shows what a drag does: arrow + ⇕ on the line, + ✥ on a keyframe, + a fade
  sign on fade handles, red brackets at clip edges (trim).
- **Video tracks**: V1 plus as many tracks above it as you like (Edit → Add track, or right-click
  a track → Add video track / Add audio track / Delete track). Clips on V2 and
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
  picture. **Every item can be clicked or dragged**: an effect, look or transition onto a clip on
  the timeline (a yellow box shows the clip) or into Effect Controls; a light leak, title or 3D
  object onto the timeline where it should start; cinema bars anywhere.
- **Adjustment layer** (Project panel → New item): a clip on an upper track whose colour, effects,
  Motion and Opacity change everything below it, in the preview and the export.
- **Transitions** work on every video track (V1, V2, V3…). Click one: it goes on the nearest edit
  to the playhead on the selected clip (or on any unlocked video track). Between two touching clips it is a
  cut transition; at a clip start or end with nothing next to it, the clip fades or wipes in from
  (or out to) the tracks below, or black on V1. Select a transition in the timeline to change its
  type and length or delete it; drag its left or right edge in the timeline to make it shorter or
  longer. `Ctrl+D`, or right-click the cut between two clips → **Apply default
  transition**, adds the default transition (Cross Dissolve; right-click another one in Effects →
  **Set as default transition** to change it, it gets a blue mark). Right-click a transition to
  remove it.
- **Color Scopes**: waveform, RGB parade, vectorscope and histogram, live.
- **Audio Track Mixer**: volume, mute and solo per track. **Audio Meters** next to the timeline:
  L / R levels (0 to −57 dB) and loudness M, S, I (LUFS) and TP. The timeline's **Mix** value moves
  the whole mix up or down (also the export's loudness).
- **Timeline**: the big timecode, then snapping, the captions track, add marker and the wrench
  (display settings: **timeline look**, thumbnails head / head and tail / continuous, waveforms,
  clip names, expand or minimize all tracks). Two looks (also View → Timeline look): **ET-MOTION**
  and **Classic (colour labels)**: rounded clips in deep label colours (video and sound teal, music
  green, still, graphics, 3D, light leak, nest, caption, adjustment), a name strip with the fx badge,
  a thin opacity / volume line, a picture at the head, light blue sound levels per channel, fade
  handles on sound clips (drag them to make the fade longer or shorter), a white outline on the
  selected clips. Scrollbar handles zoom; the wheel over the track names scrolls.
- **Project / Info / Markers / History** panels: your own **bins** (New item → Bin; drag files in,
  right-click a file → Move to bin; double-click a bin in icon view to open it; rename or delete a
  bin, the files stay) and bins by folder, list or icon view with a size slider, search, import, new
  item (bin, adjustment layer, title, 3D text, 3D shape, light leak, caption), remove a file that is not used,
  drag files onto the timeline; markers with colours and CSV export; click a history step to go back.
- **Tools**: Selection `V`, Ripple `B`, Roll `N`, Rate stretch `R`, Razor `C`, Slip `Y`, Slide `U`,
  Hand `H`, Type `T`. Tools that share a button (small triangle) open their list with a right-click
  or a long press. Track headers: lock, eye, mute (M), solo (S).
- **Keys**: `Space`, `J K L`, `← →`, `↑ ↓` (cuts), `I O X`, `M`, `;` lift, `'` extract,
  `Ctrl+K` add edit, `Q W` ripple trim, `Delete` / `Shift+Delete`, `S` snapping, `+ − \`,
  `` ` `` maximize the panel, `F` match frame. All in Help → Keyboard shortcuts.
- **Move and copy clips on the timeline**: drag a clip sideways in time, or up and down onto another
  video track (V1, V2, V3 ...; sound onto other sound tracks). Dragged above the top video track it gets
  a new one. Hold `Ctrl` and drag: the clip stays and a copy goes where you let go, on any of these
  tracks (several selected clips too). `Alt` while dragging: no snapping.
- **Select, copy and delete**: click, `Ctrl`-click or `Shift`-click clips, files in the Project
  panel, effects in Effect Controls and nodes on the Color and VFX pages; then `Ctrl+C`, `Ctrl+X`,
  `Ctrl+V`, `Ctrl+Shift+D` (duplicate) or `Delete` / `Backspace`. Only the selected items change.
  Effects can be dragged from the Effects panel onto a clip or into Effect Controls.
- **Open in folder** (right-click a file in the Project panel): shows the file in Explorer.
- **Cinema bars** (off at first; add them from Effects → Video Effects → Stylize → Cinema bars,
  remove them with the bin icon on their section in Effect Controls): picture shape
  (2.76, 2.39, 2.35, 2.2, 2, 1.85 or a custom size), position, colour and opacity; drag the yellow
  edges on the Program monitor to size them and the middle to move the opening.
- **Color page**: the clips of the timeline in a strip, a **node graph** and a **gallery** of stills
  to grab, compare with a wipe and apply to other clips. Copy a grade, paste it, or give it to all clips.
  - **Nodes**: serial (`Alt+S`, before: `Shift+S`), **parallel** (`Alt+P`, their changes add up),
    **layer** (`Alt+L`, the lower node on top) and **outside** (`Alt+O`, the same key turned inside
    out). **Clip** nodes grade one clip; **Timeline** nodes grade every clip, after the clip's own.
  - **Primaries**: lift / gamma / gain / offset as **wheels**, as **bars** (Y, R, G, B) or as
    **log** wheels (shadow / midtone / highlight with low and high range); temperature, tint,
    contrast, pivot, colour boost, shadows, highlights, saturation, hue, lum mix and **auto balance**.
  - **RGB Mixer** (with monochrome and preserve brightness), **Curves** (custom and hue / sat / lum
    curves, Sat vs Lum too), **Warper** (drag points on the hue / saturation grid).
  - **Qualifier** in HSL, RGB or Luma, with clean black / clean white, invert, show and
    highlight (`Shift+H`). **Window**: circle, box, **polygon** (click to add points) or gradient.
    **Key**: how much of the node shows. **LUTs**: built-in looks or your own .cube on a node.
- **Sound page**: a **console** with one strip per track and the master: EQ picture, gate /
  compressor / limiter lamps, pan knob, mute, solo, fader and meter. **Track effects**: a 4-band
  EQ with low and high cut (drag the points, wheel for Q), noise gate, compressor (with its curve),
  limiter and pan. You hear it while you edit and the export uses the same settings.
- **VFX page**: a chain of tool nodes on the chosen clip, between MediaIn and MediaOut: **Text**,
  **Background** (colour or gradient), **Picture**, **Mask** (ellipse or box, soft edge, invert),
  **Chroma key** (pick the green or blue on the monitor, tolerance, softness, spill removal) and the
  picture effects (blur, glow and more). The Inspector changes the chosen node; text, pictures and
  masks can be dragged on the monitor. Nodes can be turned off, renamed, moved, cut, copied,
  pasted and deleted. The VFX work comes before the colour; preview and export match.
- **Import page** (top bar → Import, `Ctrl+I`; laid out like the big editors' import screen): at the
  left your starred folders, recent folders, Home / Desktop / Documents / Downloads / Videos / Music /
  Pictures, the drives and cloud folders; in the middle the folder with a clickable path bar (☆ stars
  it), Select all, picture size, tiles or a list, sort, show only video / sound / pictures, search, and
  tiles with a picture and the length; tick files or whole folders. At the right the Import settings:
  **Put them in a new bin** (named after the folder), **Copy media** (copy them to a folder first and
  use the copies), **Add them to the timeline** (at the end: video and pictures on V1, sound on A1).
  At the bottom the picked files, **Cancel** and **Import**.
  Files that are in the project already show a green **✓ Imported** under them.
- **Hover preview**: move the mouse across a video's picture (Import page tiles, Project panel icon
  view) to see the clip from start (left) to end (right), without clicking or opening it.
- **Export page** (laid out like the big editors' export screen): at the left the **Source** and the
  **Destinations** (Media File) with its **Settings**: file name, location (click it to choose a
  folder), **Preset** (Custom, H.264 Master, H.265 Master, ProRes 422 HQ, YouTube 1080p, Vimeo
  1080p), **Format** (MP4 or MOV), then sections with their own switch: **Video** (H.264, H.265,
  ProRes 422 HQ / 422 / LT, DNxHR HQ; resolution; frame rate; quality or a bitrate), **Audio** (AAC or
  PCM, bitrate, sample rate, stereo or mono; video off gives a sound file) and **General** (one file
  per clip, file names, never overwrite). In the middle the picture; under it the **Range** (whole
  timeline or In/Out), what goes in (**Source**) and what comes out (**Output** and the estimated
  file size), and the **Export** button: progress with the time left, **Stop**, then
  **Open in folder**.
  The quick export button still makes a 4K (HEVC 10-bit), 1080p or 720p MP4 at once. Loudness is
  set to −14 LUFS for YouTube.
- **📱 Use from my phone**: shows a QR code. Scan it with the phone on the same Wi-Fi to watch
  and edit from the phone. The heavy work stays on the PC.
- **Help → Check for updates**: pulls the newest version from GitHub and restarts. When a new
  version is out, a blue **Update** button shows in the top bar by itself (checked every 6 hours).
- **Synchronize by sound** (Edit menu or right-click a clip): select the clips of the same moment
  — cameras with cameras, cameras with a sound recorder, or sound with sound — pick the reference
  and the others are moved to line up with it (to a free track when they would cover another
  clip). It can turn off the cameras' own sound when a recorder is used.
- **Stabilize** (Edit menu, right-click a clip, or Effects → Transform): the clip is analysed on the
  PC (about 40 frames a second for 4K), then Effect Controls → Stabilize sets smoothness, smooth
  motion or no motion, position only or with rotation, and the auto zoom that hides the edges.
  The preview and the export use the same numbers.
- **Motion blur**: a switch in Effect Controls → Motion with the shutter angle (180° like a film
  camera) and samples. It shows when Position, Scale or Rotation has keyframes.
- **Tracker** panel (Window → Tracker, Effects workspace): select a video clip, put the box on a
  detail, track forward or backward (or one frame at a time). With two boxes it also follows scale
  and rotation. **Apply** makes a clip above it (as keyframes) or a title (as a path) follow it.
- **Remove background** (Edit menu, right-click a clip, or Effects → AI tools): the people in the
  clip are cut out by an AI model on the graphics card, so the tracks below show through. Effect
  Controls → Remove background softens or hardens the edge, or keeps the background instead.
- **Remove object** (same places): move and size an ellipse or box over the object on the
  Program monitor, say whether it is fixed on screen, fixed in the scene or moves (then it follows
  the Tracker's box), and press **Remove**. What other frames show behind the object is used; what
  no frame shows is painted by a second AI model. The light is matched frame by frame. Works best
  for small and middle-sized things; a very large area stays a rough guess.
- **Replace sky** (same places): an AI model finds the sky in every frame; pick a built-in sky
  (blue, clouds, golden hour, sunset, dusk, storm, night: drawn by the app) or a picture of the
  project. The new sky moves with the camera (measured on the far land), and Effect Controls sets
  its size, place, wind drift, light and edge; **Light match** gives the rest of the picture some of
  the new sky's colour.
- **Cinematic light** (same places): up to two lights (a lamp that falls off, or the sun) that you
  drag on the Program monitor, with colour, strength, reach, height and softness, plus light rays,
  haze and how much of the picture's own light stays. Looks: golden hour, sun rays, window light,
  spotlight, candle, moonlight, neon, rim light. It works at once as flat light; **Find depth**
  (one more AI model) makes the light follow the shapes and the haze sit in the distance.
- **The AI models** are downloaded the first time they are needed (the app asks first):
  Robust Video Matting (15 MB, GPL-3.0), LaMa (208 MB, Apache-2.0), a sky finder (176 MB, MIT)
  and Depth Anything V2 Small (99 MB, Apache-2.0). They are kept in
  `data/models` and run on the graphics card (DirectML / WebGPU), or on the processor.
  Results are kept in the cache, so the preview and the export use the same pictures.
- **3D** (Edit menu, Effects → 3D, Essential Graphics → 3D, or right-click a picture → Make a 3D
  logo): **3D text** in any font (Uyghur and Arabic too), **3D shapes** (box, ball, cylinder, cone,
  ring, pyramid, heart, star, wedding rings), **pictures made deep** (a PNG logo) and **3D model
  files** (.glb, .gltf, .obj with .mtl, .stl; Draco-compressed files must be saved again without
  compression). Drag a model file to the timeline or double-click it. Effect Controls: depth and
  rounded edge, position X / Y / Z, turn, scale, spin, opacity (all with keyframes), look (gold,
  rose gold, silver, chrome, copper, pearl, matte, black, red or your own colour, metal, roughness),
  light (angle, height, strength, colour, room light), camera (lens, look down), a shadow on an
  invisible floor, and in / out animations. On the monitor, drag the centre to move it and the ring
  to turn it. It is drawn by the app's own WebGL engine, the same way in the preview and the export.
- **Shapes and pen** (the Rectangle, Ellipse and Pen tools on the tool rail, or Edit → Add shape):
  drag on the Program monitor to draw a rectangle or an ellipse; the **pen** sets points one by one
  (click the first point to close the path, `Enter` to end it open). There is also a polygon. Fill
  (colour or gradient), stroke, round corners, shadow, and size, place and turn with keyframes; drag the handles on the
  monitor. They go on a free graphics track and export like titles.
- **Box select**: press on empty space in the timeline or the Project panel and drag a box over
  the clips or files you want (`Shift` adds to the selection).
- **Nesting** (`Alt+N`, Edit menu or right-click): any mix of selected clips (pictures, sounds,
  texts, shapes) becomes one clip. Double-click it (or **Open nest** in Effect Controls): it opens
  in its own tab next to the Timeline tab, with its own zoom. Click the Timeline tab or close the
  nest tab to go back. Pictures and sound are made into a file in the background; a nest of only
  texts and shapes stays live, with its own opacity and level.
- **Trim monitor** (`Shift+T`, View menu): the two sides of a cut next to each other; trim the
  out side, the in side, or roll the cut, by a frame or by five.
- **Keyboard shortcuts** (`Ctrl+Alt+K`, Edit menu): every command with its keys; click a command
  and press new keys, see clashes, reset one or all. Kept with the app's settings.
- **Save as…** (File menu, `Ctrl+Shift+S`): the project as it is now under a new name, which is then
  the open project; the original stays as it was last saved.
- **Project versions** (File menu): the app keeps a copy of the project every few minutes while it
  changes (set the minutes and how many to keep in the dialog), and you can save one with a name.
  Restore or delete any of them; `Ctrl+Z` undoes a restore.
- **Timelines to other editors** (File → Export timeline as): **XML (Final Cut Pro 7)**, **FCPXML**,
  **EDL (CMX 3600)** and **OpenTimelineIO**. The clips of the picture and sound tracks go across
  (place, in point, length; speed in EDL, XML and OTIO). Texts, shapes, 3D and effects stay here.
  **File → Import timeline** reads the same formats: the files are added to the project and the
  clips go after the end of the timeline.
- **Export frame as a picture** (`Ctrl+Shift+E`): PNG or JPEG at the full sequence size (for example
  3840×2160) with the look, effects, titles and shapes, made by the export engine.
- **Bug Reporter** (Help → Report a bug, or the red bug button that shows when an error happens):
  write what happened; computer, project and error details are added. **Save** keeps it in the
  app's `bug-reports` folder; **Send** makes a GitHub issue of it (with the `gh` tool, else
  GitHub's page opens with the report filled in). Videos are never sent.
  **Screenshots**: *Add screenshot*, `Ctrl+V` or drop pictures on the window: up to 3 pictures
  (PNG, JPG, WebP), 5 MB each. GitHub only takes pictures on its own page, so a report with
  pictures opens that page and the first picture is already copied: paste it and press the green button.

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

## Making the installers

`.github/workflows/build.yml` makes all three on GitHub (Actions → build → Run workflow, or
`gh workflow run build.yml -R TahirjanAnwar/et-motion -f release=v1.2.3` for a draft release).
`node tools/build.mjs` makes the app folder (`dist/stage`: the app, its packages, its own Node.js and
FFmpeg 8.0.1); `tools/installer/et-motion.iss` (Inno Setup) and `tools/build_mac.sh` make the
Windows installer and the Mac app + dmg from it. An app folder with `packaged.json` keeps its data in
the user's own folder.

## For development

```
node server/main.js --no-window --port 7871 --data <a test folder>
```

`--data` (or `ET_MOTION_HOME`) keeps test projects away from the real `data` folder.

## License

ET-MOTION's own code is under the **MIT License** (see `LICENSE`): you may use, change and share it,
also in other projects, as long as the copyright notice stays with it.

Parts that come from others keep their own licenses: **FFmpeg** inside the installers (GPL-3.0, run as
a separate program, `tools/installer/FFmpeg-LICENSE.txt`), the **UKIJ** Uyghur fonts (OFL-1.1 or LGPL-3,
`web/fonts/UKIJ-LICENSE.txt`), the npm packages in `node_modules`, and the AI models downloaded on
first use (Robust Video Matting GPL-3.0, LaMa Apache-2.0, sky finder MIT, Depth Anything V2 Small
Apache-2.0). See `THIRD-PARTY-NOTICES.md`.
