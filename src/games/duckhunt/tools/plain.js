#!/usr/bin/env node
'use strict';

/**
 * plain.js -- check the Merlin32 conversion of the disassembly without the shims
 *
 *   node tools/plain.js
 *
 * Converts the disassembly with no shims or patches (tools/convert.js --plain), assembles it on its own
 * (tools/plain/Plain.s) and checks that the result is the original PRG-ROM: its CRC32 is the one the
 * disassembly's header gives ($90CA616D).  tools/verify.js compares the port's ROM with this binary.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const PACKAGE_JSON = require(path.join(PROJECT_ROOT, 'package.json'));
const PLAIN_DIR = path.join(__dirname, 'plain');
const PRG_CRC32 = 0x90CA616D;

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function plainBuild() {
  execFileSync(process.execPath, [path.join(__dirname, 'convert.js'), '--plain'], { stdio: 'inherit' });
  const out = path.join(PLAIN_DIR, 'prg.bin');
  if (fs.existsSync(out)) fs.unlinkSync(out);
  execFileSync(PACKAGE_JSON.config.merlin32, ['-V', PACKAGE_JSON.config.macros, path.join(PLAIN_DIR, 'Plain.s')],
    { stdio: 'inherit', cwd: PROJECT_ROOT });
  if (!fs.existsSync(out)) throw new Error('plain: Merlin32 wrote no prg.bin (see error_output.txt)');
  const prg = fs.readFileSync(out);
  const crc = crc32(prg);
  const hex = (v) => `$${v.toString(16).toUpperCase().padStart(8, '0')}`;
  if (prg.length !== 0x4000 || crc !== PRG_CRC32) {
    console.error(`plain: ${prg.length} bytes, CRC32 ${hex(crc)}; the original PRG-ROM is 16384 bytes, CRC32 ${hex(PRG_CRC32)}`);
    return false;
  }
  console.log(`plain: the converted source assembles to the original PRG-ROM (CRC32 ${hex(crc)})`);
  return true;
}

module.exports = { plainBuild };

if (require.main === module) process.exit(plainBuild() ? 0 : 1);
