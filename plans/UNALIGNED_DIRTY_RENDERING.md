# Unaligned vertical dirty rendering (grid pinned to the nametable)

Status: in implementation (2026-10-27). Based on reading `src/ppu/ppu_grid.s`, `ppu_grid_quads.s`,
`ppu_grid_marks.s`, `scripts/gen-grid-marks.js`, `ppu_frame.s`, `ppu_nametable2.s`, `ppu_sprites.s` and
`core/blitter/BlitterLite.s`, plus GSSquared measurements of Ice Climber (2026-10-27).

## Scope

| Part | Applies to |
|---|---|
| Separable `gridBuildTable` rebuild, static `GRID_CELL_SCR`, tile-to-cell maps in `gridCiramToCell` | every game with `ENABLE_DIRTY_RENDERING` (pure win, no flag) |
| Unaligned vertical offset `j` and the edge rows | games with `GRID_UNALIGNED_Y equ 1` in `Config.s` (Ice Climber first) |
| Unaligned horizontal offset | deferred (see "Later: horizontal offsets") |

Candidates for `GRID_UNALIGNED_Y` beyond Ice Climber: Contra has vertical levels, but it currently builds with
`ENABLE_DIRTY_RENDERING equ 0` (and `SPR_TALL equ 1`, `SPR_PIXEL_SHIFT equ 0`), so enabling dirty rendering
there is a separate step to evaluate first.

## Motivation

Ice Climber runs with `ENABLE_DIRTY_RENDERING = 1` but is slow in gameplay (not on the title screen or the
level intro). Inspected live in GSSquared (engine bank 5, IIgs direct page at `$0800`):

- `RenderScreen` passes its first checks (`DirtyBits` = 0, `disableDirtyRendering` = 0) and calls `gridPrepare`.
- `gridPrepare` requires `(StartY + y_offset) & 7 == 0`. In steady gameplay `_ppuscroll_y` and `StartY` stay at
  1 and `y_offset` is 24, so 25 & 7 = 1: it returns C = 1 and `drawScreenRange` (a full render) runs.
  `gridDrawDirty` is never reached.
- The scroll moves by 2 or 4 per step in `rom.s` from values such as `$9F`, so resting positions are arbitrary.
  The title screen scrolls at 0 and renders dirty.

## Requirement

The grid stays pinned to the nametable tile grid: one cell = one tile, so one tile copied from the PEA field
fills exactly one tile on screen. That is what keeps the erase/expose routines, the quadrant masks and the
generated mark routines simple and fast. The screen grid follows the nametable; the sprites and the edge rows
adapt. Two things are needed:

1. Compensate for the relative position of the two grids: `j = (StartY + y_offset) & 7`, applied as an
   adjustment to values the code already calculates.
2. Draw the edge tiles: always a full 8x8 PEA tile as the source, of which only the last `8 - j` lines (top
   edge) or the first `j` lines (bottom edge) are copied.

The unaligned part is behind a `GRID_UNALIGNED_Y` flag in `Config.s` (every game defines it), so games
without it keep their hot paths unchanged (`scripts/code-signature.js` to confirm). The separable rebuild is
not flagged.

## Geometry

`alignedTop = StartY + y_offset - j`. Cell row `r` is tile row `r` counted from `alignedTop`, at screen line
`8r - j`.

| Row | Content |
|---|---|
| 0 | lines `j..7` of a tile (top edge, only when `j != 0`) |
| 1 - 24 | whole tiles |
| 25 | lines `0..j-1` of a tile (bottom edge, only when `j != 0`; a pad row when `j = 0`) |

`GQ_ROWS` grows by 1: 30 rows x 66 bytes = 1980 bytes, still under the 2 KB spacing of `GRID_CELL_SCR` /
`GRID_CELL_PEA` / `GRID_CELL_EQ` ($B000 / $B800 / $C000).

A tile never straddles a code field bank (a bank is 120 lines = 15 tile rows), so each cell keeps a single
`TILE_BANK`. There is no seam handling.

