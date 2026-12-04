; ppu_sprites.s
;
; Scan the OAM copy and start to build up the data structures for rendering the screen.
;
; The sprites that pass the game's filters are copied to OAM_COPY.  A full render also needs the
; bitmap of the lines with sprites, which segments the screen into "sprite" and "background" runs;
; it is built from OAM_COPY when first asked for (ensureShadowBitmap).

; OAM_COPY (the sprites that passed the filters) and shadowBitmap0 (the lines with sprites, one bit
; per line) are in core/Data.s: the renderers read them with 8-bit index registers
spriteCount   dw 0

; scanOAMSprites copies the sprites that pass the game's filters from the OAM, straight from NES RAM at
; DIRECT_OAM_READ in the ROMBase bank, to OAM_COPY, in OAM order.  ROMBase is at offset $0000 of its bank in
; every game, so with DBR set to that bank the plain address DIRECT_OAM_READ is the same as
; ROMBase+DIRECT_OAM_READ (and avoids an external-plus-offset relocation).

TILE_FILTER    equ 1-NO_TILE_EXCLUDE

         mx   %00
scanOAMSprites

; The sprite lines bitmap is only needed by a full render (and some custom renderers), so it is built
; from OAM_COPY when first asked for (ensureShadowBitmap) instead of here.

         stz   shadowBitmapValid

; Check if sprites are disabled

         lda   ControlBits
         and   #CTRL_SPRITE_ENABLE
         bne   :scan
         stz   spriteCount
         rts

; The filter is unrolled over the whole range, OAM_START_INDEX to OAM_END_INDEX - 1: each entry is tested at
; its own address through the game's y_exclude and tile_exclude tables (in the ROMBase bank: with 8-bit
; registers and DBR set there, each test is a single lda abs,y; y_exclude also covers the vertical range
; checks, see InitYExclude).  An entry that passes is copied at once to OAM_COPY,X, X being the offset of the
; next free entry: no loop counter, and no list of indexes to copy afterwards.
;
; The carry stays clear: only the adc #4 after a copy changes it, and X never passes 252 + 4.  It is set only
; when all of 64 entries pass, and X wraps to 0.

:scan    phb
         sep   #$30
         mx    %11
         lda   #^ROMBase
         pha
         plb
         ldx   #0
         clc

; The copy, the same for 8x8 and 8x16 sprites (an 8x16 sprite is one OAM entry, and the renderer reads the
; sprite size from PPUCTRL): 23 bytes, which the tests skip with bne *+25.  (No nested conditionals or
; labels inside a lup: Merlin32 mishandles them.)

]k       =     OAM_START_INDEX*4
         DO    TILE_FILTER
         lup   OAM_END_INDEX-OAM_START_INDEX
         ldy:  DIRECT_OAM_READ+]k   ; Y coordinate
         lda   y_exclude,y
         bne   *+33                 ; (the tile test and the copy)
         ldy:  DIRECT_OAM_READ+1+]k ; tile
         lda   tile_exclude,y
         bne   *+25                 ; (the copy)
         rep   #$20
         mx    %01
         lda:  DIRECT_OAM_READ+]k   ; Y coordinate and tile
         inc                        ; Increment the y-coordinate to match the PPU delay
         stal  OAM_COPY,x
         lda:  DIRECT_OAM_READ+2+]k ; attributes and X coordinate
         stal  OAM_COPY+2,x
         sep   #$20
         mx    %11
         txa
         adc   #4
         tax
]k       =     ]k+4
         --^
         FIN

]k       =     OAM_START_INDEX*4
         DO    NO_TILE_EXCLUDE
         lup   OAM_END_INDEX-OAM_START_INDEX
         ldy:  DIRECT_OAM_READ+]k   ; Y coordinate
         lda   y_exclude,y
         bne   *+25                 ; (the copy)
         rep   #$20
         mx    %01
         lda:  DIRECT_OAM_READ+]k   ; Y coordinate and tile
         inc                        ; Increment the y-coordinate to match the PPU delay
         stal  OAM_COPY,x
         lda:  DIRECT_OAM_READ+2+]k ; attributes and X coordinate
         stal  OAM_COPY+2,x
         sep   #$20
         mx    %11
         txa
         adc   #4
         tax
]k       =     ]k+4
         --^
         FIN

