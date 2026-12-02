; rom_banks.s -- the start-up copy of the code every ROM bank of a multi-bank game shares.
;
; Every IIgs bank of a multi-bank game (the base bank, ROMBase, and one for each other PRG bank) needs the
; same code in two places: the support code (rom_inject.s and the game's helpers) and the fixed PRG bank at
; $C000-$FFFF.  Only the base bank has them in the load file.  The other banks' sources put the same files
; in dum sections, which define the labels but no bytes, with a ds for the space (the build makes it a DS
; record).  All they load is what is their own: their $8000-$BFFF code, already in its place, and any stubs
; of theirs after the support code.  The game calls ReplicateROMBanks first thing in Main.s, before any ROM
; code can run, to copy the shared code into them.
;
; The base bank's source puts this file after the shared code, outside of it, and defines:
;
;   ROMShared, ROMSharedEnd - the first address of the support code and the one after it
;   ROM_BANK_COUNT          - the number of IIgs banks, the base bank included; they are consecutive
;
; The support code is copied as the GS/OS loader relocated it for the base bank, so it must not refer to its
; own bank with a long address (an stal that patches the code, a jml): the copies would refer to the base
; bank.  Use phk, or a 16-bit address that rtl / rti returns to (SET_MMC1_REG3, JMP_ABS_IND).
;
; scripts/check-shared-rom.js, run by the build, checks that, and that the banks agree on the addresses of
; the shared code.

; Call with jsl, with 16-bit registers.  Keeps the data bank; A, X and Y are changed.
            mx    %00
ReplicateROMBanks ENT
            phb

            lda   #ROM_BANK_COUNT-1         ; The last bank first, down to the one after the base bank
:bank       pha
            phk
            plb                             ; The mvn operands are in the base bank
            sep   #$20
            mx    %10
            phk
            pla
            sta   :support+2                ; From the base bank ...
            sta   :fixed+2
            clc
            adc   1,s                       ; ... to the base bank + n
            sta   :support+1
            sta   :fixed+1
            rep   #$20
            mx    %00

            ldx   #ROMShared
            txy
            lda   #ROMSharedEnd-ROMShared-1
:support    hex   540000                    ; mvn, destination bank first

            ldx   #$C000
            txy
            lda   #$3FFF
:fixed      hex   540000

            pla
            dec
            bne   :bank

            plb
            rtl
