#!/usr/bin/env node
'use strict';

/**
 * convert.js -- Final Fantasy: the ca65 disassembly (src/, https://github.com/Entroper/FF1Disassembly) to
 * Merlin32 source for the IIgs runtime.
 *
 *   node tools/convert.js            the port: bank_XX.s, helpers_XX.s, xbank_XX.s, equates.s, rom_XX.s
 *                                    (the segment sources), dat/, tools/shims.json
 *   node tools/convert.js --plain    tools/plain/: every assembled bank as it is, no shims (tools/plain.js
 *                                    assembles them and checks them against the original banks)
 *
 * It reads the as-is build (tools/asis.js: build/ff1-asis): the ca65 listings give every source line's
 * address, the bank images its bytes.  The conversion keeps the ROM layout exactly: every shim has the
 * size of the code it replaces (padded with NOPs), and anything bigger is a JSR to a helper in the
 * bank's support area, below $8000.  tools/verify.js checks that every byte the shims don't touch
 * assembles to the original.  Operands are written with the source's symbols when Merlin32 can take the
 * expression as it is (it evaluates left to right), else as the value, with the source in the comment.
 *
 * The memory model (see docs/PORTING_GUIDE.md): the 16 PRG banks are 16 consecutive IIgs banks, each
 * with its 16KB at $8000 and a copy of the fixed bank ($0F) at $C000 (only bank $00's segment loads the
 * support code and the fixed bank: rom/rom_banks.s copies them at start-up); bank $00's segment (ROMBase) also
 * holds the NES RAM ($0000-$07FF) and the cartridge RAM ($6000-$7FFF).  The NES code runs with
 * DBR = ROMBase and K = the selected bank (the MMC1 shim, rom/rom_inject.s, jumps to the same address in
 * the new bank).  So:
 *
 *   - PPU / APU / MMC1 register accesses -> JSR to the rom_inject.s hooks
 *   - reads of $8000-$BFFF (the switched bank) through DBR would read bank $00 -> a helper reads them
 *     with DBR = K
 *   - (dp),Y loads: the pointer can be anywhere -> a helper looks at its high byte: $80-$BF read with
 *     DBR = K, the zero page from the direct page.  The load is 2 bytes and a JSR 3, so the helper also
 *     runs the instruction after it (or before it), which is copied into the helper
 *   - absolute accesses to the NES zero page (the direct page, in bank $00) -> dp (+ NOP); abs,Y -> a helper
 *   - jmp (ind): the 65816 reads the pointer from bank $00 -> a helper
 *   - the hand patches in PATCHES (by bank and address): reset, the NMI, the VBlank wait, the controller
 *     read, the raster effects, the screens' layout; and the data patches in DATA_PATCHES
 */

const fs = require('fs');
const path = require('path');
const { readBanks, makeResolver, evaluate, symbolsOf } = require('./listing.js');
const { BUILD_DIR, ASM_BANKS, ALL_BANKS } = require('./asis.js');

const GAME_DIR = path.resolve(__dirname, '..');
const PROJECT_ROOT = path.resolve(GAME_DIR, '..', '..', '..');
const PLAIN = process.argv.includes('--plain');
const OUT_DIR = PLAIN ? path.join(__dirname, 'plain') : GAME_DIR;

const SWITCHED = ASM_BANKS.filter((b) => b !== '0F');

// Scratch bytes for the helpers, in bank $00 below the support area (DBR = ROMBase in the NES code)
const SCRATCH_A = '$0800';
const SCRATCH_X = '$0801';
const SCRATCH_Y = '$0802';

/**
 * The hand patches, by '<bank>:<address>' of the first instruction they replace.  `bytes` is how many
 * bytes of the original they replace (whole instructions, checked); `lines` replace them, padded with NOPs
 * to the same size (`size` is the size of `lines`).  Labels inside the replaced range are kept.  The
 * routines they call are in support.s.
 */
