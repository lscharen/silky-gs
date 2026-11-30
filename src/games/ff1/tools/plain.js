#!/usr/bin/env node
'use strict';

/**
 * plain.js -- check the Merlin32 conversion of the disassembly without the shims
 *
 *   node tools/plain.js
 *
 * Converts the disassembly with no shims or patches (tools/convert.js --plain), assembles every bank on its
 * own (tools/plain/Plain_XX.s) and checks that each one is the original bank of the as-is build
 * (tools/asis.js), byte for byte.  tools/verify.js compares the port's banks with these binaries.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { buildAsIs, bankImages, ASM_BANKS } = require('./asis.js');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const PACKAGE_JSON = require(path.join(PROJECT_ROOT, 'package.json'));
const PLAIN_DIR = path.join(__dirname, 'plain');

function plainBuild() {
  if (!buildAsIs()) return false;
  execFileSync(process.execPath, [path.join(__dirname, 'convert.js'), '--plain'], { stdio: 'inherit' });
  const images = bankImages();
  let ok = true;
  for (const b of ASM_BANKS) {
    const out = path.join(PLAIN_DIR, `bank_${b}.bin`);
    if (fs.existsSync(out)) fs.unlinkSync(out);
    try {
      execFileSync(PACKAGE_JSON.config.merlin32, ['-V', PACKAGE_JSON.config.macros, path.join(PLAIN_DIR, `Plain_${b}.s`)],
        { stdio: 'pipe', cwd: PROJECT_ROOT });
    } catch (e) {
      console.error(String(e.stdout || '').split(/\r?\n/).filter((l) => /error/i.test(l)).slice(0, 10).join('\n'));
    }
    if (!fs.existsSync(out)) {
      console.error(`plain: Merlin32 wrote no bank_${b}.bin (see error_output.txt)`);
      ok = false;
      continue;
    }
    const got = fs.readFileSync(out);
    const want = images[b];
    let diff = -1;
    for (let k = 0; k < 0x4000; k++) if (got[k] !== want[k]) { diff = k; break; }
    if (got.length !== 0x4000 || diff >= 0) {
      const base = b === '0F' ? 0xC000 : 0x8000;
      console.error(`plain: bank ${b}: ${got.length} bytes${diff >= 0 ? `, first difference at $${(base + diff).toString(16).toUpperCase()}` : ''}`);
      ok = false;
    }
  }
  if (ok) console.log(`plain: the converted banks ${ASM_BANKS.join(', ')} assemble to the original banks`);
  return ok;
}

module.exports = { plainBuild };

if (require.main === module) process.exit(plainBuild() ? 0 : 1);
