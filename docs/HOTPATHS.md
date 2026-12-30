# Hot paths

This is a tour of the code that runs every frame, with a cycle count for each step.  It is meant as a map
for optimization work: what each step costs, which paths are the common ones, and where the slow paths
are.  The hot paths have been tuned for a long time, so most of what is left is small.  When a big gain
does turn up, it has usually come from skipping work entirely, not from shaving cycles.

The document is in two parts:

1. **The NES side**: the PPU and APU register shims that the converted ROM calls.  They record the write
   and defer the work.
2. **The render**: `RenderLatch` / `RenderDraw` / `RenderScreen`, with the background (tiles) and the
   sprites in separate sections.

Counts were made by hand from the source on `main` at `6e4cc87`; the OAM scan (2.1) and the APU / IRQ
notes (1.3) were updated for `3a2085d` (PR #58), and the grid's carried erase quadrants (2.2.3, 2.3.2,
2.3.5, 2.3.7) for `plans/SPRITE_GRID_STREAMLINE_PLAN.md` step A (8x16 sprites only; Zelda 207.61M -> 203.10M, -2.17%, 2026-12-07).  Re-check them after changing a routine.
The measured totals quoted here come from the GSSquared cycle benchmarks (`docs/BENCH_ZELDA.md`, the SMB
and DK benches) and are dated.  They are calibration points for the counts, not current figures.

## How to read the counts

* Counts are 65816 CPU cycles, from the instruction timings with the register widths noted at each
  routine.  They assume an aligned direct page (DL = 0) and no page crossings in 8-bit-index tables:
  `core/Data.s` keeps those tables page-aligned for that reason.
* Counts include the call and the return (`jsr`/`rts` = 12, `jsl`/`rtl` = 14), because those are part of
  what the caller pays.
* Memory speed is **not** included.  A write with shadowing on (the expose passes, PEI slam, the PEA
  blit with shadowing on) and any I/O access (`$C0xx`, the state register, the shadow register) runs at
  the 1 MHz side's speed.  On hardware those cycles cost about 2.8x as much as the count shows.  Steps
  that are dominated by shadowed writes are marked **(shadowed)**.
* Budget: 2.8 MHz / 60 Hz = about 46,700 cycles per NES frame before RAM refresh and slow-side cycles.
  At that rate, 700 cycles a frame is 1.5% of the CPU.

Timings that come up a lot:

| Instruction | Cycles | Instruction | Cycles |
|---|---|---|---|
| `pea #imm` | 5 | `pei dp` | 6 |
| `lda abs` (8 / 16-bit) | 4 / 5 | `lda abs,x`, 16-bit A and X | 6 |
| `ldal long` / `long,x` (8 / 16) | 5 / 6 | `stal long,x` (8 / 16) | 5 / 6 |
| `sta abs,y` (8 / 16) | 5 / 6 | `lda [dp],y` (16-bit) | 7 |
| `jsr` + `rts` | 12 | `jsl` + `rtl` | 14 |
| `jmp (abs,x)` | 6 | `jml long` | 4 |
| `php` / `plp` | 3 / 4 | `rep` / `sep` | 3 |
| branch taken / not taken | 3 / 2 | `dec abs` (8-bit) | 6 |

## Where the time goes

The NES ROM runs as a task at 60 Hz, driven by the emulated VBL.  The renderer runs as fast as it can on
whatever CPU is left (`rom/rom_exec.s`, the two-task scheduler).  Every cycle saved on the NES side is a
cycle the renderer gets, 60 times a second.

Zelda benchmark profile (3,600 NES frames, `NO_INTERRUPTS`, measured 2026-10-20, total 234.61M):

| Part | Cycles | Per call |
|---|---|---|
| NES logic, including the PPU/APU shims (`NES_RenderFrame` stubbed out) | 76.55M (32.6%) | 21.3K per NES frame |
| Dirty (grid) renders, 3,162 of them | 117.5M | 37.2K each: `gridDrawDirty` 34.2K, latch + `PRE_RENDER` 2.3K |
| Split renders (scrolling room transitions), 376 | 30.9M | 82K each, 71% of it the blit + PEI slam |
| Full renders, 61 | 9.65M | 158K each |

Later totals: Zelda 221.20M (2026-11-11), SMB 190.31M for frames 300-2100 (2026-10-27).  The 2026-12-04
benches (a rebuilt setup with a different Zelda save, so not comparable with the earlier ones): Zelda
207.83M, SMB 186.99M, with the unrolled OAM scan.

---

# Part 1: The NES side

The converted ROM replaces every PPU or APU register access with a `jsr` to a shim of the same size:
`sta $2007` becomes `jsr STA_2007`.  The shims are in `rom/rom_inject.s`, which is copied into every NES ROM
bank at the same address, so the call is always a short `jsr` within the bank.  The PPU state they use
(`ppuaddr`, `ppuincr`, `w_bit`, `ppuctrl`, `at_count`, ...) is in `ppu/ppu_reg_vars.s`, in the base ROM bank.
The NES task always runs with DBR set to that bank, so the shims reach the state with absolute addressing.
`ppu_reg_vars.s` explains the reason: a `jsr`/`rts` pair instead of `jsr`/`jsl`/`rtl`/`rts` saves 14 cycles
per call.