const PATCHES = {
  // OnReset: the runtime owns the interrupts, the stack and the PPU warm-up.  The MMC1 writes stay (the
  // rom_inject.s hooks: the control register sets the mirroring, the PRG register selects the bank).
  '0F:FE2E': { bytes: 1, size: 0, why: 'reset: sei (the NES task runs with interrupts enabled)' },
  '0F:FE3E': { bytes: 10, size: 2, lines: ['            ldx   #$00                      ; (was ldx #2 and the two VBlank waits: X = 0 after them)'],
               why: 'reset: the two VBlank waits (no PPUSTATUS VBlank flag to wait on)' },
  '0F:FE8D': { bytes: 1, size: 0, why: 'reset: txs (the runtime owns the stack)' },
  '0F:FE8E': { bytes: 3, size: 0, why: 'reset: stx $0100 (the NES stack page is the runtime\'s)' },

  // OnNMI: the runtime calls the NMI with JSL at every frame; FF1's handler drops the RTI frame and
  // returns from WaitForVBlank, which WaitForVBlank_GS does instead
  '0F:FE9C': { bytes: 12, size: 1, lines: ['            rtl                             ; (WaitForVBlank_GS does what the NMI did)'],
               why: 'NMI: the work moves to WaitForVBlank_GS (support.s)' },

  // ReadJoypadData: strobe $4016 and shift the 8 buttons into joy (A first, so A ends in bit 7) -> the
  // runtime's controller byte, which has that layout
  '0F:D7C9': { bytes: 24, size: 3, lines: ['            jsr   ReadJoy_GS                ; (was the strobe and the 8 reads of $4016 into joy)'],
               why: 'controller read: the runtime controller byte (support.s)' },

  // AssertNasirCRC: sums bank $0D's credits text *and the code before it*, and crashes on purpose when the
  // sum is wrong.  The shims change bank $0D's code, so it always fails: return at once (the disassembly's
  // own suggested fix)
  '0F:CFCB': { bytes: 2, size: 1, lines: ['            rts                             ; (the anti-tamper checksum: the shims change the bytes it sums)'],
               why: 'AssertNasirCRC: skip the anti-tamper checksum' },

  // The stack resets.  The NES stack is page DP_NES+$100 of bank $00 (rom/rom_exec.s, nesStackTop), not
  // page $01: in native mode with 8-bit X, TXS would set S = $00xx, on the system's direct page.  The
  // helpers keep S's high byte (the NES stack page) and only set the low byte.
  '0F:C022': { bytes: 3, size: 3, lines: ['            jsr   ResetStack_GS             ; (was ldx #$FF / txs: the top of the NES stack page)'],
               why: 'game start: ldx #$FF / txs (support.s)' },
  '0F:C0D1': { bytes: 3, size: 3, lines: ['            jsr   ResetStack_GS             ; (was ldx #$FF / txs: the top of the NES stack page)'],
               why: 'EnterOverworldLoop: ldx #$FF / txs (support.s)' },
  '0E:B0E4': { bytes: 5, size: 3, lines: ['            jsr   WarpStack_GS              ; (was clc / adc #6 / tax / txs: drop 3 JSRs)'],
               why: 'WARP: tsx + 6 / txs (support.s)' },

  // The battle's stat swap loop: lda (ob),y / pha / lda (ib),y / sta (ob),y / pla / sta (ib),y.  The pha / pla
  // pair can't be split between the code and a (dp),Y helper; both pointers are in the cartridge RAM
  '0C:AC82': { bytes: 10, size: 3, lines: ['            jsr   SwapStatByte_GS           ; (was the swap of byte Y of the OB and IB stats)'],
               why: 'battle: swap a byte of the OB / IB stats (support.s)' },

  // DialogueBox_Frame: the dialogue box is a raster split.  The NES shows the "offscreen" nametable (tmp+10)
  // from the top down to line 8 + tmp+11, timed with loops ($2000 write, the VBlank burn, WaitScanline),
  // then the map's.  Here the split is recorded for the render (FF1_RenderScreen, Main.s); the map's PPUCTRL
  // (soft2000) is written after this as before.
  '0F:D6A9': { bytes: 22, size: 3, lines: ['            jsr   DialogSplit_GS            ; (was the timed split: PPUCTRL = tmp+10 down to line 8 + tmp+11)'],
               why: 'DialogueBox_Frame: record the dialogue split for the render (support.s)' },

  // ScreenWipeFrame: the map transition wipe.  The NES turns the background off (PPUMASK $10), on ($1E) after
  // tmp+4 scanlines (counted from 11 lines before the picture) for tmp+5 lines, then off again, timed with
  // loops.  Here the band is recorded for the render (FF1_RenderScreen, Main.s); PPUMASK isn't written.
  '0F:D748': { bytes: 36, size: 3, lines: ['            jsr   WipeBand_GS               ; (was the timed PPUMASK writes: the background on for a band)'],
               why: 'ScreenWipeFrame: record the wipe band for the render (support.s)' },

  // ScreenWipe_Open / ScreenWipe_Close: jsr StartScreenWipe.  The open waits until the renderer has drawn the
  // new map; with the AREA TRANSITION option off, both return to the routine's caller without the wipe
  '0F:D6DC': { bytes: 3, size: 3, lines: ['            jsr   WipeOpen_GS               ; (was jsr StartScreenWipe: and wait for the renderer, or skip the wipe)'],
               why: 'ScreenWipe_Open: wait for the renderer, or skip the wipe (support.s)' },
  '0F:D701': { bytes: 3, size: 3, lines: ['            jsr   WipeClose_GS              ; (was jsr StartScreenWipe: or skip the wipe)'],
               why: 'ScreenWipe_Close: or skip the wipe (support.s)' },

  // ScreenWipe_Finalize: sta $2001 -- $1E after opening, $00 after closing (the screen must be black while the
  // next map loads: the end of a close waits until the renderer has blanked it)
  '0F:D723': { bytes: 3, size: 3, lines: ['            jsr   WipeEnd_GS                ; (was sta $2001: and after closing, wait for a blank screen)'],
               why: 'ScreenWipe_Finalize: end the wipe band (support.s)' },

  // ShowDialogueBox: the box's opening and closing sounds and its first height (the TEXT BOX ANIM option)
  '0F:D606': { bytes: 9, size: 3, lines: ['            jsr   DlgOpenSfx_GS             ; (was sq2_sfx = 53 and the sweep up)'],
               why: 'ShowDialogueBox: the opening sound (support.s)' },
  '0F:D615': { bytes: 4, size: 3, lines: ['            jsr   DlgOpenStart_GS           ; (was lda #$08 / sta tmp+11)'],
               why: 'ShowDialogueBox: the height the box starts at (support.s)' },
  '0F:D689': { bytes: 9, size: 3, lines: ['            jsr   DlgCloseSfx_GS            ; (was sq2_sfx = 37 and the sweep down)'],
               why: 'ShowDialogueBox: the closing sound (support.s)' },

  // The battle screen, fitted in 200 lines (y_offset = 16, tile rows 2 - 26).  The enemies' and the party's boxes
  // and the backdrop are the ROM's: only their top border, in row 1, is above the screen.  What is below and
  // beside them is one row higher: the party's status boxes, and the boxes of the message buffer (row 18 and
  // down), which lose the empty row under their top border (support.s).
  '0F:F300': { bytes: 2, size: 2, lines: ['            ldx   #20                        ; (was 21)'],
               why: 'battle screen: a status box one row higher' },
  '0F:F305': { bytes: 2, size: 2, lines: ['            ldx   #14                        ; (was 15)'],
               why: 'battle screen: a status box one row higher' },
  '0F:F30A': { bytes: 2, size: 2, lines: ['            ldx   #8                         ; (was 9)'],
               why: 'battle screen: a status box one row higher' },
  '0F:F30F': { bytes: 2, size: 2, lines: ['            ldx   #2                         ; (was 3)'],
               why: 'battle screen: a status box one row higher' },
  '0C:AAAA': { bytes: 3, size: 3, lines: ['            jsr   StatusAddr_GS             ; (was jsr WaitForVBlank_L)'],
               why: 'battle screen: the status text one row higher (support.s)' },
  '0F:F59E': { bytes: 3, size: 3, lines: ['            jsr   BattleBoxY_GS             ; (was ldy btl_msgdraw_y)'],
               why: 'DrawBattleBox: the box is higher (support.s)' },
  '0F:F5BA': { bytes: 3, size: 3, lines: ['            jsr   BattleBoxH_GS             ; (was lda btl_msgdraw_height)'],
               why: 'DrawBattleBox: the box has one row less (support.s)' },
  '0F:F9AE': { bytes: 3, size: 3, lines: ['            jsr   BattleTextY_GS            ; (was ldy btl_msgdraw_y)'],
               why: 'DrawBattleString: the text is higher (support.s)' },
  '0F:F9CA': { bytes: 5, size: 3, lines: ['            jsr   BattleTextTop_GS          ; (was sta ($8A),y / iny / inx / inx)'],
               why: 'DrawBattleString: the empty top row is not drawn over the border (support.s)' },
  '0C:9A31': { bytes: 3, size: 3, lines: ['            jsr   CursorUp8_GS              ; (was sta btlcurs_positions-1,y)'],
               why: 'battle menu: the cursor one row higher (support.s)' },
  '0C:9BFD': { bytes: 3, size: 3, lines: ['            jsr   CursorUp16_GS             ; (was sta btlcurs_positions-1,y)'],
               why: 'battle item menu: the cursor two rows higher (support.s)' },
  '0C:9C0B': { bytes: 3, size: 3, lines: ['            jsr   CursorUp16_GS             ; (was sta btlcurs_positions-1,y)'],
               why: 'battle drink menu: the cursor two rows higher (support.s)' },
  '0C:9C4F': { bytes: 3, size: 3, lines: ['            jsr   CursorMagic_GS            ; (was sta btlcursspr_y)'],
               why: 'battle magic menu: the cursor two rows higher (support.s)' },

  // CyclePalettes: the fade steps the IIgs CLUT (Main.s, PalCycApply) instead of palette RAM, which would remap the
  // fixed palette and redraw the background on every step
  '0F:D962': { bytes: 3, size: 3, lines: ['            jsr   PalCycDraw_GS             ; (was jsr PalCyc_DrawPalette)'],
               why: 'CyclePalettes: pass the fade step to the CLUT fade (support.s)' },
  '0F:D97F': { bytes: 3, size: 3, lines: ['            jmp   PalCycEnd_GS              ; (was jmp SwapPRG_L)'],
               why: 'CyclePalettes: the fade is over (support.s)' },

  // BattleFadeOut: the shades on the IIgs CLUT too (the same remap and redraw at each shade; and the screen must be
  // black before the ROM loads the next screen's CHR-RAM)
  '0C:ABCC': { bytes: 3, size: 3, lines: ['            jsr   BtlShade_GS               ; (was jsr FadeOutOneShade)'],
               why: 'BattleFadeOut: pass the shade to the CLUT fade (support.s)' },
  '0C:ABD2': { bytes: 3, size: 3, lines: ['            jsr   BtlShadeDec_GS            ; (was dec $68B4)'],
               why: 'BattleFadeOut: the fade is over after the last shade (support.s)' },

  // The delay loops after a VBlank wait, so that the next WaitForVBlank wasn't called in the same VBlank: the wait is
  // a yield here, so they only took time from the renderer.  (The loops that time raster effects stay.)
  '0B:A100': { bytes: 5, size: 0, why: 'Chaos death: the delay loop after the VBlank wait' },
  '0C:932F': { bytes: 5, size: 0, why: 'WaitFrames_BattleResult: the delay loop after the VBlank wait' },
  '0F:F465': { bytes: 6, size: 0, why: 'BattleScreenShake: the delay loop between its 2 frames' },

  // php / pla / and #n / pha / plp: on the 65816, bits 4 and 5 of P are the register widths (X and M) and must
  // stay set.  (MathBuf_NZ's and #$7F, at 0C:AF48, keeps them.)
  '0B:9EB9': { bytes: 2, size: 2, lines: ['            and   #$B1                      ; (was and #$81: keep M and X)'],
               why: 'MultiByteCmp: the flags mask must keep the 8-bit registers' },
  '0C:ADF7': { bytes: 2, size: 2, lines: ['            and   #$B1                      ; (was and #$81: keep M and X)'],
               why: 'MathBuf_Compare: the flags mask must keep the 8-bit registers' },
  '0C:AE04': { bytes: 2, size: 2, lines: ['            and   #$31                      ; (was and #$01: keep M and X)'],
               why: 'MathBuf_Compare: the flags mask must keep the 8-bit registers' },

  // The name input screen: the letters' box ended in tile row 27, below the screen (y_offset = 16).  It has one row
  // less, under its top border
  '0E:9F47': { bytes: 2, size: 2, lines: ['            adc   #$48                      ; (was $50)'],
               why: 'name input: the cursor one row higher' },
  '0E:9FD7': { bytes: 2, size: 2, lines: ['            lda   #$13                      ; (was $14)'],
               why: 'name input: the letters box one row shorter' },
  '0E:9FFD': { bytes: 2, size: 2, lines: ['            lda   #$09                      ; (was $0A)'],
               why: 'name input: the letters one row higher' },

  // The main menu, fitted in tile rows 2 - 26 (y_offset = 16; it was in rows 1 - 28).  The characters' boxes have 12
  // rows, not 14: without the empty row under the top border, and with one empty row above MAGIC, not two.  The
  // upper ones start in row 2, the lower ones in row 15, as before.  The option box has 12 rows, with its text one
  // row higher.  The boxes' dimensions are in DATA_PATCHES.
  '0E:B916': { bytes: 2, size: 0, why: 'main menu: the option text is not one line lower (inc dest_y)' },
  '0E:B984': { bytes: 4, size: 3, lines: ['            jsr   CharBoxText_GS            ; (was lda #>str_buf / sta text_ptr+1)'],
               why: 'main menu: the text of a character box one row higher (support.s)' },
  '0E:B9BE': { bytes: 2, size: 2, lines: ['            adc   #$09                      ; (was $0A)'],
               why: 'main menu: the MP one row higher' },
  '0E:B9FC': { bytes: 2, size: 2, lines: ['            sbc   #7                        ; (was 8)'],
               why: 'main menu: the MP one row higher, back to the first row' },
  '0E:B64B': { bytes: 2, size: 2, lines: ['            lda   #$80                      ; (was $88)'],
               why: 'main menu: the sprites of the lower characters one row higher' },
  '0E:B7B5': { bytes: 5, size: 3, lines: ['            jmp   SubCursor_GS              ; (was sta spr_y / jmp DrawCursor)'],
               why: 'main menu: the cursor of the lower characters one row higher (support.s)' },
  '0E:B7BF': { bytes: 4, size: 3, lines: ['            jsr   MenuCursor_GS             ; (was sta spr_y / lda #$10)'],
               why: 'main menu: the cursor one row higher (support.s)' },

  // The other menus, fitted in tile rows 2 - 26.  The boxes' dimensions are in DATA_PATCHES.  The boxes that
  // lose the empty row under their top border have their text one row higher (DrawBoxTight_GS, support.s).
  //   Item and magic: the title (its text stays in row 3) and the description.  The big box doesn't change.
  //   Status: everything one row higher.
  //   Weapon and armor: the title boxes, and the characters' (5 rows, not 6): character n's are n rows higher.
  //   Shops: the command box and the gold box.
  '0E:B8F2': { bytes: 3, size: 3, lines: ['            jmp   MenuDrawBox_GS            ; (was jmp DrawBox)'],
               why: 'item and magic menus: the title and the description (support.s)' },
  '0E:B4FC': { bytes: 2, size: 2, lines: ['            lda   #$18                      ; (was $20)'],
               why: 'status screen: the sprite one row higher' },
  '0E:BE79': { bytes: 3, size: 3, lines: ['            jmp   DrawBoxTight_GS           ; (was jmp DrawBox)'],
               why: 'equip menus: the text one row higher in its box (support.s)' },
  '0E:BEC1': { bytes: 5, size: 3, lines: ['            jmp   EquipCursor_GS            ; (was sta spr_y / jmp DrawCursor)'],
               why: 'equip menus: the cursor (support.s)' },
  '0F:ED01': { bytes: 4, size: 3, lines: ['            jsr   EquipRow_GS               ; (was sta dest_y / lda #BANK_ITEMS)'],
               why: 'equip menus: the rows of the equipment (support.s)' },
  '0E:AA54': { bytes: 4, size: 3, lines: ['            jsr   ShopBoxH_GS               ; (was sta box_ht / lda #$0E)'],
               why: 'shops: the command box and the gold box have one row less (support.s)' },
  '0E:AA3E': { bytes: 3, size: 3, lines: ['            jmp   ShopDrawBox_GS            ; (was jmp DrawBox)'],
               why: 'shops: their text one row higher (support.s)' },
  '0E:A931': { bytes: 3, size: 3, lines: ['            jsr   ShopCursor_GS             ; (was jsr ShopFrame)'],
               why: 'shops: the cursor of the command box one row higher (support.s)' },

  // New Game: the DEBUG_PARTY option (Config.s)
  '0F:C0B1': { bytes: 3, size: 3, lines: ['            jsr   PartyGen_GS               ; (was jsr NewGamePartyGeneration)'],
               why: 'new game: an option skips the party generation (support.s)' },

  // The battle's controller reads: strobe $4016 and ROR the 8 buttons into btl_input (A ends in bit 0)
  '0B:9A06': { bytes: 24, size: 3, lines: ['            jsr   ReadJoyBattle_GS          ; (was the strobe and the 8 reads of $4016 into btl_input)'],
               why: 'GetJoyInput: the runtime controller byte, bits reversed (support.s)' },
  '0C:97CA': { bytes: 24, size: 3, lines: ['            jsr   ReadJoyBattle_GS          ; (was the strobe and the 8 reads of $4016 into btl_input)'],
               why: 'DoFrame_WithInput: the runtime controller byte, bits reversed (support.s)' },

  // WaitForVBlank: enable the NMI and spin until it fires and returns to WaitForVBlank's caller
  '0F:FEA8': { bytes: 19, size: 3, lines: ['            jmp   WaitForVBlank_GS          ; (was: enable the NMI, spin until it returns from here)'],
               why: 'WaitForVBlank: yield until the next frame (support.s)' },
};

