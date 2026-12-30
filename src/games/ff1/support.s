; Final Fantasy -- the support area: the routines the converted ROM's patches call (tools/convert.js,
; PATCHES).  Put by every PRG bank's segment (rom_XX.s) right after the fixed bank's helpers, so it is at
; the same address in every bank: the fixed bank calls it with JSR from whichever bank is selected.
;
; Called with JSR from the ROM: 8-bit registers, DBR = ROMBase (the NES RAM), D = the NES zero page.

            mx    %11

dlgSplitLine EXT                              ; Main.s: the dialogue box split (DialogSplit_GS)
dlgSplitNT  EXT
dlgFrame    EXT
wipeTop     EXT                               ; Main.s: the map transition wipe's band (WipeBand_GS)
wipeLen     EXT
wipeFrame   EXT
wipeRestart EXT
wipeHold    EXT                               ; Main.s: the ROM waits for the renderer (WipeSync_GS)
wipeSeq     EXT
wipeDone    EXT
skipWipe    EXT                               ; Main.s: the GAME menu's options
skipBox     EXT
palCycOn    EXT                               ; Main.s: the palette cycling fade (PalCycApply)
palCycStep  EXT
shutClosed  EXT                               ; Main.s: the story screens' shutters (ShutterOpen_GS)
shutFrame   EXT

; The ROM's RAM that the disassembly names only by address.  (Its tmp, $10-$1F, is written as values: the
; runtime has a tmp of its own.)
gen_count     equ   $10                       ; tmp: PartyGen_GS's byte counter
wipe_top      equ   $14                       ; tmp+4: the wipe band's first line + 11 (ScreenWipeFrame)
wipe_lines    equ   $15                       ; tmp+5: the band's lines
dlgbox_nt     equ   $1A                       ; tmp+10: the dialogue box's PPUCTRL (DialogueBox_Frame)
dlgbox_ht     equ   $1B                       ; tmp+11: the box's height - 8
status_ppuaddr equ  $88                       ; 2 bytes: the PPU address of the battle's status text
btlstr_ptr    equ   $8A                       ; 2 bytes: DrawBattleString's target in the message buffer
btl_fadecount equ   $68B4                     ; BattleFadeOut's shade counter, 4 down to 1
ShopFrame_0E  equ   $A727                     ; ShopFrame: a bank $0E label, not defined in the other banks

; Scratch in bank $00, below the support area.  $0800-$0802 are the converter's helpers' (SCRATCH_A / X /
; Y, tools/convert.js).
stk_ret       equ   $0803                     ; 2 bytes: a return address, moved to the new stack
stk_a         equ   $0805                     ; A, kept (ResetStack_GS)
stk_page      equ   $0806                     ; 2 bytes: the stack's page (WarpStack_GS)
battleShift   equ   $0808                     ; The rows the battle box is moved up (BattleBoxY_GS)

; Keep a value recorded for the render while every frame records it: ]1 = the value, ]2 = its flag, which
; the frame that recorded it set.  A frame without one clears the value.  At the end of each frame.
KEEP_IF_SET mac
            ldal  ]2
            bne   keep
            lda   #0
            stal  ]1
keep        lda   #0
            stal  ]2
            <<<

; WaitForVBlank ($FEA8): on the NES it enables the NMI and spins; the NMI handler ($FE9C) writes
; soft2000 to PPUCTRL, reads PPUSTATUS, drops its RTI frame and returns to WaitForVBlank's caller.  Here
; the frame ends with a yield: the runtime runs the NMI handler (now just an RTL) at the start of the
; next frame and returns.  Then do what the handler did, and return to the caller.
WaitForVBlank_GS
            KEEP_IF_SET dlgSplitLine;dlgFrame ; The dialogue split
            KEEP_IF_SET wipeLen;wipeFrame     ; The wipe band
            KEEP_IF_SET shutClosed;shutFrame  ; The story shutters
            lda   soft2000
            ora   #$80                        ; The NMI on: the runtime only runs frames with it set
            jsr   STA_2000
            jsl   yield                       ; The end of this frame
            lda   soft2000                    ; The NMI handler's work
            jsr   STA_2000
            jsr   LDA_2002
            rts

