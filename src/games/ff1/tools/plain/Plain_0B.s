; Final Fantasy -- PRG bank $0B without the shims, assembled on its own by tools/plain.js to check the
; conversion: it must be the original bank, byte for byte.

            dsk   bank_0B.bin
            org   $8000
            mx    %11
            put   equates.s
            put   xplain_0B.s
            put   bank_0B.s
            ds    $C000-*,$00