/**
 * The data patches, by '<bank>:<address>' of a .byte line of the source: all its bytes, before (checked) and
 * after.  tools/verify.js checks that they are in the load file.
 */
const DATA_PATCHES = {
  // The menus' boxes, fitted in tile rows 2 - 26 (see PATCHES): X, Y, width, height, in tiles
  // lut_MainItemBoxes: the main menu's characters 0 - 3 and options, the item menu's title and description
  '0E:BAA6': { was: '0B 01 0A 0E', now: '0B 02 0A 0C', why: 'main / item menu: a box' },
  '0E:BAAA': { was: '15 01 0A 0E', now: '15 02 0A 0C', why: 'main / item menu: a box' },
  '0E:BAAE': { was: '0B 0F 0A 0E', now: '0B 0F 0A 0C', why: 'main / item menu: a box' },
  '0E:BAB2': { was: '15 0F 0A 0E', now: '15 0F 0A 0C', why: 'main / item menu: a box' },
  '0E:BABA': { was: '02 0F 08 0E', now: '02 0F 08 0C', why: 'main / item menu: a box' },
  '0E:BABE': { was: '01 01 08 04', now: '01 02 08 03', why: 'main / item menu: a box' },
  '0E:BAC2': { was: '01 16 1E 07', now: '01 16 1E 05', why: 'main / item menu: a box' },
  // lutStatusBoxes: everything one row higher
  '0E:B527': { was: '01 03 08 05', now: '01 02 08 05', why: 'status screen: a box one row higher' },
  '0E:B52B': { was: '09 03 0E 05', now: '09 02 0E 05', why: 'status screen: a box one row higher' },
  '0E:B52F': { was: '17 03 08 05', now: '17 02 08 05', why: 'status screen: a box one row higher' },
  '0E:B533': { was: '04 08 17 07', now: '04 07 17 07', why: 'status screen: a box one row higher' },
  '0E:B537': { was: '01 0F 0E 0D', now: '01 0E 0E 0D', why: 'status screen: a box one row higher' },
  '0E:B53B': { was: '0F 0F 10 0D', now: '0F 0E 10 0D', why: 'status screen: a box one row higher' },
  // lut_EquipBoxes: the title, the commands, then the name and the equipment of each character
  '0E:BE7C': { was: '01 01 07 04', now: '01 02 07 03', why: 'equip menus: a box' },
  '0E:BE80': { was: '08 01 17 04', now: '08 02 17 03', why: 'equip menus: a box' },
  '0E:BE84': { was: '01 05 08 04', now: '01 06 08 03', why: 'equip menus: a box' },
  '0E:BE88': { was: '08 05 17 06', now: '08 06 17 05', why: 'equip menus: a box' },
  '0E:BE8C': { was: '01 0B 08 04', now: '01 0B 08 03', why: 'equip menus: a box' },
  '0E:BE90': { was: '08 0B 17 06', now: '08 0B 17 05', why: 'equip menus: a box' },
  '0E:BE94': { was: '01 11 08 04', now: '01 10 08 03', why: 'equip menus: a box' },
  '0E:BE98': { was: '08 11 17 06', now: '08 10 17 05', why: 'equip menus: a box' },
  '0E:BE9C': { was: '01 17 08 04', now: '01 15 08 03', why: 'equip menus: a box' },
  '0E:BEA0': { was: '08 17 17 06', now: '08 15 17 05', why: 'equip menus: a box' },
};

// ---------------------------------------------------------------------------------------------------
// 6502 opcodes: mnemonic and addressing mode

const OPS = (() => {
  const t = {};
  const def = (mn, list) => { for (const [mode, op] of Object.entries(list)) t[op] = { mn, mode }; };
  const ALU = (mn, base) => def(mn, { indx: base + 0x01, zp: base + 0x05, imm: base + 0x09, abs: base + 0x0D, indy: base + 0x11, zpx: base + 0x15, absy: base + 0x19, absx: base + 0x1D });
  ALU('ora', 0x00); ALU('and', 0x20); ALU('eor', 0x40); ALU('adc', 0x60); ALU('lda', 0xA0); ALU('cmp', 0xC0); ALU('sbc', 0xE0);
  def('sta', { indx: 0x81, zp: 0x85, abs: 0x8D, indy: 0x91, zpx: 0x95, absy: 0x99, absx: 0x9D });
  const SH = (mn, base) => def(mn, { zp: base + 0x06, acc: base + 0x0A, abs: base + 0x0E, zpx: base + 0x16, absx: base + 0x1E });
  SH('asl', 0x00); SH('rol', 0x20); SH('lsr', 0x40); SH('ror', 0x60);
  def('inc', { zp: 0xE6, abs: 0xEE, zpx: 0xF6, absx: 0xFE }); def('dec', { zp: 0xC6, abs: 0xCE, zpx: 0xD6, absx: 0xDE });
  def('ldx', { imm: 0xA2, zp: 0xA6, abs: 0xAE, zpy: 0xB6, absy: 0xBE }); def('ldy', { imm: 0xA0, zp: 0xA4, abs: 0xAC, zpx: 0xB4, absx: 0xBC });
  def('stx', { zp: 0x86, abs: 0x8E, zpy: 0x96 }); def('sty', { zp: 0x84, abs: 0x8C, zpx: 0x94 });
  def('cpx', { imm: 0xE0, zp: 0xE4, abs: 0xEC }); def('cpy', { imm: 0xC0, zp: 0xC4, abs: 0xCC });
  def('bit', { zp: 0x24, abs: 0x2C });
  def('jmp', { abs: 0x4C, ind: 0x6C }); def('jsr', { abs: 0x20 });
  for (const [mn, op] of Object.entries({ bpl: 0x10, bmi: 0x30, bvc: 0x50, bvs: 0x70, bcc: 0x90, bcs: 0xB0, bne: 0xD0, beq: 0xF0 })) t[op] = { mn, mode: 'rel' };
  for (const [mn, op] of Object.entries({
    brk: 0x00, php: 0x08, clc: 0x18, plp: 0x28, sec: 0x38, rti: 0x40, pha: 0x48, cli: 0x58, rts: 0x60, pla: 0x68, sei: 0x78,
    dey: 0x88, txa: 0x8A, tya: 0x98, txs: 0x9A, tay: 0xA8, tax: 0xAA, clv: 0xB8, tsx: 0xBA, iny: 0xC8, dex: 0xCA, cld: 0xD8,
    inx: 0xE8, nop: 0xEA, sed: 0xF8,
  })) t[op] = { mn, mode: 'imp' };
  return t;
})();
const MODE_LEN = { imp: 1, acc: 1, imm: 2, zp: 2, zpx: 2, zpy: 2, indx: 2, indy: 2, rel: 2, abs: 3, absx: 3, absy: 3, ind: 3 };
const LOADS = new Set(['lda', 'cmp', 'adc', 'sbc', 'and', 'ora', 'eor']);
const CONTROL = new Set(['jmp', 'jsr', 'rts', 'rti', 'brk', 'bpl', 'bmi', 'bvc', 'bvs', 'bcc', 'bcs', 'bne', 'beq']);

