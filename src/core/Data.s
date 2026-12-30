; Data.s - the engine's indexed tables, page-aligned
;
; The engine's tables that are a whole number of pages long, then the small lookup tables that are read
; with 8-bit index registers.  An abs,X / abs,Y read with 8-bit index registers takes an extra cycle when
; the index crosses a page (with 16-bit index registers it always does), so these are kept page-aligned:
; in one place, the alignment is the same whatever the code around them, with no padding.
;
; Put first in the engine segment (Engine.s), at offset $0000, which starts a page.  The page-sized
; tables must stay first: each one starts a page.  Data only.

; ---- ppu_queues.s: the masks and flags of both nametable buffers (buffer 1 = buffer 0 + $100) ----
NTM_MASK0   ds    256
NTM_MASK1   ds    256
NTM_FLAG0   ds    256
NTM_FLAG1   ds    256

; ---- ppu_queues.s: generated tables ----
; Attribute EOR value -> mask with $F in the nibble of every quadrant whose palette changed
AttrExpand
            dw    $0000,$000F,$000F,$000F,$00F0,$00FF,$00FF,$00FF
            dw    $00F0,$00FF,$00FF,$00FF,$00F0,$00FF,$00FF,$00FF
            dw    $0F00,$0F0F,$0F0F,$0F0F,$0FF0,$0FFF,$0FFF,$0FFF
            dw    $0FF0,$0FFF,$0FFF,$0FFF,$0FF0,$0FFF,$0FFF,$0FFF
            dw    $0F00,$0F0F,$0F0F,$0F0F,$0FF0,$0FFF,$0FFF,$0FFF
            dw    $0FF0,$0FFF,$0FFF,$0FFF,$0FF0,$0FFF,$0FFF,$0FFF
            dw    $0F00,$0F0F,$0F0F,$0F0F,$0FF0,$0FFF,$0FFF,$0FFF
            dw    $0FF0,$0FFF,$0FFF,$0FFF,$0FF0,$0FFF,$0FFF,$0FFF
            dw    $F000,$F00F,$F00F,$F00F,$F0F0,$F0FF,$F0FF,$F0FF
            dw    $F0F0,$F0FF,$F0FF,$F0FF,$F0F0,$F0FF,$F0FF,$F0FF
            dw    $FF00,$FF0F,$FF0F,$FF0F,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $FFF0,$FFFF,$FFFF,$FFFF,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $FF00,$FF0F,$FF0F,$FF0F,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $FFF0,$FFFF,$FFFF,$FFFF,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $FF00,$FF0F,$FF0F,$FF0F,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $FFF0,$FFFF,$FFFF,$FFFF,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $F000,$F00F,$F00F,$F00F,$F0F0,$F0FF,$F0FF,$F0FF
            dw    $F0F0,$F0FF,$F0FF,$F0FF,$F0F0,$F0FF,$F0FF,$F0FF
            dw    $FF00,$FF0F,$FF0F,$FF0F,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $FFF0,$FFFF,$FFFF,$FFFF,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $FF00,$FF0F,$FF0F,$FF0F,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $FFF0,$FFFF,$FFFF,$FFFF,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $FF00,$FF0F,$FF0F,$FF0F,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $FFF0,$FFFF,$FFFF,$FFFF,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $F000,$F00F,$F00F,$F00F,$F0F0,$F0FF,$F0FF,$F0FF
            dw    $F0F0,$F0FF,$F0FF,$F0FF,$F0F0,$F0FF,$F0FF,$F0FF
            dw    $FF00,$FF0F,$FF0F,$FF0F,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $FFF0,$FFFF,$FFFF,$FFFF,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $FF00,$FF0F,$FF0F,$FF0F,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $FFF0,$FFFF,$FFFF,$FFFF,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $FF00,$FF0F,$FF0F,$FF0F,$FFF0,$FFFF,$FFFF,$FFFF
            dw    $FFF0,$FFFF,$FFFF,$FFFF,$FFF0,$FFFF,$FFFF,$FFFF

