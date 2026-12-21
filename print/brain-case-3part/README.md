# Brain case, three-part (v2)

Replaces `print/brain-enclosure` for the GeeekPi/52Pi N07 stack. The v1 box put
floor posts on the Pi's hole pattern; the N07's holes are elsewhere, so nothing
lined up and the port windows sat at the wrong height. This one has no posts:
it holds the assembled block by its edges, after the three-part layout of the
Printables N07 case (model 1415619), redrawn with T-track ears, heat-set inserts
and a 30 mm fan.

**Stack, bottom up:** SSD under the N07 → N07 → the kit's 4× M2.5 × 16
standoffs → Pi 5 (heatsink ≤ 10 mm). Assemble that block first, exactly as on
the bench.

## Parts (`part=` in the .scad; STLs exported)

- **bottom.stl** — tray with floor vents, the N07 pocket (a 1.5 mm ledge 6 mm
  above the floor; the SSD hangs below it), two T-track ears, 4× M3 inserts.
- **middle.stl** — 16 mm frame with side vents. Small pads press the N07's
  corners down; none at the −X end, where the PCIe ribbon folds.
- **top.stl** — port windows (USB/Ethernet at +X, USB-C and both micro-HDMI at
  −Y, microSD at −X), a wire slot over GPIO pins 1–12 (ignition sense on 9/11,
  fan on 4/6), 30 mm fan opening + 4 holes on 24 mm, roof exhaust slots.
  Printed roof-down.

## Hardware

- 4× **M3 × 4 × 5** heat-set inserts (bottom corners, from the top face).
- 4× **M3 × 35** socket caps down through top and middle into the inserts
  (heads sit in counterbores). Change `screw_len` for another length.
- 30 mm fan on the roof, blowing down, with its own screws; wire through the
  small hole beside it to pins 4 (5 V) and 6 (GND).

## Assembly

1. Heat-set the 4 inserts in the bottom tray.
2. Drop the N07/Pi block into the tray, N07 on the ledge.
3. Middle frame on, then the top; 4× M3 × 35 down through the corners.
4. Fan on the roof.

## Not measured

- The N07 hole pattern was not needed; the board is held by its edges.
- Port windows are generous (±1–2 mm) because the Pi's height comes from the
  stack, not the case: N07 underside 8 mm above the floor's underside, Pi
  underside 25.6, case 45.7 tall, footprint about 102 × 72 without ears.
- No cable glands: everything leaves through the port windows and the GPIO slot.
