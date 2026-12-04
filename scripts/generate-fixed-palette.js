#!/usr/bin/env node
'use strict';

/**
 * generate-fixed-palette.js -- the fixed palette mode: one IIgs palette for the whole game.
 *
 * For games that show more NES colors at once than the IIgs has slots, with no structure to exploit
 * (Final Fantasy's battles put monster and character palettes on the same lines), instead of the palette
 * pipeline's per-screen layouts (generate-palette-transitions.js):
 *
 *   - 15 IIgs colors are chosen once, at build time, for all the colors the game uses (slot 0 stays the
 *     NES backdrop, $3F00, which the engine writes straight to the CLUT).  The choice minimizes the
 *     sum, over the game's colors, of (how often the game uses the color) x (CIEDE2000 distance to its
 *     nearest chosen color), with the engine's IIgs versions of the NES colors (rom_color.s).  The
 *     chosen colors are NES colors the game uses (k-medoids).
 *   - Every NES color is drawn in the slot of its nearest chosen color (a 64-byte table).
 *   - At run time the CLUT never changes.  When palette RAM changes, ApplyPaletteChange maps each group's
 *     3 colors to slots, rebuilds the swizzle table of each group whose slots changed, redraws those
 *     background groups (RefreshPPUAttributesL) and flushes the sprite cache if a sprite group changed.
 *
 * It writes the same interface as generate-palette-transitions.js, so the game's files don't change:
 *
 *   palettes.s        PALDATA: PAL_FIXED_SWIZZLE, the 8 swizzle tables (4KB, built at run time)
 *   pal_transitions.s SetDefaultPalette, ApplyPaletteChange and the tables (put into MAIN)
 *   pal_defs.s        constants
 *   <report>          the chosen colors and where every color of the game went (a text file)
 *
 *   generateFixedPalette({ weights, outDir, report, pinned, slots })
 *     weights: Map(NES color -> weight), the game's colors
 *     pinned:  NES colors that must be among the chosen ones (optional)
 *     backdrop: the NES backdrop color ($3F00) when the game keeps one (optional): slot 0 then counts as that
 *              color, so the colors nearest to it are drawn in slot 0, and 15 other colors are chosen
 *     slots:   how many colors to choose (default 15)
 */

const fs = require('fs');
const path = require('path');
const { nesIIgsPalette, iigsRgb, rgbToLab, ciede2000 } = require('./lib/color.js');

const hex2 = (v) => `$${v.toString(16).toUpperCase().padStart(2, '0')}`;
const hex4 = (v) => `$${v.toString(16).toUpperCase().padStart(4, '0')}`;

/** The NES colors that are black on the NES ($xD-$xF but $2D / $3D): all count as $0F */
const isBlack = (c) => (c & 0x0F) >= 0x0D && c !== 0x2D && c !== 0x3D;

/**
 * Weighted k-medoids (PAM: greedy build, then swaps while the cost goes down).  points: NES colors,
 * w: their weights, d(a, b): distance.  Returns the chosen points.
 */
function kMedoids(points, w, d, k, pinned) {
  const cost = (meds) => points.reduce((s, p, i) => s + w[i] * Math.min(...meds.map((m) => d(p, m))), 0);
  const meds = [...pinned];
  while (meds.length < Math.min(k, points.length)) {
    let best = null;
    let bestCost = Infinity;
    for (const p of points) {
      if (meds.includes(p)) continue;
      const c = cost([...meds, p]);
      if (c < bestCost) { bestCost = c; best = p; }
    }
    meds.push(best);
  }
  let current = cost(meds);
  for (let improved = true; improved;) {
    improved = false;
    for (let i = pinned.length; i < meds.length; i++) {
      for (const p of points) {
        if (meds.includes(p)) continue;
        const trial = meds.slice();
        trial[i] = p;
        const c = cost(trial);
        if (c < current - 1e-9) { current = c; meds[i] = p; improved = true; }
      }
    }
  }
  return { meds, cost: current };
}