; Attribute index -> CIRAM address of the attribute byte
AttrAddrTbl
            dw    $03C0,$03C1,$03C2,$03C3,$03C4,$03C5,$03C6,$03C7
            dw    $03C8,$03C9,$03CA,$03CB,$03CC,$03CD,$03CE,$03CF
            dw    $03D0,$03D1,$03D2,$03D3,$03D4,$03D5,$03D6,$03D7
            dw    $03D8,$03D9,$03DA,$03DB,$03DC,$03DD,$03DE,$03DF
            dw    $03E0,$03E1,$03E2,$03E3,$03E4,$03E5,$03E6,$03E7
            dw    $03E8,$03E9,$03EA,$03EB,$03EC,$03ED,$03EE,$03EF
            dw    $03F0,$03F1,$03F2,$03F3,$03F4,$03F5,$03F6,$03F7
            dw    $03F8,$03F9,$03FA,$03FB,$03FC,$03FD,$03FE,$03FF
            dw    $07C0,$07C1,$07C2,$07C3,$07C4,$07C5,$07C6,$07C7
            dw    $07C8,$07C9,$07CA,$07CB,$07CC,$07CD,$07CE,$07CF
            dw    $07D0,$07D1,$07D2,$07D3,$07D4,$07D5,$07D6,$07D7
            dw    $07D8,$07D9,$07DA,$07DB,$07DC,$07DD,$07DE,$07DF
            dw    $07E0,$07E1,$07E2,$07E3,$07E4,$07E5,$07E6,$07E7
            dw    $07E8,$07E9,$07EA,$07EB,$07EC,$07ED,$07EE,$07EF
            dw    $07F0,$07F1,$07F2,$07F3,$07F4,$07F5,$07F6,$07F7
            dw    $07F8,$07F9,$07FA,$07FB,$07FC,$07FD,$07FE,$07FF

; Attribute index -> CIRAM address of the top-left tile of its 4x4 group
AttrBaseTbl
            dw    $0000,$0004,$0008,$000C,$0010,$0014,$0018,$001C
            dw    $0080,$0084,$0088,$008C,$0090,$0094,$0098,$009C
            dw    $0100,$0104,$0108,$010C,$0110,$0114,$0118,$011C
            dw    $0180,$0184,$0188,$018C,$0190,$0194,$0198,$019C
            dw    $0200,$0204,$0208,$020C,$0210,$0214,$0218,$021C
            dw    $0280,$0284,$0288,$028C,$0290,$0294,$0298,$029C
            dw    $0300,$0304,$0308,$030C,$0310,$0314,$0318,$031C
            dw    $0380,$0384,$0388,$038C,$0390,$0394,$0398,$039C
            dw    $0400,$0404,$0408,$040C,$0410,$0414,$0418,$041C
            dw    $0480,$0484,$0488,$048C,$0490,$0494,$0498,$049C
            dw    $0500,$0504,$0508,$050C,$0510,$0514,$0518,$051C
            dw    $0580,$0584,$0588,$058C,$0590,$0594,$0598,$059C
            dw    $0600,$0604,$0608,$060C,$0610,$0614,$0618,$061C
            dw    $0680,$0684,$0688,$068C,$0690,$0694,$0698,$069C
            dw    $0700,$0704,$0708,$070C,$0710,$0714,$0718,$071C
            dw    $0780,$0784,$0788,$078C,$0790,$0794,$0798,$079C

; ---- ppu_shadowlist.s: bit pattern tables (shadowBitmapToList, 8-bit X) ----
; Given a bit pattern, count leading zeros from MSB to first set bit, e.g. $0F = 4, $3F = 2
offset
        db   8,7,6,6,5,5,5,5,4,4,4,4,4,4,4,4,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3
        db   2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2
        db   1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1
        db   1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1
        db   0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0
        db   0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0
        db   0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0
        db   0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0

invOffset
        db   0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0
        db   0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0
        db   0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0
        db   0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0
        db   1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1
        db   1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1
        db   2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2
        db   3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,4,4,4,4,4,4,4,4,5,5,5,5,6,6,7,8

; Mask off all leading 1-bits, keeping only bits below the first 0, e.g.
; offsetMask($E3) = $1F  ($E3 = %11100011, %11100011 & $1F = $03)
offsetMask
        db   $FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF
        db   $FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF
        db   $FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF
        db   $FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF
        db   $FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF
        db   $FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF
        db   $FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF
        db   $FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF,$FF  ; $00-$7F (no leading 1s)

        db   $7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F  ; $80-$8F
        db   $7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F  ; $90-$9F
        db   $7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F  ; $A0-$AF
        db   $7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F,$7F  ; $B0-$BF

        db   $3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F  ; $C0-$CF
        db   $3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F,$3F  ; $D0-$DF

        db   $1F,$1F,$1F,$1F,$1F,$1F,$1F,$1F,$1F,$1F,$1F,$1F,$1F,$1F,$1F,$1F  ; $E0-$EF
        db   $0F,$0F,$0F,$0F,$0F,$0F,$0F,$0F,$07,$07,$07,$07,$03,$03,$01,$00  ; $F0-$FF

