// Picture effects in the export (web/js/effects.js lists them; web/js/fxgl.js draws the same in the
// preview). The filters run on the clip's own frame (W×H, yuva444p10le with its transparency), after
// colour and vignette and before Motion. Sizes are given for a 1080-line frame and scaled by H/1080.
import fs from "node:fs";
import path from "node:path";
import { hash } from "./util.js";
import { fxParams, cropParams, cropMaskAt, lensK1, blurSigma } from "../web/js/effects.js";

const inputCount = (args) => args.filter((a) => a === "-i").length;
const num = (v) => Number(v.toFixed(4));

// A raw 8-bit grey mask for Crop / Edge Feather (dithered), cached; returns its relative path.
function cropMask(projectDir, p, W, H, k) {
  const name = hash({ crop: p, W, H, k }) + ".gray";
  const dst = path.join(projectDir, "cache", "vig", name);
  if (!fs.existsSync(dst)) {
    const buf = Buffer.alloc(W * H);
    let seed = 11;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const m = cropMaskAt(p, x + 0.5, y + 0.5, W, H, k);
      buf[y * W + x] = Math.max(0, Math.min(255, Math.floor(m * 255 + seed / 0x7fffffff)));
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, buf);
  }
  return "cache/vig/" + name;
}

// The filters for a list of picture effects. Starts by labelling what came before as [<out>f0] and
// ends as an open chain (yuva444p10le) the caller continues with ",...". Empty string when none.
export function picFxGraph(o, list, N, args, out) {
  const { projectDir, W, H, fps } = o;
  if (!list.length) return "";
  const k = H / 1080;
  let g = "", cur = `${out}f0`, n = 0;
  const next = () => `${out}f${++n}`;
  const chain = (filters) => { const to = next(); g += `;[${cur}]${filters}[${to}]`; cur = to; };
  const pm = (f) => `format=yuva444p10le,premultiply=inplace=1,${f},unpremultiply=inplace=1,format=yuva444p10le`;
  for (const e of list) {
    const p = fxParams(e);
    switch (e.type) {
      case "gaussianBlur": {
        const s = blurSigma(p.blur) * k;
        if (s < 0.3) break;
        if (p.dir === "horizontal") chain(pm(`gblur=sigma=${num(s)}:sigmaV=0:steps=4:planes=15`));
        else if (p.dir === "vertical") chain(pm(`gblur=sigma=0:sigmaV=${num(s)}:steps=4:planes=15`));
        else chain(pm(`gblur=sigma=${num(s)}:steps=4:planes=15`));
        break;
      }
      case "directionalBlur": {
        const R = p.length * k;
        if (R < 0.3) break;
        chain(pm(`dblur=angle=${num(((p.angle % 360) + 360) % 360)}:radius=${num(R)}:planes=15`));
        break;
      }
      case "glow": {
        const s = blurSigma(p.radius) * k, T = Math.round((p.threshold / 100) * 1023), I = p.intensity / 100;
        const a = next(), b = next(), gl = next(), to = next();
        const th = `clip((val-${T})*1023/${Math.max(1, 1023 - T)},0,1023)`;
        g += `;[${cur}]format=gbrap10le,split[${a}][${b}]` +
          `;[${b}]premultiply=inplace=1,lut=c0='${th}':c1='${th}':c2='${th}'` +
          (s >= 0.3 ? `,gblur=sigma=${num(s)}:steps=4` : "") +
          `,lut=c0='clip(val*${num(I)},0,1023)':c1='clip(val*${num(I)},0,1023)':c2='clip(val*${num(I)},0,1023)'[${gl}]` +
          `;[${a}][${gl}]blend=c0_mode=screen:c1_mode=screen:c2_mode=screen:c3_mode=normal:c3_opacity=1,format=yuva444p10le[${to}]`;
        cur = to;
        break;
      }
      case "mosaic": {
        const bw = Math.max(1, Math.round(W / Math.max(1, p.hBlocks))), bh = Math.max(1, Math.round(H / Math.max(1, p.vBlocks)));
        chain(`pixelize=width=${bw}:height=${bh}:mode=avg:planes=15`);
        break;
      }
      case "mirror": {
        const horiz = p.side === "left" || p.side === "right";
        const size = horiz ? W : H, L = Math.round((p.position / 100) * size), M = Math.min(L, size - L);
        if (M <= 0) break;
        const [ca, cb, cc] = [next(), next(), next()], to = next();
        const crop = (len, at) => (horiz ? `crop=${len}:${H}:${at}:0` : `crop=${W}:${len}:0:${at}`);
        const flip = horiz ? "hflip" : "vflip", stack = horiz ? "hstack" : "vstack";
        const first = p.side === "left" || p.side === "top";
        // left/top: the part before the line is copied, flipped, after it; right/bottom: the other way
        const pieces = first ? [[0, L, false], [L - M, M, true], [L + M, size - L - M, false]] : [[0, L - M, false], [L, M, true], [L, size - L, false]];
        const used = pieces.filter(([, len]) => len > 0);
        g += `;[${cur}]split=${used.length}` + used.map((_, i) => `[${[ca, cb, cc][i]}]`).join("");
        const labels = used.map(([at, len, f], i) => { const lb = [ca, cb, cc][i] + "p"; g += `;[${[ca, cb, cc][i]}]${crop(len, at)}${f ? "," + flip : ""}[${lb}]`; return lb; });
        g += `;${labels.map((l) => `[${l}]`).join("")}${labels.length > 1 ? `${stack}=inputs=${labels.length},` : ""}format=yuva444p10le[${to}]`;
        cur = to;
        break;
      }
      case "flip": chain(p.dir === "horizontal" ? "hflip" : p.dir === "vertical" ? "vflip" : "hflip,vflip"); break;
      case "crop": case "edgeFeather": {
        const cp = cropParams(e);
        const mi = inputCount(args);
        args.push("-f", "rawvideo", "-pix_fmt", "gray", "-s", `${W}x${H}`, "-i", cropMask(projectDir, cp, W, H, k));
        const [c, a, m, ma] = [next(), next(), next(), next()], to = next();
        g += `;[${mi}:v]loop=loop=${N}:size=1:start=0,setpts=N/(${fps}*TB),trim=end_frame=${N},format=gray10le[${m}]` +
          `;[${cur}]format=yuva444p10le,split[${c}][${a}];[${a}]alphaextract,format=gray10le[${a}x]` +
          `;[${a}x][${m}]lut2=c0='x*y/1023'[${ma}];[${c}][${ma}]alphamerge,format=yuva444p10le[${to}]`;
        cur = to;
        break;
      }
      case "lensDistortion": chain(`lenscorrection=k1=${num(lensK1(p.curvature))}:k2=0:i=bilinear:fc=black@0`); break;
      case "rgbSplit": {
        const s = Math.round(p.shift * k);
        if (!s) break;
        chain(`format=gbrap10le,rgbashift=rh=${-s}:bh=${s}:edge=smear,format=yuva444p10le`);
        break;
      }
      case "noise": if (p.amount > 0) chain(`format=yuva444p10le,noise=c0s=${Math.min(100, Math.round(p.amount))}:c0f=t+u`); break;
      case "findEdges":
        chain(`format=gbrap10le,sobel=planes=7` + (p.invert ? ",lut=c0=maxval-val:c1=maxval-val:c2=maxval-val" : "") + ",format=yuva444p10le");
        break;
      case "emboss": {
        const kern = "'-2 -1 0 -1 1 1 0 1 2'";
        chain(`format=gbrap10le,convolution=0m=${kern}:1m=${kern}:2m=${kern}:3m='0 0 0 0 1 0 0 0 0',format=yuva444p10le`);
        break;
      }
      default: break;
    }
  }
  if (!n) return "";
  return `[${out}f0]${g};[${cur}]format=yuva444p10le`;
}
