#!/usr/bin/env node
'use strict';

/**
 * verify.js -- check the assembled Final Fantasy banks against the original PRG-ROM
 *
 *   node tools/verify.js
 *
 * Reads the 16 PRG segments (FROM00-FROM0F) out of the load file (FinalFantasyGS).  In every segment,
 * $8000-$BFFF must be that PRG bank, and in FROM00 $C000-$FFFF the fixed bank, byte for byte (the as-is
 * build, tools/asis.js), except in the ranges the converter changed (tools/shims.json: the register,
 * switched bank, (dp),Y, zero page and jmp (ind) shims and the hand patches).  In the other segments
 * $C000-$FFFF must be empty: rom/rom_banks.s copies the fixed bank there at start-up
 * (scripts/check-shared-rom.js checks that the banks agree on its addresses).
 *
 * A shim must start with one of SHIM_FIRST_OPCODES (below); a zero page shim is the same instruction with
 * dp addressing, and a data patch must be exactly its bytes.  Run by build.js after every build.
 */

const fs = require('fs');
const path = require('path');
const { bankImages, ALL_BANKS } = require('./asis.js');

const GAME_DIR = path.resolve(__dirname, '..');

// The first byte of a shim: a JSR / JMP into the support area or the helpers; NOP / RTL / RTS for removed
// code; or the LDX # / LDA # / AND # / ADC # / SBC # of a patch that changes a value (tools/convert.js)
const SHIM_FIRST_OPCODES = [0x20, 0x4C, 0xEA, 0x6B, 0x60, 0xA2, 0xA9, 0x29, 0x69, 0xE9];

function segmentName(b, off) {
  const lablen = b[off + 13];
  const p = off + b.readUInt16LE(off + 40) + 10;
  return lablen === 0 ? b.slice(p + 1, p + 1 + b[p]).toString('latin1') : b.slice(p, p + lablen).toString('latin1').trim();
}

/** The data of a segment of an OMF load file (its LCONST and DS records, then the reserved space) */
function segmentData(file, name) {
  const b = fs.readFileSync(file);
  for (let off = 0; off < b.length;) {
    const bytecnt = b.readUInt32LE(off);
    if (segmentName(b, off) === name) {
      const parts = [];
      for (let r = off + b.readUInt16LE(off + 42); ;) {
        if (b[r] === 0xF2) {
          const len = b.readUInt32LE(r + 1);
          parts.push(b.slice(r + 5, r + 5 + len));
          r += 5 + len;
        } else if (b[r] === 0xF1) {
          parts.push(Buffer.alloc(b.readUInt32LE(r + 1)));
          r += 5;
        } else break;
      }
      const data = Buffer.concat(parts);
      const length = b.readUInt32LE(off + 8);
      return Buffer.concat([data, Buffer.alloc(Math.max(0, length - data.length))]);
    }
    off += bytecnt;
  }
  throw new Error(`${file}: no segment ${name}`);
}

function verifyRom(gameDir = GAME_DIR) {
  const file = path.join(gameDir, 'FinalFantasyGS');
  const images = bankImages();
  const shims = JSON.parse(fs.readFileSync(path.join(gameDir, 'tools', 'shims.json'), 'utf8'));

  // The changed bytes, per bank (the fixed bank's are in every segment)
  const changed = {};
  for (const b of ALL_BANKS) changed[b] = new Uint8Array(0x4000);
  for (const s of shims) {
    const a = parseInt(s.addr.slice(1), 16);
    for (let k = 0; k < s.len; k++) changed[s.bank][(a + k) & 0x3FFF] = 1;
  }

  let ok = true;
  const report = (msg) => { if (ok) ok = false; console.error(`verify: ${msg}`); };
  for (const seg of ALL_BANKS) {
    const data = segmentData(file, `FROM${seg}`);
    if (data.length < 0x10000) { report(`FROM${seg} is $${data.length.toString(16)} bytes, not $10000`); continue; }
    const checks = [[seg, 0x8000, seg === '0F' ? null : changed[seg]]];
    if (seg === '00') checks.push(['0F', 0xC000, changed['0F']]);
    else if (data.subarray(0xC000, 0x10000).some((v) => v !== 0)) report(`FROM${seg}: $C000-$FFFF is not empty (rom_banks.s copies the fixed bank there)`);
    for (const [b, base, ch] of checks) {
      const want = images[b];
      let bad = 0;
      for (let a = 0; a < 0x4000; a++) {
        if (ch && ch[a]) continue;
        if (data[base + a] !== want[a]) {
          if (bad++ < 5) report(`FROM${seg} $${(base + a).toString(16).toUpperCase()}: $${data[base + a].toString(16)}, the original bank ${b} has $${want[a].toString(16)}`);
        }
      }
      if (bad > 5) report(`FROM${seg}: ... ${bad} bytes differ in bank ${b}`);
    }
  }
  // Every shim starts with one of SHIM_FIRST_OPCODES, in the segment that holds its bank
  for (const s of shims) {
    const seg = s.bank === '0F' ? '00' : s.bank;            // the fixed bank is loaded in FROM00
    const data = segmentData(file, `FROM${seg}`);
    const at = parseInt(s.addr.slice(1), 16);
    if (s.data) {                                          // a data patch: exactly its bytes
      if (data.subarray(at, at + s.len).toString('hex') !== s.data) report(`${s.bank}:${s.addr}: not the data patch's bytes (${s.what})`);
      continue;
    }
    const op = data[at];
    if (/-> dp/.test(s.what)) continue;                    // the zero page: the same instruction, dp addressing
    if (!SHIM_FIRST_OPCODES.includes(op)) report(`${s.bank}:${s.addr}: $${op.toString(16)} (${s.what})`);
  }
  if (ok) {
    const n = Object.values(changed).reduce((t, c) => t + c.reduce((u, v) => u + v, 0), 0);
    console.log(`verify: every bank matches the original PRG-ROM except the ${shims.length} shims and patches (${n} bytes)`);
  }
  return ok;
}

module.exports = { verifyRom };

if (require.main === module) process.exit(verifyRom() ? 0 : 1);
