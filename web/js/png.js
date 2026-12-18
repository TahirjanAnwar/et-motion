// A fast PNG writer for the export's overlay pictures. canvas.toBlob's PNG encoder can take a
// second for one 1080p frame; the browser's own deflate (CompressionStream) does it in a few
// hundredths of a second.

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(bytes) {
  let c = -1;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

const SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

// An RGBA picture ({ data, width, height }, as getImageData gives it) as a PNG file.
export async function pngBlob({ data, width, height }) {
  const row = width * 4, raw = new Uint8Array((row + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (row + 1) + 1, s = y * row;
    raw[o - 1] = 1; // filter "Sub": each byte minus the same byte of the pixel before
    raw[o] = data[s]; raw[o + 1] = data[s + 1]; raw[o + 2] = data[s + 2]; raw[o + 3] = data[s + 3];
    for (let i = 4; i < row; i++) raw[o + i] = data[s + i] - data[s + i - 4];
  }
  const z = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width); dv.setUint32(4, height);
  ihdr[8] = 8; ihdr[9] = 6; // 8 bits, RGBA
  return new Blob([SIGNATURE, chunk("IHDR", ihdr), chunk("IDAT", z), chunk("IEND", new Uint8Array(0))], { type: "image/png" });
}

// What a 2D canvas shows now, as a PNG file. Falls back to the canvas's own encoder.
export function canvasPng(canvas, ctx) {
  if (typeof CompressionStream === "undefined") {
    return canvas.convertToBlob ? canvas.convertToBlob({ type: "image/png" }) : new Promise((r) => canvas.toBlob(r, "image/png"));
  }
  return pngBlob(ctx.getImageData(0, 0, canvas.width, canvas.height));
}