function choose(weights, { pinned = [], slots = 15, backdrop = null } = {}) {
  const iigs = nesIIgsPalette();
  const norm = (c) => (isBlack(c) ? 0x0F : c);
  const merged = new Map();
  for (const [c, n] of weights) merged.set(norm(c), (merged.get(norm(c)) || 0) + n);
  const lab = new Map();
  for (let c = 0; c < 64; c++) lab.set(c, rgbToLab(iigsRgb(iigs[c])));
  const d = (a, b) => ciede2000(lab.get(norm(a)), lab.get(norm(b)));

  // With a backdrop color, slot 0 (the backdrop, written by the engine) is one of the colors: the backdrop
  // color itself is not chosen, and any color may go to slot 0 when the backdrop is its nearest
  const fixed = backdrop === null ? [] : [norm(backdrop)];
  const points = [...merged.keys()];
  const w = points.map((c) => merged.get(c));
  const { meds, cost } = kMedoids(points, w, d, slots + fixed.length, [...fixed, ...pinned.map(norm)]);
  const chosen = meds.filter((c) => !fixed.includes(c));

  // Slots 1..n in order of lightness (the report reads better); every NES color to its nearest (slot 0: the
  // backdrop color)
  const order = chosen.slice().sort((a, b) => lab.get(a)[0] - lab.get(b)[0]);
  const targets = [...fixed.map((c) => ({ c, slot: 0 })), ...order.map((c, i) => ({ c, slot: i + 1 }))];
  const toSlot = [];
  for (let c = 0; c < 64; c++) {
    let best = targets[0];
    for (const t of targets) if (d(c, t.c) < d(c, best.c)) best = t;
    toSlot.push(best.slot);
  }
  return { order, toSlot, clut: order.map((c) => iigs[c]), cost, merged, d, backdrop: fixed[0] };
}

// ---------------------------------------------------------------------------------------------------

const HEADER = [
  '; Auto-generated by scripts/generate-fixed-palette.js (the fixed palette mode).',
  '; Do not edit by hand -- regenerate instead.',
];

function swizzleSource() {
  return [...HEADER,
    ';',
    '; The swizzle tables, 8 x 512 bytes (BG0-BG3, then SP0-SP3), built at run time by pal_transitions.s from',
    '; the IIgs slots of the colors in palette RAM.  NES_SetPaletteMap takes the address of the first one.',
    '; Each entry maps a byte of 2bpp NES pixels (r = its high nibble, c = its low nibble) to 4 IIgs pixels:',
    '; low byte = slot(r>>2) slot(r&3), high byte = slot(c>>2) slot(c&3).',
    '',
    'PAL_FIXED_SWIZZLE ENT',
    '            ds    4096',
    ''];
}

function defsSource() {
  return [...HEADER,
    ';',
    '; Constants only, for every segment source of the game (pal_transitions.s has the code and tables).',
    '',
    'PAL_FIXED_SWIZZLE EXT',
    ''];
}

