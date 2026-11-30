; Second bank of the Lite blitter's code field: rows 120 - 239.  Empty in the load file, like
; TemplateLiteBank1.s (same layout); _BuildLiteBlitter (core/blitter/BuildLite.s) writes the code
; at start-up.

                   use   ../Defs.s

lite_bank_2        ENT                              ; The bank's base, for long addressing
                   ds    _FIRST_ROW
lite_start_page_2  ENT                              ; P0 of row 120
lite_base_2        ENT
                   ds    _LINES_PER_BANK*_LINE_SPAN