Every shim keeps A, X, Y and P, as the real store would.  That is where much of their overhead goes:
`php`/`plp` costs 7 cycles and `pha`/`phx` with their pulls cost 14 more.

The rule on this side: **record, don't render.**  A shim stores the value and sets a flag or queues an
index.  Everything else waits for the render.

## 1.1 The simple registers

| Shim | Common path | Cycles | Notes |
|---|---|---|---|
| `STA_2000` PPUCTRL | value unchanged | 26 | Changed: about 45.  Only the VRAM increment (`ppuincr`) is resolved here, because the next `$2007` needs it right away.  The pattern tables are decoded once per render (`PPUCtrlDecode`). |
| `STA_2001` PPUMASK | | 16 | `sta ppumask` / `rts` |
| `LDA_2002` PPUSTATUS | VBL flag clear | 23 | Flag set: 30.  Resets `w_bit`. |
| `STA_2005` PPUSCROLL | first / second write | 35 / 34 | X goes in the high byte, Y in the low byte. |
| `STA_2006` PPUADDR | first / second write | 35 / 34 | Same layout as `$2005` |
| `STA_4014` OAM DMA | `DIRECT_OAM_READ` | 26 | Every port sets `DIRECT_OAM_READ`, so the DMA does nothing (`jsl PPUDMA_WRITE` / `rtl`).  The OAM is read from NES RAM when the render latches it (2.1).  Duck Hunt's Zapper copies the page (`Mouse_OamDma`). |

The `$2005` / `$2006` write toggle:

```asm
STA_2005                        ; jsr: 6
        php                     ; 3
        bit  w_bit              ; 4   0 = the first write is next, $FF = the second
        bmi  :second            ; 2 / 3
        sta  ppuscroll+1        ; 4   the first write: X
        dec  w_bit              ; 6
        plp                     ; 4
        rts                     ; 6   = 35
:second sta  ppuscroll          ; 4   the second: Y
        stz  w_bit              ; 4
        plp
        rts                     ;     = 34
```

There is little left to cut here.  `bit` sets N from bit 7 of `w_bit` whatever A holds, so the shim needs
no `pha`.

## 1.2 PPUDATA (`$2007`): nametable writes

`$2007` is the busiest shim: a screen redraw is hundreds of writes in a row.  `STA_2007` advances
`ppuaddr`, sorts the address by range, and handles the nametable case inline:

```asm
STA_2007                                ; mx %11.  jsr: 6
        php                             ; 3
        pha                             ; 3
        phx                             ; 3
        rep  #$31                       ; 3
        lda  ppuaddr                    ; 5
        tax                             ; 2
        adc  ppuincr                    ; 5
        sta  ppuaddr                    ; 5
        cpx  #$2000                     ; 3   (CHR-RAM games test the pattern tables here)
        bcc  :done                      ; 2
        cpx  #$3000                     ; 3
        bcc  :in_nt                     ; 3
        ...
:in_nt  txa                             ; 2
        andl MirrorMaskLong             ; 6   the logical address to its CIRAM address
        cmp  #$0800                     ; 3
        bcc  *+5                        ; 3   (CIRAM page 1: 2 + eor #$0C00 3)
        eor  #$0C00
        tax                             ; 2
        sep  #$20                       ; 3
        lda  2,s                        ; 4   the ROM's A
        cmpl PPU_CIRAM,x                ; 5
        beq  :done                      ; 2   unchanged byte: nothing to record
        stal PPU_CIRAM,x                ; 5
        jsl  ntmWriteTail               ; 8
        bra  :done                      ; 3
:done   sep  #$30                       ; 3
        plx                             ; 4
        pla                             ; 4
        plp                             ; 4
        rts                             ; 6
```

`ntmWriteTail` (`ppu/ppu_queues.s`) records the changed byte in the current shadow buffer.  For a tile,
it sets the tile's bit in its attribute group's 16-bit mask and queues the group the first time:

```asm
ntmB0   stal  PPU_MEM+NTM_SB0,x         ; 5   the byte, for the render that reads this buffer
        ldal  T2BIT,x                   ; 5
        beq   ntmB0Attr                 ; 2   (attribute bytes have no tile bit)
        xba                             ; 3
        ldal  T2IDX,x                   ; 5   group index * 2 (+1 for the high half)
        sep   #$10                      ; 3
        tax                             ; 2
        xba                             ; 3
        oral  NTM_MASK0,x               ; 5   add the tile's bit to the group's mask
        stal  NTM_MASK0,x               ; 5
        ldal  NTM_FLAG0,x               ; 5
        bpl   ntmB0Tile                 ; 2   first write to the group: queue it (out of line)
        rtl                             ; 6   = 51
```

| Case | Cycles |
|---|---|
| Byte unchanged (`cmpl` / `beq`) | 98 |
| Tile changed, its group already queued | 164 |
| Tile changed, first write to its group (`ntmB0Tile` appends to `at_list`) | about 206 |
| Attribute byte changed (`ntmB0Attr`) | about 185-205 |

Notes:

* The unchanged-byte test is the most important early exit.  Many games rewrite whole rows or the whole
  screen with mostly the same tiles, and an unchanged byte costs nothing at render time.
* `ntmWriteTail` has one copy per buffer with fixed operands.  `PPUFreezeNametableUpdates` switches
  buffers by patching its first word into `bra ntmB1`, so the write path never tests which buffer is
  current.