const hex2 = (v) => `$${(v & 0xFF).toString(16).toUpperCase().padStart(2, '0')}`;
const hex4 = (v) => `$${(v & 0xFFFF).toString(16).toUpperCase().padStart(4, '0')}`;
const h4 = (v) => hex4(v).slice(1);

// A Merlin32-safe expression: symbols and numbers joined by + / - (Merlin32 evaluates left to right)
const SAFE_EXPR = /^(?:[A-Za-z_][A-Za-z0-9_]*|\$[0-9A-Fa-f]+|%[01]+|\d+)(?:[+-](?:[A-Za-z_][A-Za-z0-9_]*|\$[0-9A-Fa-f]+|%[01]+|\d+))*$/;

// The register hooks that exist (rom/rom_inject.s)
const HOOKS = new Set(fs.readFileSync(path.join(PROJECT_ROOT, 'src', 'rom', 'rom_inject.s'), 'latin1')
  .split(/\r?\n/).map((l) => (l.match(/^([A-Z]{3}_[0-9A-F]{4}(?:_[XY])?)\b/) || [])[1]).filter(Boolean));

// The helper macros that exist (rom/rom_inject.s): the helpers use them when one does the job
const MACROS = new Set(fs.readFileSync(path.join(PROJECT_ROOT, 'src', 'rom', 'rom_inject.s'), 'latin1')
  .split(/\r?\n/).map((l) => (l.match(/^([A-Z][A-Z0-9_]*)\s+mac\b/i) || [])[1]).filter(Boolean));

// MMC1 register writes: the register is selected by address bits 13-14
const MMC1_HOOK = (v) => `STA_MMC1_REG${(v >> 13) & 3}`;

const nop = (n) => (n > 0 ? [`            ds    ${n},$EA                 ; (NOP padding: the ROM layout is kept)`] : []);

function fmt(code, comment) {
  return comment ? `${code.padEnd(51)} ${comment}` : code;
}
const ins = (mn, operand) => `            ${mn.padEnd(5)} ${operand || ''}`.replace(/\s+$/, '');

// ---------------------------------------------------------------------------------------------------

const all = readBanks();
const banks = all.banks;

// Global label names: Merlin32 can use any of them in any segment (the segment has its own bank, the
// fixed bank, and the other banks' labels as equates, xbank_XX.s)
// ca65 labels are local to their bank (its object module) unless exported, so two banks can have a
// label of the same name.  A segment has its own bank, the fixed bank and the other banks' exports
// (xbank_XX.s), so a switched bank's label is renamed Name_XX when the fixed bank has a label of that
// name, or (not exported) when another bank exports one.
const fixedLabels = banks['0F'].labels;
const exportedAnywhere = new Set();
for (const b of ASM_BANKS) for (const n of banks[b].exports) exportedAnywhere.add(n);
function merlinName(b, n) {
  if (b === '0F') return n;
  if (fixedLabels.has(n) || (!banks[b].exports.has(n) && exportedAnywhere.has(n))) return `${n}_${b}`;
  return n;
}
const allLabelNames = new Set();
for (const b of ASM_BANKS) for (const n of banks[b].labels.keys()) allLabelNames.add(n);

// The include equates and the banks' own equates that are unique: emitted as Merlin32 equates
const resolvers = {};
for (const b of ASM_BANKS) resolvers[b] = makeResolver(all, b);
const includeValues = new Map();
for (const name of all.includes.keys()) includeValues.set(name, resolvers['0F'].resolve(name));
const bankEquateCount = new Map();
for (const b of ASM_BANKS) for (const n of banks[b].equates.keys()) if (!n.includes('@')) bankEquateCount.set(n, (bankEquateCount.get(n) || 0) + 1);
const usableBankEquate = (n) => bankEquateCount.get(n) === 1 && !includeValues.has(n) && !allLabelNames.has(n);

// Names Merlin32 or the runtime source already uses in the ROM segments: written as values instead
const RESERVED = new Set(['tmp', 'A', 'X', 'Y']);

/** The address of the unnamed label a :+ / :- reference in a line at addr reaches */
function anonTarget(bank, addr, dir, lineIndexAddr) {
  const list = bank.anon;
  const n = dir.length;
  if (dir[0] === '+') {
    const after = list.filter((a) => a > lineIndexAddr);
    return after[n - 1];
  }
  const before = list.filter((a) => a <= lineIndexAddr);
  return before[before.length - n];
}

// ---------------------------------------------------------------------------------------------------

