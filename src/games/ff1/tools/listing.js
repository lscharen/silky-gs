'use strict';

/**
 * listing.js -- read the as-is build of the disassembly (tools/asis.js): every source line of every
 * assembled bank with its address and object code, and the symbols, for tools/convert.js.
 *
 * The ca65 listing (bank_XX.lst) has one line per line of the bank's own source (level 1; the included
 * files are level 2), with the segment offset of the line and up to 4 bytes; the object code is taken
 * from the bank image instead (bank_XX.bin), from the line's address to the next line's.  Macro uses
 * (LDABRA) are listed as one line with all of their bytes.
 *
 * Symbols: the equates of the included files (variables.inc, Constants.inc), each bank's labels and
 * equates, and every bank's labels for the imports.  ca65's cheap locals (@name) are scoped between two
 * normal labels, like Merlin32's :name; the unnamed labels (:) are numbered.
 */

const fs = require('fs');
const path = require('path');
const { BUILD_DIR, ASM_BANKS, bankImages } = require('./asis.js');

// ---------------------------------------------------------------------------------------------------
// ca65 expressions

function tokenize(s) {
  const t = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    let m;
    const rest = s.slice(i);
    if ((m = rest.match(/^\$[0-9A-Fa-f]+/))) { t.push({ k: 'num', v: parseInt(m[0].slice(1), 16) }); i += m[0].length; continue; }
    if ((m = rest.match(/^%[01]+/))) { t.push({ k: 'num', v: parseInt(m[0].slice(1), 2) }); i += m[0].length; continue; }
    if ((m = rest.match(/^[0-9]+/))) { t.push({ k: 'num', v: parseInt(m[0], 10) }); i += m[0].length; continue; }
    if ((m = rest.match(/^'(.)'/))) { t.push({ k: 'num', v: m[1].charCodeAt(0) }); i += m[0].length; continue; }
    if ((m = rest.match(/^@?[A-Za-z_][A-Za-z0-9_]*/))) { t.push({ k: 'sym', v: m[0] }); i += m[0].length; continue; }
    if ((m = rest.match(/^:(\++|-+)/))) { t.push({ k: 'anon', v: m[1] }); i += m[0].length; continue; }
    if ((m = rest.match(/^(<<|>>|<=|>=|<>|&&|\|\|)/))) { t.push({ k: 'op', v: m[0] }); i += m[0].length; continue; }
    if ('+-*/&|^~<>()=!'.includes(c)) { t.push({ k: 'op', v: c }); i++; continue; }
    throw new Error(`can't tokenize '${s}' at '${rest}'`);
  }
  return t;
}

const BINARY = {
  '||': 1, '&&': 2, '=': 3, '<>': 3, '<': 3, '>': 3, '<=': 3, '>=': 3,
  '+': 4, '-': 4, '|': 4, '^': 4, '*': 5, '/': 5, '&': 5, '<<': 5, '>>': 5,
};

/**
 * Evaluate a ca65 expression.  resolve(name) gives a symbol's value (or throws); anon(dir) the address
 * of an unnamed label (dir = '+', '++', '-', ...); pc is '*'.
 */
function evaluate(expr, { resolve, anon, pc }) {
  const t = tokenize(expr);
  let p = 0;
  const peek = () => t[p];
  function primary() {
    const tok = t[p++];
    if (!tok) throw new Error(`unexpected end of '${expr}'`);
    if (tok.k === 'num') return tok.v;
    if (tok.k === 'sym') return resolve(tok.v);
    if (tok.k === 'anon') return anon(tok.v);
    if (tok.k === 'op') {
      if (tok.v === '(') { const v = binary(0); if (!t[p] || t[p++].v !== ')') throw new Error(`missing ) in '${expr}'`); return v; }
      if (tok.v === '-') return -primary();
      if (tok.v === '+') return primary();
      if (tok.v === '~') return ~primary();
      if (tok.v === '!') return primary() ? 0 : 1;
      if (tok.v === '<') return primary() & 0xFF;
      if (tok.v === '>') return (primary() >> 8) & 0xFF;
      if (tok.v === '*') return pc;
    }
    throw new Error(`unexpected '${tok.v}' in '${expr}'`);
  }
  function binary(minPrec) {
    let lhs = primary();
    for (;;) {
      const tok = peek();
      if (!tok || tok.k !== 'op' || !(tok.v in BINARY) || BINARY[tok.v] < minPrec || tok.v === ')') return lhs;
      const prec = BINARY[tok.v];
      p++;
      const rhs = binary(prec + 1);
      switch (tok.v) {
        case '+': lhs += rhs; break;
        case '-': lhs -= rhs; break;
        case '*': lhs *= rhs; break;
        case '/': lhs = Math.trunc(lhs / rhs); break;
        case '&': lhs &= rhs; break;
        case '|': lhs |= rhs; break;
        case '^': lhs ^= rhs; break;
        case '<<': lhs <<= rhs; break;
        case '>>': lhs >>= rhs; break;
        case '=': lhs = lhs === rhs ? 1 : 0; break;
        case '<>': lhs = lhs !== rhs ? 1 : 0; break;
        case '<': lhs = lhs < rhs ? 1 : 0; break;
        case '>': lhs = lhs > rhs ? 1 : 0; break;
        case '<=': lhs = lhs <= rhs ? 1 : 0; break;
        case '>=': lhs = lhs >= rhs ? 1 : 0; break;
        case '&&': lhs = lhs && rhs ? 1 : 0; break;
        case '||': lhs = lhs || rhs ? 1 : 0; break;
        default: throw new Error(tok.v);
      }
    }
  }
  const v = binary(0);
  if (p !== t.length) throw new Error(`trailing tokens in '${expr}'`);
  return v;
}

