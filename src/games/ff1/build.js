#!/usr/bin/env node
'use strict';

/**
 * build.js -- Final Fantasy build script
 *
 * The ROM source (bank_XX.s, helpers_XX.s, xbank_XX.s, equates.s, rom_XX.s, dat/) is generated from the
 * ca65 disassembly in src/ by tools/convert.js; run it again after changing the converter's patches.
 *
 * 1. Build the disassembly as it is (tools/asis.js: ca65 / ld65, checked against the original PRG-ROM),
 *    then check the conversion: without the shims, every bank must assemble to the original (tools/plain.js).
 * 2. Convert the disassembly with the shims (tools/convert.js).
 * 3. Generate the palette management (palettes.s, pal_transitions.s, pal_defs.s): the fixed palette mode,
 *    15 IIgs colors chosen for all of the game's colors (tools/colors.js), scripts/generate-fixed-palette.js.
 * 4. Assemble the game, then take the zeros out of the load file (scripts/omf-compact.js), with the
 *    blitter banks (PPU1, PPU2), PPU memory (PPURAM) and tiledata (CHRDATA) segments as whole banks.
 * 5. Check the assembled banks against the original, but for the shims (tools/verify.js).
 */

const path = require('path');
const { execFileSync } = require('child_process');
const { generateFixedPalette } = require('../../../scripts/generate-fixed-palette.js');
const { ff1Colors } = require('./tools/colors.js');
const { assembleGame, compactGame } = require('../../../scripts/lib/nromBuild.js');
const { plainBuild } = require('./tools/plain.js');
const { verifyRom } = require('./tools/verify.js');

if (!plainBuild()) process.exit(1);
execFileSync(process.execPath, [path.join(__dirname, 'tools', 'convert.js')], { stdio: 'inherit' });

// The fixed palette: 15 IIgs colors for all of the game's colors (palettes/fixed.txt is the report).  The
// overworld's water blues ($21, $31) are pinned: rare in the palette data, but half of the overworld's screen.
// The backdrop ($3F00) is black everywhere but the minimap, so black is drawn in slot 0 and 15 other colors fit.
generateFixedPalette({
  weights: ff1Colors(),
  pinned: [0x21, 0x31],
  backdrop: 0x0F,
  outDir: __dirname,
  report: path.join(__dirname, 'palettes', 'fixed.txt'),
});

assembleGame(__dirname, 'Master.s');
compactGame(__dirname, 'Master.s', ['PPU1', 'PPU2', 'PPURAM', 'CHRDATA']);

if (!verifyRom()) process.exit(1);
