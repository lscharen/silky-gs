# Sprite and grid renderer streamlining

## Status (2026-12-07): A, 2, C committed; 1(b) and D dropped; B planned

**D, dropped (no cycle gain):** the plan's form saves the `sta sprTmp4 / stz sprTmp4+1` but makes the clip
test `and #3` on a reloaded A: net ~0.  The best encoding found (one variable: the shift 4, or the right clip
stored as 8 + n so that `ldy sprTmp4 / cpy #5 / bcs` is the clip test and `ora sprTmp4` adds the shift)
saves ~4 cycles per 8x8 sprite (~0.15M, 0.2% on the DK bench) but changes the clipped bitmap routines
(`clipBuffer` reads the count), the SPR_TALL shift (0 / 8, doubled), the non-grid `SPR_SETUP` and the shared
dispatch.  The 256 bytes of ENGINE are not needed (Zelda's ENGINE has ~10KB free).

**C, measured:** DK bench 73,245,887 -> 70,323,359 (-2.92M, -3.99%; 70,321,387 again later, stable); hashes
and end states identical.  Zelda never skips; its 202,475,493 that day did not reproduce: the same commit
gives 202,934,830 in a later session (from either tree, either image), so Zelda numbers from different
sessions are not comparable (~0.5M drift).  Compare Zelda builds only within one session.

**Zelda measurement for an 8x16 skip (2026-12-07, `%TEMP%/stepc/oamstat.js` + `analyze.js`):** over the
bench's 3,162 dirty renders, 12.03 sprites per render; unchanged in the same slot 3.98, unchanged anywhere
in the previous render's OAM 7.08 (Zelda rotates its OAM), and 6.30 that no changed sprite reaches (4-pixel
quadrants, cascade, background changes ignored: an upper bound), 2.17 of them in the HUD (y < 64).  0.44
pairs per render of such sprites overlap and swapped OAM order (priority).

**faster-sprite-marking branch (34a3a2f):** its three full-render changes are applied (`_BltSetupAlt`
restores and patches in one pass, `shadowBitmapToList` skips empty lines 16 at a time, `_BltRangeLite`
tests `joyScanArmed` / `nbgAny` before the calls): SMB 186,863,263 -> 186,424,272 (-0.23%), Zelda
202,934,830 -> 202,787,891 (-0.07%, same session), DK unchanged; hashes identical.  Its fourth change, no
sprite marks in full renders, is wrong for 8x16 since A (the full render's marks are carried) and was not
taken; for 8x8 it would still be valid (the records erase), worth ~0 on DK (few full renders).  Done
differently from the plan:
* **The scan half was not done.**  Comparing in `scanOAMSprites` costs ~23 cycles per sprite with
  interrupts off in every grid game, Zelda included (it never skips: ~1.1M lost there), against ~10-20
  saved per sprite in DK.
* **One record array instead of two.**  An unchanged sprite's record would be the same in the new array,
  so it stays where it is, and the skip disables it for the replay by turning its `jsr` into `bit abs`
  (+3: `$20` <-> `$2C`), which keeps the cell and the routine.  `gqSkipPrepare` sets the opcode of every
  record the next replay calls (unchanged: `bit`; changed and vanished: `jsr`) and remembers where the
  disabled ones end (`gqBitEnd`); `gqSkipSync` enables them before a frame without that pass (full renders,
  8x16, a scroll parity change).
* An unchanged sprite's cell comes from its record (`+1`) and only its pattern is looked up (`gqCellIdx`
  stays for changed sprites, and for unchanged ones with `SPRITE_CLIP`, whose hidden sprites' records have
  no cell).  No record is copied and no per-frame array swap or base pointers remain (`gqRecBase`,
  `gqPrevBase`, `gqRecD` gone); the record slot is a register incremented in the loop.