/** The symbols an expression uses */
function symbolsOf(expr) {
  try { return tokenize(expr).filter((x) => x.k === 'sym').map((x) => x.v); } catch (e) { return []; }
}

// ---------------------------------------------------------------------------------------------------
// Source lines

/** Strip a comment (no strings with ';' in this source: checked by the caller's round trip) */
function splitComment(s) {
  let q = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"') q = !q;
    else if (s[i] === ';' && !q) return [s.slice(0, i), s.slice(i)];
  }
  return [s, ''];
}

/**
 * Parse a source line into { labels: [..], eq: {name, expr}, op, args, comment, text }.
 * op is a mnemonic (lower case), a directive (.byte ...) or a macro name.
 */
function parseLine(text) {
  const [code0, comment] = splitComment(text);
  let code = code0.trim();
  const labels = [];
  for (;;) {
    let m;
    if ((m = code.match(/^(@?[A-Za-z_][A-Za-z0-9_]*):/))) { labels.push(m[1]); code = code.slice(m[0].length).trim(); continue; }
    if ((m = code.match(/^:(?![+-])/))) { labels.push(':'); code = code.slice(1).trim(); continue; }
    break;
  }
  const eq = code.match(/^(@?[A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/);
  if (eq) return { labels, eq: { name: eq[1], expr: eq[2].trim() }, comment, text };
  if (!code) return { labels, comment, text };
  const m = code.match(/^(\.?[A-Za-z_][A-Za-z0-9_]*)\s*(.*)$/);
  if (!m) throw new Error(`can't parse '${text}'`);
  return { labels, op: m[1].startsWith('.') ? m[1].toLowerCase() : m[1], args: m[2].trim(), comment, text };
}

/** Parse an include file's equates (in order) into a Map name -> expr */
function readEquates(file) {
  const eqs = new Map();
  for (const line of fs.readFileSync(file, 'latin1').split(/\r?\n/)) {
    const p = parseLine(line);
    if (p.eq) eqs.set(p.eq.name, { expr: p.eq.expr, comment: p.comment });
    else if (p.op && !p.op.startsWith('.')) throw new Error(`${file}: code in an include file: '${line}'`);
  }
  return eqs;
}

// ---------------------------------------------------------------------------------------------------
// The banks

const LINE_RE = /^([0-9A-F]{6})r (\d)  (.{12})(.*)$/;

/**
 * Read every assembled bank.  Returns { banks: { '0F': { lines, labels, ... } }, includes, images }.
 *
 * lines: { addr, text, p (parseLine), bytes (Buffer), segment, scope (the normal label it is under) }
 */
function readBanks() {
  const images = bankImages();
  const includes = new Map([...readEquates(path.join(BUILD_DIR, 'variables.inc')), ...readEquates(path.join(BUILD_DIR, 'Constants.inc'))]);
  const banks = {};

  for (const b of ASM_BANKS) {
    const raw = fs.readFileSync(path.join(BUILD_DIR, `bank_${b}.lst`), 'latin1').split(/\r?\n/);
    const lines = [];
    let segment = null;
    for (const l of raw) {
      const m = l.match(LINE_RE) || l.match(/^([0-9A-F]{6})r (\d)()()$/);
      if (!m) continue;                                       // the header
      if (m[2] !== '1') continue;                             // included files
      if (m[3].trim() && !(m[4] || '').trim()) continue;      // a continuation line: the bytes of the line before
      const text = m[4] || '';
      const p = parseLine(text);
      if (p.op === '.segment') segment = p.args.replace(/"/g, '');
      lines.push({ off: parseInt(m[1], 16), text, p, segment });
    }
    // The continuation lines have an empty source and no own content: drop the ones that only carry bytes
    banks[b] = { lines };
  }

  // Addresses: BANK_xx at $8000 (BANK_FIXED at $C000), VECTORS at $FFFA
  for (const b of ASM_BANKS) {
    for (const x of banks[b].lines) {
      const base = x.segment === 'VECTORS' ? 0xFFFA : (b === '0F' ? 0xC000 : 0x8000);
      x.addr = x.segment ? base + x.off : null;
    }
  }

  // Labels and scopes; unnamed labels
  for (const b of ASM_BANKS) {
    const bank = banks[b];
    bank.labels = new Map();          // normal labels (global names)
    bank.locals = new Map();          // scope + '@name' -> addr
    bank.anon = [];                   // addresses of ':' labels in order
    bank.equates = new Map();
    let scope = '';
    for (const x of bank.lines) {
      for (const lab of x.p.labels) {
        if (lab === ':') bank.anon.push(x.addr);
        else if (lab.startsWith('@')) bank.locals.set(`${scope}${lab}`, x.addr);
        else { scope = lab; bank.labels.set(lab, x.addr); }
      }
      x.scope = scope;
      if (x.p.eq) bank.equates.set(x.p.eq.name.startsWith('@') ? `${scope}${x.p.eq.name}` : x.p.eq.name, { expr: x.p.eq.expr, comment: x.p.comment, scope });
    }
  }

  // The object code: the lines that emit code or data (an op), from the line's address to the next op
  // line's in the same segment (the listing gives the last line of a segment a stale address)
  for (const b of ASM_BANKS) {
    const ls = banks[b].lines;
    const img = images[b];
    const base = b === '0F' ? 0xC000 : 0x8000;
    const emits = (x) => x.addr !== null && x.p.op && !x.p.op.startsWith('.') || (x.p.op && ['.byte', '.word', '.faraddr', '.incbin', '.res', '.align'].includes(x.p.op));
    for (let i = 0; i < ls.length; i++) {
      const x = ls[i];
      x.bytes = Buffer.alloc(0);
      if (x.addr === null || !emits(x)) continue;
      let j = i + 1;
      while (j < ls.length && !(ls[j].segment === x.segment && (emits(ls[j]) || ls[j].p.op === '.segment'))) j++;
      let end = j < ls.length && ls[j].segment === x.segment && ls[j].p.op !== '.segment' ? ls[j].addr : 0;
      if (!end) {
        // the last line of the segment: up to the next segment's start (BANK_FIXED: the vectors)
        end = x.segment === 'VECTORS' ? 0x10000 : (b === '0F' ? 0xFFFA : 0xC000);
        if (!x.p.op.startsWith('.')) throw new Error(`bank ${b}: the segment ends with an instruction ('${x.text.trim()}')`);
      }
      x.bytes = img.slice(x.addr - base, end - base);
    }
  }

  // The exports of each bank (the only labels the other banks can use)
  for (const b of ASM_BANKS) {
    banks[b].exports = new Set();
    for (const x of banks[b].lines) {
      if (x.p.op === '.export') for (const n of x.p.args.split(',')) banks[b].exports.add(n.trim());
    }
  }

  return { banks, includes, images };
}

/**
 * The symbol table of a bank: resolve(name, scope) -> value.  Order: the bank's locals, the bank's labels
 * and equates, the includes, then every other bank's labels (the imports).
 */
function makeResolver(all, b) {
  const bank = all.banks[b];
  const cache = new Map();
  const resolving = new Set();
  const others = new Map();
  for (const o of ASM_BANKS) if (o !== b) for (const [k, v] of all.banks[o].labels) if (all.banks[o].exports.has(k)) others.set(k, v);

  function evalEq(key, def, scope) {
    if (cache.has(key)) return cache.get(key);
    if (resolving.has(key)) throw new Error(`circular equate ${key}`);
    resolving.add(key);
    const v = evaluate(def.expr, { resolve: (n) => resolve(n, scope), anon: () => { throw new Error('anon in equate'); }, pc: 0 });
    resolving.delete(key);
    cache.set(key, v);
    return v;
  }

  function resolve(name, scope = '') {
    if (name.startsWith('@')) {
      const k = `${scope}${name}`;
      if (bank.locals.has(k)) return bank.locals.get(k);
      if (bank.equates.has(k)) return evalEq(k, bank.equates.get(k), scope);
      throw new Error(`unknown local ${name} in ${scope}`);
    }
    if (bank.labels.has(name)) return bank.labels.get(name);
    if (bank.equates.has(name)) return evalEq(`B:${name}`, bank.equates.get(name), bank.equates.get(name).scope || '');
    if (all.includes.has(name)) return evalEq(`I:${name}`, all.includes.get(name), '');
    if (others.has(name)) return others.get(name);
    throw new Error(`unknown symbol ${name}`);
  }

  /** Where a symbol is defined: 'local', 'bank', 'include', or the other bank's id */
  function origin(name) {
    if (name.startsWith('@')) return 'local';
    if (bank.labels.has(name) || bank.equates.has(name)) return 'bank';
    if (all.includes.has(name)) return 'include';
    for (const o of ASM_BANKS) if (o !== b && all.banks[o].labels.has(name) && all.banks[o].exports.has(name)) return o;
    return null;
  }

  return { resolve, origin };
}

module.exports = { readBanks, makeResolver, evaluate, tokenize, symbolsOf, parseLine, splitComment };
