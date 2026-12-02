; BuildLite.s -- writes the Lite blitter's code field into its two banks at start-up.
;
; The banks (TemplateLiteBank1.s / TemplateLiteBank2.s) are empty in the load file, so the game's
; file is smaller; _BuildLiteBlitter writes the code here, once, before _InitLiteBlitter
; (core/CoreImpl.s) patches the line exits.  Every row is the same template at a different address,
; so the code below is the template: one emit per instruction, at its offset in the row.
;
; To change the code field, change the emits below (and the offsets in core/Defs.s that the other
; code patches).  The rules:
;
;   - The macros store words with the high byte 0 (16-bit A).  A byte store writes the byte and a 0
;     after it, so emit every row in ascending address order: a later emit overwrites the 0.
;   - Bytes that nothing emits stay 0: the loader fills the banks with zeros (reserved space).
;   - A row's operands are row-relative: the emit adds the row's P0 address (X) where the
;     instruction addresses the row itself (JMP / LDA abs).  BRL and BVC are relative already.
;
; Each PPU row is a pair of pages.  The even page (P0) holds CIRAM page 0 for that row and the odd
; page (P1) holds CIRAM page 1.  This mapping is fixed -- it does not change with the mirroring
; mode -- so nothing in the rows has to be re-patched when the mirroring mode changes.
;
; The mirroring mode is selected at runtime by the V flag, which no instruction in the code field
; modifies:
;
;   V = 0 : vertical mirroring     V = 1 : horizontal mirroring
;
; With vertical mirroring, execution falls off the end of a page's PEA run into the other page's
; PEA run (a 512-pixel wide line).  With horizontal mirroring, execution loops within the page it
; was entered in (a 256-pixel wide line).
;
; The even/odd alignment is patched into each line at _ALIGN_PATCH, so lines with different
; alignments can be drawn in a single pass.  The opcode there selects the path: even lines BRL
; straight to the first PEA; odd lines LDX the P0-relative offset of the right edge byte, push it
; and BRL from _ODD_ENTRY_PATCH.  The patches depend only on the horizontal offset and the mirroring,
; never on the PEA field's contents, and the opcode only changes with the offset's parity.
;
; Every row is entered at P0+_ENTRY_OFFSET, regardless of which page the blit actually starts in.
; The BRL operand (at _ALIGN_PATCH+1 or _ODD_ENTRY_PATCH+1) is patched to reach the first PEA in
; either page. The next-row JMPs always target the next row's P0, so line chaining is static.
;
; Bank layout                                 (both banks)
;  $0000 jml blt_return_lite                   _BANK_RETURN: the exit patched into the last drawn line
;  $0004 entry from the other bank             _BANK_ENTRY: set the stack and the bank, jmp row 0
;  $0010 joystick probe results                JOY_DATA (core/blitter/JoyProbes.s)
;  $0100 row 0 P0, $0200 row 0 P1, ...         _FIRST_ROW, rows _LINE_SPAN bytes apart
;  $EF00 row 119 P0, $F000 row 119 P1          the last row's exits jml to the other bank's entry
;
; P0 layout                                   P1 layout
;  $00 interrupt window (17 bytes)             $00 -- unused (JoyProbes.s puts code here) --
;  $11 ldx #0000 / txs                         $21 jmp P0+exit_even
;  $15 brl <entry> (even) / ldx #edge (odd)    $24 jmp P0+exit_odd
;  $18 lda: P0,x / pha                         $27 64 x pea
;  $1C brl <entry> (odd)                       $E7 bvc *+5
;  $1F -- unused --                            $E9 jmp P1+$27   (horizontal: stay in page)
;  $21 jmp exit_even                           $EC jmp P0+$27   (vertical: cross to P0)
;  $24 jmp exit_odd                            $EF jmp P0+exit_even
;  $27 64 x pea                                $F6 jmp P0+exit_odd
;  $E7 bvc P1+$27  (vertical: cross to P1)
;  $E9 jmp P0+$27  (horizontal: stay in page)
;  $EF exit_even: pea <saved>  (save slot)
;  $F2 jmp next_row+$11 / jml
;  $F6 exit_odd: lda: P0+$F1 / pha
;  $FA jmp next_row+$11 / jml
;
; The exit offsets in both pages are identical, so a single BRA table serves either page.