function convertBank(b, ctx) {
  const bank = banks[b];
  const r = resolvers[b];
  const out = [];
  const lines = bank.lines;

  // The label names at each address (for branches), and the scope of each address
  const anonIndex = new Map(bank.anon.map((a, i) => [a, i]));
  const scopeAt = new Map();
  for (const x of lines) if (x.addr !== null && x.bytes.length) scopeAt.set(x.addr, x.scope);
  const labelLines = new Map();         // addr -> scope of the line that carries the label
  for (const x of lines) if (x.p.labels.length && x.addr !== null) labelLines.set(x.addr, x.scope);

  const merlinLabel = (lab, x) => {
    if (lab === ':') return `:u${h4(x.addr)}`;
    if (lab.startsWith('@')) return `:${lab.slice(1)}`;
    return merlinName(b, lab);
  };

  /** Can a symbol be written in this segment's Merlin32 source, from code in scope `scope`? */
  function usable(sym, scope) {
    if (RESERVED.has(sym)) return false;
    if (sym.startsWith('@')) return bank.locals.has(`${scope}${sym}`);
    const o = r.origin(sym);
    if (o === 'bank') return bank.labels.has(sym) || usableBankEquate(sym);
    if (o === 'include') return includeValues.has(sym);
    return o !== null;
  }

  /** The Merlin32 text of an expression that must evaluate to `value` (or null) */
  function merlinExpr(expr, value, scope, x, { allowLocal = true } = {}) {
    let e = expr.replace(/\s+/g, '');
    if (!SAFE_EXPR.test(e.replace(/@/g, ''))) return null;
    const syms = symbolsOf(e);
    if (!syms.every((s) => usable(s, scope) && (allowLocal || !s.startsWith('@')))) return null;
    let v;
    try { v = evaluate(expr, { resolve: (n) => r.resolve(n, scope), anon: () => { throw new Error('anon'); }, pc: x.addr }); } catch (err) { return null; }
    if (v !== value) return null;
    return e.replace(/@?[A-Za-z_][A-Za-z0-9_]*/g, (n) => {
      if (n.startsWith('@')) return `:${n.slice(1)}`;
      const o = r.origin(n);
      if (o === 'bank' && bank.labels.has(n)) return merlinName(b, n);
      if (o !== 'bank' && o !== 'include' && o !== null) return merlinName(o, n);
      return n;
    });
  }

  /** A branch / jump target: a label name usable from this scope, or the address */
  function targetText(target, x, allowLocal = true) {
    for (const y of lines) {
      if (y.addr !== target || !y.p.labels.length) continue;
      for (const lab of y.p.labels) {
        if (lab !== ':' && !lab.startsWith('@')) return merlinName(b, lab);
      }
      if (!allowLocal) continue;
      for (const lab of y.p.labels) {
        if (lab.startsWith('@') && y.scope === x.scope) return `:${lab.slice(1)}`;
        if (lab === ':' && y.scope === x.scope) return `:u${h4(target)}`;
      }
    }
    // a label of the fixed bank (in every segment)
    if (b !== '0F' && target >= 0xC000) for (const [n, a] of fixedLabels) if (a === target) return n;
    return hex4(target);
  }

  /**
   * The Merlin32 source of an instruction (no shims): { mn, operand }.  allowLocal = false for copies
   * of the instruction outside of its scope (the helpers).
   */
  function instrText(x, allowLocal = true) {
    const op = x.bytes[0];
    const d = OPS[op];
    if (!d) throw new Error(`${b}:${h4(x.addr)}: opcode ${hex2(op)} '${x.text.trim()}'`);
    const { mn, mode } = d;
    if (MODE_LEN[mode] !== x.bytes.length) throw new Error(`${b}:${h4(x.addr)}: ${x.bytes.length} bytes for ${mn} ${mode}`);
    const v8 = x.bytes[1];
    const v16 = x.bytes.length === 3 ? x.bytes.readUInt16LE(1) : null;
    let src = x.p.args.replace(/^[az]:/i, '');
    const scope = allowLocal ? x.scope : '\u0000';
    const sym = (expr, value) => merlinExpr(expr, value, scope, x);
    switch (mode) {
      case 'imp': return { mn, operand: '' };
      case 'acc': return { mn, operand: '' };
      case 'imm': {
        const e = src.replace(/^#/, '');
        let t = null;
        const lohi = e.match(/^([<>])\s*\(?(.*?)\)?$/);
        if (lohi) {
          let full;
          try { full = evaluate(lohi[2], { resolve: (n) => r.resolve(n, x.scope), anon: () => { throw new Error('anon'); }, pc: x.addr }); } catch (err) { full = null; }
          if (full !== null && ((lohi[1] === '<' ? full & 0xFF : (full >> 8) & 0xFF) === v8)) {
            const inner = merlinExpr(lohi[2], full, scope, x);
            if (inner) t = `#${lohi[1]}${inner}`;
          }
        } else {
          const inner = sym(e, v8);
          if (inner) t = `#${inner}`;
        }
        return { mn, operand: t || `#${hex2(v8)}` };
      }
      case 'zp': case 'zpx': case 'zpy': case 'indx': case 'indy': {
        const base = src.replace(/^\(/, '').replace(/\)?\s*,\s*[xXyY]\s*\)?$/, '').replace(/\)$/, '');
        const t = sym(base, v8) || hex2(v8);
        const fmtm = { zp: t, zpx: `${t},x`, zpy: `${t},y`, indx: `(${t},x)`, indy: `(${t}),y` }[mode];
        return { mn, operand: fmtm };
      }
      case 'abs': case 'absx': case 'absy': case 'ind': {
        if (mn === 'jsr' || (mn === 'jmp' && mode === 'abs')) {
          const e = sym(src, v16);
          return { mn, operand: e && !e.startsWith(':') ? e : targetText(v16, x, allowLocal) };
        }
        const base = src.replace(/^\(/, '').replace(/\s*,\s*[xXyY]\s*$/, '').replace(/\)$/, '');
        let t = sym(base, v16) || hex4(v16);
        const forced = v16 < 0x100 ? `${mn}:` : mn;
        const fmtm = { abs: t, absx: `${t},x`, absy: `${t},y`, ind: `(${t})` }[mode];
        return { mn: forced, operand: fmtm };
      }
      case 'rel': {
        const target = (x.addr + 2 + ((v8 << 24) >> 24)) & 0xFFFF;
        return { mn, operand: targetText(target, x, allowLocal), target };
      }
      default: throw new Error(mode);
    }
  }

  function instrLine(x, t, extra) {
    const bytes = [...x.bytes].map((v) => hex2(v).slice(1)).join(' ');
    const note = x.p.comment ? `  ${x.p.comment.replace(/^;\s*/, '')}` : '';
    return fmt(ins(t.mn, t.operand), `; ${h4(x.addr)} ${bytes}${extra ? `  (${extra})` : ''}${note}`.replace(/\s+$/, ''));
  }

  // --- the lines

  // A switched bank's reads of itself (the bank's code runs in its own segment): the helper reads with long
  // addressing (rom_inject.s's _LONG macros), through the operand when it names only this bank's labels,
  // else through the closest label before the address (or the first one).  Not a label inside a patch
  // (the patch's code moves it).  The fixed bank reads the selected bank: through DBR.
  const inPatch = (v) => Object.entries(PATCHES).some(([k, d]) => k.startsWith(`${b}:`)
    && v > parseInt(k.slice(3), 16) && v < parseInt(k.slice(3), 16) + d.bytes);
  const ownLabels = new Map();          // Merlin32 name -> address, $8000-$BFFF
  for (const [n, v] of bank.labels) if (v >= 0x8000 && v < 0xC000 && !inPatch(v)) ownLabels.set(merlinName(b, n), v);
  const byAddr = [...ownLabels].sort((p, q) => p[1] - q[1]);
  function longOperand(v, operand) {
    if (PLAIN || b === '0F') return null;
    const base = operand.replace(/,[xy]$/, '');
    const names = base.match(/[A-Za-z_][A-Za-z0-9_]*/g) || [];
    if (names.length && names.every((n) => ownLabels.has(n))) return base;
    let at = byAddr[0];                 // none before it: the first one (minus the offset)
    for (const e of byAddr) { if (e[1] > v) break; at = e; }
    if (!at) return null;
    const off = v - at[1];
    if (off < 0) return `${at[0]}-${-off < 0x100 ? hex2(-off) : hex4(-off)}`;
    return `${at[0]}${off ? `+${off < 0x100 ? hex2(off) : hex4(off)}` : ''}`;
  }

  let patch = null;
  const merged = new Set();             // indexes of the lines a (dp),Y helper absorbed

  const instrLines = [];                // indexes of the instruction lines, in order
  lines.forEach((x, i) => { if (isInstr(x)) instrLines.push(i); });
  const nextInstr = new Map();
  const prevInstr = new Map();
  for (let k = 0; k < instrLines.length; k++) {
    nextInstr.set(instrLines[k], instrLines[k + 1]);
    prevInstr.set(instrLines[k], instrLines[k - 1]);
  }

  function isInstr(x) {
    return x.p.op && !x.p.op.startsWith('.') && x.bytes.length > 0 && OPS[x.bytes[0]] !== undefined && x.p.op !== 'LDABRA';
  }

  // Does this instruction need a shim of its own (so it can't be absorbed by a (dp),Y helper)?
  function needsShim(x) {
    const d = OPS[x.bytes[0]];
    if (!d) return true;
    if (d.mode === 'indy' || d.mode === 'ind' || d.mode === 'indx') return true;
    if (['abs', 'absx', 'absy'].includes(d.mode) && d.mn !== 'jsr' && d.mn !== 'jmp') {
      const v = x.bytes.readUInt16LE(1);
      if (v < 0x100 || (v >= 0x2000 && v < 0x4020) || v >= 0x8000) return true;
    }
    return false;
  }

  function lineHasLabel(i) {
    return lines[i].p.labels.length > 0;
  }

  /** Is there a label on any line after index a, up to and including index c? */
  function labelBetween(a, c) {
    for (let k = a + 1; k <= c; k++) if (lines[k].p.labels.length) return true;
    return false;
  }

  lines.forEach((x, i) => {
    const raw = x.text.replace(/\s+$/, '');
    const p = x.p;
    const key = `${b}:${x.addr !== null ? h4(x.addr) : ''}`;

    if (merged.has(i)) {
      for (const lab of p.labels) out.push(merlinLabel(lab, x));
      out.push(`;           ${raw.trim().padEnd(40)}; ${h4(x.addr)}  (in the helper of the (dp),Y load)`);
      return;
    }

    // Labels
    for (const lab of p.labels) {
      out.push(merlinLabel(lab, x));
    }

    if (p.eq) {
      // equates: the bank's unique ones in xbank / equates files; here only a comment
      out.push(`; ${raw.trim()}`);
      return;
    }
    if (!p.op) {
      if (raw.trim().startsWith(';') || !raw.trim()) out.push(raw.trim() ? raw.replace(/^\s+/, '') : '');
      else if (!p.labels.length) throw new Error(`${key}: '${raw}'`);
      else if (p.comment) out.push(p.comment);
      return;
    }

    const directive = p.op;
    if (directive === '.segment') {
      out.push(`; ${raw.trim()}`);
      if (p.args.includes('VECTORS')) {
        out.push(`            ds    $FFFA-*,$00`);
      }
      return;
    }
    if (['.include', '.import', '.export', '.macro', '.endmacro', '.if', '.else', '.endif'].includes(directive)) {
      out.push(`; ${raw.trim()}`);
      return;
    }
    if (directive === '.align') {
      if (x.bytes.length) out.push(fmt(`            ds    ${x.bytes.length},$00`, `; ${raw.trim()}`));
      return;
    }
    if (['.byte', '.word', '.faraddr', '.incbin', '.res'].includes(directive)) {
      const def = PLAIN ? null : DATA_PATCHES[key];
      if (def) {
        const now = Buffer.from(def.now.replace(/ /g, ''), 'hex');
        if (directive !== '.byte' || !x.bytes.equals(Buffer.from(def.was.replace(/ /g, ''), 'hex')) || now.length !== x.bytes.length) {
          throw new Error(`${key}: the data patch doesn't match '${raw.trim()}'`);
        }
        ctx.patchesUsed.add(key);
        ctx.shims.push({ bank: b, addr: hex4(x.addr), len: now.length, what: def.why, data: now.toString('hex') });
        out.push(`; IIgs: ${def.why} (was ${def.was})`);
        out.push(...dataLines({ ...x, bytes: now }, raw));
        return;
      }
      out.push(...dataLines(x, raw));
      return;
    }
    if (/PAGECHECK$/.test(directive)) {
      out.push(`; ${raw.trim()}`);
      return;
    }

    // LDABRA v, lbl: lda #v / beq or bne lbl
    if (directive === 'LDABRA') {
      const target = (x.addr + 4 + ((x.bytes[3] << 24) >> 24)) & 0xFFFF;
      const [v] = p.args.split(',').map((s) => s.trim());
      const imm = merlinExpr(v.replace(/^</, ''), null, x.scope, x);
      out.push(fmt(ins('lda', `#${hex2(x.bytes[1])}`), `; ${h4(x.addr)} ${raw.trim()}`));
      out.push(ins(x.bytes[2] === 0xF0 ? 'beq' : 'bne', targetText(target, x)));
      return;
    }

    if (!isInstr(x)) throw new Error(`${key}: can't convert '${raw.trim()}'`);

    const t = instrText(x);

    if (!PLAIN) {
      // Inside a patch: drop the original instruction (keep it as a comment)
      if (patch && x.addr < patch.end) {
        if (x.addr + x.bytes.length > patch.end) throw new Error(`${key}: patch at ${h4(patch.start)} ends inside an instruction`);
        out.push(`;           ${raw.trim().padEnd(40)}; ${h4(x.addr)}  (patched)`);
        if (x.addr + x.bytes.length === patch.end) { out.push(...nop(patch.def.bytes - patch.def.size)); patch = null; }
        return;
      }
      if (patch) throw new Error(`${key}: patch at ${h4(patch.start)} not closed`);
      if (PATCHES[key]) {
        const def = PATCHES[key];
        ctx.patchesUsed.add(key);
        ctx.shims.push({ bank: b, addr: hex4(x.addr), len: def.bytes, what: def.why });
        out.push(`; IIgs: ${def.why}`);
        out.push(...(def.lines || []));
        out.push(`;           ${raw.trim().padEnd(40)}; ${h4(x.addr)}  (patched)`);
        patch = { start: x.addr, end: x.addr + def.bytes, def };
        if (x.addr + x.bytes.length > patch.end) throw new Error(`${key}: patch at ${h4(x.addr)} ends inside an instruction`);
        if (x.addr + x.bytes.length === patch.end) { out.push(...nop(def.bytes - def.size)); patch = null; }
        return;
      }

      const shim = shimFor(x, t, i);
      if (shim) {
        out.push(...shim);
        return;
      }
    }

    out.push(instrLine(x, t));
  });

  if (patch) throw new Error(`${b}: patch at ${h4(patch.start)} not closed`);

  // --- data

  function dataLines(x, raw) {
    const res = [];
    const p = x.p;
    const bytes = x.bytes;
    if (p.op === '.word' && bytes.length) {
      const args = p.args.split(',').map((s) => s.trim());
      const items = [];
      for (let k = 0; k < bytes.length / 2; k++) {
        const v = bytes.readUInt16LE(k * 2);
        const e = args[k] !== undefined ? merlinExpr(args[k], v, x.scope, x) : null;
        items.push(e || hex4(v));
      }
      for (let k = 0; k < items.length; k += 8) res.push(fmt(`            dw    ${items.slice(k, k + 8).join(',')}`, k === 0 ? `; ${h4(x.addr)}${p.comment ? `  ${p.comment.replace(/^;\s*/, '')}` : ''}` : ''));
      return res;
    }
    if (!bytes.length) { res.push(`; ${raw.trim()}`); return res; }
    const note = p.op === '.incbin' ? `${p.op} ${p.args}` : (/[A-Za-z_@]/.test(p.args.replace(/\$[0-9A-Fa-f]+/g, '')) ? `${p.op} ${p.args}` : '');
    for (let k = 0; k < bytes.length; k += 16) {
      const chunk = [...bytes.slice(k, k + 16)].map(hex2).join(',');
      const c = k === 0 ? `; ${h4(x.addr)}${note ? `  ${note}` : ''}${p.comment ? `  ${p.comment.replace(/^;\s*/, '')}` : ''}` : '';
      res.push(fmt(`            db    ${chunk}`, c));
    }
    return res;
  }

  // --- shims (the port only)

  /** The hook for a PPU / APU register access (null if none): rom_inject.s's, or a wrapper around its STA_ / LDA_ hook */
  function hookFor(mn, v, idx) {
    const hook = `${mn.toUpperCase()}_${h4(v)}${idx}`;
    if (HOOKS.has(hook)) return hook;
    const base = { stx: 'STA', sty: 'STA', ldx: 'LDA', ldy: 'LDA' }[mn];
    if (base && HOOKS.has(`${base}_${h4(v)}${idx}`)) return ctx.hookWrapper('0F', mn, `${base}_${h4(v)}${idx}`, hook);
    return null;
  }

  function isRegister(v) { return (v >= 0x2000 && v < 0x2008) || (v >= 0x4000 && v < 0x4018); }
  function contiguous(a, c) { return a.addr + a.bytes.length === c.addr; }

  /**
   * The helper lines that do what instruction y does, when a (dp),Y helper absorbs it (null if it can't):
   * plain instructions are copied, register accesses call their hook, (dp),Y loads their core and
   * (dp),Y stores are copied.
   */
  function absorbText(y) {
    if (PATCHES[`${b}:${h4(y.addr)}`]) return null;
    const { mn, mode } = OPS[y.bytes[0]];
    if (CONTROL.has(mn)) return null;
    // Not the stack instructions: inside the helper, the helper's own return address is on top of the stack
    if (['pha', 'php', 'pla', 'plp', 'tsx', 'txs'].includes(mn)) return null;
    const c = `; ${h4(y.addr)} ${y.text.trim()}`;
    if (mode === 'indy') {
      const yt = instrText(y, false);
      if (LOADS.has(mn)) return [fmt(ins('jsr', ctx.indCore(b, mn, yt.operand.replace(/^\(|\),y$/g, ''))), c)];
      return [fmt(ins(yt.mn, yt.operand), c)];
    }
    if (['abs', 'absx', 'absy'].includes(mode)) {
      const v = y.bytes.readUInt16LE(1);
      if (isRegister(v)) {
        const hook = hookFor(mn, v, mode === 'absx' ? '_X' : mode === 'absy' ? '_Y' : '');
        return hook ? [fmt(ins('jsr', hook), c)] : null;
      }
    }
    if (needsShim(y)) return null;
    const yt = instrText(y, false);
    return [fmt(ins(yt.mn, yt.operand), c)];
  }

  function shimFor(x, t, i) {
    const op = x.bytes[0];
    const { mn, mode } = OPS[op];
    if (mn === 'txs') {
      ctx.errors.push(`${b}:${h4(x.addr)}: txs: the NES stack is not page $01 in native mode -- add a patch`);
      return null;
    }
    const bytesTxt = [...x.bytes].map((v) => hex2(v).slice(1)).join(' ');
    const where = `${h4(x.addr)} ${bytesTxt}`;
    const record = (what, len = x.bytes.length, at = x.addr) => ctx.shims.push({ bank: b, addr: hex4(at), len, what });
    const orig = `${mn} ${t.operand}`.trim();

    if (['abs', 'absx', 'absy'].includes(mode) && mn !== 'jsr' && mn !== 'jmp') {
      const v = x.bytes.readUInt16LE(1);
      const idx = mode === 'absx' ? '_X' : mode === 'absy' ? '_Y' : '';

      // PPU / APU registers
      if (isRegister(v)) {
        const hook = hookFor(mn, v, idx);
        if (!hook && mn.startsWith('st') && [0x4009, 0x400D].includes(v)) {
          record(`${orig} -> nop (an unused APU register)`);
          return [`;           ${x.text.trim().padEnd(40)}; ${h4(x.addr)}  (an unused APU register)`, ...nop(3)];
        }
        if (!hook) { ctx.errors.push(`${b}:${h4(x.addr)}: no hook for '${x.text.trim()}' in rom_inject.s`); return null; }
        record(`${orig} -> jsr ${hook}`);
        return [fmt(ins('jsr', hook), `; ${where}  (${orig})`)];
      }
      // MMC1 register writes
      if (v >= 0x8000 && mn === 'sta' && mode === 'abs') {
        const hook = MMC1_HOOK(v);
        record(`${orig} -> jsr ${hook}`);
        return [fmt(ins('jsr', hook), `; ${where}  (${orig}: MMC1)`)];
      }
      if (v >= 0x8000 && ['stx', 'sty', 'inc', 'dec', 'asl', 'lsr', 'rol', 'ror', 'sta'].includes(mn)) {
        ctx.errors.push(`${b}:${h4(x.addr)}: write to ROM '${x.text.trim()}'`); return null;
      }
      // Reads of the switched bank: with DBR = K
      if (v >= 0x8000 && v < 0xC000) {
        const operand = instrText(x, false).operand;
        const name = ctx.romRead(b, mn, mode, operand, longOperand(v, operand));
        record(`${orig} -> jsr ${name}`);
        return [fmt(ins('jsr', name), `; ${where}  (${orig}: the switched bank)`)];
      }
      // The NES zero page through absolute addressing: the direct page
      if (v < 0x100) {
        const dp = instrText(x, false).operand.replace(/,[xy]$/, '');
        if (mode === 'abs' || (mode === 'absx' && !['ldx', 'stx'].includes(mn))) {
          record(`${orig} -> dp`);
          return [fmt(ins(mn, mode === 'absx' ? `${dp},x` : dp), `; ${where}  (${orig}: the zero page)`), ...nop(1)];
        }
        if (mode === 'absy' && mn === 'ldx') {
          record(`${orig} -> dp`);
          return [fmt(ins('ldx', `${dp},y`), `; ${where}  (${orig}: the zero page)`), ...nop(1)];
        }
        const name = ctx.zpAbsY(b, mn, dp);
        record(`${orig} -> jsr ${name}`);
        return [fmt(ins('jsr', name), `; ${where}  (${orig}: the zero page)`)];
      }
      // $0100-$01FF: FF1 keeps a few variables in the stack page (unk_0100, tmp_hi), only ever with
      // absolute addressing, so they stay in bank $00's copy of the page (the NES stack is in bank $00)
      return null;
    }

    if (mode === 'ind') {
      const v = x.bytes.readUInt16LE(1);
      const name = ctx.jmpInd(b, v, instrText(x, false).operand.replace(/^\(|\)$/g, ''));
      record(`${orig} -> jmp ${name}`);
      return [fmt(ins('jmp', name), `; ${where}  (${orig}: the pointer is in the NES RAM)`)];
    }

    // (dp),Y loads, and the (dp,X) loads that follow ldx #$00 (as (dp),Y with Y = 0)
    const isIndx = mode === 'indx';
    if ((mode === 'indy' || isIndx) && LOADS.has(mn)) {
      const ni = nextInstr.get(i);
      const pi = prevInstr.get(i);
      const nx = ni !== undefined ? lines[ni] : null;
      const pv = pi !== undefined ? lines[pi] : null;
      if (isIndx && !(pv && pv.bytes[0] === 0xA2 && pv.bytes[1] === 0 && contiguous(pv, x))) {
        ctx.errors.push(`${b}:${h4(x.addr)}: (dp,X) '${x.text.trim()}' without ldx #$00 before it: add a patch`); return null;
      }
      const ptr = instrText(x, false).operand.replace(/^\(|\),y$|,x\)$/g, '');
      const core = ctx.indCore(b, mn, ptr);
      const self = isIndx
        ? [ins('sty', SCRATCH_Y), ins('ldy', '#$00'), fmt(ins('jsr', core), `; ${h4(x.addr)} ${x.text.trim()}`),
          ins('php'), ins('ldy', SCRATCH_Y), ins('plp')]
        : [fmt(ins('jsr', core), `; ${h4(x.addr)} ${x.text.trim()}`)];

      let before = null;
      let after = null;
      let afterText = null;
      let beforeText = null;
      let tail = 'rts';
      if (nx && contiguous(x, nx) && !labelBetween(i, ni) && (afterText = absorbText(nx))) after = ni;
      else if (nx && contiguous(x, nx) && !labelBetween(i, ni) && OPS[nx.bytes[0]].mn === 'jsr') {
        after = ni;
        tail = 'jsr';
        afterText = [fmt(ins('jmp', instrText(nx, false).operand), `; ${h4(nx.addr)} ${nx.text.trim()}  (its RTS returns to the call site)`)];
      } else if (nx && contiguous(x, nx) && !labelBetween(i, ni) && OPS[nx.bytes[0]].mode === 'rel') {
        // a branch: when it is taken, the helper returns to its target instead of the call site
        after = ni;
        tail = 'branch';
        const target = (nx.addr + 2 + ((nx.bytes[1] << 24) >> 24)) & 0xFFFF;
        const site = `_S${b}_${h4(x.addr)}`;
        afterText = [
          fmt(ins(OPS[nx.bytes[0]].mn, `${site}T`), `; ${h4(nx.addr)} ${nx.text.trim()}`),
          ins('rts'),
          fmt(`${site}T`.padEnd(12) + `sta   ${SCRATCH_A}`, `; taken: return to ${hex4(target)}`),
          ins('php'),
          ins('lda', `#${hex2((target - 1) & 0xFF)}`), ins('sta', '2,s'),
          ins('lda', `#${hex2((target - 1) >> 8)}`), ins('sta', '3,s'),
          ins('lda', SCRATCH_A), ins('plp'), ins('rts'),
        ];
      } else if (pv && contiguous(pv, x) && !labelBetween(pi, i) && !merged.has(pi) && (beforeText = absorbText(pv))) before = pi;
      else { ctx.errors.push(`${b}:${h4(x.addr)}: (dp),Y load '${x.text.trim()}' with no instruction to absorb: add a patch`); return null; }

      const body = [...(beforeText || []), ...self, ...(afterText || [])];
      if (tail === 'rts') body.push(ins('rts'));
      const start = before !== null ? lines[before] : x;
      const last = after !== null ? lines[after] : x;
      const len = last.addr + last.bytes.length - start.addr;
      const name = ctx.indSite(b, start.addr, body);
      record(`${before !== null ? 'prev + ' : ''}${orig}${after !== null ? ' + next' : ''} -> jsr ${name}`, len, start.addr);

      const res = [];
      if (before !== null) {
        // the previous instruction was already written: take it back
        const prevLine = out.findLastIndex((l) => l.includes(`; ${h4(lines[before].addr)} `));
        out.splice(prevLine, 1, `;           ${lines[before].text.trim().padEnd(40)}; ${h4(lines[before].addr)}  (in the helper of the (dp),Y load)`);
        res.push(fmt(ins('jsr', name), `; ${h4(start.addr)}  (${lines[before].text.trim()} / ${orig}: the pointer can be in the switched bank)`));
        res.push(...nop(len - 3));
        res.push(`;           ${x.text.trim().padEnd(40)}; ${h4(x.addr)}  (in the helper)`);
      } else {
        res.push(fmt(ins('jsr', name), `; ${where}  (${orig}${after !== null ? ` / ${lines[after].text.trim()}` : ''}: the pointer can be in the switched bank)`));
        res.push(...nop(len - 3));
        if (after !== null) merged.add(after);
      }
      return res;
    }
    if (isIndx) { ctx.errors.push(`${b}:${h4(x.addr)}: (dp,X) '${x.text.trim()}': add a patch`); return null; }
    return null;
  }

  return out;
}

