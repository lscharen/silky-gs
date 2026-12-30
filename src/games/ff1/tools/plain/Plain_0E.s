; Final Fantasy -- PRG bank $0E without the shims, assembled on its own by tools/plain.js to check the
; conversion: it must be the original bank, byte for byte.

            dsk   bank_0E.bin
            org   $8000
            mx    %11
            put   equates.s
            put   xplain_0E.s
            put   bank_0E.s
            ds    $C000-*,$00