; ---- ppu_sprites.s: the sprites that passed the filters (the grid renderer reads it with 8-bit X) ----
OAM_COPY      ds 256

; ---- ppu_grid_quads.s: OAM coordinate tables (gridMarkSprite8/16, 8-bit X / Y) and the per-sprite cells ----
            DO    ENABLE_DIRTY_RENDERING
gridRowLo   ds    256                     ; Indexed by OAM y
gridRowHi   ds    256
gridKCls    ds    256                     ; Quadrant pattern * 2 = k class * 8 (by OAM y) | p class * 2 (by OAM x)
gridColOff  ds    256                     ; Indexed by OAM x
gridPCls    ds    256
gqSprYLo    ds    256                     ; Indexed by OAM y: the sprite's SHR address at byte 0 (SPR_SETUP)
gqSprYHi    ds    256
            DO    SPR_PIXEL_SHIFT
gqSprXS     ds    256                     ; Indexed by OAM x: sprShift (0 / 4) and the right clip (sprTmp4)
gqSprXC     ds    256
            FIN
gqSC        ds    256                     ; Per OAM offset: +0 cell, +2 pattern * 2, +3 skip flag
gqSI        equ   gqSC+2                  ;   (byte; read as a word, the high byte is the skip flag)
gqSkip      equ   gqSC+2                  ;   word: pattern * 2 | skip flag $8000 (bmi), valid while gqUnch != 0
            FIN

; ---- rom_tiles.s: tile conversion lookup tables ----
; word0 tables: fold the upper nibble (bits 7-4) of the source byte
RLUT0_HI    db    $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
            db    $02,$02,$02,$02,$02,$02,$02,$02,$02,$02,$02,$02,$02,$02,$02,$02
            db    $08,$08,$08,$08,$08,$08,$08,$08,$08,$08,$08,$08,$08,$08,$08,$08
            db    $0A,$0A,$0A,$0A,$0A,$0A,$0A,$0A,$0A,$0A,$0A,$0A,$0A,$0A,$0A,$0A
            db    $20,$20,$20,$20,$20,$20,$20,$20,$20,$20,$20,$20,$20,$20,$20,$20
            db    $22,$22,$22,$22,$22,$22,$22,$22,$22,$22,$22,$22,$22,$22,$22,$22
            db    $28,$28,$28,$28,$28,$28,$28,$28,$28,$28,$28,$28,$28,$28,$28,$28
            db    $2A,$2A,$2A,$2A,$2A,$2A,$2A,$2A,$2A,$2A,$2A,$2A,$2A,$2A,$2A,$2A
            db    $80,$80,$80,$80,$80,$80,$80,$80,$80,$80,$80,$80,$80,$80,$80,$80
            db    $82,$82,$82,$82,$82,$82,$82,$82,$82,$82,$82,$82,$82,$82,$82,$82
            db    $88,$88,$88,$88,$88,$88,$88,$88,$88,$88,$88,$88,$88,$88,$88,$88
            db    $8A,$8A,$8A,$8A,$8A,$8A,$8A,$8A,$8A,$8A,$8A,$8A,$8A,$8A,$8A,$8A
            db    $A0,$A0,$A0,$A0,$A0,$A0,$A0,$A0,$A0,$A0,$A0,$A0,$A0,$A0,$A0,$A0
            db    $A2,$A2,$A2,$A2,$A2,$A2,$A2,$A2,$A2,$A2,$A2,$A2,$A2,$A2,$A2,$A2
            db    $A8,$A8,$A8,$A8,$A8,$A8,$A8,$A8,$A8,$A8,$A8,$A8,$A8,$A8,$A8,$A8
            db    $AA,$AA,$AA,$AA,$AA,$AA,$AA,$AA,$AA,$AA,$AA,$AA,$AA,$AA,$AA,$AA

