; Final Fantasy -- engine configuration
;
; Constants only (no code, no macros): put by every segment source that assembles engine code.  The
; callbacks and the flags that enable them are in Hooks.s.

; This game uploads its own CHR data at runtime rather than using a fixed
; CHR-ROM image -- see MarkTileDirty (ppu_regs.s), DrawPPUTile
; (ppu_attributes.s), sprChrCheck (ppu.s), and NES_StartUp (scaffold.s).
HAS_CHR_RAM equ 1

; The cartridge has battery-backed WRAM ($6000-$7FFF: the saved game).  NES_StartUp loads it from
; WRAM_FILENAME and NES_ShutDown saves it back (scaffold.s, misc/io.s).
HAS_BACKED_WRAM equ 1

; Flag whether the backend should use the OAMDMA to get the sprite information,
; or if it can scan the NES RAM area directly
;
; 0  = use OAM DMA
; >0 = read $100 bytes directly from NES RAM at this address (typically $200)
DIRECT_OAM_READ   equ $200

; Define a range of OAM entries to scan.  Many games do not use all 64
; sprite slots, so we can avoid doing unecessary work by only scanning
; OAM entries that may be on-screen
OAM_START_INDEX   equ 0
OAM_END_INDEX     equ 64

; Dirty rendering: when the background did not scroll, the screen-aligned 8x8 grid renderer
; (ppu_grid.s, ppu_grid_quads.s) redraws only the cells that changed, erasing from the PEA field.  0 =
; every frame is a full render.
ENABLE_DIRTY_RENDERING equ 1

; Dirty rendering also when the vertical scroll is not a multiple of 8: the grid follows the nametable and
; the partly visible top and bottom tile rows are drawn by the edge copies (ppu_grid.s).  0 = only aligned
; vertical scroll positions render dirty.
GRID_UNALIGNED_Y equ 0

; Draw sprites on single pixels (compiled variants shifted one pixel to the right for a sprite on an
; odd pixel).  Off: sprites are drawn on even pixels (IIgs bytes), with the scroll's half-pixel
; correction, and the sprite cache uses smaller slots.
SPR_PIXEL_SHIFT equ 0

; The game draws 8x16 sprites: each one is compiled as a whole (both tiles in one routine), in cache
; slots twice as big.  0: the two halves are compiled and drawn as 8x8 sprites.
SPR_TALL equ 0

; Flag to determine if sprites are not drawn when any part of them goes out
; side of the defined playfield area.  When the playfield is full-height,
; this prevents *any* access to memory outside of the SHR screen.
NO_VERTICAL_CLIP  equ 0

; Flag to turn off interupts.  This will run the ROM code with no sound and
; the frames will be driven sychronously by the event loop.  Useful for debugging.
NO_INTERRUPTS     equ 0

; Flag to turn off the configuration support
NO_CONFIG         equ 0

; Read the game-port joystick with probes hooked into the PEA field (core/blitter/JoyProbes.s)
JOYSTICK_SUPPORT  equ 1

; The mouse as a Zapper: the INPUT_MOUSE input type (rom/rom_mouse.s)
MOUSE_ZAPPER      equ 0

; Configuration screen setup (see rom/rom_config_setup.s)
CONFIG_DEFAULT_AUDIO equ APU_60HZ   ; default audio quality
CONFIG_VIDEO_MENU    equ 1          ; show the VIDEO menu
CONFIG_VIDEO_FASTBLIT equ 0         ; show the FAST BLIT option (scrolling games only)
CONFIG_VIDEO_STATUSBAR equ 0        ; show the STATUS BAR option (separately drawn status bar)
CONFIG_INPUT_2P      equ 0          ; show P1/P2 tabs on the INPUT menu
CONFIG_GAME_MENU     equ 1          ; append the GAME menu (GAME_CONFIG, Main.s)

; Decode the DMC samples listed in DMC_SAMPLE_LIST into DOC RAM at start-up (see apu/apu.s).
; 0 = decode each sample when the game plays it.
CACHE_DMC_SAMPLES equ 0

; Debug: 1 = New Game skips the party generation and starts with the party in support.s (debugPartyTbl).  Set it
; to 0 for a release.
DEBUG_PARTY equ 0

; The palette fades (palCycOn): support.s sets them for each frame of a fade, PalCycApply (Main.s) applies them
; to the CLUT.  (Here because both the ROM segments and Main.s put this file.)
PALCYC_FADING equ $01                     ; A fade is on
PALCYC_IN     equ $02                     ; It is a fade in (CyclePalettes)
PALCYC_SHADE  equ $04                     ; It is by shades (BattleFadeOut)
PALCYC_FLAGS  equ PALCYC_FADING+PALCYC_IN+PALCYC_SHADE
PALCYC_BLACK  equ $80                     ; (palCycCur only) The CLUT is black, after a fade out

; Turn on some off-screen information
SHOW_DEBUG_VARS equ 0

; Show the number of VBLs each screen render takes at the top-left of the screen (debug)
RENDER_VBL_COUNT equ 0

; Do not check for specific Tile IDs to exclude from drawing
NO_TILE_EXCLUDE equ 0

; Define the area of PPU nametable space that will be shown in the IIgs SHR screen
y_offset_rows equ 2
y_height_rows equ 25

y_offset      equ {y_offset_rows*8}
y_height      equ {y_height_rows*8}
min_nes_y     equ y_offset
max_nes_y     equ min_nes_y+y_height

x_offset      equ 16                      ; number of bytes from the left edge
