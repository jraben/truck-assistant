# Brain enclosure

A vented box for a Raspberry Pi 5 sitting on a **GeeekPi/52Pi N07** NVMe
bottom board: the SSD (an M.2 2230–2280, here a Samsung PM991a 2242) is on the
Pi's own PCIe port, under the Pi, instead of in a USB caddy. A passive heatsink
on the processor and a 30 mm fan on the lid blowing down on it. Heat-set
inserts in the floor posts and the lid lugs. Mounting ears with slots go to the
lower dash rail.

The older layouts are still in the `.scad`: `ssd_bay = true` brings back the
USB-SSD bay beside the Pi, `hat = true` makes room for a CarPiHAT-style HAT,
`n07 = false` puts the Pi straight on the floor posts.
Source: `brain-enclosure.scad`. STLs and previews: `stl/` (`lid.png` is the lid from above, as fitted).

## Parts (print orientation)

| STL | Size (mm) | Notes |
|---|---|---|
| `box` | 134 × 73.5 × 54 (98 × 64.5 body, plus ears and lugs) | Floor down. |
| `lid` | 107 × 73.5 × 5.5 | Top face down, lip up. Mount for a 30 mm fan over the processor (`fan_size = 40`, `fan_holes = 32` for a 40 mm one). The Truck Assistant glyph and name are engraved 0.6 mm into the top face (`logo = false` in the `.scad` leaves it plain). |
| `logo_red` | 0.6 mm thick | The truck's profile line: fills its part of the lid's engraving. |
| `logo_white` | 0.6 mm thick | The wheel rings, the roof line and TRUCK ASSISTANT. |

### The logo in colour

The two logo parts fill the engraving exactly, flush with the top face (checked:
no gap and no overlap). They share the lid's origin, so they line up by
themselves:

- **Multi-colour printer (AMS, MMU, toolchanger):** load `lid.stl`, then add
  `logo_red.stl` and `logo_white.stl` *as parts of the same object* (Bambu and
  Orca: right-click the lid, Add part, Load; Prusa: Add part). Answer "no" if it
  asks to treat them as separate objects. Filaments, from the brand colours:
  lid in **Tar Pit** black (#1c1d1f), `logo_red` in **Toolbox Red** (#b5272d),
  `logo_white` in **Clean Slate** off-white (#e4e5e0). Use ASA in all three for
  a hot cab. The logo is the first 3 layers, so colour swaps happen only there.
- **One colour only:** print the lid alone. The logo reads as an engraving. For
  colour, fill the recess with acrylic paint or a paint pen and wipe the face
  clean before it dries.

`stl/lid.png` shows the lid from above as fitted, in those colours.

The openings:
- **+X end:** a window for the USB-A ports and Ethernet.
- **−Y side:** a window for USB-C and both micro-HDMI ports (HDMI to the dash screen).
- **−X end:** a microSD slot, plus 2× 12.5 mm gland holes (PG7) above the Pi for 12 V and CAN.
  The N07's ribbon bends round this end, so the Pi sits 7 mm in from the wall.
- **+Y side:** no gland any more (the GPIO header and USB ports leave no room for its nut).

Vents are in the floor, high on both long sides, and the fan grille in the lid.

## Print settings

- **ASA.** PETG is acceptable only if the box is truly out of the sun. A
  parked Phoenix cab gets close to PETG's ~80 °C softening point.
- 0.2 mm layers, 4 walls, 25% infill.
- No supports. The ear gussets carry the flanges, and the glands are round holes in vertical walls.

## Hardware

- **Heat-set inserts:** 4× M2.5 (M2.5 × 4 × 3.5 mm; 3.6 mm hole, 5.5 mm deep) in the floor posts,
  and 4× M3 (4.0 mm hole, 6 mm deep) in the corner lugs. Press them in with a soldering iron at
  about 230 °C for ASA (220 °C PETG), straight and flush; let them cool before screwing in.
  Other insert sizes: change `m25_hole_d` / `m25_insert_l` and `m3_insert_d` / `m3_insert_h`.
- **The stack, bottom up:** floor posts (inserts) → N07 → 4× M2.5 × 16 **male-female**
  standoffs, their threaded end down through the N07 into the inserts → Pi → 4× M2.5 × 5
  screws on top. If the N07 kit's 16 mm spacers are female-female, use 4 male-female ones
  instead (any M2.5 brass standoff assortment has them).
- 4× M3 × 8 lid screws into the lug inserts.
- The SSD on the N07 with the kit's M2 screw, and the N07's PCIe ribbon to the Pi.
- A passive heatsink on the processor, 10 mm tall or less.
- A 30 × 30 × 7–10 mm fan (5 V from the Pi header) under the lid, with the fan's own screws
  through the lid.
- 3× PG7 cable glands (12.5 mm hole): 12 V in, CAN, spare. M12 glands also fit at 12.2–12.5 mm.
- Optional 40 × 40 × 10 mm fan (5 V from the Pi header), with 4× M3 × 16 or the fan's own screws.
- Ear bolts to suit the rail: the slots take 1/4-20 or M6 (`ear_slot_d`) and allow ±4 mm of adjustment.

## Measure before printing

1. **The N07 stack:** the spacer length between the N07 and the Pi
   (`n07_gap`, 16 mm per the listing), and that the N07's holes line up
   with the Pi's (they bolt together, so they should).
2. **The heatsink and fan** (`stack_h`, 25 mm above the Pi's underside:
   heatsink up to 10, a 3 mm gap, fan 10). A taller heatsink needs more.
3. **Where 12 V and CAN come in.** Move `glands_x_end` if the wires reach
   better elsewhere.
4. **The lower dash rail** (unmeasured: profile, slot width, bolt or T-nut
   size), and where on it the box can hang. The ears are generic slotted
   flanges until the rail is known. Set `ear_hole_pitch` and `ear_slot_d` then.
5. **The space under the dash** for a 134 × 73.5 × 54 mm box, with room for
   the cables at both ends and for air to reach the vents.