function transitionsSource(r) {
  const out = [...HEADER,
    ';',
    '; The fixed palette: the IIgs CLUT holds 15 chosen colors (slots 1-15) for the whole game, slot 0 is the',
    '; NES backdrop ($3F00, written by the engine).  Every NES color is drawn in the slot of its nearest',
    '; chosen color.  When palette RAM changes, the swizzle tables of the groups whose slots changed are rebuilt',
    '; and those groups are redrawn (background) or the sprite cache flushed (sprites).',
    '',
    '            mx    %00',
    '',
    '; Start-up: load the CLUT and build the tables for palette RAM as it is.  DBR = MAIN.',
    'SetDefaultPalette',
    '            phb',
    '            phk',
    '            plb',
    '            ldx   #0',
    ':clut       lda   FIXED_CLUT,x',
    '            stal  SHR_PALETTES+2,x       ; slots 1-15',
    '            inx',
    '            inx',
    `            cpx   #${r.clut.length * 2}`,
    '            bcc   :clut',
    '            lda   #$FFFF                 ; every cell changed',
    '            ldx   #30',
    ':reset      sta   palSlots,x',
    '            dex',
    '            dex',
    '            bpl   :reset',
    '            jsr   palMapAll',
    '            plb',
    '            ldx   #PAL_FIXED_SWIZZLE',
    '            lda   #^PAL_FIXED_SWIZZLE',
    '            jmp   NES_SetPaletteMap',
    '',
    '; PRE_RENDER (jsl): apply a palette RAM change, while the background is on (while it is off, the game is',
    '; rebuilding the screen: the change is applied when it is turned on).',
    'ApplyPaletteChange',
    '            phb',
    '            phk',
    '            plb',
    '            ldal  ppuPalDirty',
    '            beq   :none',
    '            ldal  _ppumask',
    '            and   #NES_PPUMASK_BG',
    '            beq   :none',
    '            lda   #0',
    '            stal  ppuPalDirty             ; (first, so a write from here on is seen next time)',
    '            jsr   palMapAll              ; A = the groups whose slots changed',
    '            pha',
    '            and   #$000F',
    '            beq   :sprites',
    '            jsl   RefreshPPUAttributesL  ; redraw those background groups',
    ':sprites    pla',
    '            and   #$00F0',
    '            beq   :none',
    '            jsl   SprRequestFlushL        ; recompile the sprites with the new tables',
    ':none       plb',
    '            rtl',
    '',
    '; Map palette RAM\'s colors 1-3 of every group to slots, and rebuild the swizzle table of each group whose',
    '; slots changed.  Returns A = those groups (bit 0 = BG0 .. bit 7 = SP3).  DBR = MAIN.',
    'palMapAll',
    '            stz   palChanged',
    '            sep   #$20',
    '            mx    %10',
    '            ldx   #0',
    ':cell       txa',
    '            and   #$03',
    '            beq   :next                  ; color 0: the backdrop, slot 0',
    '            ldal  PPU_MEM+$3F00,x',
    '            and   #$3F',
    '            tay',
    '            lda   NES_TO_SLOT,y',
    '            cmp   palSlots,x',
    '            beq   :next',
    '            sta   palSlots,x',
    '            txa',
    '            lsr',
    '            lsr',
    '            tay                         ; the group',
    '            lda   GROUP_BIT,y',
    '            tsb   palChanged',
    ':next       inx',
    '            cpx   #32',
    '            bcc   :cell',
    '            rep   #$20',
    '            mx    %00',
    '            ldy   #0',
    ':group      lda   palChanged',
    '            and   GROUP_BIT,y',
    '            and   #$00FF',
    '            beq   :skip',
    '            phy',
    '            jsr   palBuildGroup',
    '            ply',
    ':skip       iny',
    '            cpy   #8',
    '            bcc   :group',
    '            lda   palChanged',
    '            rts',
    '',
    '; Build the swizzle table of group Y (0-7) from its slots.  T[n] = the IIgs byte of two NES pixels n',
    '; (n = 2 x 2 bits): slot(n>>2) << 4 | slot(n&3); entry [r][c] = T[r] | T[c] << 8.  DBR = MAIN.',
    'palBuildGroup',
    '            sty   palGroup',
    '            tya',
    '            asl',
    '            asl',
    '            tax                         ; X = the group\'s first cell',
    '            sep   #$20',
    '            mx    %10',
    '            stz   palS                   ; NES color index 0: slot 0',
    '            lda   palSlots+1,x',
    '            sta   palS+1',
    '            lda   palSlots+2,x',
    '            sta   palS+2',
    '            lda   palSlots+3,x',
    '            sta   palS+3',
    '            ldx   #15',
    ':t          txa',
    '            lsr',
    '            lsr',
    '            tay',
    '            lda   palS,y',
    '            asl',
    '            asl',
    '            asl',
    '            asl',
    '            sta   palTmp',
    '            txa',
    '            and   #$03',
    '            tay',
    '            lda   palS,y',
    '            ora   palTmp',
    '            sta   palT,x                 ; T[n], the low bytes',
    '            dex',
    '            bpl   :t',
    '            ldx   #15',
    ':h          lda   palT,x',
    '            pha',
    '            txa',
    '            asl',
    '            tay',
    '            pla',
    '            sta   palH+1,y',
    '            lda   #0',
    '            sta   palH,y',
    '            dex',
    '            bpl   :h',
    '            rep   #$20',
    '            mx    %00',
    '            lda   palGroup',
    '            xba',
    '            asl',
    '            tax                         ; X = the group * 512, the table\'s offset',
    '            ldy   #0                     ; r',
    ':row        lda   palT,y',
    '            and   #$00FF',
    '            sta   palTmp',
    '            phy',
    '            ldy   #0                     ; c * 2',
    ':col        lda   palH,y',
    '            ora   palTmp',
    '            stal  PAL_FIXED_SWIZZLE,x',
    '            inx',
    '            inx',
    '            iny',
    '            iny',
    '            cpy   #32',
    '            bcc   :col',
    '            ply',
    '            iny',
    '            cpy   #16',
    '            bcc   :row',
    '            rts',
    '',
    'palChanged  dw    0',
    'palGroup    dw    0',
    'palTmp      dw    0',
    'palS        ds    4                      ; the group\'s slots (index 0-3)',
    'palT        ds    16',
    'palH        ds    32',
    'palSlots    ds    32                     ; the slot of each palette RAM cell ($FF = not yet)',
    '',
    'GROUP_BIT   db    $01,$02,$04,$08,$10,$20,$40,$80',
    '',
    '; The 15 chosen colors (slots 1-15): the NES color, its IIgs color',
  ];
  r.order.forEach((c, i) => out.push(`${i === 0 ? 'FIXED_CLUT  ' : '            '}dw    ${hex4(r.clut[i])}                  ; slot ${i + 1}: NES ${hex2(c)}`));
  out.push('', '; The slot of each NES color (the nearest chosen color)', 'NES_TO_SLOT');
  for (let row = 0; row < 4; row++) {
    out.push(`            db    ${r.toSlot.slice(row * 16, row * 16 + 16).map((s) => hex2(s)).join(',')}   ; $${row}0-$${row}F`);
  }
  // For the game's CLUT effects (FF1's palette cycling fades, Main.s): the NES color each slot stands for, and
  // the IIgs version of every NES color
  out.push('', '; The NES color of each slot (slots 1-15)', `FIXED_NES   db    ${r.order.map(hex2).join(',')}`);
  out.push('', '; The IIgs version of each NES color', 'NES_IIGS');
  const iigs = nesIIgsPalette();
  for (let row = 0; row < 8; row++) {
    out.push(`            dw    ${iigs.slice(row * 8, row * 8 + 8).map(hex4).join(',')}   ; ${hex2(row * 8)}-${hex2(row * 8 + 7)}`);
  }
  out.push('');
  return out;
}