* The ROM's Y is never touched.  X is reused as an 8-bit index because the ROM's X is already on the
  stack.

**Slow paths in `$2007`:**

* **Palette RAM** (`$3F00`-`$3FFF`): if the value changed, `jsl PPUDATA_WRITE_PAL` (`ppu/ppu_regs.s`).  The
  usual write (colors 1-3 of a group, not a `[direct]` cell) only sets `ppuPalDirty`, with long
  addressing and no bank change: **149** cycles (unchanged: 94).  Color 0 and the `[direct]` cells go
  through the palette dispatch table (`ppuPaletteDispatch`) with a bank change and a `jsr (abs,x)`.  The
  real palette work is done once per render by the game's `PRE_RENDER` (`ApplyPaletteChange`), never per
  write.
* **CHR-RAM** (`HAS_CHR_RAM`, below `$2000`): store the byte into `PPU_MEM`, then compute the tile index
  (4 shifts) and test its `ChrRamDirty` byte.  15 of a tile's 16 writes stop there.  The first write
  calls `PPUDATA_WRITE_CHR`, which queues a recompile stub for the background form (`ChrQueueBg`) and
  drops the tile's compiled sprites (`DropTileSprites`: 8 or 16 long stores).
* **Reads** (`LDA_2007`) emulate the read buffer: CIRAM through the mirror mask, CHR from `PPU_MEM`, and
  palette RAM directly.  They are rare outside title screens (SMB, Ice Climber).

## 1.3 The APU registers

The APU channel state is in `apu/apu.s`, and the shims write it with long addressing.  The DOC is
updated later, by the timer interrupt.

| Shim | Cycles | What it does |
|---|---|---|
| `STA_4000`, `STA_4002`, `STA_4008`, ... | 17 | `stal` field / `rts` |
| `STX_` / `STY_` variants (`STX_APU`) | 33 | There is no long `stx`/`sty`: `php`/`pha`/`txa`/`stal`/`pla`/`plp` |
| `STA_4001` / `STA_4005` (sweep) | 38 | The field, plus the reload flag (`SET_RELOAD`) |
| `STA_4003` / `$4007` / `$400B` / `$400F`, channel enabled | about 83 | Period high bits, then the length counter from `LengthTable` (`LOAD_LENGTH`) and the start flag |
| `STA_4000_X` / `_Y` (indexed) | about 61 | `jmp (apu_write_tbl,x)` to the plain shim, then back through a pushed return address |
| `STA_4015` | about 50-100 | Clears length counters for disabled channels; the DMC bit may `jsl APU_DMC_STATUS` |

Where the APU's time really goes is the consumer, not these shims.  The DOC timer interrupt runs
`APU_timer_tick` (`irqHook` -> `irqDocTimer` in `rom/rom_exec.s`), up to 240 times a second.  Measured on
2026-10-25: through the firmware a tick cost 6,768 cycles, of which the APU handler was 825.  With
`irqHook`'s fast path it costs about 1,050 cycles.  At 240 Hz that is about 4,200 cycles per NES frame
(9% of the budget).  At 60 Hz it is about 1,050.  The VBL fast path (`irqHook` taking the VBL itself
instead of the firmware) saves only about 1.1K cycles per frame.

Two smaller changes from PR #58 (2026-12-04), not measured separately:

* `apu_clock` clocks the four length counters with an inlined macro (`CLOCK_LENGTH`) instead of a
  `jsr clock_length` per channel, with absolute addresses instead of `abs,x`.  That saves about 14 cycles
  per channel (the `ldx`, `jsr` and `rts`), 56 per tick that has a half-frame clock: once a frame at
  60 Hz, twice at 120 or 240 Hz.
* For a VBL, `irqHook` now puts a second hardware frame, for `irqPost`, under the interrupt's own frame
  instead of saving the interrupted code's PC, P and PBR in `irqSave*`.  `irqPost` then finds that frame
  already on the stack, so it no longer pushes it back from the saved copies (about 50 cycles a VBL).
  `schedTask` and `irqPost` read the interrupted PBR from the stack (`IRQ_POST_PBR`).

## 1.4 What's left on the NES side

* NES logic plus the shims was 21.3K cycles per NES frame in Zelda (2026-10-20), about 45% of the budget.
  The shims are a small part of that.  A hundred changed nametable bytes is about 16K, but that only
  happens on frames that redraw the screen.
* The per-write overhead is mostly the cost of keeping registers (`php`/`pha`/`phx` and their pulls,
  about 21 cycles).  A shim that may clobber a register would need a proof that the ROM doesn't rely on it
  at that call site.  That proof has to come from the converter (the per-game `tools/convert.js` and `verify.js` of Duck
  Hunt and Tengen Tetris).
* The bigger gains on this side have come from the ROM's own per-frame code (unrolled sprite loops in SMB
  and Excitebike; `rom_inject.s`'s support area below `$8000`).  Contra's ROM speedups were tried on
  2026-10-24, saved only 1.4% and changed the demo, so they were reverted.

---

# Part 2: The render

`NES_RenderFrame` (`rom/scaffold.s`) is the GS task's frame:

```
NES_RenderFrame
  jsl RenderLatch       interrupts off: freeze the queues, latch PPUCTRL / scroll / PPUMASK, scan the OAM
  PRE_RENDER            the game's hook (palette detection: ApplyPaletteChange)
  jsl RenderDraw
        PPUFlushQueuesAlt     changed tiles -> the PEA field (and the grid's metatile list)
        RefreshPPUTiles       only when the background pattern table changed
        [CUSTOM_RENDER_SCREEN_ADDR]   the game's own renderer, if it draws this render (C = 1)
        RenderScreen
              _SetScroll
              still, cell-aligned background?  gridPrepare (C = 0) -> gridDrawDirty    (the dirty renderer)
              otherwise                         drawScreenRange                         (a full render)
  POST_RENDER
```

The background and the sprites share these stages, so the costs are split below by what is drawn: 2.1
latch, 2.2 background, 2.3 sprites.

## 2.1 Latch (`RenderLatch`, `ppu/ppu_frame.s`)

Interrupts are off for the whole latch, so it must be short.  Apart from the OAM scan it is a few hundred
cycles: `PPUFreezeNametableUpdates` (about 40: copy `at_count`, patch one word), `PPUCtrlDecode`, the
PPUMASK enable bits, and the optional scroll / control locks.

**`scanOAMSprites`** (`ppu/ppu_sprites.s`) reads the OAM entries straight from NES RAM
(`DIRECT_OAM_READ`), with 8-bit registers and DBR set to the ROM bank, in a single pass.  The pass is
fully unrolled over the game's range (`OAM_START_INDEX` to `OAM_END_INDEX - 1`), so each entry is tested at
its own fixed address, with no loop counter.  Each test is a table lookup: `y_exclude` covers the vertical
range and the hidden sprites, and the optional `tile_exclude` filters by tile.  A sprite that passes is
copied at once (4 bytes, Y + 1) to `OAM_COPY,x` (page-aligned in `core/Data.s`), where X is the next free
entry.  At the end, X is `spriteCount`:

```asm
; one entry (no tile filter), mx %11, DBR = ROM bank, X = next OAM_COPY offset, C = 0
        ldy:  DIRECT_OAM_READ+]k            ; 4   Y coordinate
        lda   y_exclude,y                   ; 4
        bne   *+25                          ; 3   rejected: 11 cycles
        rep   #$20                          ; 3
        lda:  DIRECT_OAM_READ+]k            ; 5   Y coordinate and tile
        inc                                 ; 2   + 1 for the PPU's one-line delay
        stal  OAM_COPY,x                    ; 6
        lda:  DIRECT_OAM_READ+2+]k          ; 5   attributes and X coordinate
        stal  OAM_COPY+2,x                  ; 6
        sep   #$20                          ; 3
        txa                                 ; 2
        adc   #4                            ; 2
        tax                                 ; 2   passes: 46 cycles
```

| | Cycles |
|---|---|
| Hidden entry (`y_exclude`) | 11 |
| Entry rejected by `tile_exclude` | 21 |
| Visible sprite | 46 (56 with the tile filter) |
| 64 entries, S visible, no tile filter | about 750 + 35 x S (about 1.1K for 10 sprites) |