// ---------------------------------------------------------------------------------------------------
// The helpers: one file per bank (helpers_XX.s); the fixed bank's are in every segment at the same
// address.

function makeContext() {
  const helpers = {};
  for (const b of ASM_BANKS) helpers[b] = { lines: [], names: new Map(), n: 0 };
  const add = (b, key, name, body) => {
    const h = helpers[b];
    if (h.names.has(key)) return h.names.get(key);
    h.names.set(key, name);
    h.lines.push(...body, '');
    return name;
  };
  const restoreBank = [ins('php'), ins('pha'), ins('lda', '#^ROMBase'), ins('pha'), ins('plb'), ins('pla'), ins('plp')];

  return {
    shims: [],
    errors: [],
    patchesUsed: new Set(),
    helpers,

    // abs / abs,X / abs,Y read of $8000-$BFFF: with DBR = K (the selected bank, since the MMC1 shim runs
    // the code in its bank's copy of the fixed bank).  long: the address, for a switched bank's read of
    // itself with long addressing (OP_LONG[_X|_Y])
    romRead(b, mn, mode, operand, long) {
      const key = `R ${mn} ${operand}`;
      const name = `_R${b}_${String(helpers[b].n++).padStart(3, '0')}`;
      const macro = `${mn.toUpperCase()}_LONG${{ abs: '', absx: '_X', absy: '_Y' }[mode]}`;
      if (long && MACROS.has(macro)) return add(b, key, name, [fmt(`${name.padEnd(12)}${macro} ${long}`, `; ${mn} ${operand}`)]);
      return add(b, key, name, [`${name}`, ins('phk'), ins('plb'), ins(mn, operand), ...restoreBank, ins('rts')]);
    },

    // op dp,Y (abs,Y to the zero page; the 6502 has no dp,Y for these): through X
    zpAbsY(b, mn, dp) {
      const key = `Z ${mn} ${dp}`;
      const name = `_Z${b}_${String(helpers[b].n++).padStart(3, '0')}`;
      return add(b, key, name, [`${name}`, ins('stx', SCRATCH_X), ins('php'), ins('tyx'), ins('plp'), ins(mn, `${dp},x`),
        ins('php'), ins('ldx', SCRATCH_X), ins('plp'), ins('rts')]);
    },

    // jmp (ptr): the 65816 reads the pointer from bank $00; the pointer is in the NES RAM.  JMP_ABS_IND
    // (rom/rom_inject.s): pei / rti from the zero page (lda / rti past it), in the same bank, nothing patched
    jmpInd(b, v, operand) {
      const key = `J ${v}`;
      const name = `_J${b}_${String(helpers[b].n++).padStart(3, '0')}`;
      return add(b, key, name, [fmt(`${name.padEnd(12)}JMP_ABS_IND ${v < 0x100 ? hex2(v) : hex4(v)}`, `; jmp (${operand})`)]);
    },

    // The (dp),Y load itself, by the pointer's high byte: $80-$BF with DBR = K, $00-$01 from the direct
    // page, else through DBR (the NES RAM, the cartridge RAM, the fixed bank).  lda: rom_inject.s's
    // MMC1_LDA_IND_Y, which does the same
    indCore(b, mn, ptr) {
      const key = `I ${mn} ${ptr}`;
      const name = `_I${b}_${String(helpers[b].n++).padStart(3, '0')}`;
      if (mn === 'lda') return add(b, key, name, [`${name.padEnd(12)}MMC1_LDA_IND_Y ${ptr}`]);
      const isLda = mn === 'lda';
      const saveA = isLda ? [] : [ins('sta', SCRATCH_A)];
      const getA = isLda ? [] : [ins('lda', SCRATCH_A)];
      const ptrHi = /^\$[0-9A-F]{2}$/.test(ptr) ? hex2(parseInt(ptr.slice(1), 16) + 1) : `${ptr}+1`;
      return add(b, key, name, [
        `${name}`, ...saveA,
        ins('lda', ptrHi),
        ins('bmi', `${name}H`),
        ins('bit', '#$FE'),
        ins('beq', `${name}Z`),
        `${name}O`, ...getA,
        ins(mn, `(${ptr}),y`),
        ins('rts'),
        `${name}H`.padEnd(12) + 'bit   #$40',
        ins('bne', `${name}O`),
        ...getA, ins('phk'), ins('plb'), ins(mn, `(${ptr}),y`), ...restoreBank, ins('rts'),
        // zero page: the byte at ptr + Y in the direct page (no page crossing)
        `${name}Z`.padEnd(12) + `stx   ${SCRATCH_X}`,
        ins('php'), ins('tya'), ins('clc'), ins('adc', ptr), ins('tax'), ins('plp'), ...getA,
        ins(mn, '$00,x'), ins('php'), ins('ldx', SCRATCH_X), ins('plp'), ins('rts'),
      ]);
    },

    // stx / sty / ldx / ldy on a register that only has an STA_ / LDA_ hook (the hooks keep A, X, Y, P)
    hookWrapper(b, mn, hook, name) {
      const r = mn[2];                      // x or y
      const body = mn.startsWith('st')
        ? [name, ins('php'), ins('pha'), ins(`t${r}a`), ins('jsr', hook), ins('pla'), ins('plp'), ins('rts')]
        : [name, ins('sta', SCRATCH_A), ins('jsr', hook), ins(`ta${r}`), ins('lda', SCRATCH_A), ins(`in${r}`), ins(`de${r}`), ins('rts')];
      return add(b, `W ${name}`, name, body);
    },

    // A (dp),Y load site: the absorbed instruction(s) and the core
    indSite(b, addr, body) {
      const name = `_S${b}_${h4(addr)}`;
      return add(b, `S ${addr}`, name, [name, ...body]);
    },
  };
}

