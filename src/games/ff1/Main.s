; The runtime's declarations (the build expands the list: src/runtime/head.txt)
; mput ../../runtime/head.txt
; AUTOINC:BEGIN (do not edit -- managed by scripts/gen-includes.js)
            REL
            use   Locator.Macs
            use   Load.Macs
            use   Mem.Macs
            use   Misc.Macs
            use   Util.Macs
            use   EDS.GSOS.Macs
            use   GTE.Macs.s
            put    ../../Externals.s
            put    ../../core/Defs.s
            put    ../../rom/rom_kbd_macs.s
            put    ../../ImportEngine.s
; AUTOINC:END

; The game's configuration (constants) and its callbacks (Hooks.s, macros only: put after the entry code)
            put   Config.s
            put   pal_defs.s                  ; Palette ids (generated from palettes/)

            mx    %00

            phk
            plb

            tax
            lda   #VERTICAL_MIRRORING         ; The reset code sets it again (MMC1 control register)
            jsr   NES_StartUp

            jsr   SetDefaultPalette
            jsr   NES_ColdBoot

:start
            jsr   NES_EvtLoop

            cmp   #USER_SAYS_QUIT
            beq   quit

            cmp   #USER_SAYS_RESET
            bne   quit

            jsr   NES_WarmBoot
            bra   :start

quit
            jsr   NES_ShutDown

            _QuitGS    qtRec
qtRec       adrl  $0000
            da    $00

; No DMC samples (CACHE_DMC_SAMPLES is 0)
DMC_SAMPLE_LIST
            db    0

; Controller buttons ORed into the pad by ReadJoy_GS (support.s): GSSquared takes the push buttons (A, B)
; from the host's modifier keys, which gs2-mcp can't press, so a test harness writes them here (NES
; button bits: A = $80, B = $40, Select = $20, Start = $10)
TestJoyOr   ENT
            db    0

WRAM_FILENAME strl '1/ff1.wram'               ; The saved game ($6000-$7FFF)
SAVE_FILENAME strl '1/ff1.sav'
PREF_FILENAME strl '1/ff1.prefs'

; The engine callbacks (the macros; the code they call is below)
            put   Hooks.s

; ===========================================================================
; The game's code: start-up, the event loop and frame hooks
; ===========================================================================
            mx    %00

; Start-up (NES_StartUp).  The palettes are managed by the code generated from palettes/
; (pal_transitions.s): SetDefaultPalette, and ApplyPaletteChange, the PRE_RENDER hook.
InitPlayfield
            jmp   SetDefaultPalette

            mx    %00

; The dialogue box.  On the NES it is a raster split: the lines from the top down to the box's bottom show
; the "offscreen" nametable, where the box is drawn, and the rest the map's; the box opens and closes by
; moving the split, 2 or 3 lines a frame, while the map stays still.  DialogSplit_GS (support.s, in
; DialogueBox_Frame) records the split's line and the box's nametable; the scroll lock latches them with
; the PPU registers, and the render screen draws only when the split moved: the box's lines from its
; nametable when it grew, the lines it uncovered from the map's when it shrank.  The rest of
; the screen is left as it is.  While the box grows, all of its lines are drawn again: the game moves the
; sprites under the box behind the background as it grows (with a cutoff a few lines above the split, so
; for a few frames a sprite is drawn over the box, as on the NES), and lines drawn earlier would keep it.
; Once the box is gone, the engine redraws everything.

dlgSplitLine ENT                            ; The NES line where the map starts again (0 = no box)
            dw    0
dlgSplitNT  ENT                             ; The box's nametable (PPUCTRL bits 1:0)
            dw    0
dlgFrame    ENT                             ; Non-zero: this NES frame made a split (WaitForVBlank_GS)
            dw    0
dlgLatchLine dw   0                         ; Latched for the render
dlgLatchNT  dw    0
dlgDrawn    dw    0                         ; Screen lines that show the box's nametable now
dlgTarget   dw    0

