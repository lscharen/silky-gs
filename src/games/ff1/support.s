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

; WaitForVBlank ($FEA8): on the NES it enables the NMI and spins; the NMI handler ($FE9C) writes
; soft2000 to PPUCTRL, reads PPUSTATUS, drops its RTI frame and returns to WaitForVBlank's caller.  Here
; the frame ends with a yield: the runtime runs the NMI handler (now just an RTL) at the start of the
; next frame and returns.  Then do what the handler did, and return to the caller.
WaitForVBlank_GS
            ldal  dlgFrame                    ; The dialogue split: kept while every frame makes one
            bne   :split
            lda   #0
            stal  dlgSplitLine                ; A frame without one: no split
:split      lda   #0
            stal  dlgFrame
            ldal  wipeFrame                   ; The same for the wipe band
            bne   :wipe
            lda   #0
            stal  wipeLen
:wipe       lda   #0
            stal  wipeFrame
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
; low byte.  Scratch: $0803-$0807 (bank $00, below the support area).

; ldx #$FF / txs ($C022, game start; $C0D1, EnterOverworldLoop): S = the top of the NES stack page.  A is
; kept, X = $FF (and its flags), as the original left them.
ResetStack_GS
            sta   $0805
            pla                               ; The return address, off the old stack
            sta   $0803
            pla
            sta   $0804
            rep   #$20
            mx    %01
            tsc
            ora   #$00FF                      ; The top of the stack page
            tcs
            sep   #$20
            mx    %11
            lda   $0804                       ; The return address, on the new stack
            pha
            lda   $0803
            pha
            lda   $0805
            ldx   #$FF
            rts

; clc / adc #6 / tax / txs ($B0E4, the WARP spell): A = the stack pointer's low byte (tsx / txa before it);
; drop three JSRs.  Returns with A = X = the new low byte (and its flags), as the original left them.
WarpStack_GS
            clc
            adc   #6
            tax
            pla                               ; The return address, off the old stack
            sta   $0803
            pla
            sta   $0804
            rep   #$20
            mx    %01
            tsc
            and   #$FF00                      ; The stack page ...
            sta   $0806
            txa                               ; ... and the new low byte (X is 8-bit: $00xx)
            ora   $0806
            tcs
            sep   #$20
            mx    %11
            lda   $0804                       ; The return address, on the new stack
            pha
            lda   $0803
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
DialogSplit_GS
            lda   $1B                         ; tmp+11: the box's height - 8
            clc
            adc   #9                          ; the map's first line
            bcc   :line
            lda   #$FF
:line       stal  dlgSplitLine
            lda   $1A                         ; tmp+10: the box's PPUCTRL
            and   #$03
            stal  dlgSplitNT
            lda   #1
            stal  dlgFrame
            ldx   #0
            ldy   #0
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
            lda   $14                         ; tmp+4
            stal  wipeTop
            lda   $15                         ; tmp+5: the visible lines
            stal  wipeLen
            lda   #1
            stal  wipeFrame
            ldx   #0
            rts

; StartScreenWipe ($D79D): lda #$F8 / ldx #0 (then the OAM clear), at the start of every wipe, closing or
; opening.  Note it: the render draws a wipe's first band on a blank screen (a wipe that opens right after
; one that closed would otherwise look like the same wipe going on).
WipeStart_GS
            lda   #1
            stal  wipeRestart
            lda   #$F8
            ldx   #0
            rts

; ScreenWipe_Finalize ($D723): sta $2001, with $1E after a wipe opened and $00 after one closed.  On the NES the
; screen is black from then on while the next map loads, which often takes no frame: here the last band would
; stay on the screen until the next render.  So after closing, end the band and yield a frame (the render
; blanks the screen: FF1_RenderScreen).  A and the flags are kept.
WipeEnd_GS
            jsr   STA_2001
            php
            cmp   #0
            bne   :open
            pha
            lda   #0
            stal  wipeLen                     ; No band
            stal  wipeFrame
            jsr   WaitForVBlank_GS            ; A frame (with the NMI on: the runtime only runs frames then)
            pla
:open       plp
            rts