; spriteCount = X, the count * 4 for easy comparison later (256 when all 64 passed: X wrapped, C = 1)

         phk                        ; back to the code bank
         plb
         rep   #$30
         mx    %00
         txa                        ; (X was 8-bit: the high byte is 0)
         bcc   :count
         lda   #256
:count   sta   spriteCount
         plb
         rts

; ensureShadowBitmap
;
; Make sure shadowBitmap0 marks the lines of this frame's sprites: build it from OAM_COPY the
; first time it is asked for after scanOAMSprites.  Called by shadowBitmapToList and by custom
; renderers that read the bitmap.  DBR = the code bank.
shadowBitmapValid dw 0

; The loop index is in Y and the line's table offset in X, so the bitmap byte can be loaded straight into
; Y (ldy y2idx,x); the loop index waits in tmp0 (a leaf routine: nothing is called in between).
         mx     %00
ensureShadowBitmap
         lda    shadowBitmapValid
         beq    *+3
         rts
         inc    shadowBitmapValid

]n       equ    0                    ; Erase the bitmap
         lup    15
         stz    shadowBitmap0+]n
]n       =      ]n+2
         --^

         ldy    spriteCount          ; (count * 4)
         beq    :done
         lda    _ppuctrl
         bit    #NES_PPUCTRL_SPRSIZE
         bne    :tall

:short   dey
         dey
         dey
         dey
         sty    tmp0
         lda    OAM_COPY,y           ; first line (OAM Y + 1)
         and    #$00FF
         asl
         tax
         lda    y2bits,x
         ldy    y2idx,x
         ora    shadowBitmap0,y
         sta    shadowBitmap0,y
         ldy    tmp0
         bne    :short
:done    rts

:tall    dey
         dey
         dey
         dey
         sty    tmp0
         lda    OAM_COPY,y
         and    #$00FF
         asl
         tax                         ; both halves
         lda    y2bits,x
         ldy    y2idx,x
         ora    shadowBitmap0,y
         sta    shadowBitmap0,y
         lda    y2bits+16,x
         ldy    y2idx+16,x
         ora    shadowBitmap0,y
         sta    shadowBitmap0,y
         ldy    tmp0
         bne    :tall
         rts

; InitYExclude
;
; Fill the game's y_exclude table (in the ROMBase bank) from the playfield constants: an entry is
; 0 when a sprite at that OAM Y is drawn.  This is the range the per-sprite compares used to check;
; the PPU draws a sprite one line below its OAM Y.
;
; Called once from NES_StartUp.
         DO     NO_VERTICAL_CLIP
Y_KEEP_MIN equ  y_offset-8          ; partly visible sprites are clipped by the renderer
Y_KEEP_MAX equ  max_nes_y-2
         ELSE
Y_KEEP_MIN equ  y_offset-1          ; only sprites entirely inside the playfield
Y_KEEP_MAX equ  max_nes_y-9
         FIN

         mx     %00
InitYExclude
         ldx    #0
         sep    #$20
:loop    lda    #1
         cpx    #Y_KEEP_MIN
         bcc    :store
         cpx    #Y_KEEP_MAX+1
         bcs    :store
         lda    #0
:store   stal   y_exclude,x
         inx
         cpx    #256
         bcc    :loop
         rep    #$20
         rts

; Screen is 200 lines tall. It's worth it be exact when building the list because one extra
; draw + shadow sequence takes at least 1,000 cycles.
;
; This maps a screen y-coordinate to a byte index
y2idx   wconst32 $00                ; $0000 $0000 $0000 $0000 $0001 $0001 $0001 $0001
        wconst32 $04
        wconst32 $08
        wconst32 $0C                ; 256 bytes
        wconst32 $10
        wconst32 $14
        wconst32 $18
        wconst32 $1C

; Repeating pattern of 8 consecutive 1 bits
y2bits  wrep8 $00FF,$807F,$C03F,$E01F,$F00F,$F807,$FC03,$FE01
        wrep8 $00FF,$807F,$C03F,$E01F,$F00F,$F807,$FC03,$FE01
        wrep8 $00FF,$807F,$C03F,$E01F,$F00F,$F807,$FC03,$FE01
        wrep8 $00FF,$807F,$C03F,$E01F,$F00F,$F807,$FC03,$FE01
