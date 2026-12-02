ExtIn                EXT
ROMBase              EXT

; Addresses in the blitter banks
lite_bank_1          EXT
lite_bank_2          EXT
lite_start_page_1    EXT
lite_start_page_2    EXT
lite_base_1          EXT
lite_base_2          EXT

; Addresses in the other static memory banks
tiledata             EXT
PPU_MEM              EXT
PPU_CIRAM            EXT
CHR_ROM              EXT

; Array to hold the excluded scanlines and tile IDs for sprites
y_exclude            EXT
tile_exclude         EXT

; Core PPU/APU shadow registers
ppuctrl              EXT
ppustatus            EXT
ppuscroll            EXT
ppumask              EXT
w_bit                EXT
at_count             EXT                ; ppu/ppu_queues.s's list count, in the base ROM bank

mapper_bank          EXT
ppu_bank             EXT
ppu_bank_changed     EXT
