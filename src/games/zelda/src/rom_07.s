            mx    %11

            put   ../../../core/Defs.s
            put   Config.s                    ; HAS_CHR_RAM and the other engine constants rom_inject.s tests
            put   ../../../ppu/ppu_reg_vars_ext.s   ; The PPU state is in bank 0 (rom_00.s)

            ds    $5000-*

; The support code is copied from bank 0 at start-up (rom/rom_banks.s): the dum has its labels, not its bytes
            dum   $5000
            put   ../../../rom/rom_inject.s
            put   helpers.s
ROMSharedEnd
            dend
            ds    ROMSharedEnd-*

            ds \,$00

            use   BeginEndVars.inc
            use   CaveVars.inc
            use   CommonVars.inc
            use   ObjVars.inc
            use   Variables.inc

; Do not encroach on WRAM (battery-backed space)
            ds    $6000-*

; Pad up to $8000
            ds    $8000-*

; Technically, there should be a copy of the rom_07_fixed.s file in the
; first 16kb of memory, but this bank is only swapped in during boot and
; the code only requires the code in the upper 16kb of memory.

; Pad up to $C000 (matching the original NES fixed-bank boundary) before
; embedding Bank07's fixed content, so it starts at the same offset in
; every bank -- see the ORG $8000 comment above.
            ds    $C000-*

; The labels of Bank07's fixed $C000-$FFFF code, so JSR/JMP into
; Bank07-exported routines resolve within this same physical bank.
; Z07_EMBED_BANK tells rom_07_fixed.s which bank-grouped EXT block to
; skip (this bank's own group, since it's defined locally here).
Z07_EMBED_BANK equ 7
            dum   $C000                     ; (copied from bank 0 at start-up, like the support code)
            put   rom_07_fixed.s
            dend
            ds    65536-*