; The opcodes the code field uses
OPC_PHA        equ   $48
OPC_TXS        equ   $9A
OPC_INX        equ   $E8
OPC_PLB        equ   $AB
OPC_CLI        equ   $58
OPC_SEI        equ   $78
OPC_LDA_DP     equ   $A5             ; lda dp
OPC_LDX_DP     equ   $A6             ; ldx dp
OPC_LDX_IMM    equ   $A2             ; ldx #imm (16-bit X)
OPC_LDA_ABS    equ   $AD             ; lda abs
OPC_LDA_ABSX   equ   $BD             ; lda abs,x
OPC_STAL       equ   $8F             ; sta long
OPC_PEA        equ   $F4             ; pea #imm
OPC_JMP        equ   $4C             ; jmp abs
OPC_JML        equ   $5C             ; jml long
OPC_BRL        equ   $82             ; brl rel16
OPC_BVC        equ   $50             ; bvc rel8

; Offsets in P0 that core/Defs.s doesn't name
_ODD_EDGE_OFFSET equ _ALIGN_PATCH+3  ; $18: odd lines push the right edge byte
_E_JML_BANK    equ   _E_JMP_OFFSET+3 ; $F5: the bank byte of the last row's even exit JML

; The emit macros.  DBR = the bank being written, X = the base (the row's P0, or 0 for the bank's
; start), M = 0, X = 0.  ]1 is the offset from X; emit in ascending order (see above).

; A byte at X+]1 (and a 0 at X+]1+1)
LB_BYTE        mac
               lda   #]2
               sta:  ]1,x
               <<<

; A word at X+]1
LB_WORD        mac
               lda   #]2
               sta:  ]1,x
               <<<

; A one-byte instruction: ]2 = the opcode
LB_OP1         mac
               LB_BYTE ]1;]2
               <<<

; A direct page instruction: ]2 = the opcode, ]3 = the direct page address
LB_OP_DP       mac
               LB_BYTE ]1;]2
               LB_BYTE ]1+1;]3
               <<<

; An instruction with a fixed 16-bit operand (immediate or absolute): ]2 = the opcode, ]3 = the operand
LB_OP_ABS      mac
               LB_BYTE ]1;]2
               LB_WORD ]1+1;]3
               <<<

; An instruction with a fixed 24-bit operand: ]2 = the opcode, ]3 = the long address
LB_OP_LONG     mac
               LB_BYTE ]1;]2
               LB_WORD ]1+1;]3
               LB_BYTE ]1+3;^]3
               <<<

; An instruction that addresses the row: ]2 = the opcode, ]3 = the offset from the row's P0
LB_OP_ROW      mac
               LB_BYTE ]1;]2
               txa
               clc
               adc   #]3
               sta:  ]1+1,x
               <<<

; jmp P0+]2
LB_JMP_ROW     mac
               LB_OP_ROW ]1;OPC_JMP;]2
               <<<

; brl P0+]2 (the operand is relative, so it is the same in every row)
LB_BRL_ROW     mac
               LB_BYTE ]1;OPC_BRL
               LB_WORD ]1+1;]2-{]1}-3
               <<<

; bvc P0+]2 (relative, the same in every row)
LB_BVC_ROW     mac
               LB_BYTE ]1;OPC_BVC
               LB_BYTE ]1+1;]2-{]1}-2&$FF
               <<<

                mx   %00

; Write both blitter banks.  Called once by the engine's initialization (EngineReset), with the
; engine's direct page.
LiteOtherBank  equ   tmp14           ; The bank byte of the other bank: the target of the last row's JMLs
LiteReturn     equ   tmp12           ; blt_return_lite (long)

_BuildLiteBlitter
               phb
               ldal  LiteReturnAddr
               sta   LiteReturn
               ldal  LiteReturnAddr+2
               sta   LiteReturn+2

; Bank 1: rows 0 - 119.  Its last row continues in bank 2.

               sep   #$20
               lda   #^lite_bank_1
               pha
               plb
               rep   #$20

               lda   #^lite_bank_2
               sta   LiteOtherBank

               ldx   #0
               jsr   _LiteEmitReturn

               LB_OP_DP   _BANK_ENTRY+0;OPC_LDX_DP;STK_SAVE_BANK  ; ldx STK_SAVE_BANK: the bank bytes (BANK_VALUES)
               LB_OP1     _BANK_ENTRY+2;OPC_TXS                   ; txs
               LB_OP1     _BANK_ENTRY+3;OPC_PLB                   ; plb: bank 1
               LB_OP_ABS  _BANK_ENTRY+4;OPC_JMP;_FIRST_ROW+_ENTRY_OFFSET ; jmp row 0

               jsr   _LiteEmitRows