**1(b), dropped:** a recount showed the pre-pass removes only ~40 cycles of linkage per sprite (the DBR
switch around the mark, the `jsr`/`rts` into the draw, the `jml` patch), and every form of draw list costs
about as much to build and run (an appended code list ~45, a (Y, target) table ~47, stack threading ~28 with
reversed OAM order and stack-depth risks).  The plan's ~80-90 counted the setup values' stores and reloads,
which a list only moves.  B would need a mark-only pre-pass instead (~40 per drawn sprite).

**2, measured:** DK bench 78,467,614 -> 73,245,887 (-5.22M, -6.65%), Zelda 203,097,232 -> 203,049,785
(no skipping: unchanged within noise); hashes and end states identical.  Beyond the plan: on a frame with an
unchanged sprite every record is written before `drawSprites` (`gqSkipPrepare` for unchanged sprites, the
cascade for changed ones), so a skipped sprite costs `drawSprites` one `bmi` and every drawn one only the
setup (`gridSetupSprite8`; redrawn unchanged sprites need no marks, their quadrants are in the erase set);
the skip flag is bit 15 and is only read while `gqUnch` != 0 (the 8x8 loop's `bpl` is patched past the test
otherwise), so `gqSkipClear` and `gridRecordSprite8` are gone; `gqSkipPrepare` computes record slots from
X for unchanged sprites only (no per-sprite pointer).  With `SPRITE_CLIP` (no 8x8 game has it) the changed
and redrawn sprites are still marked in `drawSprites`.

**A, measured:** Zelda bench 207,614,027 -> 203,097,232 cycles (-4.52M, -2.18%); DK bench 78,706,369 ->
78,467,614 (-0.3%); screen hashes and end states identical in both.  ENGINE -2.1KB (the 8x16 replay routines
are gone).  **A applies to 8x16 sprites only.**  The first version carried 8x8 sprites too and made DK 46%
slower (115.0M): a drawn sprite's carried quadrants always reach it, so the skip cascade redraws an
unchanged sprite every frame and it is never skipped again; only its own record, which gqSkipPrepare makes
a no-op, keeps it out.  So 8x8 frames keep the records (now at the sprite's OAM index, without the write
pointer) and zero the cells (`gqExposeZOp` / `gqClearZOp`); the handlers are chosen once per frame from
the sprite size, and the replay runs when the previous frame's sprites were 8x8 (`gqPrevTall`).  Beyond the
plan: pad cells are dropped at the expose instead of carried, the 8x16 hidden sprites write no record, and
`gqCell` is on the direct page.  Ice Climber builds (the `GRID_UNALIGNED_Y` edge path).

The dirty (grid) renderer spends about 9 cycles on bookkeeping and cell copies for every cycle a moving
sprite spends drawing pixels (`docs/HOTPATHS.md` 2.3.7).  `NEXT_GEN_RENDERER.md` reviewed the core
operations.  This plan collects six smaller changes found by tracing what the code computes and keeps
between frames: work that is thrown away and rebuilt, the same fact kept in several places, and glue
between routines.  None of them changes the architecture.

All numbers are hand counts from the source at `3a2085d`, not measurements.  Each step is measured on its
own before the next one starts (see "Measuring").

## Who runs what

| Path | Games |
|---|---|
| Grid renderer, 8x16 sprites (`SPR_TALL`), no sprite skip | Zelda |
| Grid renderer, 8x8 sprites, `GRID_SPRITE_SKIP` (on in `ppu_grid.s` for every grid game) | BF, DK, Duck Hunt, Ice Climber (`GRID_UNALIGNED_Y`), Lights Out, MB, Tetris |
| No grid (`ENABLE_DIRTY_RENDERING 0`): `SPR_SETUP` + full renders | SMB, Excitebike, Contra, Wumpus, bench |

The skip only runs on 8x8 frames (`gqSkipPrepare` falls back to `gqSkipSync` for 8x16), so Zelda never
reaches the skip code.

## Ranking