## 1. The offset `j`

### Sprites: patch the table bases, do not rebuild the tables

With the grid pinned to tiles, the new row / line class of a sprite is the old table read at `y + j`:
`gridRowLo`, `gridRowHi` and `gridKCls` never change, only their base address shifts.

- `gqInitTables` stays a one-time build. The only change is the row clamp: `GRID_ROWS + 1` instead of
  `GRID_ROWS` (26 real rows; row 25 is a pad cell when `j = 0`, so its marks are ignored as today).
- When `j` changes, patch the operands of the 9 sites `lda gridRowLo,x` / `gridRowHi,x` / `gridKCls,x`
  (3 each in `gridMarkSprite8`, `gridMarkSprite16` and `gqCellIdx`) to `table + j`. No cycles are added to
  the hot path.
- The reads stay in the page: `y_exclude` keeps OAM y at most `Y_KEEP_MAX` (215 for Ice Climber, 222 at most),
  so `y + j <= 229` and the page-aligned tables in `core/Data.s` are not crossed.
- Where: `gridSetPhase`, called from `_UpdateScrollStart` (`core/blitter/BlitterLite.s`) in the branch that
  stores a changed `StartY`, the only place `StartY` changes after start-up. That covers every renderer,
  including the games' custom render screens (`NES_SetScroll`). `j` changes only with the scroll, which always
  means a full render, and full renders record sprites too, so the patch must land before their
  `drawSprites`. Frames with an unchanged `StartY` never run it.
- `gqSprYLo/Hi` (the SHR address the sprite is drawn at) is screen-based and does not change.

### Background: `alignedTop` replaces `StartY + y_offset`

- `gridCiramToCell`: see "Tile to cell maps" below; the edge rows fall out of the maps.
- `gridBuildTable`: see "gridBuildTable" below.
- `gridPrepare`: drop the `StartY` alignment test, keep the `StartX` one.

## 2. Edge tiles

### Copy routines

The existing copy routines can't be entered mid-way for this: they are quadrant-major chains (mask 15 = BR
lines 4-7, then BL, TR, TL, with tails shared by mask). Only `j = 4` maps onto existing routines (masks 12 and 3).

The generator (`scripts/gen-grid-marks.js`, with its `copySet` / `block` helpers) emits two line-major unrolled
sequences per pass, each copying both words of every line:

- **Forward** (lines 0 to 7), entered at line `j`: the top edge, lines `j..7`.
- **Reverse** (lines 7 to 0), entered at line `j - 1`: the bottom edge, lines `0..j-1`.

Each entry runs to the end of its sequence, so the entries share their suffix. Both take the tile-line-0
addresses as their bases (X = PEA, Y = SHR of tile line 0, which for the top row is `base - j*160`), so the
existing `ldal bank:L*_LINE_SPAN+off,x` / `sta: L*SHR_LINE_WIDTH+off,y` operands work unchanged, and no
invisible line is ever written (above the playfield is ordinary bank $01 RAM; below it are the SCBs at
`$019D00`).

Passes: erase bank 1, erase bank 2, expose = 6 sequences of 16 load/store pairs, about 700 bytes, about 20
lines of generator JS. The erase sequences' bank bytes go into `gqEBSites1/2` like the existing ones.

### Dispatch (no cost for interior cells)

- **Erase:** 4 new `GRID_CELL_EQ` classes, (top, bottom) x (code field bank 1, 2): EQ = 96 + 64 * side +
  32 * bank. Each has 16 `gridEQTbl` entries: entry 0 is `rts`, entries 1-15 a stub that clears bit 0 of Y
  (see expose) and jumps into the sequence. The stub's `jmp` operand is re-patched by `gridBuildTable` when
  `j` changes (from generated entry tables), so `j` is not part of the class. `gridEQTbl` grows by 128 bytes.
  (A class per (side, bank, `j`), 28 classes, would have been about 900 bytes more; the ENGINE segment is near
  61 KB raw in most games.)
