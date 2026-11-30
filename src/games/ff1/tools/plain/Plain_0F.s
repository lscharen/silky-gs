; Final Fantasy -- PRG bank $0F without the shims, assembled on its own by tools/plain.js to check the
; conversion: it must be the original bank, byte for byte.

            dsk   bank_0F.bin
            org   $C000
            mx    %11
            put   equates.s
            put   xplain_0F.s
            put   bank_0F.s