; The battle's controller reads (GetJoyInput, bank $0B $9A06; DoFrame_WithInput, bank $0C $97CA): strobe the
; pad and ROR the 8 buttons from $4016 into btl_input, A first, so A ends in bit 0: the runtime's byte (A in
; bit 7) reversed.  X is kept; returns Y = 0, as the loops left it (the code after them reloads btl_input).
ReadJoyBattle_GS
            phx
            ldx   #0
            jsl   NES_ReadJoy
            oral  TestJoyOr
            ldy   #8
:rev        asl                               ; A (bit 7) first ...
            ror   btl_input                   ; ... ends in bit 0
            dey
            bne   :rev
            plx
            rts

; ReadJoypadData ($D7C9): strobe the pad and ROL the 8 buttons from $4016 into joy, A first.  The
; runtime's controller byte (NES_ReadJoy, X = the port) has the same layout.  Returns X = 0, as the loop did.
NES_ReadJoy EXT                               ; rom/rom_input.s (MAIN)
TestJoyOr   EXT                               ; Main.s: buttons a test harness sets (gs2-mcp write_mem)

ReadJoy_GS
            ldx   #0
            jsl   NES_ReadJoy
            oral  TestJoyOr                   ; Always 0, unless a test harness presses buttons
            sta   joy
            ldx   #0
            rts

; The stack resets.  The NES stack is the page after the NES zero page in bank $00 (nesStackTop,
; rom/rom_exec.s), not page $01: in native mode with 8-bit X, txs would set S = $00xx, on the system's
; direct page.  Every txs is patched, so S's high byte is always the NES stack page; these only set the
; low byte.

; ldx #$FF / txs ($C022, game start; $C0D1, EnterOverworldLoop): S = the top of the NES stack page.  A is
; kept, X = $FF (and its flags), as the original left them.
ResetStack_GS
            sta   stk_a
            pla                               ; The return address, off the old stack
            sta   stk_ret
            pla
            sta   stk_ret+1
            rep   #$20
            mx    %01
            tsc
            ora   #$00FF                      ; The top of the stack page
            tcs
            sep   #$20
            mx    %11
            lda   stk_ret+1                   ; The return address, on the new stack
            pha
            lda   stk_ret
            pha
            lda   stk_a
            ldx   #$FF
            rts

; clc / adc #6 / tax / txs ($B0E4, the WARP spell): A = the stack pointer's low byte (tsx / txa before it);
; drop three JSRs.  Returns with A = X = the new low byte (and its flags), as the original left them.
WarpStack_GS
            clc
            adc   #6
            tax
            pla                               ; The return address, off the old stack
            sta   stk_ret
            pla
            sta   stk_ret+1
            rep   #$20
            mx    %01
            tsc
            and   #$FF00                      ; The stack page ...
            sta   stk_page
            txa                               ; ... and the new low byte (X is 8-bit: $00xx)
            ora   stk_page
            tcs
            sep   #$20
            mx    %11
            lda   stk_ret+1                   ; The return address, on the new stack
            pha
            lda   stk_ret
            pha
            txa
            rts

; $AC82 (bank $0C): swap byte Y of a character's out-of-battle and in-battle stats.  Both pointers are in
; the cartridge RAM ($6xxx), so the plain (dp),Y accesses (through DBR) are right; the pha / pla pair is
; balanced inside this routine.
SwapStatByte_GS
            lda   (btl_ob_charstat_ptr),y
            pha
            lda   (btl_ib_charstat_ptr),y
            sta   (btl_ob_charstat_ptr),y
            pla
            sta   (btl_ib_charstat_ptr),y
            rts