| Rank | Change | Saves (estimate) | Games | Depends on |
|---|---|---|---|---|
| 1 | **A.** Carry the expose bits forward as next frame's erase bits; drop the records and the replay for drawn sprites | ~130 cycles per 8x16 sprite, ~100 per 8x8; Zelda ~2.5M (~1.2%) | all grid games | |
| 2 | **1(b).** Mark / setup pre-pass (DBR = K) that builds a draw list; a draw pass (DBR = $01) runs it | ~80-90 per sprite; Zelda ~2.5-3M (~1.2%) | all games (the pre-pass is `SPR_SETUP` without the grid) | |
| 3 | **B.** Erase only the quadrants under new sprites; expose the erase-only ones straight from the code field | ~48 per erase-only quadrant (+ ~55 per cell that is erase-only); game-dependent, ~0.3-1% | all grid games | 1(b) |
| 4 | **2.** Skip dedup: changed sprites marked once (not in the cascade and again in `drawSprites`); `gqSkipClear` folded into `drawSprites` | ~100-130 per changed sprite on frames with an unchanged one, + ~25 per sprite per frame | 8x8 grid games | (partly absorbed by 1(b)) |
| 5 | **C.** One copy of last frame's sprites: the changed test in the OAM scan (no `GQ_PREV_OAM`), the cell of an unchanged sprite from its old record (no `gqCellIdx`) | ~30-50 per sprite per frame, -256 bytes (+ half of `gqSC`) | 8x8 grid games | after A |
| 6 | **D.** `gqSprXS` + `gqSprXC` merged into one table | one store per sprite, -256 bytes of ENGINE | games with `SPR_PIXEL_SHIFT` and the grid | |

The estimate for Zelda assumes about 8 moving sprites in each of the bench's 3,162 dirty renders.

