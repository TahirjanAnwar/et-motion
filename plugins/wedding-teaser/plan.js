// Wedding Teaser: turns scanned footage + a fitted song into a timeline, following the
// teaser skill's method (P x K style):
//   flash intro (8 shots x ~7 frames with burns) -> opening shot (6 beats, monogram, push)
//   -> story sections in time-of-day order, cut on the beat (1/2/3 beats by music loudness)
//   -> party at real speed with fast cuts -> end card (to the end, rose leak, names + date).
// 50p/60p footage plays at 50% (slow motion), except the intro and the party.
// Pure function: no files, no ffmpeg, so it can be tested on its own.

export const LIMITS = { dark: 22, bright: 238, flat: 12, blur: 10 };
const INTRO_BURNS = ["burn_prism_03", "burn_warm_04", "burn_prism_03", "burn_warm_04"];
const SECTION_FX = ["burn_warm_08", "burn_prism_10", "leak_cyan_10", "burn_prism_06", "burn_warm_08", "burn_prism_10"];
const FX_FRAMES = { burn_prism_03: 3, burn_warm_04: 4, burn_prism_06: 6, burn_warm_08: 8, burn_prism_10: 10, leak_cyan_10: 10, leak_rose_12: 12, burn_warm_14: 14, flash_white_07: 7 };
const MONOGRAM_DUR = 3.4, END_DUR = 5.0;

// The clock time of day (seconds after midnight) a moment was filmed. Cameras write their own
// clock as if it were UTC; phones put the local time in the file name. The date is ignored:
// camera dates are often wrong, and a wedding day reads in time-of-day order anyway.
export function timeOfDay(media) {
  const m = /(?:^|[^0-9])(20\d{2})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})/.exec(media.name || "");
  if (m) return Number(m[4]) * 3600 + Number(m[5]) * 60 + Number(m[6]);
  const d = new Date(media.shotAt || 0);
  return d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
}

// Every usable moment of every clip: a scan sample that is not dark, flat, blown out or blurry,
// and not at the shaky start or end of the clip.
export function findMoments(videos, levelAt) {
  const out = [];
  for (const { media, scan } of videos) {
    if (!scan?.thumbs?.length || !(media.duration > 0.8)) continue;
    const tod0 = timeOfDay(media);
    const edge = media.duration > 4 ? 0.8 : 0.2;
    let prev = null;
    for (const s of scan.thumbs) {
      if (s.t < edge || s.t > media.duration - edge) continue;
      if (s.mean < LIMITS.dark || s.mean > LIMITS.bright || s.std < LIMITS.flat || s.sharp < LIMITS.blur) continue;
      const sharp = Math.min(1, Math.log10(1 + s.sharp) / 3);
      const contrast = Math.min(1, s.std / 60);
      const expo = 1 - Math.min(1, Math.abs(s.mean - 125) / 125);
      const score = 0.5 * sharp + 0.3 * contrast + 0.2 * expo;
      const mo = { media: media.id, key: media.key, n: s.n, t: s.t, tod: tod0 + s.t, score: Math.round(score * 1000) / 1000,
        sig: s.sig, fps: media.fps || 25, dur: media.duration, level: media.audio && scan.rms ? levelAt(scan, s.t, 1) : -90 };
      // two samples of one clip that look the same: keep the better one
      if (prev && prev.media === mo.media && sigDistance(prev.sig, mo.sig) < 14) {
        if (mo.score > prev.score) out[out.length - 1] = mo, prev = mo;
        continue;
      }
      out.push(mo);
      prev = mo;
    }
  }
  return out.sort((a, b) => a.tod - b.tod || a.t - b.t);
}