function reportSource(r) {
  const out = [
    '; The fixed palette (generated by scripts/generate-fixed-palette.js): the 15 IIgs colors chosen for all of',
    '; the game\'s colors, and where each of the game\'s colors is drawn.  dE = CIEDE2000 distance (about 1 is a',
    '; just-noticeable difference); weight = how often the game\'s palette data uses the color.',
    '',
    'Chosen colors (IIgs slots 1-15):',
  ];
  r.order.forEach((c, i) => out.push(`  slot ${String(i + 1).padStart(2)}  NES ${hex2(c)}  IIgs ${hex4(r.clut[i])}`));
  out.push('', 'The game\'s colors:', '  NES  weight  -> slot (NES)    dE');
  const list = [...r.merged].sort((a, b) => b[1] - a[1]);
  for (const [c, n] of list) {
    const s = r.toSlot[c];
    const target = s === 0 ? r.backdrop : r.order[s - 1];
    out.push(`  ${hex2(c)}  ${String(n).padStart(6)}  -> ${String(s).padStart(2)} (${hex2(target)})  ${r.d(c, target).toFixed(1).padStart(5)}`);
  }
  out.push('', `Weighted error: ${r.cost.toFixed(0)}`);
  return out;
}

function generateFixedPalette({ weights, outDir, report, pinned = [], slots = 15, backdrop = null, log = console.log }) {
  const r = choose(weights, { pinned, slots, backdrop });
  const write = (f, lines) => fs.writeFileSync(f, `${lines.join('\n')}\n`);
  write(path.join(outDir, 'palettes.s'), swizzleSource());
  write(path.join(outDir, 'pal_defs.s'), defsSource());
  write(path.join(outDir, 'pal_transitions.s'), transitionsSource(r));
  if (report) write(report, reportSource(r));
  log(`generate-fixed-palette: ${r.merged.size} colors -> ${r.order.length} slots (${r.order.map(hex2).join(' ')}), weighted error ${r.cost.toFixed(0)}`);
  return r;
}

module.exports = { generateFixedPalette };