**Suggested order of work:** A, then 1(b), then B (it needs the pre-pass), then 2 (re-cost it after 1(b):
the pre-pass can mark changed sprites before the cascade, which removes the cascade's own marking pass),
then C, then D.  D is independent and can go in whenever ENGINE needs the room.

---

## 1. (A) Carry the expose bits forward

### Today

Every drawn sprite writes a record, `ldy #cell / jsr gqR8_n` (`gqR16_n` for 8x16), in `gridMarkSprite8/16`
(`ppu_grid_quads.s:370`, ~40 cycles).  The next frame calls the record array (`gridDrawDirty` step 1) to set
the erase bits of the old positions: dispatch plus 4 cell marks (6 for 8x16), most of them first touches
that append the cell to the list (~37 cycles each).  About 200 cycles per 8x8 sprite and 280 per 8x16,
record included.

At the end of the frame each cell's expose nibble already holds exactly that: the quadrants the sprites were
drawn into.  Only the sprite marks set expose bits (`gqMarkBg` sets erase bits only).  `gqExposeOp` then
throws it away (`lda #0 / stal gqGrid,x`, `ppu_grid_quads.s:670`).

### Change

* `gqExposeOp` stores `(cell >> 8) & GQ_ERASE` (the expose nibble moved into the erase nibble) instead of 0.
  `gqClearOp` (after a full render) does the same, so a full render also carries its sprites forward.
* A cell whose new value is not zero is appended to next frame's list **in place**: the expose pass runs
  the entries in order and next frame's entry j is never past the current entry i, so the write lands on an
  entry that has already run.  No second list and no extra ENGINE space.  `gqSwap` keeps the compacted
  length instead of emptying the list.
* Drawn sprites no longer write records.  Only skipped sprites do (`gridRecordSprite8`), as today, so a
  skipped sprite that moves next frame still erases its old position.

### The sprite skip

A union of quadrant bits can't take one sprite's quadrants back out, which is what skipping does today
(`gqSkipPrepare` turns the sprite's old record into a no-op).  With A:

* A sprite that was **drawn** last frame and is unchanged now has its old quadrants in the carried erase
  bits, so the cascade finds it "reached" and redraws it.  It is skipped from the next unchanged frame on.
* A sprite that was **skipped** last frame has a record.  Unchanged again: the record becomes a no-op (as
  today).  Changed: the record is replayed and erases it.

The cost is one extra redraw when a sprite stops moving.  Check on the DK bench that the skip rate doesn't
drop noticeably.

### Risks

* `GRID_UNALIGNED_Y` (Ice Climber): the edge rows' copies ignore the quadrant masks and sprites touching an
  edge row are never skipped (`gqEdgeLo/Hi`).  Check that carried bits on edge cells behave the same.
* The sprite-size switch (`gqPrevTall`), the scroll-parity switch without `SPR_PIXEL_SHIFT`, and the fallback
  to a full render (`gridPrepare` C = 1) all need the carried bits to be either valid or cleared.  A full
  render redraws everything, so clearing them there is always safe.
* `SPRITE_CLIP` hidden sprites (`gridRecordNone`) draw nothing, so they carry nothing; no change.

## 2. (1b) Mark pre-pass and a draw list

### Today

`drawSprites` (`ppu.s:223`) runs with DBR = $01 (compiled sprites write the shadow screen with `abs,y`), and
for each sprite calls `gridMarkSprite8/16`, which needs DBR = K for its byte tables and `gqGrid`.  Per sprite
that costs about 115 cycles of linkage:

| Overhead | Cycles |
|---|---|
| `jsr`/`rts` into the mark | 12 |
| `phx`/`phb`/`phk`/`plb` ... `plb`/`plx` | 23 |
| `sep`/`rep` around the mark | 6 |
| `jsr :blitResolvedSprite`, `jml draw_rtn2`, `rts` | 16 |
| `sprTmp1`, `sprTmp4`, `sprShift`, `gqCell`, `sprTmp2` stored by the mark, then reloaded by the dispatch | ~50 |
| `stal` the `jml` operand, then `jml` | 10 |

### Change

* **Pass 1, DBR = K, 8-bit index registers:** for each sprite, last to first: setup (SHR address, shift,
  clip), cell and pattern, marks, and the key lookup (`[sprCompTbl],y` is long, so it works from any bank).
  For a compiled hit it writes a draw-list entry: the SHR address and the routine's address
  (`ldy #scr / jml entry`, or `rtl`-threaded as in `NEXT_GEN_RENDERER.md` Part 2).  Misses, clipped and
  priority sprites get an entry that calls the slow path with the OAM index.
* **Pass 2, DBR = $01:** run the list.  Compiled sprites return to the list (patch `draw_rtn2`'s target, or
  thread through the stack with interrupts off, as the PEA field does).

Without the grid (SMB, Excitebike, Contra, Wumpus) the pre-pass is `SPR_SETUP` plus the lookup: the same
list, so those games gain the dispatch part too.

### Why it pays now

`NEXT_GEN_RENDERER.md` set this aside because most of its gain overlapped with the fused 8x16 sprites and the
setup merge.  Both are done, so the ~115 cycles above are what remains, and the pre-pass also enables B.

### Risks

* Draw order: the list must keep last-to-first order (the NES puts a lower index on top).
* The slow paths (`as_bitmap`, `as_bitmap_clip`, the shift stubs, `SprQueueShift`, which reads `sprTmp2`)
  need their inputs from the list entry or the OAM index instead of the direct page.
* `SPRITE_PRE_DRAW` (Zelda's door clipping) runs per sprite, in the pre-pass.
* If the list is threaded through the stack, interrupts must stay off while it runs, and it must stay short.

## 3. (B) Erase only what the new sprites cover

### Today

The erase pass copies every quadrant in the erase set from the PEA field into $01 (shadowing off).  The
expose pass then copies `erase | expose` onto itself with shadowing on.  A quadrant that no new sprite covers
(a sprite moved away or vanished, or a background tile changed) is copied twice, although one copy from the
code field with shadowing on gives the same screen for the same slow-side writes.  The erase pass can't tell
those quadrants apart, because the new positions are marked during `drawSprites`, after it.

### Change (after 1(b): the marks are done before the erase)

* Erase pass: copy `erase & expose` only (quadrants under new sprites).  A cell whose `erase & expose` is 0
  is skipped (its dispatch still runs, ~55 cycles, unless the list is split).
* Expose pass: `erase & ~expose` straight from the code field with shadowing on, `expose` as today.  That needs
  expose routines that take two masks: one call to the erase copy routine for the first mask, one to the
  expose copy routine for the second (no 16x16 routine sets).

### Gains

A 48-cycle fast-RAM copy per erase-only quadrant: every background tile update (scores, counters), and
sprites that move fast or vanish.  A sprite that moves a pixel or two mostly covers the same quadrants, so
slow movers gain little.  This is the "draw a changed cell once" gain of the threaded renderer in
`NEXT_GEN_RENDERER.md`, inside the current design.

### Risks

* Priority (behind the background) sprites are composited in the erased quadrants as today; nothing changes
  for them.
* `GRID_UNALIGNED_Y`: the edge copies ignore the masks.  Keep them on the current path.

## 4. (2) Skip dedup

### Today, on a frame with at least one unchanged sprite (`gqUnch` != 0)

* `gqSkipCascade` pass 1 (`ppu_grid_quads.s:966`) computes each **changed** sprite's cell (`gqCellIdx`,
  ~70) and marks its expose bits (`gqH8_n`), so the cascade can see what the new positions reach.  Then
  `drawSprites` computes the same cell and marks the same bits again (`gridMarkSprite8`): ~100-130 cycles
  per changed sprite, twice.
* `gqSkipClear` (`:1025`) is a whole pass over the OAM after `drawSprites`, only to clear the skip flags that
  `drawSprites` has just read (~25 cycles per sprite plus the call).

### Change

* A "premarked" flag in `gqSkip` for the sprites pass 1 marked: `drawSprites` does the setup and the record
  only.  With 1(b), the pre-pass marks every changed sprite before the cascade instead, and pass 1 goes away.
* Clear the skip flag in `drawSprites`' skip branch (`and #$00FF / stal gqSkip,x`, ~9 cycles per skipped
  sprite) and drop `gqSkipClear`.
* Smaller: `gqSkipPrepare` keeps the record pointer in memory (14 cycles per sprite); the 8x8 loop tests
  `gqSkip` (12 cycles per sprite) even when `gqUnch` is 0, and could pick a loop without the test.

## 5. (C) One copy of last frame's sprites

### Today, in the skip games

Last frame's sprites are kept three times:

* `GQ_PREV_OAM` (256 bytes): a copy of last frame's `OAM_COPY`, for the changed test.
* The records: the cell and the pattern routine of each old position.
* `gqSC` / `gqSI`: the cell and pattern of the unchanged sprites, recomputed by `gqCellIdx` (~70 cycles each)
  from coordinates that did not change, so they are already in the old record.

### Change

* **The changed test in the OAM scan.**  The unrolled `scanOAMSprites` has each sprite's two words in A just
  before `stal OAM_COPY,x`.  Two `cmpl OAM_COPY,x` against the old contents there (+~16 cycles per visible
  sprite, interrupts off; `GRID_SPRITE_SKIP` builds only) and a changed bit per sprite remove `GQ_PREV_OAM`,
  the compare / copy loop of `gqSkipPrepare` (~28-52 cycles per sprite) and `gqSkipSync`'s full copy on frames
  without a skip.  The entries past the new count still need invalidating, as `gqSkipPrepare`'s `:inv` loop
  does now (an entry past the old count holds a sprite from an older frame).
* **The cell of an unchanged sprite from its old record** (`+1`; making the record a no-op only changes
  `+4`).  Only the pattern byte is looked up again (~25 cycles): ~40 cycles per unchanged sprite, and the
  cell word of `gqSC` goes away.

After A, records exist only for skipped sprites, so this applies to them only.  Re-cost it then.

## 6. (D) `gqSprXS` + `gqSprXC`

The shift (`gqSprXS`: 0 / 4) and the right clip (`gqSprXC`: 1-3) never overlap: from byte 124 on, sprites are
drawn on even pixels with the shift forced to 0, and before it the clip is 0.  One table and one direct page
variable hold both.  The dispatch tests `and #3 / bne` for the clip instead of `ldy sprTmp4 / bne`.

* Saves a page of ENGINE (Data.s) and one store per sprite (`sta sprTmp4 / stz sprTmp4+1`).
* The dispatch test is ~2 cycles slower; the net is small.  Worth it for the space.

## Checked and left alone

* `GRID_CELL_SCR` / `GRID_CELL_PEA` / `GRID_CELL_EQ`: each erase / expose handler needs all three, and the
  addresses have no free bit to carry the routine set.
* The per-y and per-x tables (`gridRowLo/Hi`, `gridKCls`, `gqSprYLo/Hi`, `gridColOff`, `gridPCls`): each one
  is a single 8-bit lookup; computing the value costs more.
* The 16 quadrant patterns ({0}, {1-3}, {4}, {5-7} for k and p) are already the minimum.
* The erase / expose handlers (64 / 67 cycles per cell): the lookups are needed; a reorder to avoid the
  `tmp5` round trip comes out no cheaper.
* The per-render top level (`_SetScroll`, `gridPrepare`, `PPUCtrlDecode`, `ApplyPaletteChange`): early outs.
  The Oct 20 profile's 2.3K per dirty render for the latch and `PRE_RENDER` is now about 1.1K of OAM scan
  plus ~1K never profiled: one breakpoint profile there before starting would show whether anything else is
  there.

## Measuring

* **Zelda bench** (`docs/BENCH_ZELDA.md`; the 2026-12-04 setup in `%TEMP%/oambench`, HEAD 207.83M): 8x16, no
  skip.  Measures A, 1(b), B.
* **DK cycle bench** (`%TEMP%/dkbench/dkbench.js`, attract demo frames 300-2100): 8x8 with the skip.
  Measures A (and its effect on the skip rate), 1(b), B, 2, C, D.
* **SMB bench** (`smbbench.js`): no grid.  Measures 1(b)'s dispatch part only, and that nothing else
  regressed.
* Every step: the same screen hashes and end state as before.  `scripts/code-signature.js` to confirm that
  the routines a step doesn't mean to touch are unchanged.  Ice Climber played by hand for the
  `GRID_UNALIGNED_Y` edges.

**8x16 same-slot skip (2026-12-08, uncommitted):** every sprite now has a record (gridMarkSprite16 writes
one; gqR16_n / gqR16L_n / gqH16_n and six-cell gqX16 masks generated).  A frame of 8x16 sprites with
nothing skipped still carries its cells (gqCarried); the next frame uses the carry unless it skips, in
which case it clears the carried cells and replays the records.  Skipping needs the same sprite size as
the records (gqPrevSz) and is off on the first dirty frame after a full render (a custom renderer's
PPU_DrawScreenRange may not have shown every line).  A sprite drawn a pixel to the left (a shifted-variant
stub, SprQueueShift / SprQueueTall, or a cache-miss bitmap on an odd pixel, sprApprox) invalidates its
GQ_PREV_OAM entry, so it is redrawn next frame (this was already a latent 8x8 bug).  Per-frame cases
(sprite size, scroll parity) are chosen once per frame: separate 8x8 / 8x16 cascade loops, sprXPar set by
gqSkipPrepare, the clip path's record table patched.
Zelda 202,787,908 -> 199,126,871 (-3.66M, -1.81%; same session), 35 dense shots identical except 3100: a
transient during a room transition (the skipped minimap dot never asked for its shifted variant, so the
transition's first full render drew it from a stub, and the split renders don't show the status bar; the
old build can show the same whenever a status-bar sprite is a stub there).  DK 70,323,359 -> 70,577,809
(+0.25M: the stub invalidation, a correctness fix); hashes identical.  ENGINE $D709 -> $EC51.