This replaced a two-pass scan (a 4x unrolled filter that pushed the indices of the sprites that passed,
then a copy loop that pulled them: about 900 + 49 x S).  Measured on 2026-12-04 (`unrolled-oam-scan`, PR
#58): Zelda 208.997M -> 207.832M (-0.56%), SMB 187.955M -> 186.988M (-0.51%), every screen hash the same.
The price is code size: about 31 bytes per entry, 39 with the tile filter (about 2-2.5KB of ENGINE for 64
entries; Zelda's ENGINE grew 2.4KB).

The bitmap of lines with sprites, which only a full render needs, is not built here.
`ensureShadowBitmap` builds it from `OAM_COPY` when it is first asked for (about 40 cycles per sprite).

## 2.2 Background and tiles

### 2.2.1 The PEA field and compiled tiles

The background is a **code field**: two banks of 240 rows (`TemplateLiteBank1/2.s`, built from
`TemplateLite.Macs.s`).  Each row is a pair of pages with 64 `pea` instructions per page.  The operands of
the `pea`s are the final IIgs pixels.  Drawing a background tile means patching 16 operands, and blitting
a line means running its 64 `pea`s with the stack pointed at the screen.

Tiles are compiled once (`core/tiles/CompileTile.s`; NROM games compile all 512 at start-up).  A compiled
tile is straight-line code that loads each distinct word through the palette's swizzle table and stores
it into every operand that has it.  Word 0 is left in A for the caller to store:

```asm
; one compiled tile (128-byte slot), DBR = code field bank, X = the tile's address in the code field
        ldy  #$1234              ; 3   a distinct word value
        lda  [ActivePtr],y       ; 7   -> its pixels in this palette (swizzle table)
        sta  $0001,x             ; 6   each word with that value
        sta  $0004+_LINE_SPAN,x  ; 6
        stz  $0001+_LINE_SPAN,x  ; 6   a zero word
        ...
        ldy  #value0 / lda [ActivePtr],y     ; word 0's value last
        rtl                      ; 6
; the caller (CALL_COMPILED_TILE, ppu/ppu_macros.s):
        jsl  $000000             ; 8   patched by SET_COMPILED_TILE
        sta: $0004,x             ; 6   word 0
```

Tile body cost: 15 stores x 6 + 10 per distinct non-zero value + call, return and word 0 (20).

| Tile | Cycles (body + call) |
|---|---|
| Blank (all words 0) | 3 + 90 + 20 = 113 |
| Typical, about 4 distinct values | about 150 |
| Worst case, 16 distinct values | 270 |

**`DrawPPUTile`** (`ppu/ppu_attributes.s`) draws one tile.  It checks that no exits are patched under it
(`stkAnyPatched`), patches the `jsl`, sets `ActivePtr` from the tile's palette (`ATTR_SHADOW`), loads the
tile's code field bank and address (`TILE_BANK`, `TILE_ADDR_HI/LO`), and calls it.  The overhead is about
114 cycles, so a typical tile costs **about 260**.

**`RefreshMetatile`** (`ppu/ppu_metatiles.s`) draws the 4 tiles of a metatile in one pass.  The palette and
the bank are set once, the second row's address is pushed while the first row is drawn, and the next
tile's address is X - 6.  That brings it to about **190 per tile** (about 750 per metatile).

Slow path: **CHR-RAM** tiles that the game rewrote get a stub in their compiled slot (`ChrInstallStubs`).
The first call recompiles the tile (`BgTileFault`, `ChrRecompileBg`), so the draw itself never tests a
dirty flag.

### 2.2.2 Applying the queued tile writes (`PPUFlushQueuesAlt`)

The flush walks the frozen buffer's `at_list`, one entry per attribute group (4x4 tiles) written since the
last render.  For each group it:

1. reads and clears the group's tile mask and flags (about 60 cycles),
2. if the attribute byte was written, XORs it against the last applied value and expands the palette
   change to whole metatiles (`AttrExpand`, about 60 more),
3. draws one metatile (nibble) at a time.  A nibble with all 4 tiles set copies the written bytes into
   `TILE_SHADOW` (about 43 per tile) and calls `RefreshMetatile` (or `SyncPPUMetatile` when the palette
   changed).  A partial nibble dispatches on the nibble (`jsr (ntmPartTbl,x)`) to a routine that copies
   and draws only those tiles with `DrawPPUTile`.

With the grid renderer on, every drawn metatile or partial nibble is also appended to `gmtList`, so the
grid exposes those cells (2.2.3).  More than `GRID_MAX_METATILES` (64) of them sets `gmtOverflow`, and the
render becomes a full one.

Cost: about 150 per group, plus about 230 per tile written (copy + draw).  A single changed tile (a score
digit) is about 400-500 cycles before the grid erases and exposes its cell.  A whole-screen redraw is
960 tiles plus 64 attribute bytes, more than 200K cycles, and is followed by a full render.  Tile writes
are already reduced to changed bytes (1.2) and each group is drawn once per render, so the flush is cheap
in steady play.

### 2.2.3 The dirty renderer: erase and expose (`ppu/ppu_grid.s`, `ppu_grid_quads.s`, `ppu_grid_marks.s`)

When the background did not scroll and is cell-aligned (`gridPrepare`), only the cells that changed are
redrawn.  The playfield is a grid of 8x8 cells that match the nametable tiles.  Each cell is split into 4
quadrants (4 lines x 1 word).  The cell state is a word with an **erase** nibble and an **expose** nibble.
The lists are code: each touched cell appends a `ldy #cell` / `jsr gqCellOp` entry to `gqCode`, and a pass
patches `gqCellOp`'s `jmp` to its handler, puts an `rts` after the last entry and calls the array.

`gridDrawDirty`, in order:

| Step | What | Cost |
|---|---|---|
| 0 | `_PEAFieldStable`; `gqSkipPrepare` (2.3.5) | about 50; about 40-60 per sprite |
| 1 | 8x8 sprites: replay last frame's sprite records into the erase nibbles (`gqR8_n`).  8x16 sprites: nothing, step 5 carried them | about 90 per 4-cell 8x8 sprite (+20 per cell not yet listed); 0 for 8x16 |
| 2 | Mark the cells of the redrawn tiles from `gmtList` (`gqMarkCiram`) | about 80 per tile |
| 3 | **Erase** (shadowing off): copy each erase quadrant from the code field to the shadow screen | 64 per cell + 48 per quadrant |
| 4 | Draw the sprites (2.3), which mark the expose nibbles | see 2.3 |
| 5 | **Expose** (shadowing on): copy the erase and expose quadrants onto themselves, so they reach `$E1`; 8x16 sprites: the cell's expose quadrants become its erase quadrants for the next frame, and a cell with any stays on the list (compacted in place; pad cells are dropped); 8x8 sprites: the cell is cleared (the records erase them) | 67 per cell (8x8) or 75 (8x16) + 48 per quadrant **(shadowed)**, + about 20 per cell kept (8x16) |
| 6 | `gqSwap` | about 60 |

The `pea` operands in the code field are the background pixels, so **erasing a cell is a copy from the
code field**.  There is no saved-under buffer.  The erase routine for a full cell (`gridQE1_15`) falls
through the quadrants, each 4 x (`ldal` 6 + `sta` 6):

```asm
gqEraseOp                                   ; Y = cell, DBR = $01.  Entry: ldy #cell 3 + jsr 6 + jmp 3
        tyx                                 ; 2
        ldal  gqGrid,x                      ; 6
        and   #GQ_ERASE                     ; 3   erase quadrants * 2
        oral  PPU_MEM+GRID_CELL_EQ,x        ; 6   + the routine set of the cell's code field bank
        tax                                 ; 2
        ldal  gridEQTbl,x                   ; 6
        stal  :pp+1                         ; 6
        tyx                                 ; 2
        ldal  PPU_MEM+GRID_CELL_SCR,x       ; 6
        tay                                 ; 2   Y = the SHR address
        ldal  PPU_MEM+GRID_CELL_PEA,x       ; 6
        tax                                 ; 2   X = the code field address
:pp     jmp   $0000                         ; 3   = 64 with the entry

gridQE1_15                                  ; one word: 12 cycles, 4 per quadrant
        ldal  {4*_LINE_SPAN}+1,x            ; 6   the pea operand
        sta:  {4*SHR_LINE_WIDTH}+2,y        ; 6   the shadow screen ($01, shadowing off)
        ...
        rts
```

The expose routines (`gridQX15` etc.) are `lda: n,y` / `sta: n,y` pairs with DBR = $01: reading and
writing back the same word with shadowing on copies it to the screen.

| Cell | Erase | Expose |
|---|---|---|
| 1 quadrant | 118 | 121 |
| Whole cell (4 quadrants) | 262 | 265 |

A moving 8x8 sprite that is not on the 4-pixel quadrant grid covers 9 quadrants in 4 cells.  Its old
position costs about 670 to erase and, with the new position, about 700 to expose, which is more than the
sprite's draw (2.3).

**Fallbacks to a full render** (`gridPrepare` C = 1): background off, `gmtOverflow`, a horizontal scroll that
is not a multiple of 8 pixels, a vertical one that is not (unless `GRID_UNALIGNED_Y`, Ice Climber), and any
scroll change or forced refresh (`DIRTY_BIT_BG0_*`).  A new scroll position or mirroring mode also
rebuilds the cell tables (`gridBuildTable`, a few thousand cycles, once per position).

### 2.2.4 The full render (`drawScreenRange`, `core/blitter/*`)

Used when the background scrolled, for refreshes, and by the games without dirty rendering (SMB,
Excitebike, Contra, Wumpus):

```
drawScreenRange
  _BltSetupAlt          patch the lines' entries / exits for this scroll (only what changed: stkKey*)
  shadowBitmapToList    the lines with sprites as [top, bottom) runs
  _ShadowOff
  drawShadowList        blit the sprite lines into $01 (not visible)
  drawSprites           draw the sprites on top
  _ShadowOn
  exposeShadowListRange blit the other lines with shadowing on, PEI slam the sprite lines
  gridEndFull           (grid builds) clear the cells, rotate the sprite records
```

**The PEA blit** (`_BltRangeLite`): the stack is pointed at the right edge of the screen line, and the line's
`pea`s push its 64 words.  Lines chain through `jmp`s, and only the last line's exit is patched to return.

```asm
; one row of the code field (TemplateLite.Macs.s), 8-bit A, V = mirroring
        ldx   #0000                 ; 3   the line's right edge in the shadow screen (patched)
        txs                         ; 2
        brl   first_pea             ; 4   (odd alignment: ldx #edge / lda: P0,x / pha / brl instead)
        ...
        pea   $0000                 ; 5   x 64: the background pixels
        ...
exit    pea   <saved>               ; 5   the left edge word that the BRA replaced
        jmp   next_row+$11          ; 3
```

| Step | Cycles |
|---|---|
| PEA line (64 x 5 + entry and exit) | about 340 (**shadowed** when shadowing is on) |
| PEI slam line (`_PEISlam`: 64 x `pei` 6, direct page = the line's page) | about 390 **(shadowed)** |
| `_BltRangeLite` call (find, patch and restore the exit, switch the stack and bank) | about 150 |
| `_BltSetupAlt` per line patched (unrolled store lists: the save slot, the exit BRA, alignment, entry) | about 12-30 |

A line without sprites is blitted once with shadowing on, for about 340.  A line with sprites is blitted
with shadowing off, drawn over, then PEI slammed: about 730 plus the sprite drawing.  A 200-line screen
is about 70K cycles of blit before sprites.  The measured full render was 158K, and the split renders
were 82K, 71% of it blit and PEI (Zelda, 2026-10-20).  That is close to the hardware limit, because every
pixel byte is one shadowed write.  The memory write speed sets the floor, not the instruction count.

Measured line counts are small: SMB averages about 23 sprite lines per frame, Zelda about 18.  That is why
the segmented sprite-line renderer (plans/SEGMENTED_SPRITE_LINES_PLAN.md) was slower than the PEI slam
when it was tried on 2026-10-08 (Zelda +1.26M, SMB +6.2M).  The slam is already 6 cycles per word, and
patching the PEA field per band cost more than it saved.

## 2.3 Sprites

`drawSprites` (`ppu/ppu.s`) draws `OAM_COPY` from the last sprite to the first (the NES puts a lower index
on top), with DBR = $01 so that compiled sprites write the shadow screen with `abs,y`.  X holds the OAM
offset for the whole loop: compiled sprites use only Y.  There are two loops, 8x8 and 8x16.

### 2.3.1 The per-sprite dispatch (8x8, compiled-sprite hit)

```asm
:oam_loop_8x8                               ; 16-bit, DBR = $01, X = OAM offset
        ldal  gqSkip,x                      ; 6   (grid) unchanged and unreached: only record it
        cmp   #$0100                        ; 3
        bcc   :draw8                        ; 3
:draw8  SPRITE_PRE_DRAW 8                   ;     the game's hook (usually empty)
        jsr   gridMarkSprite8               ;     set up (as SPR_SETUP) and mark the cells: 2.3.2
        ldal  OAM_COPY+1,x                  ; 6   tile and attributes
        sta   sprTmp2                       ; 4
        jsr   :blitResolvedSprite           ; 6
        ...
:blitResolvedSprite
        ldy  sprTmp4                        ; 4   clipped on the right?
        bne  as_bitmap_clip                 ; 2
        bit  #$2000                         ; 3   behind the background?
        bne  as_bitmap                      ; 2
        and  #$C3FF                         ; 3   key = palette | tile | vflip ...
        asl                                 ; 2
        adc  #0                             ; 3
        asl                                 ; 2   ... C = hflip
        tay                                 ; 2
        lda  [sprCompTbl],y                 ; 7   the slot's bank:page, 0 = not compiled
        beq  sprCacheMiss                   ; 2
        bcc  *+5                            ; 3   (hflip: 2 + ora #SPR_FLIP_PAGE 3)
        ora  #SPR_FLIP_PAGE
        ora  sprShift                       ; 4   the variant shifted by a pixel (odd x)
        stal csd+2                          ; 6
        ldy  sprTmp1                        ; 4   the SHR address
csd     jml  $000000                        ; 4   -> the compiled sprite, which ends with jml draw_rtn2 (4)
draw_rtn2
        rts                                 ; 6
:next8  dex / dex / dex / dex               ; 8
        bpl  :oam_loop_8x8                  ; 3
```

The dispatch costs **about 100 cycles per sprite**, without the setup / mark and the sprite's code.  A hit
changes nothing in the cache: slots are replaced in the order they were compiled (FIFO).  The LRU update
that used to run on every hit was removed for that reason.

### 2.3.2 Setup and grid marks (`gridMarkSprite8` / `16`)

In grid builds the setup (the SHR address `sprTmp1`, `sprShift`, the right clip `sprTmp4`) and the marking
share one routine and its 8-bit table lookups by OAM x and y:

* setup from `gqSprYLo/Hi`, `gqSprXS`, `gqSprXC`: about 40
* cell index and quadrant pattern from `gridRowLo/Hi + gridColOff`, `gridKCls | gridPCls`: about 37
* entry and bank switch: about 30
* 8x8 only: record `ldy #cell` / `jsr gqR8_n` at the sprite's OAM index for the next frame's replay: about 50
* then `jmp (gqM8Tbl,x)` to the mark routine for the pattern, with the masks as immediates: 17 per cell
  already listed, about 47 for a cell's first touch, + 15 to return

| Sprite (8x16: subtract about 50, no record) | Cycles |
|---|---|
| Aligned to its cell (1 cell) | about 190 |
| Unaligned (4 cells, already listed by the replay or the carry) | about 245 |
| Unaligned, 4 new cells | about 365 |

Without the grid (`SPR_SETUP`, a macro) the setup alone is about 60-90.

### 2.3.3 Compiled sprite code

`core/sprites/CompileSprites.s` compiles each (tile, palette, vertical flip) with its pixels already
swizzled, in up to 4 variants (as is, horizontally flipped, and, with `SPR_PIXEL_SHIFT`, both shifted one
pixel).  Fully transparent words emit no code:

```asm
        lda  $0000,y          ; 6   a word with transparent pixels
        and  #mask            ; 3
        ora  #pixels          ; 3
        sta  $0000,y          ; 6   = 18
        lda  #pixels          ; 3   opaque words, one load per distinct value
        sta  $0002,y          ; 6   each
        sep  #$20             ;     (words with one transparent byte: 8-bit ops, when that is cheaper)
        ...
        jml  draw_rtn2        ; 4
```

An 8x8 sprite is 16 words, usually about half of them masked and the rest opaque or empty: **about 180
cycles** (measured: 362 for an 8x16 sprite).  A shifted variant has 24 words (48 for a whole 8x16), so it
costs about a third more.

### 2.3.4 8x16 sprites

* `SPR_TALL` (Zelda, Contra): the whole 8x16 sprite is one compiled routine, with its key in
  `SPR16_COMP_TBL`: one lookup and one call, as for an 8x8 sprite.
* Without it, the halves are two 8x8 compiled sprites: two lookups, and the top half's `rts` goes to
  `sprTramp`, which moves Y down 8 lines and `jml`s to the bottom half.

Measured per 8x16 sprite in Zelda before `SPR_TALL` (2026-10-20): 903 cycles in total.  The compiled code
was 362, `gridMarkSprite16` 210, the two lookups and dispatches 104, `SPR_SETUP` 93, the prelude 60, and
38 between the halves.  `SPR_TALL` removed one lookup and the trampoline, and later work merged the setup
into the mark.

### 2.3.5 Unchanged sprites (`GRID_SPRITE_SKIP`, 8x8 only)

`gqSkipPrepare` compares each sprite's 4 OAM bytes with last frame's (`GQ_PREV_OAM`, two 16-bit compares).
An unchanged sprite keeps its record, disabled for the replay (`jsr` -> `bit abs`; one record array, the
cell read back from it), and is not redrawn, unless something being
redrawn reaches it (`gqSkipCascade`, repeated until nothing more joins).  On a frame with an unchanged
sprite, every sprite's record is written before `drawSprites` (unchanged ones by `gqSkipPrepare`, changed
ones by the cascade, which marks them too), so `drawSprites` skips a sprite with one flag test (bit 15 of
`gqSkip`) and only sets the others up (`gridSetupSprite8`), without marking.  A skipped sprite costs about
70 (compare, cell from its record, pattern lookup, the opcode, the flag test) instead of about 2K for the draw, the erase and the expose.
On other frames the 8x8 loop's `bpl` is patched past the flag test.  Skipping is off while sprites are 8x16
(or were last frame), and, without `SPR_PIXEL_SHIFT`, when the scroll's parity changed.

### 2.3.6 Slow paths

| Path | When | Cost |
|---|---|---|
| **Cache miss** (`sprCacheMiss`) | The key has no compiled sprite | Queues the key (up to `SPR_COMPILE_PER_RENDER` = 2 per render) and draws from the bitmap: about 720 |
| **Bitmap draw** (`as_bitmap` -> `drawProcs`) | Misses; priority-behind sprites (`bit #$2000`) | 16 words x about 39 (`ldy` tile data, `lda` mask, `andl` screen, `ora [ActivePtr],y`, `stal`) + about 100 setup: about 720, 4x a compiled hit |
| **Clipped** (`as_bitmap_clip`) | Right edge (`sprTmp4`), or `sprClipTop` (Zelda's doors) | The clipped bitmap routines, slower still |
| **Shift stub** | Odd x, shifted pair not compiled yet | The stub `jsl SprQueueShift`, then draws the plain variant a pixel to the left (this render only) |
| **CHR-RAM** (`sprChrCheck`) | Bitmap paths only | Tests `ChrRamDirty`; a dirty tile is reconverted (`FastROMMaskedTileToLookup`) |
| **`SprCacheService`** | After `drawSprites` | Compiles the queued keys: the cost is spread over renders by the quota |
| **`SprCacheFlush`** | The sprite swizzle tables changed | Drops every compiled sprite |

Hit rates measured on 2026-10-08: Zelda 98.3% (68 evictions over the bench), SMB 98.25% (no evictions).
The slow paths matter for sprites behind the background and at the right edge more than for misses.

### 2.3.7 One 8x8 sprite in a dirty frame

| Step | Cycles |
|---|---|
| Replay of its old record (8x8), or the carry of its quadrants (8x16) | about 90, or about 20 per cell kept |
| Erase of its old cells (9 quadrants, 4 cells) | about 670 |
| Dispatch | about 100 |
| Setup and mark | about 245 |
| Compiled code | about 180 |
| Expose of old and new quadrants | about 700 **(shadowed)** |
| **Total, moving** | **about 2,000** |
| Total, unchanged and skipped | about 60 |

Moving the pixels is only about a tenth of the cost of a moving sprite.  Most of it is copying cells:
erasing the old position and exposing both.  Ten moving sprites are about 20K, which is about half of
Zelda's measured 34K `gridDrawDirty`.

---

# Summary: where to look

| Step | Count | Note |
|---|---|---|
| `$2005` / `$2006` write | 34-35 | Little left to cut |
| `$2007` nametable write, unchanged / changed | 98 / 164 | Recording only |
| APU register store | 17-83 | The DOC tick is about 1,050 per tick (measured) |
| OAM scan | about 750 + 35 per sprite | Interrupts off; fully unrolled |
| Tile write applied (copy + draw) | about 230 | + cell erase / expose in the grid |
| Grid cell erase / expose | 64 / 67 + 48 per quadrant | Expose is shadowed |
| Sprite dispatch (hit) | about 100 | |
| Sprite setup + marks | 190-365 | |
| Compiled 8x8 sprite | about 180 | |
| Bitmap sprite (miss, priority) | about 720 | |
| PEA line / PEI line | about 340 / 390 | Shadowed: limited by memory speed |

Points for optimization work:

* **Full and split renders** are bound by shadowed writes: one per pixel byte.  Instruction-level work
  there can't go far.  The remaining idea on the list is a segmented PEA field for scrolling games.  The
  segmented sprite lines were measured and were slower (2.2.4).
* **Dirty renders** spend most of their cycles copying cells, not drawing.  The biggest lever is copying
  fewer quadrants: tighter masks, more sprites skipped as unchanged (8x16 sprites are never skipped
  today), and avoiding an erase and an expose of the same quadrant when a sprite moves within it.
* **Per-sprite overhead** (dispatch + marks, about 350) is twice the compiled code.  Earlier gains came from
  merging steps (`SPR_SETUP` into the marks, `SPR_TALL`, FIFO instead of LRU) rather than tightening them.
* **The NES side** pays about 21 cycles of register saving per shim.  Changes to the ROM's own per-frame
  code have given more.
* Tried and not kept: the segmented sprite lines (slower); 8-bit stores for a shifted sprite's last
  column (saved 88K draw cycles but cost more in compiles, on 2026-10-08); Contra ROM speedups (1.4%,
  changed the demo); the IRQ VBL fast path (kept, but only about 1.1K a frame).

To measure a change, use the Zelda benchmark (`docs/BENCH_ZELDA.md`) or the SMB / DK cycle benches.  Each
`gs2` breakpoint stop adds about 1,005 cycles to the count, so subtract it when sampling with breakpoints.
`scripts/code-signature.js` shows that a refactor left the instruction streams of the hot routines
unchanged.