; The map transition wipe.  On the NES, ScreenWipeFrame turns the background off for the whole frame but a
; band, timed with loops: the band opens from the middle of the screen (entering a map) or closes to it
; (leaving one), 2 lines a frame on each side, while the map stays still (and the sprites are cleared).
; WipeBand_GS (support.s) records the band; the render screen draws, when it moved, the map's lines that it
; uncovered and blank lines where it shrank (PPU_SetBackground off).  The first render of a wipe draws the
; whole screen; the engine redraws everything once it is over.
wipeTop     ENT                             ; tmp+4: the band's first NES line + 11
            dw    0
wipeLen     ENT                             ; tmp+5: its lines (0 = no wipe)
            dw    0
wipeFrame   ENT                             ; Non-zero: this NES frame made a wipe band (WaitForVBlank_GS)
            dw    0
wipeLatchTop dw   0                         ; Latched for the render
wipeLatchLen dw   0
wipeActive  dw    0                         ; Non-zero: the screen shows the band wipeT - wipeB, blank around it
wipeT       dw    0                         ; (screen lines)
wipeB       dw    0
wipeNewT    dw    0
wipeNewB    dw    0
wipeFirst   dw    0                         ; (scratch)
wipeRestart ENT                             ; Non-zero: a wipe started (StartScreenWipe) since the last latch
            dw    0
wipeLatchRestart dw 0

; The scroll lock (CUSTOM_PPU_SCROLL_LOCK_ADDR, see ppu/ppu_api.s), with interrupts off: latch the dialogue
; split and the wipe band for this render; the engine latches the scroll register itself
            mx    %00
FF1_LatchDialog ENT
            phb
            phk
            plb
            lda   dlgSplitLine
            sta   dlgLatchLine
            lda   dlgSplitNT
            sta   dlgLatchNT
            lda   wipeTop
            sta   wipeLatchTop
            lda   wipeLen
            sta   wipeLatchLen
            lda   wipeRestart
            sta   wipeLatchRestart
            stz   wipeRestart
            plb
            clc                             ; The scroll is the register's
            rtl

; The render screen (CUSTOM_RENDER_SCREEN_ADDR, see ppu/ppu_api.s).  D = the runtime's direct page.
            mx    %00
FF1_RenderScreen ENT
            phb
            phk
            plb
            lda   wipeLatchLen
            beq   :nowipe
            lda   wipeLatchRestart          ; A new wipe: its first band is drawn on a blank screen
            beq   *+5
            stz   wipeActive
            brl   :wipe

; No band: a wipe that just ended or is about to start, with the background off (it closed; the next one
; will open), leaves a blank screen.  The engine redraws everything at the next render.
:nowipe     lda   wipeActive
            ora   wipeLatchRestart
            beq   :nowiped
            stz   wipeActive
            ldal  _ppumask
            and   #NES_PPUMASK_BG
            bne   :wover
            lda   #0
            ldx   ScreenHeight
            jsr   :wblank
:wover      brl   :done
:nowiped
            lda   dlgLatchLine
            bne   :box
            lda   dlgDrawn
            bne   :gone
            plb
            clc                             ; No box: the engine draws the screen
            rtl

:gone       lda   #0                        ; The box is gone: draw the map back over it
            bra   :target

:box        sec
            sbc   #y_offset                 ; The NES line -> the screen line, clipped to the screen
            bcs   *+5
            lda   #0
            cmp   ScreenHeight
            bcc   :target
            lda   ScreenHeight
:target     sta   dlgTarget
            cmp   dlgDrawn
            beq   :done
            bcc   :shrink

            lda   dlgLatchNT                ; Grown: all of the box's lines from its nametable (not only the
            jsr   :scroll                   ; new ones: the sprites behind the box change priority as it grows)
            ldx   dlgTarget
            lda   #0
            bra   :range

:shrink     ldal  _ppuctrl                  ; Shrunk: the uncovered lines from the map's nametable
            and   #$0003
            jsr   :scroll
            lda   dlgDrawn
            sec
            sbc   dlgTarget
            tax
            lda   dlgTarget
:range      jsl   PPU_DrawScreenRange       ; A = the first line, X = the count
            lda   dlgTarget
            sta   dlgDrawn

:done       plb
            lda   #DIRTY_BIT_BG0_REFRESH    ; Drawn; the engine redraws everything if it draws the next one
            sec
            rtl

