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

ReplicateROMBanks EXT

            mx    %00

            phk
            plb

; Copy the code all the ROM banks share from bank 0 to the others (rom/rom_banks.s)

            pha                               ; Keep the memory manager user ID (passed in A by GS/OS)
            jsl   ReplicateROMBanks

            plx                               ; X = memory manager user ID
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

            jsr   FF1_ResetState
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

; Before a warm boot (the reset hotkey): drop the raster effects and the fade the ROM was in the middle of, so
; the game doesn't start again with a dialogue box, a wipe, shutters or faded colors.  Only what the ROM
; recorded: the renderer puts back what is on the screen.  DBR = K.
FF1_ResetState
            stz   dlgSplitLine              ; No dialogue box
            stz   wipeHold                  ; No wipe
            stz   wipeLen
            stz   shutClosed                ; No shutters
            stz   palCycOn                  ; No fade, and the fixed colors back
            lda   palCycCur
            beq   :done
            jsr   palCycRestore
:done       rts

; The ROM's fades, on the CLUT: each slot 1-15 fades from the NES color it stands for (FIXED_NES), by the ROM's
; rule, and palette RAM keeps the fade's base palette, so there is no remap.  The ROM passes k, the step, and
; the kind (support.s):
;
; * CyclePalettes (shops, menus, map transitions; sprites are off): t = hue + k.  Out, the slot shows its
;   brightness | t, black from t = $D; in, its brightness | ($C - k) until t >= $C, then its own color.
;   (PalCycDraw_GS, PalCycEnd_GS)
; * BattleFadeOut: shade k, brightness b: hue | (b - k) while k <= b, then black.  (BtlShade_GS)
;
; When a fade out is over, the slots are black until a render has drawn the screen blank (PalCycPost) or a
; fade in starts.  PRE_RENDER, after ApplyPaletteChange (jsl).
            mx    %00
PalCycApply
            phb
            phk
            plb
            lda   palCycOn
            and   #PALCYC_FLAGS
            bne   :fade
            jsr   palCycIdle                 ; No fade
            plb
            rtl

:fade       sta   palCycT
            lda   palCycStep
            and   #$00FF
            xba
            ora   palCycT
            cmp   palCycCur                  ; (the step and direction applied)
            beq   :done
            sta   palCycCur
            sep   #$30
            mx    %11
            lda   palCycStep
            asl
            asl
            asl
            asl
            sta   palCycK16                  ; k << 4: the shades' brightness steps
            ldy   #0
:slot       lda   palCycOn
            and   #PALCYC_SHADE
            beq   :cycle
            lda   FIXED_NES,y                ; A shade: brightness - k, black past 0
            and   #$30
            cmp   palCycK16
            bcc   :black
            lda   FIXED_NES,y
            sec
            sbc   palCycK16
            bra   :set
:cycle      lda   FIXED_NES,y
            and   #$0F
            clc
            adc   palCycStep
            sta   palCycT                    ; t
            lda   palCycOn
            and   #PALCYC_IN
            bne   :in
            lda   palCycT
            cmp   #$0D
            bcc   :hue
:black      lda   #$0F                       ; black (out past $C, or a shade past 0)
            bra   :set
:in         lda   palCycT
            cmp   #$0C
            bcc   :inhue
            lda   FIXED_NES,y                ; in, back to its color
            bra   :set
:inhue      lda   #$0C
            sec
            sbc   palCycStep
:hue        sta   palCycT
            lda   FIXED_NES,y
            and   #$30
            ora   palCycT
:set        asl
            tax
            rep   #$20
            mx    %01
            lda   NES_IIGS,x
            pha
            tya
            asl
            tax
            pla
            stal  SHR_PALETTES+2,x
            sep   #$20
            mx    %11
            iny
            cpy   #15
            bcc   :slot
            rep   #$30
            mx    %00
:done       plb
            rtl

; No fade: after one, the CLUT back (a fade in) or black (a fade out: the ROM's last step is; PalCycPost
; restores the CLUT), once.  DBR = K.
palCycIdle
            lda   palCycCur
            beq   :done
            bit   #PALCYC_IN
            beq   :out
            jmp   palCycRestore              ; After a fade in: the CLUT back now
