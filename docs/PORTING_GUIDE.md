# Porting Guide

A companion to `CLAUDE.md`.  `CLAUDE.md` describes the runtime (the engine, the segments, the hooks, the
palette pipeline); this guide is the *process* of porting a game onto it, with the lessons from the ports.
The worked example is Final Fantasy (`src/games/ff1`), an MMC1 game with 16 PRG banks, CHR-RAM and
battery-backed RAM.  Tengen Tetris (`src/games/tg-tetris`) and Duck Hunt (`src/games/duckhunt`) are the
small NROM / CNROM examples of the same approach; Zelda and Contra are the older multi-bank ports.

## The process

1. **Get a disassembly that rebuilds the original ROM** and put it in `src/games/<game>/src` (as cloned,
   untouched).  Build it as it is and check the PRG-ROM's CRC32 against the original's.  This is the
   reference for everything after it.
2. **Convert it to Merlin32 without any shims** ("plain") and assemble it: it must give the same bytes.
   Only then is the converter trusted to read the source correctly.
3. **Convert it with the shims** (the register hooks, the bank-aware reads, the hand patches) and check
   the assembled banks against the plain ones: every byte outside the shims must still be the original.
4. **Write the game's files**: a minimal `Main.s`, `Config.s`, `Hooks.s`, `PPU.s`, `Stack.s`, the link
   file, the palettes, `build.js`, and an `npm run build:<game>` script.
5. **Run it** and fix what's left: the hand patches (reset, NMI, VBlank waits, controller), then the
   rendering (splits, palettes, the visible window).
6. **Game-specific optimizations**: hot loops that go through slow shims, the NES code's own busy waits.

Steps 1-3 run on every build (`build.js`), so a converter change can't silently break the layout.

## Converting the source: keep the ROM layout

Every converted port keeps every byte of the ROM at its NES address.  A shim has the size of the code it
replaces (a 3-byte `jsr` for a 3-byte `sta $2007`, padded with NOPs when the original was longer), and
anything bigger is a `jsr` into the support area below `$8000`.  Why:

- Disassemblies have data that points into itself (pointer tables at the start of a text block,
  addresses into the middle of a `.incbin`); moving code would break them silently.
- `tools/verify.js` can then check the whole bank: outside the recorded shims (`tools/shims.json`) the
  assembled bytes must be the original's.  That turns a whole class of converter bugs into build errors.

### Reading a ca65 disassembly (FF1)

- Hand-written ca65 source has no addresses.  Assemble it with ca65's listing (`ca65 -l`): it gives each
  line of the bank's own source with its segment offset (level 1; included files are level 2).  Take the
  bytes from the assembled bank image, from the line's address to the next line that emits something.
- The listing shows at most 4 bytes per line and puts the rest on **continuation lines** that have bytes
  but no source.  Skip them, or every `.incbin` gets cut into 4-byte pieces.
