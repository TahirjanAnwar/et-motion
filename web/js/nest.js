// Nested sequences, shared by the page and the server (no page-only code here).
// project.nests[nid] = { id, name, tracks, media, sig }: the nest's own tracks (times from 0), the media
// record of its rendered file (a normal video in the Project panel) and the signature it was rendered at.
// A nest clip on a parent track is a video clip of that media with clip.nest = nid.
// While a nest is open, project.tracks are the nest's tracks and project.stack keeps the parents.

// The project as the renderer should see a nest: its tracks only, no In/Out, no cinema bars, no
// master processing (the parent sequence does those once).
export function nestView(project, tracks) {
  const s = project.settings || {};
  return {
    ...project, tracks, io: null, marks: [], markers: [], stack: [],
    settings: { ...s, bars: { ...(s.bars || {}), on: false }, mix: 0, master: undefined },
  };
}

// Which nest a clip shows: a nest clip, or a clip of a nest's rendered file (dragged from the Project panel).
export const nestOf = (project, c) => c?.nest || project?.media?.[c?.media]?.nest || null;

// The nests a list of tracks uses, nests inside nests included.
export function nestsIn(project, tracks, seen = new Set()) {
  for (const tr of tracks || []) for (const c of tr.clips || []) {
    const nid = nestOf(project, c);
    if (!nid || seen.has(nid)) continue;
    seen.add(nid);
    nestsIn(project, project.nests?.[nid]?.tracks, seen);
  }
  return seen;
}

// Where the last clip of some tracks ends (seconds).
export const tracksEnd = (tracks) => (tracks || []).reduce((e, tr) => (tr.clips || []).reduce((x, c) => Math.max(x, c.start + c.dur), e), 0);

// What a selection becomes when nested: "picture" (it has video: rendered to a video file, the nest clip
// goes on a video track), "graphics" (texts, shapes and the like, maybe with sounds: drawn live from the
// nest, the nest clip goes on a graphics track) or "sound" (only sounds: rendered, on a sound track).
export function nestKind(tracksWithClips) {
  const kinds = new Set(tracksWithClips.map((tr) => tr.kind));
  if (kinds.has("video") || kinds.has("layer")) return "picture";
  if (kinds.has("overlay") || kinds.has("caption")) return "graphics";
  return "sound";
}

// The sounds inside the graphics nests (nest clips on graphics tracks), moved to the outer timeline's time
// and cut to the nest clip: [{ clip, db }] (db: the inner track's volume).
export function nestSounds(project, depth = 0) {
  const out = [];
  if (depth > 8) return out;
  for (const tr of project.tracks || []) {
    if (tr.kind !== "overlay" || tr.hide) continue;
    for (const c of tr.clips) {
      const n = c.type === "nest" && !c.mute ? project.nests?.[c.nest] : null;
      if (!n?.tracks) continue;
      const off = c.start - (c.in || 0), a = c.start, b = c.start + c.dur;
      const list = [];
      for (const it of n.tracks) if ((it.kind === "audio" || it.kind === "music") && !it.mute) for (const x of it.clips) if (!x.mute) list.push({ clip: x, db: it.vol || 0 });
      list.push(...nestSounds({ ...project, tracks: n.tracks }, depth + 1));
      for (const { clip: x, db } of list) {
        const s0 = x.start + off, st = Math.max(a, s0), en = Math.min(b, s0 + x.dur);
        if (en - st < 0.01) continue;
        out.push({ clip: { ...x, id: c.id + "/" + x.id, start: st, dur: en - st, in: (x.in || 0) + (st - s0), duck: false }, db: db + (c.vol || 0) });
      }
    }
  }
  return out;
}

// A short signature of what a nest shows (its tracks and the media files they use).
export function nestSig(project, tracks) {
  const keys = {};
  for (const tr of tracks || []) for (const c of tr.clips || []) if (c.media && project.media?.[c.media]) keys[c.media] = project.media[c.media].key;
  const { width, height, fps, look } = project.settings || {};
  const str = JSON.stringify([tracks, keys, width, height, fps, look]);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 16777619) >>> 0;
    h2 = Math.imul(h2 + ch, 2246822519) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}
