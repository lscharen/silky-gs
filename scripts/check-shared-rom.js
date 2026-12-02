#!/usr/bin/env node
'use strict';

/**
 * check-shared-rom.js -- check the ROM banks of a multi-bank game that copies its shared code at start-up
 * (src/rom/rom_banks.s).
 *
 * The base ROM bank assembles the shared code (rom_inject.s, the game's helpers, the fixed PRG bank); the
 * other banks have the same files in dum sections, and call into it by the addresses the dum gives them.
 * This reads the listings and reports as errors:
 *
 *   - a line of the shared code that has another address, size or opcode in a bank's dum than in the base
 *     bank.  Merlin32 doesn't assemble everything the same way in a dum: lda $0002,x is 2 bytes outside of
 *     it (direct page) and 3 inside, so write such an operand as $02.
 *   - a long reference of the shared code to its own bank: in the copies it would still be to the base bank.
 *   - a 16-bit reference of the shared code to a label plus or minus a constant in a segment after the
 *     12th: Merlin32 drops the constant (plans/MERLIN32_OMF_EXT_OFFSET_BUG.md).  Give the address a label.
 *   - a long reference to another segment's label minus a constant: the carry of the negative constant
 *     changes the bank (ldal table-1,x reads the bank after the table's).  Give the address a label.
 *
 * Usage:
 *   node scripts/check-shared-rom.js <gameDir> <linkFile>
 *
 * assembleGame (scripts/lib/nromBuild.js) runs it after every build; games without rom_banks.s pass.
 */

const fs = require('fs');
const path = require('path');
const { listingFiles, parseListing } = require('./lib/merlinListing.js');

const FIXED_BANK = 0xC000;           // The shared fixed PRG bank, to the end of the IIgs bank
const VECTORS = 0xFFFA;              // Only needed in the base bank, so the other banks may leave some out
const LAST_SUPER_SEGMENT = 12;       // SUPER INTERSEG records (which keep the constant) reach segments 1-12

const address = (row) => parseInt(row.addr.slice(3), 16);
const hex = (n) => '$' + n.toString(16).toUpperCase().padStart(4, '0');

/**
 * Check the listings of a build.  Returns { errors: [string], banks }: banks is the number of banks checked
 * against the base bank, 0 if the game has no rom_banks.s.
 */
function checkSharedRom(gameDir, linkFile) {
  const segments = listingFiles(gameDir, linkFile);
  const dir = path.dirname(path.join(gameDir, linkFile));
  const source = (seg) => fs.readFileSync(path.resolve(dir, seg.asm), 'latin1');
  const baseSeg = segments.find((s) => /^\s+put\s+\S*rom_banks\.s\b/im.test(source(s)));
  if (!baseSeg) return { errors: [], banks: 0 };

  const errors = [];
  for (const s of segments) if (!s.file) throw new Error(`${linkFile}: no listing for segment ${s.name}`);
  const base = parseListing(baseSeg.file);
  const labelAddress = (rows, name) => {
    const row = rows.find((r) => r.label === name);
    if (!row) throw new Error(`${path.basename(baseSeg.file)}: no label ${name}`);
    return address(row);
  };
  const start = labelAddress(base, 'ROMShared');
  const end = labelAddress(base, 'ROMSharedEnd');
  const isShared = (a) => (a >= start && a < end) || a >= FIXED_BANK;
  const shared = base.filter((r) => r.size > 0 && isShared(address(r)));
  const sharedFiles = new Set(shared.map((r) => r.path));

  for (const r of shared) {
    if (r.reloc === '3') {
      errors.push(`${r.file}:${r.line}: a long reference of the shared code to its own bank; in the copies it would be to the base bank: ${r.src.replace(/\s+/g, ' ')}`);
    }
  }

  // Every line of the shared code, in each bank that has it in a dum.  A macro's lines have the number of
  // the line that uses it, so they are matched in order.
  const byLine = (rows) => {
    const map = new Map();
    for (const r of rows) {
      const key = `${r.path}:${r.line}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(r);
    }
    return map;
  };
  const baseLines = byLine(shared);
  const exportedBy = new Map();      // label -> the number of the segment after the 12th that exports it
  let banks = 0;
  for (const seg of segments) {
    if (seg === baseSeg) continue;
    const inDum = /^ROMSharedEnd\b/m.test(source(seg));
    if (!inDum && seg.index <= LAST_SUPER_SEGMENT) continue;
    const rows = parseListing(seg.file);
    if (seg.index > LAST_SUPER_SEGMENT) {
      for (const r of rows) if (r.type === 'Global' && !sharedFiles.has(r.path)) exportedBy.set(r.label, seg.index);
    }
    if (!inDum) continue;
    banks++;

    const lines = byLine(rows.filter((r) => r.size > 0 && sharedFiles.has(r.path) && r.type === 'Dum'));
    for (const [key, want] of baseLines) {
      if (want[0].path === path.resolve(dir, baseSeg.asm)) continue;         // (the base bank's own padding)
      const got = lines.get(key) || [];
      const at = want.findIndex((w, i) => !got[i] || address(got[i]) !== address(w) || got[i].size !== w.size
        || (w.type === 'Code' && got[i].bytes[0] !== w.bytes[0]));
      if (at < 0 && got.length === want.length) continue;
      const w = want[Math.max(at, 0)];
      const g = got[Math.max(at, 0)];
      if (!g && address(w) >= VECTORS) continue;
      errors.push(`${seg.name}: ${w.file}:${w.line} is ${g ? `${hex(address(g))}, ${g.size} bytes` : 'missing'} in the dum, ${hex(address(w))}, ${w.size} bytes in ${baseSeg.name}: ${w.src.replace(/\s+/g, ' ')}`);
      break;                                                                  // (the rest only follows from it)
    }
    const dumEnd = labelAddress(rows, 'ROMSharedEnd');
    if (dumEnd !== end) errors.push(`${seg.name}: ROMSharedEnd is ${hex(dumEnd)}, ${hex(end)} in ${baseSeg.name}`);
  }
  if (banks === 0) throw new Error(`${linkFile}: ${baseSeg.name} has rom_banks.s, but no other segment has its shared code in a dum`);

  for (const r of shared) {
    if (r.reloc === 'E 3' && /\w-/.test(r.operand)) {
      errors.push(`${r.file}:${r.line}: ${r.operand}: the negative constant changes the bank of the long address; give the address a label of its own`);
    }
    if (r.reloc !== 'E 2' || !/[-+]/.test(r.operand.replace(/^#/, ''))) continue;
    const sym = r.operand.split(/[^A-Za-z0-9_]+/).find((t) => exportedBy.has(t));
    if (sym) errors.push(`${r.file}:${r.line}: ${r.operand} is in segment ${exportedBy.get(sym)}: Merlin32 drops the constant for a segment after the ${LAST_SUPER_SEGMENT}th; give the address a label of its own`);
  }
  return { errors, banks };
}

function report({ errors, banks }, label) {
  if (banks === 0) return;
  for (const e of errors) console.error(`  ${e}`);
  console.log(`check-shared-rom ${label}: ${banks} banks -- ${errors.length} error(s)`);
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 2) {
    console.error('Usage: check-shared-rom <gameDir> <linkFile>');
    process.exit(2);
  }
  const result = checkSharedRom(path.resolve(args[0]), args[1]);
  report(result, args[1]);
  process.exit(result.errors.length ? 1 : 0);
}

module.exports = { checkSharedRom, report };