; Bank 2: rows 120 - 239.  Its last row continues in bank 1 (only when the range wraps).

               sep   #$20
               lda   #^lite_bank_2
               pha
               plb
               rep   #$20

               lda   #^lite_bank_1
               sta   LiteOtherBank

               ldx   #0
               jsr   _LiteEmitReturn

               LB_OP_DP   _BANK_ENTRY+0;OPC_LDX_DP;STK_SAVE_BANK  ; ldx STK_SAVE_BANK
               LB_OP1     _BANK_ENTRY+2;OPC_INX                   ; inx: bank 2's byte is the second one
               LB_OP1     _BANK_ENTRY+3;OPC_TXS                   ; txs
               LB_OP1     _BANK_ENTRY+4;OPC_PLB                   ; plb: bank 2
               LB_OP_ABS  _BANK_ENTRY+5;OPC_JMP;_FIRST_ROW+_ENTRY_OFFSET ; jmp row 120

               jsr   _LiteEmitRows

               plb
               rts

LiteReturnAddr adrl  blt_return_lite

; jml blt_return_lite at the start of the bank (X = 0)
_LiteEmitReturn
               LB_BYTE    _BANK_RETURN;OPC_JML
               lda   LiteReturn
               sta:  _BANK_RETURN+1,x
               lda   LiteReturn+2
               sta:  _BANK_RETURN+3,x
               rts

; All the rows of the bank.  Rows 0 - 118 continue to the next row (_InitLiteBlitter rewrites those
; exits); the last row continues in the other bank.
_LiteEmitRows
               ldx   #_FIRST_ROW
:row           jsr   _LiteEmitP0
               jsr   _LiteEmitNextRowExits
               jsr   _LiteEmitP1
               txa
               clc
               adc   #_LINE_SPAN
               tax
               cpx   #_FIRST_ROW+{{_LINES_PER_BANK-1}*_LINE_SPAN}
               bcc   :row

               jsr   _LiteEmitP0
               jsr   _LiteEmitOtherBankExits
               jsr   _LiteEmitP1
               rts

; P0 from the interrupt window through the even exit's save slot ($00 - $F1).  X = the row's P0.
_LiteEmitP0

; $00: Interrupt window.  Restore the stack, switch to the normal memory state, let a pending
; interrupt in, then back to the blitter's state
               LB_OP_DP   _INT_OFFSET+$00;OPC_LDX_DP;STK_SAVE     ; ldx STK_SAVE
               LB_OP1     _INT_OFFSET+$02;OPC_TXS                 ; txs
               LB_OP_DP   _INT_OFFSET+$03;OPC_LDA_DP;STATE_REG_R0W0 ; lda STATE_REG_R0W0 (the blitter runs with M = 1)
               LB_OP_LONG _INT_OFFSET+$05;OPC_STAL;STATE_REG      ; stal STATE_REG
               LB_OP1     _INT_OFFSET+$09;OPC_CLI                 ; cli
               LB_OP1     _INT_OFFSET+$0A;OPC_SEI                 ; sei
               LB_OP_DP   _INT_OFFSET+$0B;OPC_LDA_DP;STATE_REG_BLIT ; lda STATE_REG_BLIT
               LB_OP_LONG _INT_OFFSET+$0D;OPC_STAL;STATE_REG      ; stal STATE_REG

; $11: The normal entry.  The renderer patches the screen address (the right edge) into the LDX
               LB_OP_ABS  _ENTRY_OFFSET;OPC_LDX_IMM;$0000         ; ldx #0000
               LB_OP1     _ENTRY_OFFSET+3;OPC_TXS                 ; txs

; $15: Patched per line: BRL to the first PEA (even), or LDX #imm, the P0-relative offset of the
; right edge byte (odd), which falls into the code that pushes it
               LB_BRL_ROW _ALIGN_PATCH;_E_OUT_OFFSET              ; brl P0+_E_OUT_OFFSET
               LB_OP_ROW  _ODD_EDGE_OFFSET;OPC_LDA_ABSX;0         ; lda: P0,x
               LB_OP1     _ODD_EDGE_OFFSET+3;OPC_PHA              ; pha
               LB_BRL_ROW _ODD_ENTRY_PATCH;_E_OUT_OFFSET          ; brl: patched to the first PEA in P0 or P1

; $21: The exits, for the BRA table (the same offsets in P1)
               LB_JMP_ROW _E_OUT_OFFSET;_E_EXIT_OFFSET            ; jmp P0+exit_even
               LB_JMP_ROW _O_OUT_OFFSET;_O_EXIT_OFFSET            ; jmp P0+exit_odd

