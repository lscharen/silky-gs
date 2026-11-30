; Final Fantasy -- PRG bank $0C without the shims, assembled on its own by tools/plain.js to check the
; conversion: it must be the original bank, byte for byte.

            dsk   bank_0C.bin
            org   $8000
            mx    %11
            put   equates.s
            put   xplain_0C.s
            put   bank_0C.s
            ds    $C000-*,$00
