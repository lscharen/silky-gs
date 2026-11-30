#!/usr/bin/env node
'use strict';

/**
 * build-large-image.js -- a bootable GS/OS image bigger than 800KB, for a game that doesn't fit the
 * standard boot disk (build-single.bat makes those): the files of a boot image (dist/GSBoot.2mg) on a
 * bigger volume, with the game as System/Start (GS/OS launches it at boot) and its README.TXT at the root.
 *
 *   node scripts/build-large-image.js <application> <image> [--base <boot image>] [--size <size>]
 *
 *   application  the game's load file, e.g. src/games/ff1/FinalFantasyGS; its name is the volume name
 *   image        the image to create, e.g. emu/FinalFantasyGS-boot.2mg (replaced if it exists)
 *   --base       the boot image to copy (default dist/GSBoot.2mg)
 *   --size       the volume size, as Cadius takes it: in KB (e.g. 4096KB), or 16MB / 32MB (default 4096KB)
 *
 * Cadius can't resize a volume, so: create the new one, copy the base's files into it (EXTRACTVOLUME,
 * then ADDFILE / ADDFOLDER: _FileInformation.txt keeps the file types), and copy the base's boot blocks
 * (blocks 0 and 1: the ProDOS boot loader) over the new volume's.  The README is the game's README.txt
 * (next to the application or in the folder above), or dist/README.TXT.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PKG = require(path.join(ROOT, 'package.json'));
const CADIUS = PKG.config.cadius;

function usage() {
  console.error('usage: node scripts/build-large-image.js <application> <image> [--base <boot image>] [--size <size>]');
  process.exit(1);
}

function cadius(...args) {
  const out = execFileSync(CADIUS, args, { encoding: 'latin1', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  if (/error\(s\) : [1-9]|\bunable\b|can't|cannot/i.test(out)) throw new Error(`Cadius ${args[0]}: ${out}`);
  return out;
}

/** The offset of the disk data in an image: a 2IMG header gives it, a .po / .hdv has none */
function dataOffset(buf) {
  return buf.slice(0, 4).toString('latin1') === '2IMG' ? buf.readUInt32LE(24) : 0;
}

function main() {
  const args = process.argv.slice(2);
  const pos = [];
  let base = path.join(ROOT, 'dist', 'GSBoot.2mg');
  let size = '4096KB';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--base') base = path.resolve(args[++i]);
    else if (args[i] === '--size') size = args[++i];
    else pos.push(args[i]);
  }
  if (pos.length !== 2) usage();
  const app = path.resolve(pos[0]);
  const image = path.resolve(pos[1]);
  for (const f of [app, base]) if (!fs.existsSync(f)) throw new Error(`missing ${f}`);
  const name = path.basename(app);
  const vol = `/${name}/`;

  // The README: the game's (next to the application, or in the folder above), else the shared one
  const readme = [path.join(path.dirname(app), 'README.txt'), path.join(path.dirname(app), '..', 'README.txt'),
    path.join(ROOT, 'dist', 'README.TXT')].find((f) => fs.existsSync(f));

  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'large-image-'));
  try {
    // The base's files
    const ex = path.join(stage, 'base');
    fs.mkdirSync(ex);
    cadius('EXTRACTVOLUME', base, ex);
    const [baseVol] = fs.readdirSync(ex);
    const baseDir = path.join(ex, baseVol);

    // The new volume, with the base's files
    if (fs.existsSync(image)) fs.unlinkSync(image);
    cadius('CREATEVOLUME', image, name, size);
    for (const e of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (e.name === '_FileInformation.txt') continue;
      const p = path.join(baseDir, e.name);
      if (e.isDirectory()) {
        cadius('CREATEFOLDER', image, `${vol}${e.name}`);
        cadius('ADDFOLDER', image, `${vol}${e.name}`, p);      // (adds the folder's contents)
      } else {
        cadius('ADDFILE', image, vol, p);
      }
    }

    // The game as System/Start (S16), and the README as a ProDOS text file
    const start = path.join(stage, 'start');
    fs.mkdirSync(start);
    fs.copyFileSync(app, path.join(start, 'Start'));
    fs.writeFileSync(path.join(start, '_FileInformation.txt'),
      'Start=Type(B3),AuxType(0000),VersionCreate(00),MinVersion(00),Access(E3),'
      + 'FolderInfo1(000000000000000000000000000000000000),FolderInfo2(000000000000000000000000000000000000)\n');
    cadius('ADDFILE', image, `${vol}System`, path.join(start, 'Start'));
    if (readme) {
      const text = path.join(stage, 'text');
      execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'prodos-text.js'), text, `${readme}=README.TXT`], { stdio: 'pipe' });
      cadius('ADDFILE', image, vol, path.join(text, 'README.TXT'));
    }

    // The boot blocks
    const b = fs.readFileSync(base);
    const img = fs.readFileSync(image);
    b.copy(img, dataOffset(img), dataOffset(b), dataOffset(b) + 1024);
    fs.writeFileSync(image, img);

    // Check
    const cat = cadius('CATALOG', image);
    if (!/^\s+Start\s+S16 /m.test(cat)) throw new Error(`${name} was not added to ${image} as System/Start`);
    for (const f of ['ProDOS', 'GS.OS', 'Start.GS.OS']) {
      if (!new RegExp(`^\\s+${f.replace('.', '\\.')}\\s`, 'm').test(cat)) throw new Error(`${f} is missing from ${image}`);
    }
    console.log(`build-large-image: created ${path.relative(ROOT, image)} (${size}, ${name} as System/Start)`);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

main();