- **Expose:** with the flag, pad cells' `GRID_CELL_SCR` is 1 instead of 0, and edge cells get `addr | 1`
  (a cell's SHR address is always even, `x_offset` being even). `gqExposeOp`'s `beq :out` becomes
  `bit #$0001 / bne :special` (+3 cycles per exposed cell, flag only); the special path returns for a pad,
  or clears bit 0 and dispatches an edge through `gridXETbl` (indexed by EQ / 16) to one of two patched
  stubs (top, bottom). Bit 15 can't be the flag: the shadow screen spans $2000-$9CFF, so every cell from
  about screen line 154 down has an address >= $8000 (the first implementation did this, and the bottom
  ~40 lines were never exposed in Ice Climber).
- An edge cell copy ignores the mask and moves the whole visible part (at most 7 lines x 2 words), which is
  less work than a full interior cell.

### Over-erase and the sprite skip

Because the edge copy ignores the mask, an unchanged (skipped) sprite in another quadrant of an edge cell would
be wiped and not redrawn. Rule: a sprite whose cell touches an edge row is treated as changed.

- In `gqSkipPrepare`, compare the cell index `Y` (already computed by `gqCellIdx`) against two limits set by
  `gridBuildTable`; with `j = 0` the limits never match. About 10 cycles per unchanged sprite.
- Then every pixel of an edge cell is either background (restored from the PEA field) or belongs to a sprite
  that is redrawn. Over-exposing is safe: the shadow screen equals the screen outside the cells changed this
  frame (the grid invariant).
- The skip cascade never sees an edge-touching sprite and stays unchanged. 8x16 sprites are never skipped anyway.

## gridBuildTable

### What it does today

It fills three per-cell tables in `PPU_MEM`, one word per cell of the padded grid (32 x 25 visible cells),
read only by the erase / expose passes:

| Table | Contents | Depends on the scroll |
|---|---|---|
| `GRID_CELL_SCR` ($B000) | SHR address of the cell | no (recomputed on every build anyway) |
| `GRID_CELL_PEA` ($B800) | code field address of the tile in the cell | yes, through which tile is shown |
| `GRID_CELL_EQ` ($C000) | erase routine set (code field bank, or pad) | as `PEA` |

Per cell: the SHR address from `Mul160Tbl`, the virtual line `(cellY + y_offset + StartY) mod MaxY` and byte
column `(cellX + StartX) mod width` (subtract loops), a mirroring branch to form the CIRAM index, and reads of
`TILE_ADDR_LO/HI` and `TILE_BANK`.

It is lazy: `gridPrepare` compares `StartX` / `StartY` / `BltMirrorP` with `gridKeyX/Y/M` (initially $FFFF) and
rebuilds only on a difference, and `gridPrepare` runs only on frames that may render dirty. So a game that
never scrolls builds once (plus once per mirroring change), and a scrolling game rebuilds on the first dirty
frame after the scroll changed, which today requires the scroll to stop cell-aligned. With unaligned support
every scroll stop rebuilds, so its cost matters.

### Measured

Ice Climber title screen (horizontal mirroring, `StartX` = `StartY` = 0), GSSquared, exec breakpoints at entry
(`$45FA`) and the single exit `rts` (`$4707`):

| Run | Cycles |
|---|---|
| First build, interrupts enabled | 236,686 |
| Forced rebuild (`gridKeyX` := $FFFF), interrupts masked | **202,425** (about 253 per cell) |

About 72 ms at 2.8 MHz, 4-5 VBLs. The 34K difference is interrupt handling (VBL and DOC).

### Separable rebuild (all games)

`TILE_ADDR` / `TILE_BANK` are static per CIRAM tile (`_InitCIRAMTileMapping`, `ppu_nametable2.s`; the code
field is 1:1 with CIRAM: page 1 is the odd 256-byte half of the same line). A tile's code field address is
`(BTableLow[row * 8] & $FF00) + Col2CodeOffset[col] + _PEA_OFFSET + page * $100`, and its bank is
`BTableHigh[row * 8]`: a row part plus a column part, the bank from the row only. So, with the parts read
from `TILE_ADDR` itself (`ROWPEA[r]` = the address of column 0 of the row, `COLPEA[c]` = the address of the
column in row 0 minus that of tile 0):

- `PEA(r, c) = ROWPEA[r] + COLPEA[c]`, `EQ(r, c) = ROWEQ[r]` (plus the edge classes on rows 0 and 25).
- `ROWPEA` / `ROWEQ`: 26 entries from `alignedTop`; `COLPEA`: 32 entries from `StartX`. Each map is filled
  by a straight walk from the scroll origin, so every wrap case (page boundaries, and a page wrapping on itself
  along the non-mirroring axis) comes out the same way, with no mod arithmetic.
- Keep the per-cell tables (the hot path stays one indexed load per value) and rebuild them with one add per
  cell: `lda COLPEA,y / adc ROWPEA / stal PEA,x / lda ROWEQ / stal EQ,x`, about 30 cycles a cell, an estimated
  25K cycles per build instead of 202K.
- `GRID_CELL_SCR` is built once at start-up (`gqInitTables`). With the flag it is `SCR0 - j*160` (plus the
  bit 0 flags of the edge and pad cells) and `gridBuildTable` rewrites it only when `j` differs from the `j`
  it was last built for. That is lazy on purpose: only the dirty frames' erase / expose read it, while the
  sprite tables (above) must follow `j` on every frame that draws sprites.

The alternative, computing `PEA` in `gqEraseOp` from the cell's row and column, costs about 20 cycles per
erased cell on every frame; a game that never scrolls would pay that forever to save one build. Rejected.

## Tile to cell maps (`gridCiramToCell`)

The same decomposition, in the other direction:

- `ROWMAP`: up to 60 entries (tile row including its page, `ciram & CIRAMRowMask`): the padded cell-row offset
  (row x 66), or an invisible flag (bit 15).
- `COLMAP`: up to 64 entries (tile column including its page, `ciram & CIRAMColMask`, compressed): the cell
  column offset (x 2), or the flag.
- Cell = `ROWMAP[row] + COLMAP[col]`, then a sign test. Rebuilt with the per-cell tables (at most 124 entries,
  a few thousand cycles). The partly visible edge rows and `alignedTop` fall out of how `ROWMAP` is filled.

`CIRAMRowMask` / `CIRAMColMask` already exist (`ppu_init.s`: H = $7E0 / $01F, V = $3E0 / $41F).

Today's `gridCiramToCell` is about 180 cycles per call on the visible path (static count: two mod loops, the
mirroring branch, the `* 66` shifts; not measured, because Ice Climber's title screen has no background
updates in dirty frames and its gameplay frames are all full renders). With the maps it is an estimated 50-60
cycles. It runs once per tile of each metatile in `gmtList` (up to 64 metatiles x 4 tiles per dirty frame).

