; Final Fantasy -- the engine callbacks
;
; Every callback macro the engine expands and the flags that enable them: macros and constants only.
; Main.s and the engine segment (src/Engine.s, staged) both put this file; a macro only produces code
; where the engine expands it.  A macro calls the game's code in Main.s with jsl, and the routine
; returns with rtl; the data bank is the caller's, so the routine uses long addressing for the game's
; variables or sets the bank itself.  SPRITE_PRE_DRAW, which the engine expands for every sprite, may
; instead jsr to code in EngineExt.s, in the engine's bank.  A Main.s routine the engine calls is
; declared here ("label EXT") and defined there ("label ENT").

            mx    %00

; Callback before entering the main event loop
PRE_EVT_LOOP mac
;
             <<<

POST_EVT_LOOP mac
;
             <<<

EVT_LOOP_BEGIN mac
;
             <<<

; This hook happens immediately after all key presses have been handled by the scaffold and gives
; user-code a change to implement custom key commands
EVT_LOOP_END mac
;
             <<<

; Before each render: apply a palette change detected since the last frame (generated from palettes/)
PRE_RENDER   mac
             jsl  ApplyPaletteChange
             jsl  PalCycApply             ; (after it: the fades write the CLUT over the fixed colors)
             <<<

POST_RENDER  mac
             jsl  PalCycPost              ; (after a fade out: the CLUT back once the screen is blank)
             <<<

; Callback before each sprite is set up and drawn (drawSprites, ppu.s): X = OAM index, ]1 = the
; sprite height (8 or 16), DBR = $01 (the shadow screen), 16-bit registers.  Can set sprClipTop, the
; lines to hide at the top of the sprite (none here).
SPRITE_PRE_DRAW  mac
;
             <<<

; Non-zero if SPRITE_PRE_DRAW can set sprClipTop: the sprite renderer only tests it then
SPRITE_CLIP equ 0

; Callback after the configuration has been applied.  X = config_block_start, Y = config_game_start
CONFIG_APPLY_HOOK mac
             jsl  FF1_ApplyConfig
             <<<

; Game-specific configuration values (the GAME menu, Main.s).  Each has an ID, its byte offset in the
; game's block, and CONFIG_GAME_DEFAULTS lays out the defaults at those offsets (see
; rom/rom_config_setup.s, which also has the built-in values, menus and ApplyConfig).  Add new values after
; the last one.  0 is each one's default, as in a preferences file from before it existed.
CFG_GAME_SKIPWIPE equ 0                 ; (word) non-zero: no map transition wipe (nor its sound)
CFG_GAME_SKIPBOX  equ 2                 ; (word) non-zero: the dialogue box opens and closes at once

CONFIG_GAME_DEFAULTS mac
             dw   0                     ; CFG_GAME_SKIPWIPE
             dw   0                     ; CFG_GAME_SKIPBOX
             <<<

; Palette RAM writes: the engine's handlers (ppu/ppu_palette.s) mark the palette dirty for the code
; generated from palettes/, or write a [direct] cell straight to its slot.  A game with handlers of its own
; sets CUSTOM_PPU_PALETTE_DISPATCH equ 1 and PPU_PALETTE_DISPATCH equ its table, and defines the table
; (and the handlers) in EngineExt.s: the PPU write shim reads it with 16-bit addresses in the engine's bank.
CUSTOM_PPU_PALETTE_DISPATCH equ 0

; The PPU register values a render latches (RenderLatch), when they aren't simply the registers' last
; values: CUSTOM_PPU_CTRL_LOCK / CUSTOM_PPU_SCROLL_LOCK equ 1, and CUSTOM_PPU_CTRL_LOCK_ADDR /
; CUSTOM_PPU_SCROLL_LOCK_ADDR equ the routine in Main.s ("label EXT" here, "label ENT" there).  See
; ppu/ppu_api.s
CUSTOM_PPU_CTRL_LOCK equ 0
CUSTOM_PPU_SCROLL_LOCK equ 1               ; latches the raster effects (the scroll is the register's)
FF1_LatchRender EXT                         ; (Main.s)
CUSTOM_PPU_SCROLL_LOCK_ADDR equ FF1_LatchRender

; The game draws (some) renders itself: CUSTOM_RENDER_SCREEN equ 1, and CUSTOM_RENDER_SCREEN_ADDR equ the
; routine in Main.s ("label EXT" here, "label ENT" there).  See ppu/ppu_api.s
CUSTOM_RENDER_SCREEN equ 1                 ; draws the raster effects: the dialogue box, the wipes, the shutters
FF1_RenderScreen EXT                        ; (Main.s)
CUSTOM_RENDER_SCREEN_ADDR equ FF1_RenderScreen
