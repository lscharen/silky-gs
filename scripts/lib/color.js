'use strict';

/**
 * color.js -- colour math shared by the palette tools: the engine's NES -> IIgs colour table
 * (src/rom/rom_color.s), sRGB -> CIELAB and the CIEDE2000 colour difference.
 */

const fs = require('fs');
const path = require('path');

/** The 64 IIgs colours ($0RGB) the engine shows for the NES colours (NES_ColorPalette, rom_color.s) */
function nesIIgsPalette() {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'rom', 'rom_color.s'), 'utf8');
  const body = src.slice(src.indexOf('NES_ColorPalette'), src.indexOf('NES_ColorToIIgs\n'));
  const iigs = [...body.matchAll(/dw\s+\$([0-9A-Fa-f]{4})/g)].map((m) => parseInt(m[1], 16));
  if (iigs.length !== 64) throw new Error(`rom_color.s: expected 64 palette entries, found ${iigs.length}`);
  return iigs;
}

/** An IIgs colour ($0RGB) as sRGB 0..1 */
const iigsRgb = (c) => [((c >> 8) & 15) / 15, ((c >> 4) & 15) / 15, (c & 15) / 15];

function rgbToLab(rgb) {                 // sRGB 0..1 -> CIELAB (D65)
  const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b;
  const z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883;
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function ciede2000([L1, a1, b1], [L2, a2, b2]) {
  const rad = Math.PI / 180, p7 = (c) => c ** 7 / (c ** 7 + 25 ** 7);
  const G = 0.5 * (1 - Math.sqrt(p7((Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2)));
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
  const C1 = Math.hypot(a1p, b1), C2 = Math.hypot(a2p, b2);
  const hue = (b, a) => { if (a === 0 && b === 0) return 0; const h = Math.atan2(b, a) / rad; return h < 0 ? h + 360 : h; };
  const h1 = hue(b1, a1p), h2 = hue(b2, a2p);
  let dh = 0;
  if (C1 * C2 !== 0) { dh = h2 - h1; if (dh > 180) dh -= 360; else if (dh < -180) dh += 360; }
  const dL = L2 - L1, dC = C2 - C1, dH = 2 * Math.sqrt(C1 * C2) * Math.sin(dh / 2 * rad);
  const Lb = (L1 + L2) / 2, Cb = (C1 + C2) / 2;
  let hb = h1 + h2;
  if (C1 * C2 !== 0) hb = Math.abs(h1 - h2) <= 180 ? hb / 2 : (hb < 360 ? (hb + 360) / 2 : (hb - 360) / 2);
  const T = 1 - 0.17 * Math.cos((hb - 30) * rad) + 0.24 * Math.cos(2 * hb * rad)
          + 0.32 * Math.cos((3 * hb + 6) * rad) - 0.20 * Math.cos((4 * hb - 63) * rad);
  const dTheta = 30 * Math.exp(-(((hb - 275) / 25) ** 2));
  const RT = -Math.sin(2 * dTheta * rad) * 2 * Math.sqrt(p7(Cb));
  const SL = 1 + 0.015 * (Lb - 50) ** 2 / Math.sqrt(20 + (Lb - 50) ** 2);
  const SC = 1 + 0.045 * Cb, SH = 1 + 0.015 * Cb * T;
  const l = dL / SL, c = dC / SC, h = dH / SH;
  return Math.sqrt(l * l + c * c + h * h + RT * c * h);
}

// Sharma, Wu & Dalal (2005) test data, pairs 1, 17 and 25
for (const [x, y, e] of [[[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
                         [[50, 2.5, 0], [73, 25, -18], 27.1492],
                         [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644]]) {
  if (Math.abs(ciede2000(x, y) - e) > 1e-4) throw new Error(`CIEDE2000 self-test failed: ${ciede2000(x, y)} != ${e}`);
}

module.exports = { nesIIgsPalette, iigsRgb, rgbToLab, ciede2000 };