A metatile's four tiles share two rows and two columns, so `gqMarkCiram`'s loop over `gmtList` could look up
`ROWMAP[r]`, `ROWMAP[r+1]`, `COLMAP[c]`, `COLMAP[c+1]` once and add them, instead of four conversions.
Deferred: with the maps a conversion is already cheap, and this is a separate change to measure.

## Other tables: full grid vs rows and columns

| Table | Kind | Verdict |
|---|---|---|
| `gqGrid` | per-cell state (erase / expose quadrant masks) | must stay per cell: it is state, not a function of the scroll |
| `GRID_CELL_SCR` / `PEA` / `EQ` | per-cell caches read by the erase / expose passes | keep per cell for the hot path (one indexed load beats extracting row and column from a padded index); build them from row / column parts as above |
| `gridRowLo/Hi`, `gridKCls` (by OAM y), `gridColOff`, `gridPCls` (by OAM x) | axis tables | already decomposed; `j` is a base offset |
| `gqSprYLo/Hi`, `gqSprXC/XS` | axis tables | already decomposed; screen-based, unchanged |
| `gqCode` (cell list), `gqRec` (sprite records), `gmtList` | per-frame lists | not tables of the grid |
| `GQ_PREV_OAM`, `gqSC` / `gqSI` / `gqSkip` | per sprite | not tables of the grid |
| generated dispatch tables | per mask / pattern | constant |