- The last line of a segment can carry a **stale address** (FF1's `.WORD OnIRQ`): take the end of the last
  data line from the segment's end, not from the next listing line.
- **Labels are local to their bank** unless `.export`ed: two banks can both have a `MultiplyXA`.  Resolve
  references to other banks only through their exports.  In Merlin32 a segment holds its own bank, the
  fixed bank and the other banks' exports, so a switched bank's label is renamed (`Name_0B`) when the fixed
  bank has one of the same name, or when it isn't exported and another bank exports that name.
- Cheap locals (`@name`) are scoped between normal labels, exactly like Merlin32's `:name`.  Equates can be
  defined with a cheap local too (`__Nasir_CRC_High_Byte = @NasirCRCHighByte+2`): evaluate them in the
  scope where they are defined.  Unnamed labels (`:`, `:+`, `:-`) become `:uXXXX` locals.
- Merlin32 evaluates expressions left to right, with no precedence.  Write an operand with the source's
  symbols only when it is a chain of `+`/`-` (and `<`/`>` in an immediate) that Merlin32 evaluates to the
  same value; otherwise write the value and keep the source in the comment.
- Equates: zero page values must be written with 2 digits (`$78`), or Merlin32 sizes `lda zp` as absolute.
  When the original used absolute addressing for a zero page address, write `lda:`.  Put a space between a
  long name and `equ` (`name equ`), or Merlin32 reads `nameequ` as one token.
- Macros in the source (FF1's `LDABRA`) are listed as one line with all their bytes: expand them by hand
  in the converter.

## The memory model for bank-switched games

The IIgs has no way to map memory into another bank's window, and copying a 16KB bank at every switch is
far too slow (FF1 switches several times per frame for its music).  So (`rom/rom_inject.s`, the MMC1 shim):

- **Every PRG bank is its own IIgs bank** (a segment), with the PRG bank at `$8000` and a copy of the
  fixed bank at `$C000`.  The segments are consecutive and in order: bank `n` is `ROMBase + n`.
- **Only ROMBase loads the shared code** (the support area and the fixed bank).  The other segments `put` the
  same files in `dum` sections (labels, no bytes), and `ReplicateROMBanks` (`rom/rom_banks.s`), called first
  thing in `Main.s`, copies the code into them.  The shared code must not refer to its own bank with a long
  address, and a `dum` can't end at `$10000` (FF1: `ROM_BASE_BANK` leaves the IRQ vector out of the dums).
  `scripts/check-shared-rom.js` checks it at every build.
- **The first one (ROMBase) is also the RAM**: the NES RAM at `$0000-$07FF` (the zero page and the stack
  are the NES task's direct page and stack, in bank `$00`), and the cartridge RAM at `$6000-$7FFF`.  The NES
  code always runs with DBR = ROMBase.
- **The bank switch jumps**: the MMC1 PRG register shim goes (`rtl`) to the same address in the new bank, and
  every bank has the shims, the helpers and the fixed bank at the same addresses.  So K is always the
  selected bank, and the code at `$8000-$BFFF` that runs is the right one.
- **Reads of `$8000-$BFFF` go through a helper** that sets DBR = K for the one instruction (through DBR
  they would read bank `$00`'s copy).  Reads of the fixed bank and the RAM are fine as they are.
- The MMC1 control register write sets the mirroring (`STA_MMC1_REG0`).

### Shims a bank-switched game needs (the converter does them all)

| Original | Problem | Shim |
|---|---|---|
| `lda/sta $2000-$2007, $4000-$4017` | PPU / APU registers | `jsr` the `rom_inject.s` hook; `stx`/`sty`/`ldx`/`ldy` without a hook get a wrapper around the `STA_`/`LDA_` one |
| `sta $8000-$FFFF` | MMC1 registers | `jsr STA_MMC1_REGn` (n from address bits 13-14) |
| `lda tbl,x` with `tbl` in `$8000-$BFFF` | DBR is bank `$00` | `jsr` a helper: `phk / plb / lda tbl,x`, then restore DBR = ROMBase keeping the flags |
| `lda (ptr),y` | the pointer can point anywhere | a helper that checks the pointer's high byte: `$80-$BF` with DBR = K, `$00-$01` from the direct page, the rest through DBR |
| `lda $00xx` (absolute) | the zero page is the direct page, in bank `$00` | `lda $xx` + NOP; `abs,Y` (no `dp,Y` for most ops) through a helper |
| `jmp (ptr)` | the 65816 reads the pointer from bank `$00` | a helper that copies the pointer into its own `jmp` |

`(dp),Y` loads are 2 bytes and a `jsr` is 3, so the helper also does the instruction after the load
(copied, or its hook called), or the one before it.  When the next one is a branch, the helper does the
branch, and when it is taken it rewrites its own return address on the stack (`sta 2,s` / `sta 3,s`) to
the branch's target.  Neither can absorb an instruction that has a label on it (or on a line between): a
branch to it would land inside the `jsr`.  Nor a stack instruction (`pha`, `php`, `pla`, `plp`, `tsx`):
inside the helper, the helper's own return address is on top of the stack, so a copied `pha` makes its
`rts` return one byte off (FF1's battle stat swap, `lda (ob),y / pha / ...`, crashed this way; it got a
hand patch that does the whole swap).  `(dp,X)` loads after `ldx #$00` are handled as `(dp),Y` with
Y = 0.

`(dp),Y` stores are left alone: a game writes through pointers to RAM.  Look for pointers to `$2007` or
`$40xx` though (Duck Hunt writes the APU through one).

### Helpers' placement

- The fixed bank's helpers (and the hook wrappers, and `support.s`) are in every segment at the same
  address, right after `rom_inject.s`: the fixed bank calls them with `jsr` from whichever bank is
  selected.  A switched bank's own helpers follow, in that bank only.
- A helper is outside the routine it came from, so its operands can't use the routine's local labels:
  write them without locals (values).
- Scratch bytes for the helpers live in bank `$00` below the support area (FF1: `$0800-$0802`): the NES
  code runs with DBR = ROMBase, so `sta $0800` reaches them from any bank.

## Hand patches

These come back in every port; check each one against the disassembly's own code.

- **Reset**: drop `sei` (the NES task runs with interrupts on), the PPU warm-up VBlank waits, `txs` (the
  runtime owns the stack).  Keep the mapper writes: the hooks handle them.
- **The NMI**: the runtime calls the NMI vector with `jsl` once per frame, from the scheduler (`yield`), so
  the handler must end with `rtl`.
- **Waiting for the frame**: every busy wait for the NMI (a flag loop, or FF1's "enable NMI and spin
  forever" — its NMI handler drops the RTI frame and returns from the wait) becomes a `jsl yield`.  The
  runtime only runs frames while PPUCTRL has the NMI bit set, so set it (`jsr STA_2000`) before yielding.
- **The stack pointer**: the NES stack is the page after the NES zero page in bank `$00` (`nesStackTop`),
  not page `$01`.  In native mode with 8-bit X, `txs` sets S = `$00xx`, on the system's direct page, and
  the next `rts` that crosses it goes wild.  Every `txs` needs a patch that keeps S's high byte (FF1 resets
  its stack with `ldx #$FF / txs` at the start of the game and of the overworld loop, and its WARP spell
  drops three `jsr`s by adding 6 to S); the converter refuses an unpatched `txs`.  `tsx` is fine: it gives
  the low byte, as the game expects.
- **Self-checks**: a game that checksums its own code (FF1's `AssertNasirCRC`, which reads one of its
  pointers out of an instruction's operand) fails once the shims change those bytes, and some crash on
  purpose then.  Skip the check, or feed it the original value.
- **The controller**: the `$4016` hooks don't emulate the serial read.  Replace the read loop with
  `jsl NES_ReadJoy` (X = the port): its byte has the bits in the order of the usual 8 `ROL`s (A in bit 7).
  Find *every* read loop (grep the converted banks for `LDA_4016`): FF1 has one for the maps and menus and
  two more of its own in the battle banks, which shift with `ROR` (A ends in bit 0), so their helper
  reverses the byte.
- **Raster effects**: timed loops that change the scroll or PPUMASK mid-frame need a custom render (see
  `CLAUDE.md`, "Custom render screen").  Record the split's state on the NES side; never read live NES RAM
  in the renderer.  The pattern (Zelda's room transitions, FF1's dialogue box): patch the timed code into a
  `jsr` that stores the split in MAIN variables (and drop the mid-frame PPUCTRL write, so a render can't
  latch it); latch them in the scroll lock (`CUSTOM_PPU_SCROLL_LOCK`, interrupts off, with the PPU
  registers); draw with `NES_SetScroll` + `PPU_DrawScreenRange`, which draws only the given lines and
  leaves the rest of the screen as it is.  Both nametables are in the code field, so "the other nametable"
  is just another scroll position.  When the screen is still under the effect, draw only what changed and
  return `DIRTY_BIT_BG0_REFRESH`, so the engine redraws everything once the effect is over.
  - Keep a recorded split for the whole NES frame, and drop it only when a frame ends without one: a
    render can happen at any point of the frame.
  - Sprites drawn into lines you then stop redrawing stay there: if the game changes sprites under the
    effect (FF1 puts the sprites under the dialogue box behind the background as it grows), redraw the
    whole band while it changes.
  - For a game that turns the background off for part of the screen (FF1's map wipe), draw those lines
    blank with `PPU_SetBackground` (A = 0) before `PPU_DrawScreenRange`, and turn it back on after.
  - If you drop the game's mid-frame PPUMASK writes, write the value the visible part has once: the palette
    code only applies a palette while the background is on, and the band would be drawn with the old
    palette's colors.
  - Mark where an effect *starts* on the NES side (FF1: `StartScreenWipe`), not only its frames: a wipe that
    opens right after one closed looks, frame by frame, like the same wipe going on (a 1-line band inside a
    5-line one), and drawing only its edges leaves the old picture in the middle.
  - An effect followed by loading without frames leaves whatever the renderer last drew on the screen, and the
    next effect starts before the renderer has drawn the new screen into the PEA field.  Make the ROM wait:
    FF1's `WipeSync_GS` (support.s) sets a new request number and yields frames until a render that *latched* it
    (the scroll lock) has finished; a render that started earlier doesn't have the last tile writes.  Yield through
    `WaitForVBlank_GS`: the runtime only runs frames while PPUCTRL has the NMI bit set, so a bare `jsl yield`
    with it clear hangs.

## Testing

- Disk images: add the game to `build-single.bat` (`npm run build-image:<game>` makes `emu/<App>.2mg` and the
  bootable `emu/<App>-boot.2mg`).  The builds compact the load file, so even FF1 (16 PRG banks, ~345KB) fits
  an 800KB disk with the boot files.  Boot it in GSSquared through `gs2-mcp` (`launch` with the `.gs2` config and
  `-ds7d1=<image>`), at `speed = "ludicrous"`.
- Look at the screen without screenshots: pause, read the SHR memory (`$E12000-$E19FFF`: pixels, SCBs at
  `+$7D00`, palettes at `+$7E00`) and convert it to a PNG.
- `nesFrameCount` (rom/rom_exec.s) counts the NES frames, `frameCount` the renders this second: read them
  to see whether the NES side is running and how fast the renderer is.
- Keys go in through `tap_key` (SDL scancodes: Return 40, arrows 79-82); hold them for a few tenths of a
  second, a render is ~100ms.  The A and B buttons are the push buttons (`$C061` / `$C062`), which GSSquared
  takes from the host's real modifier keys: injected key events can't press them.  FF1's `Main.s` has a
  `TestJoyOr` byte that `ReadJoy_GS` ORs into the pad; the harness writes it (`write_mem`).
- Crashes: an exec breakpoint on the BRK handler (`$00:C071`) stops on the first BRK; `get_trace` then
  has the last instructions (oldest first).  Look for the `rts` that went wrong, and where its return
  address came from: a helper's unbalanced stack, a `txs`, a game's own deliberate crash.
- The game's palette RAM is at `PPU_MEM+$3F00` (the PPURAM segment, the bank after the PRG banks): read it
  on each kind of screen to write the palette files.

## Final Fantasy notes

- Source: https://github.com/Entroper/FF1Disassembly (Disch's disassembly; ca65 2.10 and ld65 included).
  `tools/asis.js` builds it in `build/ff1-asis` and checks PRG CRC32 `$CEBD2A31`; `tools/plain.js` checks
  the plain conversion, `tools/convert.js` makes the port's source, `tools/verify.js` checks the result.
  `npm run build:ff1` runs them all.
- 16 PRG banks; banks `$00`, `$02-$08`, `$0A` are data only (`dat/`), `$01`, `$09`, `$0B-$0E` code and data,
  `$0F` fixed.  Bank `$0F` can also be selected at `$8000` (its image is in `dat/bank_0F.bin`).
- 1346 shims: 651 register, 24 MMC1, 303 switched-bank reads, 313 `(dp),Y` loads, 35 zero page, 11
  `jmp (ind)`, and the hand patches (reset, NMI, `WaitForVBlank`, `ReadJoypadData`).
- The cartridge RAM (`$6000-$7FFF`, the saved games) is saved with `HAS_BACKED_WRAM` (`1/ff1.wram`).
- FF1 keeps two variables in the stack page (`unk_0100`, `tmp_hi` at `$0110`), always with absolute
  addressing, so they live in bank `$00`'s copy of the page, away from the real stack: no shim.
- The music engine (bank `$0D`) runs from `CallMusicPlay` in the game's frame code, with two bank switches
  per frame.
- Raster effects: the map dialogue box (`DialogueBox_Frame`, a split timed with `WaitScanline`) and the
  map transition wipe (`ScreenWipeFrame`, PPUMASK changes mid-frame).
- The dialogue box: `DialogSplit_GS` (support.s, patched over the timed code at `$D6A9`) records the first
  map line (`8 + tmp+11 + 1`) and the box's nametable (`tmp+10`); `FF1_LatchRender` latches them;
  `FF1_RenderScreen` (Main.s) draws, only when the split moved, all of the box's lines from its nametable
  while it grows, or the uncovered lines from the map's while it shrinks.  The map is still during a
  dialogue, so nothing else is drawn: the box opens and closes with a few lines of blitter work per render.
- The map wipe: `WipeBand_GS` (patched over the timed PPUMASK writes at `$D748`) records the band (`tmp+4`,
  the first line + 11, and `tmp+5`, its lines) and writes PPUMASK `$1E` once; `FF1_RenderScreen` draws only
  the edges that moved: the map's lines where the band grew, blank lines where it shrank.  The close ends with
  a wait until the screen is blank (`WipeBlank_GS`), the open starts with a wait until the new map is in the PEA
  field (`WipeOpen_GS`).
- The GAME menu: AREA TRANSITION off skips the wipes and their sound (both waits stay); TEXT BOX ANIM off opens
  the dialogue box at once with the menu cursor's sound, and closes it at once without one.
- The load file is about 349KB (694KB when every bank had its copy of the fixed bank and the support area).

- The visible window: battles and menus use NES lines 8-224, more than the 200 IIgs lines.  `y_offset` is 16
  (lines 16-216, tile rows 2-26).  A window that moves with the screen would need the engine's compile-time
  `y_offset` to become a run-time value.
- The battle screen is fitted to it: the two big boxes and the backdrop stay the ROM's (their top border is above
  the window), as the enemies can't move by one row (their attributes are 2x2 tiles).  The party's status boxes are
  one row higher, and the lower boxes lose the empty row under their top border (`BattleBoxY_GS` and the routines
  after it, `support.s`).
- The menus and the shops are fitted too, by taking empty rows out of their boxes: the dimensions are patched in
  the ROM's own tables (`DATA_PATCHES`, `tools/convert.js`), the text and cursor positions in `PATCHES` and `support.s`.
- Where a change goes: what the port changes in the ROM for good (the screens' layout) is in `tools/convert.js` and
  `support.s`; what the user controls (the GAME menu's options) and the custom rendering are in `Main.s`.
- `php / pla / and #n / pha / plp` (battle math, banks B and C) clears the M and X bits on the 65816: the masks are
  patched to keep bits 4 and 5.  Look for `plp` after an `and` in any port.
- `DEBUG_PARTY` (`Config.s`): New Game skips the party generation.  Set it to 0 for a release.

### Status (2026-11-30)

- Plays through the intro, the title, party creation and names, the overworld, Coneria (castle and town),
  the main menu and a battle.
- Palettes: the fixed palette mode (`CLAUDE.md`, "Fixed Palette Mode"; `scripts/generate-fixed-palette.js`,
  `tools/colors.js`).  The per-screen pipeline can't do FF1: battles need about 21 colors with a fixed layout
  (the backdrop and both enemy palettes change with the terrain and the formation, next to the 4 class
  palettes) and the towns and dungeons load a palette per map.  So 15 IIgs colors are chosen for all of the
  game's 47 colors and each NES color is drawn in its nearest.  What it took to look right:
  - Weigh the colors by screen time, not only by how many palettes use them: the overworld palette (x25:
    its water is half the screen), the class sprites and the menus (x10), the battle backdrops (x5).
  - Pin the overworld's water blues (`$21`, `$31`): one palette uses them, but they cover the screen.
  - Black is the backdrop everywhere but the minimap, so `backdrop: 0x0F` draws black in slot 0 and frees a
    16th color (it kept the red `$16` and the battle sky's teal `$1C`).  On the minimap (backdrop `$02`) the
    black cells show the backdrop's blue.
  - The rest goes to near colors (`palettes/fixed.txt`): the olive `$18` and `$29` to green, the light cyans
    `$2B` / `$2C` to the water blue, `$15` to red.
  Measured palette RAM, for reference (colors 1-3 of BG0-3 / SP0-3):

  | Screen | Background | Sprites |
  |---|---|---|
  | Intro, title | `31 29 30`, unused, `00 01 01` (cell 3 fades the text in: `00`, `20`, `01`), `00 01 30` | `28 18 21`, `16 30 36`, `30 22 12`, `30 10 00` |
  | Party, names | `00 16 30`, ..., `00 01 30` | the same |
  | Overworld | `1A 10 30`, `1A 27 37`, `1A 31 21`, `1A 29 19` | `0F 16 36` (x2), `0F 27 30`, `0F 30 1A` |
  | Battle (imps, grass) | `18 0A 1C`, `36 27 16`, `36 22 13`, `00 0F 30` | the four class palettes |

- To do: the optimizations (the `(dp),Y` helpers in the hot loops: map drawing, text).