; The wipe: the band as screen lines, wipeNewT - wipeNewB (NES line = wipeTop - 11, clipped to the screen)
:wipe       lda   wipeLatchTop
            sec
            sbc   #11+y_offset
            jsr   :clip
            sta   wipeNewT
            lda   wipeLatchTop
            clc
            adc   wipeLatchLen
            sec
            sbc   #11+y_offset
            jsr   :clip
            sta   wipeNewB

            lda   wipeActive
            beq   :wfull
            lda   wipeT                     ; Only a band that moved inside the old one, or around it, is
            cmp   wipeB                     ; drawn by its edges
            beq   :wfull
            lda   wipeNewT
            cmp   wipeNewB
            beq   :wfull
            cmp   wipeB
            bcs   :wfull
            lda   wipeNewB
            cmp   wipeT
            bcc   :wfull
            beq   :wfull

            lda   wipeNewT                  ; The top edge
            cmp   wipeT
            beq   :wbottom
            bcs   :wtop_in
            ldx   wipeT                     ; Grew: the map's lines wipeNewT - wipeT
            jsr   :wmap
            bra   :wbottom
:wtop_in    tax                             ; Shrank: blank lines wipeT - wipeNewT
            lda   wipeT
            jsr   :wblank
:wbottom    lda   wipeNewB                  ; The bottom edge
            cmp   wipeB
            beq   :wsave
            bcc   :wbot_in
            tax                             ; Grew: the map's lines wipeB - wipeNewB
            lda   wipeB
            jsr   :wmap
            bra   :wsave
:wbot_in    ldx   wipeB                     ; Shrank: blank lines wipeNewB - wipeB
            jsr   :wblank
            bra   :wsave

:wfull      lda   #0                        ; The whole screen: blank, then the band
            ldx   ScreenHeight
            jsr   :wblank
            lda   wipeNewT
            ldx   wipeNewB
            jsr   :wmap
            lda   #1
            sta   wipeActive
:wsave      lda   wipeNewT
            sta   wipeT
            lda   wipeNewB
            sta   wipeB
            lda   #1                        ; Leave the background on for the rest of the render
            jsl   PPU_SetBackground
            brl   :done

; A = an NES line - (11 + y_offset) as a screen line, clipped to 0 - ScreenHeight
:clip       bpl   *+5
            lda   #0
            cmp   ScreenHeight
            bcc   *+4
            lda   ScreenHeight
            rts

; The map's lines A - X (X = the end, exclusive) / blank lines A - X
:wmap       pha
            phx
            lda   #1
            jsl   PPU_SetBackground
            ldal  _ppuctrl
            and   #$0003
            jsr   :scroll
            bra   :wrange
:wblank     pha
            phx
            lda   #0
            jsl   PPU_SetBackground
:wrange     plx
            pla
            sta   wipeFirst
            txa
            sec
            sbc   wipeFirst
            beq   :wnone
            bcc   :wnone
            tax
            lda   wipeFirst
            jsl   PPU_DrawScreenRange
:wnone      rts

; NES_SetScroll at the latched scroll position, A = the nametable
:scroll     pha
            ldal  _ppuscroll_x
            and   #$00FF
            tax
            ldal  _ppuscroll_y
            and   #$00FF
            tay
            pla
            jsl   NES_SetScroll
            rts

; The palette management generated from palettes/ (ApplyPaletteChange; Merlin32 only reads puts
; from the segment source itself, so it is not put by Hooks.s)
            put   pal_transitions.s

; The runtime's code (the build expands the list: src/runtime/code.txt)
            mput  ../../runtime/code.txt
; AUTOINC:BEGIN (do not edit -- managed by scripts/gen-includes.js)
            put    ../../misc/App.Msg.s
            put    ../../misc/io.s
            put    ../../apu/apu.s
            put    ../../rom/scaffold.s
            put    ../../rom/rom_color.s
            put    ../../rom/rom_helpers.s
            put    ../../rom/rom_input.s
            put    ../../rom/rom_kbd_basic.s
            put    ../../rom/rom_mouse.s
            put    ../../rom/rom_exec.s
            put    ../../rom/rom_config.s
            put    ../../rom/rom_config_setup.s
            put    ../../core/ControlBits.s
            put    ../../core/CoreImpl.s
            put    ../../core/Graphics.s
            put    ../../core/Math.s
            put    ../../core/Memory.s
; AUTOINC:END
