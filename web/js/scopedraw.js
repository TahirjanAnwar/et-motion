// Draws the four colour scopes (waveform, RGB parade, vectorscope, histogram) from a small picture. Used
// by scopeworker.js, and by the page itself in a browser that cannot hand its canvases to a worker.
// cvs: the four canvases; d: the picture's pixels (SCOPE_W x SCOPE_H, RGBA); font: for the small numbers.
export const SCOPE_W = 256, SCOPE_H = 144;
export function drawScopes(cvs, d, font) { waveform(cvs, d, false, font); waveform(cvs, d, true, font); vector(cvs, d, font); histo(cvs, d); }

function grid(g, W, H, lines, font) {
  g.fillStyle = "#0b0b0b"; g.fillRect(0, 0, W, H);
  g.strokeStyle = "#262626"; g.lineWidth = 1; g.font = font; g.fillStyle = "#555";
  for (const v of lines) { const y = H - (v / 100) * H; g.beginPath(); g.moveTo(0, y + 0.5); g.lineTo(W, y + 0.5); g.stroke(); g.fillText(String(v), 2, Math.max(9, y - 2)); }
}
function waveform(cvs, d, parade, font) {
  const c = cvs[parade ? 1 : 0], g = c.getContext("2d"), W = c.width, H = c.height;
  grid(g, W, H, [0, 25, 50, 75, 100], font);
  const img = g.getImageData(0, 0, W, H), o = img.data;
  const plot = (x, v, rgb) => { const y = H - 1 - Math.round(v * (H - 1)); const i = (y * W + x) * 4; o[i] = Math.min(255, o[i] + rgb[0]); o[i + 1] = Math.min(255, o[i + 1] + rgb[1]); o[i + 2] = Math.min(255, o[i + 2] + rgb[2]); };
  for (let y = 0; y < 144; y++) for (let x = 0; x < 256; x++) {
    const i = (y * 256 + x) * 4, r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255;
    if (!parade) plot(Math.floor((x / 256) * W), 0.2126 * r + 0.7152 * gg + 0.0722 * b, [40, 70, 40]);
    else { const third = W / 3, px = Math.floor((x / 256) * third); plot(px, r, [70, 18, 18]); plot(Math.floor(px + third), gg, [18, 70, 18]); plot(Math.floor(px + 2 * third), b, [25, 35, 90]); }
  }
  g.putImageData(img, 0, 0);
}
function vector(cvs, d, font) {
  const c = cvs[2], g = c.getContext("2d"), W = c.width, H = c.height, R = H / 2 - 8, cx = W / 2, cy = H / 2;
  g.fillStyle = "#0b0b0b"; g.fillRect(0, 0, W, H);
  g.strokeStyle = "#2a2a2a"; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.moveTo(cx - R, cy); g.lineTo(cx + R, cy); g.moveTo(cx, cy - R); g.lineTo(cx, cy + R); g.stroke();
  // targets for the 75% colour bars, and the skin tone line
  const uv = (r, gg, b) => [-0.1146 * r - 0.3854 * gg + 0.5 * b, 0.5 * r - 0.4542 * gg - 0.0458 * b];
  g.font = font; g.fillStyle = "#666";
  for (const [n, col] of [["R", [0.75, 0, 0]], ["Mg", [0.75, 0, 0.75]], ["B", [0, 0, 0.75]], ["Cy", [0, 0.75, 0.75]], ["G", [0, 0.75, 0]], ["Yl", [0.75, 0.75, 0]]]) {
    const [u, v] = uv(...col); const x = cx + u * 2 * R, y = cy - v * 2 * R; g.strokeStyle = "#555"; g.strokeRect(x - 4, y - 4, 8, 8); g.fillText(n, x + 6, y + 3);
  }
  g.strokeStyle = "#4a3a2a"; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(-2.15) * R, cy + Math.sin(-2.15) * R); g.stroke();
  const img = g.getImageData(0, 0, W, H), o = img.data;
  for (let i = 0; i < d.length; i += 8) {
    const r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255;
    const [u, v] = uv(r, gg, b);
    const x = Math.round(cx + u * 2 * R), y = Math.round(cy - v * 2 * R);
    if (x < 0 || y < 0 || x >= W || y >= H) continue;
    const k = (y * W + x) * 4;
    o[k] = Math.min(255, o[k] + 30 + r * 40); o[k + 1] = Math.min(255, o[k + 1] + 30 + gg * 40); o[k + 2] = Math.min(255, o[k + 2] + 30 + b * 40);
  }
  g.putImageData(img, 0, 0);
}
function histo(cvs, d) {
  const c = cvs[3], g = c.getContext("2d"), W = c.width, H = c.height;
  g.fillStyle = "#0b0b0b"; g.fillRect(0, 0, W, H);
  const bins = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  for (let i = 0; i < d.length; i += 4) { bins[0][d[i]]++; bins[1][d[i + 1]]++; bins[2][d[i + 2]]++; }
  const max = Math.max(1, ...bins.map((b) => Math.max(...b.slice(2, 254))));
  g.globalCompositeOperation = "lighter";
  ["#c0392b", "#27ae60", "#2f6fd6"].forEach((col, ch) => {
    g.fillStyle = col; g.beginPath(); g.moveTo(0, H);
    for (let i = 0; i < 256; i++) g.lineTo((i / 255) * W, H - Math.min(1, bins[ch][i] / max) * (H - 6));
    g.lineTo(W, H); g.closePath(); g.globalAlpha = 0.65; g.fill(); g.globalAlpha = 1;
  });
  g.globalCompositeOperation = "source-over";
}
