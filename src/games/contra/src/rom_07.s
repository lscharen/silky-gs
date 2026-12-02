; Contra NES PRG bank 7
            mx    %11
C07_EMBED_BANK equ 7
ROMBase EXT
            put   ../../../core/Defs.s
            use   equates.inc
            ds    $5000-*
            put   Config.s
            put   ../../../ppu/ppu_reg_vars_ext.s
; The support code is copied from bank 0 at start-up (rom/rom_banks.s): the dum has its labels, not its bytes
            dum   $5000
            put   ../../../rom/rom_inject.s
            put   helpers.s
ROMSharedEnd
            dend
            ds    ROMSharedEnd-*
            ds    $8000-*
            ds    $C000-*                   ; (all $FF in the cartridge, never read)
            dum   $C000                     ; (copied from bank 0 at start-up, like the support code)
            put   rom_07_fixed.s
            dend
            ds    65536-*
