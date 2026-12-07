import { crc32, deflateSync } from "node:zlib";

/**
 * The Teams app's two icons (PLAN.md §13.2: the app package), drawn here so the package needs no
 * image files: a 192×192 colour icon (a white chat bubble on IT Hub's green) and a 32×32 outline
 * icon (the same bubble, white on transparent, as Teams requires).
 */

/** IT Hub's primary colour (globals.css --primary, light theme) in sRGB. */
export const ACCENT = "#225A31";
const GREEN: [number, number, number] = [0x22, 0x5a, 0x31];

/** A PNG file from RGBA pixels (8 bits per channel, no interlace). */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// The bubble, in unit coordinates (0–1 across the icon).
function inRoundedRect(x: number, y: number, x0: number, y0: number, x1: number, y1: number, r: number): boolean {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function inTriangle(px: number, py: number, a: number[], b: number[], c: number[]): boolean {
  const s = (p: number[], q: number[]) => (px - q[0]!) * (p[1]! - q[1]!) - (p[0]! - q[0]!) * (py - q[1]!);
  const d1 = s(a, b);
  const d2 = s(b, c);
  const d3 = s(c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

function inBubble(x: number, y: number): boolean {
  return inRoundedRect(x, y, 0.18, 0.22, 0.82, 0.66, 0.11) || inTriangle(x, y, [0.28, 0.6], [0.46, 0.6], [0.24, 0.82]);
}

function inDot(x: number, y: number): boolean {
  return [0.35, 0.5, 0.65].some((cx) => (x - cx) ** 2 + (y - 0.44) ** 2 <= 0.05 ** 2);
}

/** Renders with 4×4 supersampling: `paint` gives a colour and alpha for a point. */
function render(size: number, paint: (x: number, y: number) => [number, number, number, number]): Buffer {
  const px = new Uint8Array(size * size * 4);
  const n = 4;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < n; sy++)
        for (let sx = 0; sx < n; sx++) {
          const [cr, cg, cb, ca] = paint((x + (sx + 0.5) / n) / size, (y + (sy + 0.5) / n) / size);
          r += cr * ca;
          g += cg * ca;
          b += cb * ca;
          a += ca;
        }
      const i = (y * size + x) * 4;
      px[i] = a ? Math.round(r / a) : 0;
      px[i + 1] = a ? Math.round(g / a) : 0;
      px[i + 2] = a ? Math.round(b / a) : 0;
      px[i + 3] = Math.round((a / (n * n)) * 255);
    }
  return encodePng(size, size, px);
}

/** 192×192: a white bubble with three green dots, on green. */
export function colorIcon(): Buffer {
  return render(192, (x, y) => (inBubble(x, y) && !inDot(x, y) ? [255, 255, 255, 1] : [...GREEN, 1]));
}

/** 32×32: the bubble in white, the dots and the rest transparent. */
export function outlineIcon(): Buffer {
  return render(32, (x, y) => (inBubble(x, y) && !inDot(x, y) ? [255, 255, 255, 1] : [255, 255, 255, 0]));
}