So the only full-grid tables of the scroll are the three `GRID_CELL_*` caches. The gains that offset the new
work therefore come from building them (202K to about 25K per scroll stop) and from tile-to-cell conversion
(about 180 to 50-60 cycles per background tile, and fewer lookups per metatile), not from the erase / expose
path, which stays as it is.

## Cost summary

Added:

- Hot path: about 10 cycles per unchanged sprite in `gqSkipPrepare` (with the flag only). Edge dispatch adds
  nothing for interior cells; an edge cell copies at most 14 words.
- Per scroll change (full-render frames only): the 9-operand patch when `j` changes.
- Per scroll stop: the maps and the separable per-cell rebuild, an estimated 30K cycles.
- Code: about 120-150 lines of assembly, about 40 lines of generator JS; with the flag, about 1 KB of new
  generated code and tables (the edge sequences, their stubs and entry tables, 4 `gridEQTbl` classes).

Saved:

- Per scroll stop: about 170K cycles versus today's measured 202K build (today this only happens on aligned
  stops; with the feature, on every stop).
- Per dirty frame with background updates: about 120 cycles per tile in `gridCiramToCell`, more for metatiles.
- `GRID_CELL_SCR` is no longer recomputed on every build.

Main risks: the edge dispatch and the skip rule.

## Verification

Emulator only (there is no test harness for the grid):

- sprites straddling rows 0 and 25 at every `j`, including unchanged (skipped) sprites next to edge-touching ones
- background and attribute changes in the edge rows
- `j` going from non-zero back to 0 (row 25 must return to pad)
- both mirroring modes, and a scroll that wraps a page on itself (non-mirroring axis)
- `gridBuildTable` cycles before and after (exec breakpoints at entry and exit, interrupts masked, rebuild forced
  by writing $FFFF to `gridKeyX`)
- Zelda and SMB unchanged under `code-signature`; SMB / Zelda cycle benches for the shared changes (separable
  rebuild, tile-to-cell maps)

## Superseded conclusions of the first version of this plan

- Rebuilding the sprite tables when `j` changes: unnecessary, the base offset does it.
- Option 1, clipped routines per `(j, mask)` (about 12 KB): wrong premise, edge cells need not honour masks.
- Option 2, about 42 routines plus mask widening in the skip cascade: 6 sequences, and the edge-touching
  sprites rule replaces the widening.
- Option 3, a full-render fallback near the edges: unnecessary.
- Horizontal scroll "impossible": wrong once the grid is pinned (a tile's words are copied intact to a shifted
  screen address; 16-bit stores to odd addresses are legal). Possible later, with byte-granular edge columns
  and the sprite x parity; out of scope here.

## Later: horizontal offsets

The goal is that any scrolling game can render dirty while its screen is still, whatever the scroll. The same
approach extends to `i = StartX & 3` (IIgs bytes, 2-pixel steps): the grid follows the nametable horizontally,
cell column `c` is at screen byte `4c - i`, a tile's two words are copied intact to that (possibly odd) address
(16-bit stores to odd addresses are legal), the column part of the maps and of `COLPEA` already follows `StartX`,
and sprites get the matching x adjustment (`gridColOff` / `gridPCls` base offset, plus the `SPR_PIXEL_SHIFT = 0`
parity rules). The new part is the edge columns: 1-3 bytes of a tile per line on the left and right, which
needs byte-granular copies (8-bit stores) rather than the word sequences of the edge rows. Deferred.

## Open questions

1. Do other single-bank games scroll vertically to unaligned positions (to judge the flag's reach)?
2. Contra: evaluate enabling dirty rendering (`SPR_TALL`, `SPR_PIXEL_SHIFT = 0`) before `GRID_UNALIGNED_Y`.
