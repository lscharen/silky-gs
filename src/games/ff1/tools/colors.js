'use strict';

/**
 * colors.js -- the NES colors Final Fantasy uses, weighted by how often its palette data uses them, for the
 * fixed palette (scripts/generate-fixed-palette.js, run by build.js).
 *
 * Every palette table of the ROM (the as-is build's bank images, tools/asis.js) and the few palettes that
 * are in code: each color 1-3 of each 4-color group counts once (color 0 is the backdrop, written to IIgs
 * slot 0 directly).  The palettes that are on screen most of the time count more (SCREEN_TIME): the counts
 * say how many palettes use a color, not how much of the screen it covers.  The tables:
 *
 *   bank $00 $8380  the overworld's palettes ($30: BG, sprites, and the copy the fades use)
 *   bank $00 $A000  lut_SMPalettes: the standard maps' palettes, $30 each (61 maps)
 *   bank $00 $B200  lut_BackdropPal: the battle backdrops' palettes (16 x 4)
 *   bank $00 $83A0  lut_MapmanPalettes: the lead character's map sprite colors, by class (12 x 2)
 *   bank $0C $8F20  lut_BattlePalettes: the battle formations' palettes (64 x 4)
 *   and in code: the battle sprites, the menus and shops, the bridge scene and the ending, the minimap, the
 *   intro and title screens (palette RAM measured in the port).
 */

const { bankImages } = require('./asis.js');

// Palettes that are in code (bank_0F.asm / bank_0D.asm / bank_09.asm / bank_0E.asm), or measured
const CODE_PALETTES = [
  [0x0F, 0x28, 0x18, 0x21, 0x0F, 0x16, 0x30, 0x36, 0x0F, 0x30, 0x22, 0x12, 0x0F, 0x30, 0x10, 0x00],  // battle sprites (the classes)
  [0x0F, 0x30, 0x01, 0x22, 0x0F, 0x00, 0x01, 0x30, 0x0F, 0x00, 0x01, 0x30],                          // lutMenuPalettes
  [0x0F, 0x00, 0x01, 0x30, 0x0F, 0x00, 0x0F, 0x30],                                                  // the menu borders (blue, black)
  [0x0F, 0x00, 0x04, 0x30, 0x0F, 0x00, 0x0A, 0x30],                                                  // lut_ShopPalettes
  [0x0F, 0x00, 0x02, 0x30, 0x0F, 0x3B, 0x11, 0x24, 0x0F, 0x3B, 0x0B, 0x2B, 0x0F, 0x00, 0x0F, 0x30],  // lut_BridgeBGPal
  [0x0F, 0x00, 0x01, 0x30, 0x0F, 0x32, 0x21, 0x30, 0x0F, 0x2C, 0x2A, 0x1A, 0x0F, 0x00, 0x0F, 0x30],  // lut_EndingBGPal
  [0x02, 0x1B, 0x38, 0x2B, 0x02, 0x04, 0x37, 0x0F, 0x02, 0x28, 0x18, 0x0F, 0x02, 0x24, 0x1A, 0x30],  // lut_MinimapBGPal
  [0x0F, 0x31, 0x29, 0x30, 0x0F, 0x00, 0x01, 0x20, 0x0F, 0x00, 0x01, 0x30, 0x0F, 0x00, 0x16, 0x30],  // intro, title, party (measured)
];

// Extra weight for the palettes that are on screen most of the time: the overworld (its water covers half of
// the screen), the characters' sprites (in every battle and on the maps), the menu boxes, the battle backdrops
const SCREEN_TIME = { overworld: 25, battleSprites: 10, menus: 10, backdrops: 5 };

/** { weights: Map(NES color -> count) } */
function ff1Colors() {
  const banks = bankImages();
  const weights = new Map();
  const add = (c, n = 1) => {
    c &= 0x3F;
    if ((c & 0x0F) >= 0x0D && c !== 0x2D && c !== 0x3D) c = 0x0F;   // the blacks
    weights.set(c, (weights.get(c) || 0) + n);
  };
  /** 4-color groups: colors 1-3 of each */
  const groups = (bytes, n = 1) => { for (let i = 0; i + 3 < bytes.length; i += 4) for (let k = 1; k < 4; k++) add(bytes[i + k], n); };
  const at = (bank, addr, len) => banks[bank].slice(addr - 0x8000, addr - 0x8000 + len);

  groups(at('00', 0x8380, 0x20), SCREEN_TIME.overworld);       // (BG and sprites; the fade copy not again)
  groups(at('00', 0xA000, 61 * 0x30));
  groups(at('00', 0xB200, 16 * 4), SCREEN_TIME.backdrops);
  for (const c of at('00', 0x83A0, 12 * 2)) add(c);
  groups(at('0C', 0x8F20, 64 * 4));
  CODE_PALETTES.forEach((p, i) => groups(p, i === 0 ? SCREEN_TIME.battleSprites : i <= 2 ? SCREEN_TIME.menus : 1));
  return weights;
}

module.exports = { ff1Colors };

if (require.main === module) {
  const w = [...ff1Colors()].sort((a, b) => b[1] - a[1]);
  console.log(w.map(([c, n]) => `$${c.toString(16).toUpperCase().padStart(2, '0')}:${n}`).join(' '));
  console.log(`${w.length} colors`);
}