// ---------------------------------------------------------------------------------------------------
// Output

const HEADER = (what) => [
  `; Final Fantasy -- generated by tools/convert.js from the ca65 disassembly (src/, ${'https://github.com/Entroper/FF1Disassembly'}).`,
  '; Do not edit: change the converter (its PATCHES and DATA_PATCHES tables hold the hand patches) or support.s, and run it again.',
  `; ${what}`,
  '',
];

function equatesFile() {
  const out = HEADER('The RAM map and the constants (variables.inc, Constants.inc)');
  for (const [name, def] of all.includes) {
    if (RESERVED.has(name)) continue;
    const v = includeValues.get(name);
    const val = v >= 0 && v < 0x100 ? hex2(v) : v >= 0 && v < 0x10000 ? hex4(v) : `${v}`;
    out.push(fmt(`${name.padEnd(27)} equ   ${val}`, def.comment || `; ${def.expr}`));
  }
  // the banks' own equates with a unique name
  for (const b of ASM_BANKS) {
    for (const [name, def] of banks[b].equates) {
      if (name.includes('@') || !usableBankEquate(name)) continue;
      const v = resolvers[b].resolve(name);
      out.push(fmt(`${name.padEnd(27)} equ   ${v < 0x100 && v >= 0 ? hex2(v) : hex4(v)}`, `; bank ${b}: ${def.expr}`));
    }
  }
  return out;
}