:out        bit   #PALCYC_BLACK
            bne   :done                      ; (black already)
            ora   #PALCYC_BLACK
            sta   palCycCur
            ldx   #0
            txa
:black16    stal  SHR_PALETTES+2,x
            inx
            inx
            cpx   #30
            bcc   :black16
:done       rts

; POST_RENDER (jsl): after a fade out, restore the CLUT once a render has drawn the screen blank.  The ROM
; turns the screen off before PalCycEnd_GS, so a render that latched it off is the first that doesn't show
; the faded screen; restoring the CLUT before that render has drawn it would show the old screen in its
; colors until then.
            mx    %00
PalCycPost
            phb
            phk
            plb
            lda   palCycCur
            beq   :done
            lda   palCycOn
            and   #PALCYC_FLAGS
            bne   :done                      ; (still fading)
            ldal  _ppumask                   ; (latched for this render)
            and   #NES_PPUMASK_BG+NES_PPUMASK_SPR
            bne   :done
            jsr   palCycRestore
:done       plb
            rtl

; The fixed colors back in slots 1-15.  DBR = K.
palCycRestore
            stz   palCycCur
            ldx   #0
:clut       lda   FIXED_CLUT,x
            stal  SHR_PALETTES+2,x
            inx
            inx
            cpx   #30
            bcc   :clut
            rts

palCycOn    ENT                              ; support.s, once a frame of a fade: the PALCYC_* flags (Config.s)
            dw    0
palCycStep  ENT                              ; the steps taken (k)
            dw    0
palCycCur   dw    0                          ; applied: palCycOn | k << 8, + PALCYC_BLACK (0 = none)
palCycT     dw    0
palCycK16   dw    0

; The GAME menu (CONFIG_GAME_MENU).  The values are the CFG_GAME_* words (Hooks.s), applied by FF1_ApplyConfig.
GAME_TITLE_STR      str 'GAME'
GAME_WIPE_STR       str 'AREA TRANSITION'
GAME_BOX_STR        str 'TEXT BOX ANIM'
GAME_ON_STR         str 'ON'
GAME_OFF_STR        str 'OFF'

GAME_CONFIG  dw   GAME_TITLE_STR
             dw   DRIVERS_CONFIG        ; previous menu item
             dw   CREDITS_CONFIG        ; next menu item

             dw   2
             dw   GAME_ITEM_WIPE
             dw   GAME_ITEM_BOX

GAME_ITEM_WIPE dw RADIO
             dw   0                     ; previous control
             dw   GAME_ITEM_BOX         ; next control
             dw   3,2
             dw   GAME_WIPE_STR
             dw   config_game_start+CFG_GAME_SKIPWIPE
             dw   2
             dw   0,GAME_ON_STR,0
             dw   1,GAME_OFF_STR,0

GAME_ITEM_BOX dw  RADIO
             dw   GAME_ITEM_WIPE
             dw   0
             dw   3,7
             dw   GAME_BOX_STR
             dw   config_game_start+CFG_GAME_SKIPBOX
             dw   2
             dw   0,GAME_ON_STR,0
             dw   1,GAME_OFF_STR,0

; Apply the GAME menu's values (CONFIG_APPLY_HOOK): Y = config_game_start, 16-bit registers, DBR = this bank
FF1_ApplyConfig
            lda:  CFG_GAME_SKIPWIPE,y
            sta   skipWipe
            lda:  CFG_GAME_SKIPBOX,y
            sta   skipBox
            rtl

skipWipe    ENT                             ; Non-zero: no map transition wipe (WipeOpen_GS / WipeClose_GS)
            dw    0
