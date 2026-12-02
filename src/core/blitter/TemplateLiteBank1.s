; First bank of the Lite blitter's code field: rows 0 - 119.
;
; The bank is empty in the load file: the build (scripts/omf-compact.js --bank) makes it a whole
; bank of reserved space, which the loader fills with zeros, and _BuildLiteBlitter
; (core/blitter/BuildLite.s) writes the code at start-up.  BuildLite.s documents the bank's layout.
;
; $0000    jml blt_return_lite              (_BANK_RETURN)
; $0004    Entry from the other bank        (_BANK_ENTRY)
; $0010    Joystick probe results           (JOY_DATA)
; $0100    ROW 0   (CIRAM page 0)           (_FIRST_ROW)
; $0200    ROW 0   (CIRAM page 1)
; ...
; $F000    ROW 119 (CIRAM page 1)

                   use   ../Defs.s

lite_bank_1        ENT                              ; The bank's base, for long addressing
                   ds    _FIRST_ROW
lite_start_page_1  ENT                              ; P0 of row 0
lite_base_1        ENT
                   ds    _LINES_PER_BANK*_LINE_SPAN