RLUT0_LO    db    $00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00,$00
            db    $01,$01,$01,$01,$01,$01,$01,$01,$01,$01,$01,$01,$01,$01,$01,$01
            db    $04,$04,$04,$04,$04,$04,$04,$04,$04,$04,$04,$04,$04,$04,$04,$04
            db    $05,$05,$05,$05,$05,$05,$05,$05,$05,$05,$05,$05,$05,$05,$05,$05
            db    $10,$10,$10,$10,$10,$10,$10,$10,$10,$10,$10,$10,$10,$10,$10,$10
            db    $11,$11,$11,$11,$11,$11,$11,$11,$11,$11,$11,$11,$11,$11,$11,$11
            db    $14,$14,$14,$14,$14,$14,$14,$14,$14,$14,$14,$14,$14,$14,$14,$14
            db    $15,$15,$15,$15,$15,$15,$15,$15,$15,$15,$15,$15,$15,$15,$15,$15
            db    $40,$40,$40,$40,$40,$40,$40,$40,$40,$40,$40,$40,$40,$40,$40,$40
            db    $41,$41,$41,$41,$41,$41,$41,$41,$41,$41,$41,$41,$41,$41,$41,$41
            db    $44,$44,$44,$44,$44,$44,$44,$44,$44,$44,$44,$44,$44,$44,$44,$44
            db    $45,$45,$45,$45,$45,$45,$45,$45,$45,$45,$45,$45,$45,$45,$45,$45
            db    $50,$50,$50,$50,$50,$50,$50,$50,$50,$50,$50,$50,$50,$50,$50,$50
            db    $51,$51,$51,$51,$51,$51,$51,$51,$51,$51,$51,$51,$51,$51,$51,$51
            db    $54,$54,$54,$54,$54,$54,$54,$54,$54,$54,$54,$54,$54,$54,$54,$54
            db    $55,$55,$55,$55,$55,$55,$55,$55,$55,$55,$55,$55,$55,$55,$55,$55

; word1 tables: fold the lower nibble (bits 3-0) of the source byte
RLUT1_HI    db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA
            db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA
            db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA
            db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA
            db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA
            db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA
            db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA
            db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA
            db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA
            db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA
            db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA
            db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA
            db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA
            db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA
            db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA
            db    $00,$02,$08,$0A,$20,$22,$28,$2A,$80,$82,$88,$8A,$A0,$A2,$A8,$AA

RLUT1_LO    db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55
            db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55
            db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55
            db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55
            db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55
            db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55
            db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55
            db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55
            db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55
            db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55
            db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55
            db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55
            db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55
            db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55
            db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55
            db    $00,$01,$04,$05,$10,$11,$14,$15,$40,$41,$44,$45,$50,$51,$54,$55

; ---- CoreData.s ----
; A table of pre-multiplied values of 160
Mul160Tbl ENT
]step       equ   0
            lup   256
            dw    160*]step
]step       equ   ]step+1
            --^

;
; This array is just a block of 512 bytes.  There are direct page pointers
; to access the background vs sprite ranges since those are configurable at
; runtime.
ChrRamDirty       ENT
                  ds    512

; ---- small tables read with 8-bit index registers: the start of a page, so none of them crosses one ----
; 25 entries to multiply steps in the shadow bitmap to scanlines
mul8    db   $00,$08,$10,$18,$20,$28,$30,$38
        db   $40,$48,$50,$58,$60,$68,$70,$78
        db   $80,$88,$90,$98,$A0,$A8,$B0,$B8
        db   $C0,$C8,$D0,$D8,$E0,$E8,$F0,$F8

shadowBitmap0 ds 32                ; Lines with sprites, one bit per line (ensureShadowBitmap)

; Look up the 2-bit indexes for the data words
DLUT2       db    $00,$01,$04,$05    ; CHR_ROM[0] = xy, CHR_ROM[8] = 00 -> 0x0y
            db    $02,$03,$06,$07    ; CHR_ROM[0] = xy, CHR_ROM[8] = 01 -> 0x1y
            db    $08,$09,$0C,$0D    ; CHR_ROM[0] = xy, CHR_ROM[8] = 10 ->
            db    $0A,$0B,$0E,$0F    ; CHR_ROM[0] = xy, CHR_ROM[8] = 11

; Shifted version of the table
DLUT2_shft  db    $00,$10,$40,$50    ; CHR_ROM[0] = xy, CHR_ROM[8] = 00 -> 0x0y
            db    $20,$30,$60,$70    ; CHR_ROM[0] = xy, CHR_ROM[8] = 01 -> 0x1y
            db    $80,$90,$C0,$D0    ; CHR_ROM[0] = xy, CHR_ROM[8] = 10 ->
            db    $A0,$B0,$E0,$F0    ; CHR_ROM[0] = xy, CHR_ROM[8] = 11

MLUT4       db    $FF,$F0,$0F,$00
            db    $F0,$F0,$00,$00
            db    $0F,$00,$0F,$00
            db    $00,$00,$00,$00

; Color emphasis (ApplyEmphasis, ppu_palette.s): a channel (0-15) as it is, then darkened by 3/4 (rounded)
EMPH_TAB
        db   $0,$1,$2,$3,$4,$5,$6,$7,$8,$9,$A,$B,$C,$D,$E,$F
        db   $0,$1,$2,$2,$3,$4,$5,$5,$6,$7,$8,$8,$9,$A,$B,$B