skipBox     ENT                             ; Non-zero: the dialogue box opens and closes at once
            dw    0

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
; uncovered and blank lines where it shrank (PPU_SetBackground off).  The engine redraws everything once it
; is over.
;
; The game loads the next map between the two wipes, which takes the ROM many VBLs, and the renderer needs
; time of its own to draw that map into the PEA field.  So the ROM waits for the renderer twice
; (WipeSync_GS): at the end of the close, until the screen is completely blank, before it starts loading;
; and before the open, until a render has drawn the new map and its palette into the PEA field, with the screen
; still blank.  It sets wipeHold and a new wipeSeq; a render that latched them draws a blank screen
; and then sets wipeDone to the wipeSeq it latched.  (A number, not a flag: a render that started before
; the request doesn't have the last tile writes.)  While the game loads, with the background off, the screen
; stays blank.
wipeHold    ENT                             ; Non-zero: the screen must be blank
            dw    0
wipeSeq     ENT                             ; The last WipeSync_GS request (1 byte, wraps)
            dw    0
wipeDone    ENT                             ; The last one a render has finished
            dw    0
wipeTop     ENT                             ; tmp+4: the band's first NES line + 11
            dw    0
wipeLen     ENT                             ; tmp+5: its lines (0 = no wipe)
            dw    0
wipeFrame   ENT                             ; Non-zero: this NES frame made a wipe band (WaitForVBlank_GS)
            dw    0
wipeLatchTop dw   0                         ; Latched for the render
wipeLatchLen dw   0
wipeActive  dw    0                         ; Non-zero: the screen shows the band wipeT - wipeB, blank around it
                                            ; (all of it if they are equal)
wipeT       dw    0                         ; (screen lines)
wipeB       dw    0
wipeNewT    dw    0
wipeNewB    dw    0
wipeRestart ENT                             ; Non-zero: a closing wipe started since the last latch
            dw    0
wipeLatchRestart dw 0
wipeLatchHold dw  0
wipeLatchSeq dw   0

; The story screens' shutters (ShutterOpen_GS, support.s): the closed lines of each 16-line band + 1 (0 = none),
; and shutFrame, non-zero when this NES frame recorded them (WaitForVBlank_GS)
shutClosed  ENT
            dw    0
shutFrame   ENT
            dw    0
shutLatch   dw    0                         ; Latched for the render
shutDrawn   dw    0                         ; The closed lines on the screen ($FFFF: unknown)
shutNew     dw    0                         ; (RenderShutters: the closed lines now, the lines of each band
shutLo      dw    0                         ; to draw again, and the band)
shutHi      dw    0
shutTop     dw    0

rangeFirst  dw    0                         ; (DrawLines)

; The scroll lock (CUSTOM_PPU_SCROLL_LOCK_ADDR, see ppu/ppu_api.s), with interrupts off: latch the raster
; effects for this render (the dialogue split, the wipe band and the story shutters); the engine latches the
; scroll register itself
            mx    %00
FF1_LatchRender ENT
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
            lda   wipeHold
            sta   wipeLatchHold
            lda   wipeSeq
            sta   wipeLatchSeq
            lda   shutClosed
            sta   shutLatch
            plb
            clc                             ; The scroll is the register's
            rtl

; The render screen (CUSTOM_RENDER_SCREEN_ADDR, see ppu/ppu_api.s): draws the ROM's raster effects itself, from
; what FF1_LatchRender latched, or lets the engine draw the screen.  D = the runtime's direct page; the routines
; below are called with DBR = K.
            mx    %00
FF1_RenderScreen ENT
            phb
            phk
            plb
            lda   shutLatch                 ; The story shutters
            beq   :noshut
            jsr   RenderShutters
            bra   :drawn
:noshut     lda   #$FFFF                    ; (the screen is the engine's again)
            sta   shutDrawn

            lda   wipeLatchRestart          ; A closing wipe: whatever is on the screen isn't a wipe's
            beq   :norestart
            stz   wipeActive
:norestart  lda   wipeLatchHold             ; The ROM waits for a blank screen
            bne   :blank
            lda   wipeLatchLen              ; The wipe band
            bne   :wipe
            lda   wipeActive                ; After a wipe closed, the screen stays blank until the next one
            beq   :dialog                   ; opens, with the background off.  Once it is on, the wipe is
            ldal  _ppumask                  ; over: the engine redraws everything at the next render.
            and   #NES_PPUMASK_BG
            beq   :blank
            stz   wipeActive
            bra   :drawn

:dialog     jsr   RenderDialog              ; The dialogue box
            bcs   :drawn
            plb
            clc                             ; None: the engine draws the screen
            rtl

:blank      jsr   RenderBlank
            plb
            lda   #0                        ; (nothing to refresh: see RenderBlank)
            sec
            rtl

:wipe       jsr   RenderWipe
:drawn      plb
            lda   #DIRTY_BIT_BG0_REFRESH    ; Drawn; the engine redraws everything if it draws the next one
            sec
            rtl

; The whole screen blank: only the band that is left, when a wipe is on the screen; nothing, when it is blank
; already (unless something else asked for a refresh, e.g. the configuration screen drew over it).  Then the
; ROM may go on: it waits for this render (WipeSync_GS).
RenderBlank
            lda   wipeActive
            beq   :all
            lda   wipeT
            cmp   wipeB
            bne   :band
            lda   DirtyBits
            bit   #DIRTY_BIT_BG0_REFRESH
            beq   :done
:all        lda   #0
            ldx   ScreenHeight
            bra   :draw
:band       ldx   wipeB                     ; (A = wipeT)
:draw       jsr   DrawBlankLines
            jsr   RestoreBackground
            lda   #1
            sta   wipeActive
            stz   wipeT                     ; No band
            stz   wipeB
:done       lda   wipeLatchSeq
            sta   wipeDone
            rts

; The dialogue box: C = 1 when it drew the lines the split moved over, C = 0 when there is no box (and none
; to remove)
RenderDialog
            lda   dlgLatchLine
            bne   :box
            lda   dlgDrawn
            bne   :gone
            clc
            rts

:gone       lda   #0                        ; The box is gone: draw the map back over it
            bra   :target
:box        jsr   NesToScreen
:target     sta   dlgTarget
            cmp   dlgDrawn
            beq   :done
            bcc   :shrink

            lda   dlgLatchNT                ; Grown: all of the box's lines from its nametable (not only the
            jsr   SetLatchedScroll          ; new ones: the sprites behind the box change priority as it grows)
            lda   #0
            ldx   dlgTarget
            bra   :draw