/** The other banks' labels for a segment: every switched bank but the segment's own (and the fixed bank,
 *  which is in every segment).  plain: also the fixed bank's labels (a plain bank is assembled alone). */
function xbankFile(seg, plain) {
  const out = HEADER(`The labels of the other banks, for bank $${seg}'s segment`);
  for (const o of ASM_BANKS) {
    if (o === seg) continue;
    if (o === '0F') {
      if (!plain) continue;
      for (const [n, a] of fixedLabels) out.push(`${n.padEnd(35)} equ   ${hex4(a)}                    ; bank 0F`);
      continue;
    }
    for (const n of banks[o].exports) {
      if (!banks[o].labels.has(n)) continue;
      out.push(`${merlinName(o, n).padEnd(35)} equ   ${hex4(banks[o].labels.get(n))}                    ; bank ${o}`);
    }
  }
  return out;
}

function segmentFile(seg) {
  const isBase = seg === '00';
  const out = [
    `; Final Fantasy -- the segment of PRG bank $${seg} (generated by tools/convert.js; see docs/PORTING_GUIDE.md)`,
    ';',
    isBase
      ? '; Bank $00 is ROMBase: the NES RAM ($0000-$07FF), the cartridge RAM ($6000-$7FFF) and the data bank of the NES code.'
      : '; One of the 16 consecutive PRG banks (ROMBase + n).  The MMC1 shim jumps to the same address in the selected bank.',
    '',
    '            mx    %11',
    isBase ? 'ROMBase     ENT' : 'ROMBase     EXT',
    '',
    '            put   ../../core/Defs.s',
    '            put   equates.s                   ; The RAM map (generated)',
    `            put   xbank_${seg}.s                  ; The other banks' labels (generated)`,
    '            put   Config.s',
    '',
    `ROM_BASE_BANK equ ${isBase ? 1 : 0}                               ; bank_0F.s: 1 = with the IRQ vector`,
    '',
  ];
  if (isBase) {
    out.push(
      '            ds    $0800                       ; The NES RAM (the zero page and the stack are the NES task\'s',
      '                                              ; direct page and stack, in bank $00)',
      '            ds    $10                         ; Scratch bytes for the helpers ($0800-$080F)',
      '            ds    \\,$00',
      'y_exclude   ENT                               ; Table of excluded sprite Y values (InitYExclude)',
      '            ds    256',
      'tile_exclude ENT                              ; Table of excluded tiles',
      '            ds    256',
      '            put   ../../ppu/ppu_reg_vars.s    ; PPU state: only in the base bank',
      '            ds    $3000-*',
    );
  } else {
    out.push(
      '            put   ../../ppu/ppu_reg_vars_ext.s',
      '            ds    $3000-*',
    );
  }
  const shared = [
    '            put   ../../rom/rom_inject.s',
    '            put   helpers_0F.s',
    '            put   support.s',
    'ROMSharedEnd',
  ];
  out.push(
    '; The support area: the register hooks, the fixed bank\'s helpers and the game\'s support code are at the',
    '; same address in every bank (the fixed bank calls them); then this bank\'s own helpers',
  );
  if (isBase) {
    out.push(
      'ROMShared                                     ; The code all the banks share (rom/rom_banks.s)',
      ...shared,
      '',
      `ROM_BANK_COUNT equ ${ALL_BANKS.length}`,
      '            put   ../../rom/rom_banks.s       ; Copies the shared code to the other banks at start-up',
      '            mx    %11',
    );
  } else {
    out.push(
      '; The support code is copied from bank $00 at start-up (rom/rom_banks.s): the dum has its labels, not its bytes',
      '            dum   $3000',
      ...shared,
      '            dend',
      '            ds    ROMSharedEnd-*',
    );
  }
  if (SWITCHED.includes(seg)) out.push(`            put   helpers_${seg}.s`);
  out.push(
    '',
    '            ds    $6000-*',
    isBase ? '            ds    $2000                       ; The cartridge RAM ($6000-$7FFF)' : '            ds    $8000-*',
    '',
    `; PRG bank $${seg} ($8000-$BFFF)`,
  );
  if (SWITCHED.includes(seg)) out.push(`            put   bank_${seg}.s`);
  else out.push(`            putbin dat/bank_${seg}.bin`);
  out.push(
    '            ds    $C000-*',
    '',
    '; The fixed bank ($C000-$FFFF)',
  );
  if (isBase) out.push('            put   bank_0F.s');
  else {
    out.push(
      '            dum   $C000                       ; (copied from bank $00 at start-up, like the support code)',
      '            put   bank_0F.s',
      '            dend',
      '            ds    65536-*',
    );
  }
  return out;
}

function main() {
  const ctx = makeContext();
  const outputs = {};
  for (const b of ASM_BANKS) outputs[b] = convertBank(b, ctx);
  if (ctx.errors.length) {
    for (const e of ctx.errors) console.error(`convert: ${e}`);
    throw new Error(`${ctx.errors.length} instruction(s) need a patch`);
  }
  if (!PLAIN) {
    const missing = [...Object.keys(PATCHES), ...Object.keys(DATA_PATCHES)].filter((k) => !ctx.patchesUsed.has(k));
    if (missing.length) throw new Error(`patches not applied: ${missing.join(', ')}`);
  }

  if (!PLAIN) {
    // The runtime reads the vectors from the base bank only, and Merlin32 rejects a dum that ends at $10000
    const irq = outputs['0F'].findIndex((l) => /^\s+dw\s+OnIRQ\b/.test(l));
    if (irq < 0) throw new Error('bank 0F: no IRQ vector line');
    outputs['0F'].splice(irq, 1, '            DO    ROM_BASE_BANK                     ; (not in the dums: they can\'t end at $10000)',
      outputs['0F'][irq], '            FIN');
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const write = (f, lines) => fs.writeFileSync(path.join(OUT_DIR, f), `${lines.join('\n')}\n`);

  write('equates.s', equatesFile());
  for (const b of ASM_BANKS) {
    const what = b === '0F' ? 'PRG bank $0F, the fixed bank ($C000-$FFFF, the vectors at $FFFA)' : `PRG bank $${b} ($8000-$BFFF)`;
    write(`bank_${b}.s`, [...HEADER(what), '            mx    %11', '', ...outputs[b]]);
  }

  if (PLAIN) {
    for (const b of ASM_BANKS) {
      write(`xplain_${b}.s`, xbankFile(b, true));
      write(`Plain_${b}.s`, [
        `; Final Fantasy -- PRG bank $${b} without the shims, assembled on its own by tools/plain.js to check the`,
        '; conversion: it must be the original bank, byte for byte.',
        '',
        `            dsk   bank_${b}.bin`,
        `            org   ${b === '0F' ? '$C000' : '$8000'}`,
        '            mx    %11',
        '            put   equates.s',
        `            put   xplain_${b}.s`,
        `            put   bank_${b}.s`,
        ...(b === '0F' ? [] : ['            ds    $C000-*,$00']),
      ]);
    }
    return;
  }

  for (const b of ASM_BANKS) {
    write(`helpers_${b}.s`, [...HEADER(b === '0F'
      ? 'The fixed bank\'s helpers (in every segment, at the same address; see tools/convert.js)'
      : `Bank $${b}'s helpers (see tools/convert.js)`), '            mx    %11', '', ...ctx.helpers[b].lines]);
  }
  for (const seg of ALL_BANKS) {
    write(`xbank_${seg}.s`, xbankFile(seg, false));
    write(`rom_${seg}.s`, segmentFile(seg));
  }
  fs.mkdirSync(path.join(GAME_DIR, 'dat'), { recursive: true });
  for (const seg of ALL_BANKS) {
    if (SWITCHED.includes(seg)) continue;
    // the data banks, and the fixed bank's image for when bank $0F is selected at $8000 (data only)
    const src = seg === '0F' ? 'bank_0F.bin' : `bank_${seg}.dat`;
    fs.copyFileSync(path.join(BUILD_DIR, src), path.join(GAME_DIR, 'dat', `bank_${seg}.bin`));
  }
  fs.writeFileSync(path.join(__dirname, 'shims.json'), `${JSON.stringify(ctx.shims, null, 1)}\n`);
  const count = (re) => ctx.shims.filter((s) => re.test(s.what)).length;
  console.log(`convert: ${ctx.shims.length} shims: ${count(/-> jsr (STA|STX|STY|LDA|LDX|BIT)_[0-9A-F]{4}/)} register, ${count(/MMC1/)} MMC1, `
    + `${count(/_R[0-9A-F]{2}_/)} switched-bank reads, ${count(/_S[0-9A-F]{2}_/)} (dp),Y loads, ${count(/-> dp|_Z/)} zero page, `
    + `${count(/_J/)} jmp (ind), ${ctx.patchesUsed.size} patches`);
}

main();
