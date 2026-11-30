; Final Fantasy -- PRG bank $01 without the shims, assembled on its own by tools/plain.js to check the
; conversion: it must be the original bank, byte for byte.

            dsk   bank_01.bin
            org   $8000
            mx    %11
            put   equates.s
            put   xplain_01.s
            put   bank_01.s
            ds    $C000-*,$00