; DialogueBox_Frame ($D6A9): the dialogue box is a raster split.  The NES writes tmp+10 (the "offscreen"
; nametable, where the box is) to PPUCTRL, burns the VBlank and then tmp+11 - 1 scanlines from line 9 with
; WaitScanline, so lines 0 - 8 + tmp+11 show the box's nametable, the rest the map's (soft2000, written
; after this).  Record the split instead (FF1_RenderScreen, Main.s, draws it): the first line of the map,
; and the box's nametable.  dlgFrame keeps the split for the render at the end of this frame (see
; WaitForVBlank_GS).  Returns X = Y = 0, as the loops left them.
;
; With the TEXT BOX ANIM option off, the box is either completely open, or gone.
DialogSplit_GS
            ldal  skipBox
            beq   :anim
            lda   dlgbox_ht
            cmp   #$5E
            lda   #$60                        ; (keeps C) Open: the full height
            bcs   :height
            lda   #0                          ; Closing: no split, from this frame on
            stal  dlgSplitLine
            bra   :frame
:anim       lda   dlgbox_ht
:height     clc
            adc   #9                          ; the map's first line
            bcc   :line
            lda   #$FF
:line       stal  dlgSplitLine
            lda   dlgbox_nt
            and   #$03
            stal  dlgSplitNT
            lda   #1
:frame      stal  dlgFrame                    ; (0 when closing: no split)
            ldx   #0
            ldy   #0
            rts

; New Game ($C0B1): jsr NewGamePartyGeneration.  With DEBUG_PARTY (Config.s), the classes and the names come from
; debugPartyTbl instead; NewGame_LoadStartingStats, next, sets the rest.  It leaves the PPU off and the audio on, as
; the party generation does.
PartyGen_GS
            DO    1-DEBUG_PARTY
            jmp   NewGamePartyGeneration
            FIN
            DO    DEBUG_PARTY
            lda   #0
            jsr   STA_2001
            lda   #$0F
            jsr   STA_4015
            ldx   #0
            ldy   #0
:char       lda   #6                          ; The class, the ailments and the name
            sta   gen_count
:byte       lda   debugPartyTbl,x
            sta   ch_class,y
            inx
            iny
            dec   gen_count
            bne   :byte
            tya                               ; The next character: $40 bytes each
            clc
            adc   #$40-6
            tay
            bne   :char
            rts

; Class (0 = fighter, thief, black belt, red mage, white mage, black mage), ailments, name ($8A = A)
debugPartyTbl
            db    0,0,$8F,$92,$90,$91         ; FIGH
            db    2,0,$8B,$8B,$8E,$95         ; BBEL
            db    4,0,$A0,$96,$8A,$90         ; WMAG
            db    5,0,$8B,$96,$8A,$90         ; BMAG
            FIN