:shrink     jsr   SetMapScroll              ; Shrunk: the uncovered lines from the map's nametable
            lda   dlgTarget
            ldx   dlgDrawn
:draw       jsr   DrawLines
            lda   dlgTarget
            sta   dlgDrawn
:done       sec
            rts

; The wipe: the band as screen lines, wipeNewT - wipeNewB (its first NES line is wipeTop - 11)
RenderWipe
            lda   wipeLatchTop
            sec
            sbc   #11
            jsr   NesToScreen
            sta   wipeNewT
            lda   wipeLatchTop
            clc
            adc   wipeLatchLen
            sec
            sbc   #11
            jsr   NesToScreen
            sta   wipeNewB

            lda   wipeActive
            beq   :full
            lda   wipeT
            cmp   wipeB
            beq   :open                     ; The screen is blank: only the band is drawn
            lda   wipeNewT                  ; Only a band that moved inside the old one, or around it, is
            cmp   wipeNewB                  ; drawn by its edges
            beq   :full
            cmp   wipeB
            bcs   :full
            lda   wipeNewB
            cmp   wipeT
            bcc   :full
            beq   :full

            lda   wipeNewT                  ; The top edge
            cmp   wipeT
            beq   :bottom
            bcs   :top_in
            ldx   wipeT                     ; Grew: the map's lines wipeNewT - wipeT
            jsr   DrawMapLines
            bra   :bottom
:top_in     tax                             ; Shrank: blank lines wipeT - wipeNewT
            lda   wipeT
            jsr   DrawBlankLines
:bottom     lda   wipeNewB                  ; The bottom edge
            cmp   wipeB
            beq   :save
            bcc   :bot_in
            tax                             ; Grew: the map's lines wipeB - wipeNewB
            lda   wipeB
            jsr   DrawMapLines
            bra   :save
:bot_in     ldx   wipeB                     ; Shrank: blank lines wipeNewB - wipeB
            jsr   DrawBlankLines
            bra   :save

:full       lda   #0                        ; The whole screen: blank lines around the band, and the band
            ldx   wipeNewT
            jsr   DrawBlankLines
            lda   wipeNewB
            ldx   ScreenHeight
            jsr   DrawBlankLines
:open       lda   wipeNewT
            ldx   wipeNewB
            jsr   DrawMapLines
            lda   #1
            sta   wipeActive
:save       lda   wipeNewT
            sta   wipeT
            lda   wipeNewB
            sta   wipeB
            jmp   RestoreBackground