; $27: The PEA run
               txy
               jsr   _LiteEmitPeaRun

; $E7: The end of the run: vertical mirroring continues in P1, horizontal wraps within P0
               LB_BVC_ROW _LOOP_OFFSET;$100+_PEA_OFFSET           ; bvc P1+_PEA_OFFSET
               LB_JMP_ROW _LOOP_OFFSET+2;_PEA_OFFSET              ; jmp P0+_PEA_OFFSET

; $EF: exit_even.  The renderer saves a PEA operand here; pushed as the left edge
               LB_OP_ABS  _E_EXIT_OFFSET;OPC_PEA;$0000            ; pea $0000
               rts

; The exits of rows 0 - 118: both continue at the next row's entry.  X = the row's P0.
_LiteEmitNextRowExits
               LB_JMP_ROW _E_JMP_OFFSET;_LINE_SPAN+_ENTRY_OFFSET  ; $F2: jmp next row (a byte free for a JML)
               LB_OP_ROW  _O_EXIT_OFFSET;OPC_LDA_ABS;_SAVE_OFFSET+1 ; $F6: exit_odd.  lda: P0+_SAVE_OFFSET+1
               LB_OP1     _O_EXIT_OFFSET+3;OPC_PHA                ; pha: push the left edge byte
               LB_JMP_ROW _O_JMP_OFFSET;_LINE_SPAN+_ENTRY_OFFSET  ; $FA: jmp next row
               rts

; The exits of the bank's last row: both continue at the other bank's entry.  X = the row's P0.
_LiteEmitOtherBankExits
               LB_BYTE    _E_JMP_OFFSET;OPC_JML                   ; $F2: jml other_bank:_BANK_ENTRY
               LB_WORD    _E_JMP_OFFSET+1;_BANK_ENTRY
               lda   LiteOtherBank
               sta:  _E_JML_BANK,x
               LB_OP_ROW  _O_EXIT_OFFSET;OPC_LDA_ABS;_SAVE_OFFSET+1 ; $F6: exit_odd.  lda: P0+_SAVE_OFFSET+1
               LB_OP1     _O_EXIT_OFFSET+3;OPC_PHA                ; pha: push the left edge byte
               LB_BYTE    _O_JMP_OFFSET;OPC_JML                   ; $FA: jml other_bank:_BANK_ENTRY
               LB_WORD    _O_JMP_OFFSET+1;_BANK_ENTRY
               lda   LiteOtherBank
               sta:  _O_JMP_OFFSET+3,x
               rts

; P1 ($100 - $1FF).  X = the row's P0.  $00 - $20 are unused (the joystick probes use them).
_LiteEmitP1

; $21: The exits, at the same offsets as in P0
               LB_JMP_ROW $100+_E_OUT_OFFSET;_E_EXIT_OFFSET       ; jmp P0+exit_even
               LB_JMP_ROW $100+_O_OUT_OFFSET;_O_EXIT_OFFSET       ; jmp P0+exit_odd

; $27: The PEA run
               txa
               clc
               adc   #$100
               tay
               jsr   _LiteEmitPeaRun

; $E7: The end of the run: horizontal mirroring wraps within P1, vertical continues in P0
               LB_BVC_ROW $100+_LOOP_OFFSET;$100+_LOOP_OFFSET+5   ; bvc *+5
               LB_JMP_ROW $100+_LOOP_OFFSET+2;$100+_PEA_OFFSET    ; jmp P1+_PEA_OFFSET
               LB_JMP_ROW $100+_LOOP_OFFSET+5;_PEA_OFFSET         ; jmp P0+_PEA_OFFSET

; $EF / $F6: P1's exits jump to P0's
               LB_JMP_ROW $100+_E_EXIT_OFFSET;_E_EXIT_OFFSET      ; jmp P0+exit_even
               LB_JMP_ROW $100+_O_EXIT_OFFSET;_O_EXIT_OFFSET      ; jmp P0+exit_odd
               rts

; The 64 PEAs of a page's run, from Y+_PEA_OFFSET (Y = the page).  Only the opcodes: the renderer
; writes the operands (the tiles), and the word store leaves the low byte of each operand 0.
_LiteEmitPeaRun
               lda   #OPC_PEA
]pea           equ   0
               lup   64
               sta:  _PEA_OFFSET+]pea,y
]pea           equ   ]pea+3
               --^
               rts
