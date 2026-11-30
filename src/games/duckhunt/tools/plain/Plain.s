; Duck Hunt -- the converted PRG-ROM without the shims, assembled on its own by tools/plain.js to check
; the conversion: it must be the original PRG-ROM, byte for byte (CRC32 $90CA616D).

            dsk   prg.bin
            org   $C000
            put   ram.s
            put   rom_plain.s