; The story shutters (Story_OpenShutters / Story_CloseShutters, bank $0D): SHUT_BANDS bands of SHUT_BAND NES
; lines from line SHUT_TOP, each one's top shutLatch - 1 lines from the closed nametable ($2400), the rest from
; the open one ($2000).  The two are the same outside the story box.  First the whole screen from one of them,
; then, at each render, only the lines that changed nametable.
SHUT_TOP    equ   8
SHUT_BAND   equ   16
SHUT_BANDS  equ   7
SHUT_NT_OPEN equ  0                         ; The nametables ($2000, $2400)
SHUT_NT_CLOSED equ 1

RenderShutters
            lda   shutLatch
            dec
            sta   shutNew
            lda   shutDrawn
            bpl   :diff

            lda   shutNew                   ; The whole screen, from the nametable on it before the shutters
            cmp   #SHUT_BAND/2+1            ; moved, so it doesn't change at once: the open one when they
            bcs   :closed                   ; close (1 closed line), the closed one when they open (16)
            stz   shutDrawn
            lda   #SHUT_NT_OPEN
            bra   :whole
:closed     lda   #SHUT_BAND
            sta   shutDrawn
            lda   #SHUT_NT_CLOSED
:whole      jsr   SetLatchedScroll
            lda   #0
            ldx   ScreenHeight
            jsr   DrawLines

:diff       lda   shutNew
            cmp   shutDrawn
            beq   :done
            bcc   :opening
            sta   shutHi                    ; More closed lines: shutDrawn - shutNew of each band from the
            lda   shutDrawn                 ; closed nametable
            sta   shutLo
            lda   #SHUT_NT_CLOSED
            bra   :bands
:opening    sta   shutLo                    ; Fewer: shutNew - shutDrawn from the open one
            lda   shutDrawn
            sta   shutHi
            lda   #SHUT_NT_OPEN
:bands      jsr   SetLatchedScroll
            lda   #SHUT_TOP
            sta   shutTop
:band       lda   shutTop                   ; The band's lines shutLo - shutHi
            clc
            adc   shutHi
            jsr   NesToScreen
            tax
            lda   shutTop
            clc
            adc   shutLo
            jsr   NesToScreen
            jsr   DrawLines
            lda   shutTop
            clc
            adc   #SHUT_BAND
            sta   shutTop
            cmp   #SHUT_BANDS*SHUT_BAND+SHUT_TOP  ; (Merlin32: left to right)
            bcc   :band
            lda   shutNew
            sta   shutDrawn
:done       rts

; The render's drawing helpers.  Lines are screen lines; a range A - X ends before X.

; A = an NES line -> the screen line, clipped to 0 - ScreenHeight.  Keeps X.
NesToScreen
            sec
            sbc   #y_offset
            bpl   :top
            lda   #0                        ; (above the screen)
:top        cmp   ScreenHeight
            bcc   :ok
            lda   ScreenHeight
:ok         rts

; The map's lines A - X, from its nametable (the latched PPUCTRL's)
DrawMapLines
            pha
            phx
            lda   #1
            jsl   PPU_SetBackground
            jsr   SetMapScroll
            plx
            pla
            bra   DrawLines

; Blank lines A - X (the background off)
DrawBlankLines
            pha
            phx
            lda   #0
            jsl   PPU_SetBackground
            plx
            pla                               ; (on into DrawLines)

; Lines A - X, at the scroll set (nothing if X <= A)
DrawLines
            sta   rangeFirst
            txa
            sec
            sbc   rangeFirst
            beq   :none
            bcc   :none
            tax
            lda   rangeFirst
            jsl   PPU_DrawScreenRange       ; A = the first line, X = the count
:none       rts

; The background on or off as the render latched it, for the rest of the render
RestoreBackground
            ldal  _ppumask
            and   #NES_PPUMASK_BG
            jsl   PPU_SetBackground
            rts

; NES_SetScroll at the latched scroll position: from the map's nametable (the latched PPUCTRL's), or from
; nametable A
SetMapScroll
            ldal  _ppuctrl
            and   #$0003
SetLatchedScroll
            pha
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
            put    ../../core/LongData.s
            put    ../../core/blitter/BuildLite.s
; AUTOINC:END