; The battle screen's lower boxes (the message buffer, from tile row 18).  Their strings are two rows high, with an
; empty top row (the kana's accents), so there was an empty row under the box's top border.  Without it, the text
; is next to the border and every box has one row less.  The boxes that started in row 1 of the buffer or below
; are also one row higher: the menus start in row 0, over the bottom border of the enemies' box, and the pop-up
; boxes are in rows 0 - 2, 3 - 5 and 6 - 8, the last one of the screen.  The bottom message is a row higher
; still without a defender's box (its top left corner, in row 3 of the buffer).

; DrawBattleBox ($F59E): ldy btl_msgdraw_y.  Keeps X.
BattleBoxY_GS
            ldy   #0
            lda   btl_msgdraw_y
            beq   :shift
            iny
            cmp   #7                          ; The bottom message
            bne   :shift
            lda   btl_msgbuffer+$61
            cmp   #$F7
            beq   :shift
            iny
:shift      tya
            sta   battleShift
            eor   #$FF
            sec
            adc   btl_msgdraw_y               ; Y - the shift
            tay
            rts

; DrawBattleBox ($F5BA): lda btl_msgdraw_height
BattleBoxH_GS
            lda   btl_msgdraw_height
            dec
            rts

; DrawBattleString ($F9AE): ldy btl_msgdraw_y, the row of the string's top row, for the last box drawn.  Keeps X.
BattleTextY_GS
            lda   battleShift
            eor   #$FF
            clc
            adc   btl_msgdraw_y               ; Y - the box's shift - 1
            tay
            rts

; DrawBattleString ($F9CA): sta ($8A),y / iny / inx / inx, a tile of the top row: an empty one is not drawn, as it
; can be over the box's border
BattleTextTop_GS
            cmp   #$FF
            beq   :skip
            sta   (btlstr_ptr),y
:skip       iny
            inx
            inx
            rts

; The party's status text ($AAAA, bank $0C): jsr WaitForVBlank_L, with its PPU address in $88: one row higher
StatusAddr_GS
            lda   status_ppuaddr
            sec
            sbc   #$20
            sta   status_ppuaddr
            lda   status_ppuaddr+1
            sbc   #0
            sta   status_ppuaddr+1
            jmp   WaitForVBlank_L

; The battle menus' cursors ($9A31, $9BFD, $9C0B, bank $0C): sta btlcurs_positions-1,y.  Y is the 1-based index of an
; X (odd) or a Y (even) position.
CursorUp16_GS
            pha
            tya
            lsr
            pla
            bcs   CursorSta_GS
            sbc   #8-1                        ; (carry clear)
            bra   CursorY_GS
CursorUp8_GS
            pha
            tya
            lsr
            pla
            bcs   CursorSta_GS
CursorY_GS  sec
            sbc   #8
CursorSta_GS
            sta   btlcurs_positions-1,y
            rts

; The magic menu's cursor ($9C4F, bank $0C): sta btlcursspr_y
CursorMagic_GS
            sec
            sbc   #16
            sta   btlcursspr_y
            rts

; DrawMainItemBox ($B8F2, bank $0E): jmp DrawBox.  X = the box * 4: the title (7) and the description (8) have no
; empty row under their top border.
MenuDrawBox_GS
            cpx   #7*4
            bcc   :box
            cpx   #9*4
            bcc   DrawBoxTight_GS
:box        jmp   DrawBox

; DrawBox for a box without an empty row under its top border: the text is one row higher
DrawBoxTight_GS
            jsr   DrawBox
            dec   dest_y
            rts

; The equip menus' cursor ($BEC1, bank $0E): sta spr_y / jmp DrawCursor.  X = the slot * 2, 4 slots for a character:
; character n's are n rows higher.
EquipCursor_GS
            sta   spr_y
            txa
            and   #$18                        ; The character * 8
            eor   #$FF
            sec
            adc   spr_y
            sta   spr_y
            jmp   DrawCursor

; DrawEquipMenuStrings ($ED01): sta dest_y / lda #BANK_ITEMS.  Y = the slot * 2.
EquipRow_GS
            sta   dest_y
            tya
            lsr
            lsr
            lsr                               ; The character
            eor   #$FF
            sec
            adc   dest_y
            sta   dest_y
            lda   #BANK_ITEMS
            rts

; LoadShopBoxDims ($AA54, bank $0E): sta box_ht / lda #$0E.  X = the box: the command box (3) and the gold box (4)
; have one row less.
ShopBoxH_GS
            cpx   #3
            bcc   :ht
            sbc   #1                          ; (carry set)
:ht         sta   box_ht
            lda   #$0E
            rts

; DrawShopBox ($AA3E, bank $0E): jmp DrawBox
ShopDrawBox_GS
            cpx   #3
            bcs   DrawBoxTight_GS
            jmp   DrawBox

; CommonShopLoop ($A931, bank $0E): jsr ShopFrame.  The command box's cursor (at X = $28) is one row higher; its
; position is loaded again for every frame.
ShopCursor_GS
            lda   shopcurs_x
            cmp   #$28
            bne   :frame
            lda   shopcurs_y
            sbc   #8                          ; (carry set)
            sta   shopcurs_y
:frame      jmp   ShopFrame_0E

; DrawMainMenuCharBoxBody ($B984, bank $0E): lda #>str_buf / sta text_ptr+1; and the text one row higher
CharBoxText_GS
            dec   dest_y
            lda   #>str_buf
            sta   text_ptr+1
            rts

; DrawMainMenuSubCursor ($B7B5, bank $0E): sta spr_y / jmp DrawCursor, the lower characters' ($80) one row higher
SubCursor_GS
            cmp   #$80
            bcc   :y
            lda   #$78
:y          sta   spr_y
            jmp   DrawCursor

; DrawMainMenuCursor ($B7BF, bank $0E): sta spr_y / lda #$10, one row higher
MenuCursor_GS
            sec
            sbc   #8
            sta   spr_y
            lda   #$10
            rts

; ShowDialogueBox ($D606): lda #53 / sta sq2_sfx / lda #$8E / jsr DialogueBox_Sfx, the sweep up of the opening
; box.  When the box pops open: the menu cursor's sound instead (PlaySFX_MenuMove, $AD9D in bank $0E).
DlgOpenSfx_GS
            ldal  skipBox
            bne   :pop
            lda   #53
            sta   sq2_sfx
            lda   #$8E
            jmp   DialogueBox_Sfx
:pop        lda   #%01111010
            jsr   STA_4004
            lda   #%10011011
            jsr   STA_4005
            lda   #$20
            jsr   STA_4006
            lsr
            jsr   STA_4007
            sta   sq2_sfx                     ; $10 frames
            rts

; ShowDialogueBox ($D615): lda #$08 / sta tmp+11, the height the box starts to open at.  It grows by 2 up to
; $60: starting at $5E, the loop does one frame.
DlgOpenStart_GS
            ldal  skipBox
            beq   :anim
            lda   #$5E
            bra   :set
:anim       lda   #$08
:set        sta   dlgbox_ht
            rts

; ShowDialogueBox ($D689): lda #37 / sta sq2_sfx / lda #$95 / jsr DialogueBox_Sfx, the sweep down of the closing
; box.  When it closes at once: no sound, and the height the closing loop stops after ($12: one frame).
DlgCloseSfx_GS
            ldal  skipBox
            bne   :pop
            lda   #37
            sta   sq2_sfx
            lda   #$95
            jmp   DialogueBox_Sfx
:pop        lda   #$12
            sta   dlgbox_ht
            rts

; ScreenWipeFrame ($D748): the map transition wipe.  The NES turns the background off, burns tmp+4
; scanlines (counted from 11 lines before the picture), turns it on for tmp+5 lines, then off again for the
; rest of the frame.  Record the band instead (FF1_RenderScreen, Main.s, draws it): tmp+4 and tmp+5 as they
; are.  PPUMASK is written once, with the band's value: the render turns the background on and off for its
; lines, and the palette code only applies a palette with the background on.  wipeFrame keeps
; the band for the render at the end of this frame (WaitForVBlank_GS).  Returns X = 0, as the loops left it.
WipeBand_GS
            lda   #$1E                        ; PPUMASK as in the band: the background on, so the map's palette
            jsr   STA_2001                    ; is applied (ApplyPaletteChange waits for it)
            lda   wipe_top
            stal  wipeTop
            lda   wipe_lines
            stal  wipeLen
            lda   #1
            stal  wipeFrame
            lda   #0                          ; (after wipeLen: the render has the band to draw)
            stal  wipeHold
            ldx   #0
            rts

; Wait for the renderer: hold the screen blank, and yield frames until a render that latched this request is
; finished (see wipeHold, Main.s).  It has then drawn everything the game wrote to the PPU before this into the
; PEA field, too.  wipeHold stays set.  The sprites must be hidden.  A and P are changed, X and Y kept.
WipeSync_GS
            lda   #0                          ; No band
            stal  wipeLen
            stal  wipeFrame
            lda   #1
            stal  wipeHold
            ldal  wipeSeq
            inc
            stal  wipeSeq
:wait       jsr   WaitForVBlank_GS            ; A frame (with the NMI on: the runtime only runs frames then)
            ldal  wipeDone
            cmpl  wipeSeq
            bne   :wait
            rts

; Hide the sprites (StartScreenWipe's loop)
WipeHideSprites_GS
            lda   #$F8
            ldx   #0
:loop       sta   oam,x
            inx
            bne   :loop
            rts

; ScreenWipe_Open ($D6DC): jsr StartScreenWipe, when the new map is in the nametables and the palette in
; palette RAM, with the PPU off.  Wait until the renderer has drawn the map into the PEA field, with the screen
; blank; the background is on in PPUMASK, as the palette code only applies a palette with it on.
; Then the wipe; or, with the AREA TRANSITION option off, show the map at once (one frame's palette and scroll, as
; ScreenWipeFrame_Prep does at every frame of the wipe) and return from ScreenWipe_Open, with no sound.
WipeOpen_GS
            jsr   WipeHideSprites_GS
            lda   #$1E
            jsr   STA_2001
            jsr   WipeSync_GS
            ldal  skipWipe
            bne   :skip
            jmp   StartScreenWipe
:skip       jsr   WaitForVBlank_GS
            jsr   ScreenWipeFrame_Prep
            lda   #0
            stal  wipeHold
            pla                               ; Return from ScreenWipe_Open
            pla
            lda   #0
            rts

; ScreenWipe_Close ($D701): jsr StartScreenWipe.  With the AREA TRANSITION option off: hide the sprites, stop the sound
; (the wipe silences the music too, until the next map's starts), blank the screen and return from
; ScreenWipe_Close, with the PPU off.
WipeClose_GS
            lda   #1
            stal  wipeRestart
            ldal  skipWipe
            bne   :skip
            jmp   StartScreenWipe
:skip       jsr   WipeHideSprites_GS
            lda   #0
            jsr   STA_4015
            jsr   WipeBlank_GS
            pla                               ; Return from ScreenWipe_Close
            pla
            lda   #0
            rts

; The PPU off, and wait until the screen is completely blank, so it is while the next map loads (which often
; takes the ROM many VBLs without a frame).  The render keeps it blank while the background is off.
WipeBlank_GS
            lda   #0
            jsr   STA_2001
            jsr   WipeSync_GS
            lda   #0
            stal  wipeHold
            rts

; ScreenWipe_Finalize ($D723): sta $2001, with $1E after a wipe opened and $00 after one closed.  (The code after
; it loads A.)
WipeEnd_GS
            cmp   #0
            beq   WipeBlank_GS
            jmp   STA_2001

; CyclePalettes ($D946), the fade in and out of shops, menus and some map transitions: every 4 frames it steps
; the hue of each background color (out: up, until black; in: from $xC down to the color).  A new palette in
; palette RAM on every step would remap the fixed palette's slots and redraw the background each time, so here
; the step goes to Main.s instead (palCycOn, palCycStep), and PalCycApply fades the CLUT's slots the same way.
; Sprites are off during the fade.
;
; In place of jsr PalCyc_DrawPalette ($D962), once a frame.  CyclePalettes' frame counter is on the stack, under
; the return address: one step is taken every 4 frames, from frame 4.  A fade in also loads its target palette
; into palette RAM on its first frame (frame 1), for the new screen: what it ends with on the NES.
PalCycDraw_GS
            lda   3,s                         ; The frame counter
            lsr
            lsr
            stal  palCycStep                  ; The steps taken (first: palCycApply reads it when palCycOn is set)
            lda   palcyc_mode
            and   #$01                        ; Bit 0: in
            asl                               ; (PALCYC_IN)
            ora   #PALCYC_FADING
            stal  palCycOn
            cmp   #PALCYC_FADING+PALCYC_IN
            bne   :done
            lda   3,s
            cmp   #1
            bne   :done
            jsr   LDA_2002                    ; The fade in's first frame: its target, as PalCyc_GetInitialPal
            lda   #$3F                        ; chooses it, to $3F00-$3F0F
            jsr   STA_2006
            lda   #$00
            jsr   STA_2006
            ldx   #0
            lda   palcyc_mode
            and   #$02                        ; A standard map, in a room: inroom_pal
            beq   :cur
            lda   inroom
            beq   :cur
:inroom     lda   inroom_pal,x
            jsr   STA_2007
            inx
            cpx   #$10
            bcc   :inroom
            bra   :off
:cur        lda   cur_pal,x
            jsr   STA_2007
            inx
            cpx   #$10
            bcc   :cur
:off        jsr   LDA_2002                    ; The PPU address off the palettes, as PalCyc_DrawPalette does
            lda   #$3F
            jsr   STA_2006
            lda   #$00
            jsr   STA_2006
            jsr   STA_2006
            jsr   STA_2006
:done       rts

; BattleFadeOut ($ABC4): 4 shades to black, each one by FadeOutOneShade (every color one brightness step down,
; then $0F) and 3 frames.  The CLUT does the shades instead (Main.s, PalCycApply), so palette RAM keeps the
; battle's colors: no remap and redraw at each shade, and the last shade blacks the screen at once, even if a
; render is still drawing sprites when the ROM loads the next screen's CHR-RAM.
;
; In place of jsr FadeOutOneShade ($ABCC): the shade, 1 - 4 (btl_fadecount counts down from 4).
BtlShade_GS
            lda   #5
            sec
            sbc   btl_fadecount
            stal  palCycStep
            lda   #PALCYC_FADING+PALCYC_SHADE
            stal  palCycOn
            rts

; In place of dec $68B4 ($ABD2), before bne :Loop: after the last shade, the fade is over (the CLUT stays black
; until the screen is blank or the next fade in).  Z as the dec sets it.
BtlShadeDec_GS
            dec   btl_fadecount
            bne   :rts
            lda   #0
            stal  palCycOn
:rts        rts

; CyclePalettes' exit, in and out ($D97F: jmp SwapPRG_L, A = the bank): the fade is over.  Main.s restores the
; CLUT: after a fade in at once, after a fade out once the screen is off.
PalCycEnd_GS
            pha
            lda   #0
            stal  palCycOn
            pla
            jmp   SwapPRG_L

; Story_OpenShutters / Story_CloseShutters (bank $0D, $B99C / $B94E): after the VBlank wait, the NES burns
; scanlines to the story box, then splits the screen 7 times, every 16 lines from line 8: the shutter's top
; lines from the "closed" nametable ($2400: a blue box, no text), the rest from the "open" one ($2000: the
; text on black).  Record the closed lines instead (shutter_a opening, shutter_b closing: 16 - 1, 1 - 16);
; FF1_RenderScreen (Main.s) draws the bands.  shutFrame keeps them for the render at the end of this frame
; (WaitForVBlank_GS).  PPUCTRL ends on the closed nametable, as after the NES's last split.  Returns X = 0,
; as the loops left it.
ShutterOpen_GS
            lda   shutter_a
            bra   Shutter_GS
ShutterClose_GS
            lda   shutter_b
Shutter_GS  cmp   #17
            bcc   :n
            lda   #16
:n          inc                               ; (+1: 0 = no shutters)
            stal  shutClosed
            lda   #1
            stal  shutFrame
            lda   #$01
            jsr   STA_2000
            ldx   #0
            rts
