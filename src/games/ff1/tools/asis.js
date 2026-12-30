#!/usr/bin/env node
'use strict';

/**
 * asis.js -- build Final Fantasy as it is, from the disassembly (src/, https://github.com/Entroper/FF1Disassembly)
 *
 *   node tools/asis.js
 *
 * Copies the disassembly to build/ff1-asis (outside the source tree) and assembles it there with the
 * ca65 / ld65 that come with it (the disassembly's build.bat, plus a listing for every bank), then
 * checks that the ROM is the original: PRG-ROM CRC32 $CEBD2A31 (Final Fantasy (U)).  tools/convert.js
 * reads the listings (every source line with its address) and the bank images from there.
 *
 * Skipped when the ROM is newer than every file of the disassembly.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const GAME_DIR = path.resolve(__dirname, '..');
const PROJECT_ROOT = path.resolve(GAME_DIR, '..', '..', '..');
const DISASM_DIR = path.join(GAME_DIR, 'src', 'Final Fantasy Disassembly');
const BUILD_DIR = path.join(PROJECT_ROOT, 'build', 'ff1-asis');
const PRG_CRC32 = 0xCEBD2A31;

const ASM_BANKS = ['01', '09', '0B', '0C', '0D', '0E', '0F'];
const ALL_BANKS = ['00', '01', '02', '03', '04', '05', '06', '07', '08', '09', '0A', '0B', '0C', '0D', '0E', '0F'];

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return ~c >>> 0;
}

const hex8 = (v) => `$${v.toString(16).toUpperCase().padStart(8, '0')}`;

function newestMtime(dir) {
  let t = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    t = Math.max(t, e.isDirectory() ? newestMtime(p) : fs.statSync(p).mtimeMs);
  }
  return t;
}

/** The bank images of the as-is build: { '00': Buffer(16KB), ... } */
function bankImages() {
  const banks = {};
  for (const b of ALL_BANKS) {
    const f = ASM_BANKS.includes(b) ? `bank_${b}.bin` : `bank_${b}.dat`;
    banks[b] = fs.readFileSync(path.join(BUILD_DIR, f));
    if (banks[b].length !== 0x4000) throw new Error(`${f}: ${banks[b].length} bytes`);
  }
  return banks;
}

function buildAsIs() {
  const rom = path.join(BUILD_DIR, 'FinalFantasy.nes');
  if (fs.existsSync(rom) && fs.statSync(rom).mtimeMs > newestMtime(DISASM_DIR)) {
    console.log('asis: build/ff1-asis/FinalFantasy.nes is up to date');
  } else {
    fs.rmSync(BUILD_DIR, { recursive: true, force: true });
    fs.cpSync(DISASM_DIR, BUILD_DIR, { recursive: true });
    const run = (exe, args) => execFileSync(path.join(BUILD_DIR, exe), args, { cwd: BUILD_DIR, stdio: 'inherit' });
    for (const b of ASM_BANKS) run('ca65.exe', ['-l', `bank_${b}.asm`]);     // -l: bank_XX.lst
    run('ld65.exe', ['-C', 'nes.cfg', '-m', 'map.txt', ...ASM_BANKS.map((b) => `bank_${b}.o`)]);
    const parts = [fs.readFileSync(path.join(BUILD_DIR, 'nesheader.bin'))];
    const banks = bankImages();
    for (const b of ALL_BANKS) parts.push(banks[b]);
    fs.writeFileSync(rom, Buffer.concat(parts));
  }
  const prg = fs.readFileSync(rom).slice(16);
  const crc = crc32(prg);
  if (prg.length !== 0x40000 || crc !== PRG_CRC32) {
    console.error(`asis: the PRG-ROM is ${prg.length} bytes, CRC32 ${hex8(crc)}; the original is 262144 bytes, CRC32 ${hex8(PRG_CRC32)}`);
    return false;
  }
  console.log(`asis: the disassembly builds the original PRG-ROM (CRC32 ${hex8(crc)})`);
  return true;
}

module.exports = { buildAsIs, bankImages, BUILD_DIR, DISASM_DIR, ASM_BANKS, ALL_BANKS, crc32 };

if (require.main === module) process.exit(buildAsIs() ? 0 : 1);