export function sigDistance(a, b) {
  if (!a || !b || a.length !== b.length) return 999;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

// Splits the day into story sections at the biggest pauses in filming.
export function makeSections(moments, { want = 8, minGap = 8 * 60, minSize = 4 } = {}) {
  if (!moments.length) return [];
  const gaps = [];
  for (let i = 1; i < moments.length; i++) gaps.push({ i, gap: moments[i].tod - moments[i - 1].tod });
  const cuts = gaps.filter((g) => g.gap >= minGap).sort((a, b) => b.gap - a.gap).slice(0, want - 1).map((g) => g.i).sort((a, b) => a - b);
  let secs = [];
  let from = 0;
  for (const c of [...cuts, moments.length]) { secs.push(moments.slice(from, c)); from = c; }
  // a section with almost nothing in it joins the neighbour it is closest to in time
  let changed = true;
  while (changed && secs.length > 1) {
    changed = false;
    for (let k = 0; k < secs.length; k++) {
      if (secs[k].length >= minSize) continue;
      const before = k > 0 ? secs[k][0].tod - secs[k - 1].at(-1).tod : Infinity;
      const after = k < secs.length - 1 ? secs[k + 1][0].tod - secs[k].at(-1).tod : Infinity;
      if (before <= after) secs[k - 1] = secs[k - 1].concat(secs[k]);
      else secs[k + 1] = secs[k].concat(secs[k + 1]);
      secs.splice(k, 1);
      changed = true;
      break;
    }
  }
  // too few sections (one long shoot): split the biggest ones in the middle of their longest pause
  while (secs.length < Math.min(want, 5)) {
    let big = 0;
    secs.forEach((s, k) => { if (s.length > secs[big].length) big = k; });
    const s = secs[big];
    if (s.length < minSize * 2) break;
    let at = Math.floor(s.length / 2), best = -1;
    for (let i = minSize; i <= s.length - minSize; i++) { const g = s[i].tod - s[i - 1].tod; if (g > best) { best = g; at = i; } }
    secs.splice(big, 1, s.slice(0, at), s.slice(at));
  }
  return secs;
}

// Fitted-song time -> original-song time (the fit removed one stretch at `jump`).
function origTime(t, fit) { return fit.jump && t >= fit.jump.from_s ? t + fit.jump.removed_s : t; }

export function planTeaser({ videos, fit, analysis, levelAt, opts = {} }) {
  const fps = opts.fps || 25;
  const snapF = (t) => Math.round(t * fps);
  const beats = fit.beats, per = fit.beat_period;
  const beatTime = (b) => {
    const i = Math.floor(b);
    if (i + 1 < beats.length) return beats[i] + (b - i) * (beats[i + 1] - beats[i]);
    return beats[beats.length - 1] + (b - beats.length + 1) * per;
  };
  const endF = Math.floor(fit.duration * fps);
  const end = endF / fps;
  const loudAt = (t) => {
    const L = analysis?.loudness_db_per_2s;
    if (!L?.length) return 0;
    return L[Math.min(L.length - 1, Math.floor(origTime(t, fit) / 2))] - (analysis.median_db ?? 0);
  };

  const moments = findMoments(videos, levelAt);
  const problems = [];
  if (moments.length < 12) throw Object.assign(new Error("Not enough usable footage"), { code: "few_moments", count: moments.length });
  const sections = makeSections(moments, { want: opts.sections || 8 });

  // the party: the loudest of the evening sections (camera sound), cut fast at real speed
  let party = -1;
  {
    let best = -Infinity;
    sections.forEach((s, k) => {
      if (k < sections.length * 0.5 || sections.length < 3) return;
      const lv = s.reduce((a, m) => a + Math.max(-60, m.level), 0) / s.length;
      if (lv > best) { best = lv; party = k; }
    });
    if (best < -32) party = -1;   // nothing loud: no party section
  }
  sections.forEach((s, k) => s.forEach((m) => { m.sec = k; }));

  const used = new Set();
  const keyOf = (m) => `${m.media}@${m.n}`;
  const slow = (m, sec) => (sec !== party && m.fps >= 47 ? 0.5 : 1);
  const v1 = [], lights = [], titles = [];
  const addShot = (m, f0, f1, extra = {}) => {
    const speed = extra.speed ?? slow(m, m.sec);
    const dur = (f1 - f0) / fps, need = dur * speed;
    let inT = m.t - need / 2;
    inT = Math.max(0.05, Math.min(inT, m.dur - need - 0.05));
    if (inT < 0) inT = 0;
    used.add(keyOf(m));
    v1.push({ media: m.media, start: f0 / fps, dur, in: Math.round(inT * 1000) / 1000, speed, push: !!extra.push,
      teaser: { sec: extra.sec ?? m.sec, n: m.n } });
  };
  const fits = (m, dur, speed) => m.dur - 0.1 >= dur * speed;
  // a light centred on a cut; `force` skips the "not too close to another light" rule (intro, opening)
  const addLight = (preset, atF, { force = false } = {}) => {
    const fr = FX_FRAMES[preset];
    const f0 = Math.max(0, atF - Math.floor(fr / 2));
    if (!force && lights.some((l) => Math.abs(l.f0 - f0) < fps * 1.2)) return false;
    lights.push({ preset, f0, frames: fr });
    return true;
  };

  // ---- 1. flash intro: 8 shots across the whole day, from 0 to beat 3
  const introEndF = snapF(beatTime(3));
  const N_INTRO = 8;
  const introPicks = [];
  for (let k = 0; k < N_INTRO; k++) {
    const a = Math.floor((k * moments.length) / N_INTRO), b = Math.floor(((k + 1) * moments.length) / N_INTRO);
    const pool = moments.slice(a, b).filter((m) => !used.has(keyOf(m)) && !introPicks.some((p) => p.media === m.media)).sort((x, y) => y.score - x.score);
    if (pool[0]) { introPicks.push(pool[0]); used.add(keyOf(pool[0])); }
  }
  const edges = [];
  for (let k = 0; k <= introPicks.length; k++) edges.push(Math.round((k * introEndF) / introPicks.length));
  introPicks.forEach((m, k) => addShot(m, edges[k], edges[k + 1], { speed: 1, sec: -1 }));
  INTRO_BURNS.forEach((p, k) => { const c = edges[2 * k + 1]; if (c !== undefined && c < introEndF) addLight(p, c, { force: true }); });

  // ---- 2. end card: the last ~6-7 s, the best calm moment from late in the day
  let endBeat = 3;
  for (let b = 3; b < beats.length; b++) if (beatTime(b) <= end - 6.0) endBeat = b;
  const endStartF = snapF(beatTime(endBeat));
  const endDur = (endF - endStartF) / fps;
  const lateCalm = sections.map((s, k) => k).filter((k) => k !== party).slice(-2);
  const endPool = moments.filter((m) => lateCalm.includes(m.sec) && !used.has(keyOf(m)) && fits(m, endDur, slow(m, m.sec)))
    .sort((a, b) => b.score - a.score);
  const endPick = endPool[0] || moments.filter((m) => !used.has(keyOf(m)) && fits(m, endDur, 1)).sort((a, b) => b.score - a.score)[0];
  if (endPick) used.add(keyOf(endPick));

  // ---- 3. opening shot: 6 beats from beat 3, monogram half a beat in, warm burn on the cut
  const openF0 = introEndF, openF1 = snapF(beatTime(9));
  const openDur = (openF1 - openF0) / fps;
  const first = sections[0] || [];
  const notIntro = (m) => !introPicks.some((p) => p.media === m.media);
  const openPick = first.filter((m) => !used.has(keyOf(m)) && notIntro(m) && fits(m, openDur, slow(m, m.sec))).sort((a, b) => b.score - a.score)[0]
    || first.filter((m) => !used.has(keyOf(m)) && fits(m, openDur, slow(m, m.sec))).sort((a, b) => b.score - a.score)[0]
    || moments.filter((m) => !used.has(keyOf(m)) && fits(m, openDur, 1)).sort((a, b) => b.score - a.score)[0];
  if (openPick) addShot(openPick, openF0, openF1, { push: true, sec: openPick.sec });
  addLight("burn_warm_14", openF0, { force: true });
  titles.push({ style: "monogram", f0: snapF(beatTime(3.5)), dur: MONOGRAM_DUR });

  // ---- 4. the story sections between beat 9 and the end card, beats shared by footage amount
  const firstBeat = 9;
  const totalBeats = endBeat - firstBeat;
  const weights = sections.map((s, k) => Math.pow(Math.min(s.length, 40), 0.6) * (k === party ? 1.4 : 1));
  const wsum = weights.reduce((a, b) => a + b, 0) || 1;
  let budget = sections.map((s, k) => Math.max(4, Math.round((totalBeats * weights[k]) / wsum)));
  // make the budgets add up exactly
  let diff = totalBeats - budget.reduce((a, b) => a + b, 0);
  while (diff !== 0) {
    const order = budget.map((b, k) => k).sort((a, b) => (diff > 0 ? weights[b] - weights[a] : budget[b] - budget[a]));
    for (const k of order) { if (diff === 0) break; if (diff < 0 && budget[k] <= 4) continue; budget[k] += Math.sign(diff); diff -= Math.sign(diff); }
    if (order.every((k) => budget[k] <= 4) && diff < 0) break;
  }

  const PATTERN = { quiet: [2, 3, 2], mid: [2, 1, 2, 1, 1], loud: [1, 1, 2, 1], party: [1, 1, 1, 0.5, 0.5, 1, 1, 2] };
  let b = firstBeat;
  let fxTurn = 0;
  for (let k = 0; k < sections.length; k++) {
    const secEnd = k === sections.length - 1 ? endBeat : Math.min(endBeat, b + budget[k]);
    if (secEnd - b < 1) continue;
    // shot lengths for this section
    const lens = [];
    let x = b, i = 0;
    while (x < secEnd - 1e-6) {
      const loud = loudAt(beatTime(x));
      const pat = k === party ? (loud > -3 ? PATTERN.party : PATTERN.loud) : loud >= 2 ? PATTERN.loud : loud <= -4 ? PATTERN.quiet : PATTERN.mid;
      let L = pat[i % pat.length];
      if (x + L > secEnd) L = secEnd - x;
      if (L < 1 && x + L >= secEnd && lens.length) { lens[lens.length - 1] += L; x += L; break; }
      lens.push(L); x += L; i++;
    }
    // the section's best moments, at most 2 per clip, none looking like another, in time order
    const pool = sections[k].filter((m) => !used.has(keyOf(m))).sort((p, q) => q.score - p.score);
    const picks = [];
    const perClip = new Map();
    const pick = (strict) => {
      for (const m of pool) {
        if (picks.length >= lens.length) break;
        if (picks.includes(m)) continue;
        if (strict && (perClip.get(m.media) || 0) >= 2) continue;
        if (strict && picks.some((p) => p.media === m.media && sigDistance(p.sig, m.sig) < 22)) continue;
        picks.push(m);
        perClip.set(m.media, (perClip.get(m.media) || 0) + 1);
      }
    };
    pick(true);
    if (picks.length < lens.length) pick(false);
    picks.sort((p, q) => p.tod - q.tod || p.t - q.t);
    // fewer moments than shots: make the shots longer
    let L2 = lens;
    if (picks.length && picks.length < lens.length) {
      const total = lens.reduce((a, v) => a + v, 0);
      const each = Math.max(1, Math.floor(total / picks.length));
      L2 = picks.map((_, j) => (j === picks.length - 1 ? total - each * (picks.length - 1) : each));
    }
    if (!picks.length) { problems.push(`section ${k + 1}: no usable shots`); continue; }
    const secStartF = snapF(beatTime(b));
    for (let j = 0; j < picks.length; j++) {
      const f0 = snapF(beatTime(b)), f1 = snapF(beatTime(b + L2[j]));
      const m = picks[j];
      const speed = slow(m, k);
      if (!fits(m, (f1 - f0) / fps, speed)) {
        // clip too short for slow motion: play it at real speed
        addShot(m, f0, f1, { speed: fits(m, (f1 - f0) / fps, 1) ? 1 : speed, push: L2[j] >= 3, sec: k });
      } else addShot(m, f0, f1, { push: L2[j] >= 3, sec: k });
      b += L2[j];
    }
    if (k > 0) addLight(k === party ? "burn_prism_10" : SECTION_FX[fxTurn++ % SECTION_FX.length], secStartF);
  }
  // anything left before the end card (rounding): the last shot gets longer
  const endCardF0 = endStartF;
  const lastMain = v1[v1.length - 1];
  if (lastMain && Math.round((lastMain.start + lastMain.dur) * fps) < endCardF0) {
    lastMain.dur = (endCardF0 - Math.round(lastMain.start * fps)) / fps;
  }

  // ---- 5. end card
  if (endPick) addShot(endPick, endCardF0, endF, { push: true, sec: endPick.sec });
  addLight("leak_rose_12", endCardF0, { force: true });
  const endTitleF = Math.min(snapF(beatTime(endBeat + 0.5)), endF - Math.round(END_DUR * fps));
  titles.push({ style: "end", f0: endTitleF, dur: END_DUR });

  // ---- 6. white flashes on the two strongest music hits in the middle (on a cut)
  const cutsF = v1.map((c) => Math.round(c.start * fps));
  const lo = openF1 + fps * 4, hi = endCardF0 - fps * 4;
  let flashes = 0;
  for (const a of fit.accents || []) {
    if (flashes >= 2) break;
    const af = Math.round(a * fps);
    if (af < lo || af > hi) continue;
    const cut = cutsF.find((c) => Math.abs(c - af) <= 2);
    if (cut === undefined) continue;
    if (lights.some((l) => Math.abs(l.f0 - cut) < fps * 8 && l.preset === "flash_white_07")) continue;
    if (addLight("flash_white_07", cut)) flashes++;
  }

  // make every shot end exactly where the next begins (frame grid)
  for (let i = 0; i < v1.length - 1; i++) {
    const f0 = Math.round(v1[i].start * fps), f1 = Math.round(v1[i + 1].start * fps);
    v1[i].start = f0 / fps; v1[i].dur = (f1 - f0) / fps;
  }
  if (v1.length) { const l = v1[v1.length - 1]; l.dur = (endF - Math.round(l.start * fps)) / fps; }

  return {
    fps, end, endFrames: endF,
    v1: v1.filter((c) => c.dur > 0),
    lights: lights.sort((a, b) => a.f0 - b.f0).map((l) => ({ preset: l.preset, start: l.f0 / fps, dur: l.frames / fps })),
    titles: titles.map((t) => ({ style: t.style, start: t.f0 / fps, dur: t.dur })),
    sections: sections.map((s, k) => ({ k, count: s.length, from: s[0].tod, to: s.at(-1).tod, party: k === party, beats: budget[k] })),
    moments: moments.map(({ sig, ...m }) => ({ ...m, used: used.has(keyOf(m)) })),
    problems,
  };
}
