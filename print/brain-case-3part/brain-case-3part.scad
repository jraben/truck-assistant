// Truck Assistant brain case, three-part sandwich (v2).
// Replaces print/brain-enclosure for the GeeekPi/52Pi N07 stack. No floor posts:
// the assembled block (N07 + SSD under it, 4x M2.5x16 kit standoffs, Pi 5 on top)
// drops into the bottom tray, the middle frame clamps the N07 at its corners, the
// top carries the port windows and the 30 mm fan. 4x M3 screws go down through all
// three into M3x4x5 heat-set inserts in the bottom. Layout after the Printables
// model 1415619 (three-part N07 case), redrawn with ears, inserts and a fan.
//
// Coordinates: Pi PCB corner at the microSD end / HDMI edge is the origin,
// X along the Pi (USB/Ethernet end at +X), Y across (GPIO header at +Y), Z up from the floor's underside.

part = "assembly";   // "assembly", "exploded", "bottom", "middle", "top"

/* ---------- boards ---------- */
pi_l = 85; pi_w = 56; pcb_t = 1.6;
n07_l = 87; n07_w = 56; n07_x0 = -0.25;   // N07 is flush with the Pi at -X, 2 mm longer at +X
ssd_space = 6;     // mm floor top to N07 underside (SSD + its screw under the N07)
gap = 16;          // mm N07 top to Pi underside: the kit's M2.5 x 16 standoffs
port_h = 16.5;     // mm tallest thing on the Pi (USB-A stack 16, heatsink <= 10)
fan_at = [35, 28]; // mm on the Pi, over the SoC
wire_slot_x = 14; wire_slot_w = 8;   // mm, a notch in the +Y wall beside GPIO pins 1-12

/* ---------- case ---------- */
floor_t = 2; roof_t = 2; wall = 2.5;
clr = 0.5;                   // mm round the N07 in its pocket
ribbon = 3;                  // mm room at -X for the PCIe ribbon fold
in_x = [-ribbon, n07_x0 + n07_l + 1.25];   // interior X (USB/Ethernet stand ~1 mm proud)
in_y = [-clr, pi_w + clr];
boss_d = 9; hole_off = 3;    // corner screw bosses, hole centre 3 mm out from the interior corner each way
m3_clear = 3.4; insert_d = 4.0; insert_deep = 6;
screw_len = 35;              // M3 x 35 socket cap
cb_d = 6.2;                  // counterbore for the head
lip = 1.2;                   // mm the middle frame overlaps the N07 corners
corner_pad = 7;              // mm square pads that clamp the N07 corners

/* derived heights */
z_ledge = floor_t + ssd_space;          // N07 underside
z_b = z_ledge + pcb_t;                  // N07 top = bottom/middle split
z_m = z_b + gap;                        // Pi underside = middle/top split
z_pi = z_m + pcb_t;                     // Pi top
z_t = z_pi + port_h + roof_t;           // top of the case

/* ears for T-track */
ear_len = 18; ear_t = 4; ear_slot_d = 6.6; ear_slot_len = 8; ear_pitch = 46;

holes = [[in_x[0]-hole_off, in_y[0]-hole_off], [in_x[1]+hole_off, in_y[0]-hole_off],
         [in_x[0]-hole_off, in_y[1]+hole_off], [in_x[1]+hole_off, in_y[1]+hole_off]];
eps = 0.01; $fn = 48;

module rrect(x0, y0, x1, y1, r, h) {
    hull() for (x = [x0 + r, x1 - r], y = [y0 + r, y1 - r]) translate([x, y, 0]) cylinder(r = r, h = h);
}
module outline(h) {
    rrect(in_x[0] - wall, in_y[0] - wall, in_x[1] + wall, in_y[1] + wall, 3, h);
    for (p = holes) hull() {   // corner lobe joined to the wall
        translate([p[0], p[1], 0]) cylinder(d = boss_d, h = h);
        translate([p[0] + (p[0] < 0 ? hole_off : -hole_off), p[1] + (p[1] < 0 ? hole_off : -hole_off), 0]) cylinder(d = boss_d, h = h);
    }
}
module interior(h) { translate([0, 0, -eps]) rrect(in_x[0], in_y[0], in_x[1], in_y[1], 1, h + 2*eps); }
module slots(x0, x1, y0, y1, w = 2.5, pitch = 6) {  // slots along Y, stepped in X
    for (x = [x0 : pitch : x1]) translate([x - w/2, y0, 0]) cube([w, y1 - y0, 50]);
}

/* ---------- bottom tray: floor, ears, N07 pocket, inserts ---------- */
module bottom() {
    difference() {
        union() {
            outline(z_b);
            if (ear_len > 0) for (s = [-1, 1]) {
                xe = s < 0 ? in_x[0] - wall - ear_len : in_x[1] + wall - 3;
                translate([xe, in_y[0] - wall, 0]) cube([ear_len + 3, in_y[1] - in_y[0] + 2*wall, ear_t]);
            }
        }
        // N07 pocket from the ledge up, with clearance
        translate([n07_x0 - clr, -clr, z_ledge]) cube([n07_l + 2*clr, n07_w + 2*clr, 10]);
        // below the ledge: open to the floor, 1.5 mm ledge all round
        translate([n07_x0 + 1.5, 1.5, floor_t]) cube([n07_l - 3, n07_w - 3, 20]);
        // floor vents under the SSD
        translate([0, 0, -1]) intersection() {
            slots(8, n07_l - 8, 6, n07_w - 6);
            translate([0, 0, 0]) cube([200, 200, floor_t + 2]);
        }
        // M3 heat-set inserts from the top face
        for (p = holes) translate([p[0], p[1], z_b - insert_deep]) cylinder(d = insert_d, h = insert_deep + 1);
        // ear slots (1/4-20 or M6)
        if (ear_len > 0) for (s = [-1, 1], y = [-ear_pitch/2, ear_pitch/2]) {
            xc = s < 0 ? in_x[0] - wall - ear_len/2 : in_x[1] + wall + ear_len/2;
            translate([xc, pi_w/2 + y, -1]) hull() for (dx = [-ear_slot_len/2, ear_slot_len/2])
                translate([dx, 0, 0]) cylinder(d = ear_slot_d, h = ear_t + 2);
        }
    }
}

/* ---------- middle frame: clamps the N07 corners, sets the gap ---------- */
module middle() {
    h = z_m - z_b;
    translate([0, 0, z_b]) difference() {
        union() {
            difference() { outline(h); interior(h); }
            // corner pads pressing on the N07's corners (not the -X end: the ribbon folds there)
            for (c = [[n07_x0 + n07_l - corner_pad + lip, -clr], [n07_x0 + n07_l - corner_pad + lip, n07_w + clr - corner_pad]])
                translate([c[0], c[1], 0]) cube([in_x[1] - c[0] + eps, corner_pad, 2]);
            for (y = [-clr, n07_w + clr - corner_pad])
                translate([n07_x0 + 4, y, 0]) cube([corner_pad, corner_pad, 2]);
        }
        // trim the pads back so they only overlap the N07 by `lip`
        translate([n07_x0 + lip, lip, -1]) cube([n07_l - 2*lip, n07_w - 2*lip, 4]);
        for (p = holes) translate([p[0], p[1], -1]) cylinder(d = m3_clear, h = h + 2);
        // side vents
        for (y = [in_y[0] - wall - 1, in_y[1] - 1]) translate([0, y, 4])
            intersection() { slots(10, 76, 0, wall + 2, 2.5, 6); cube([200, 200, h - 8]); }
        // microSD access at -X (card sits under the Pi)
        translate([in_x[0] - 15, 21, h - 3]) cube([16, 14, 10]);
    }
}

/* ---------- top: port windows, roof vents, fan ---------- */
module top() {
    h = z_t - z_m;
    translate([0, 0, z_m]) difference() {
        outline(h);
        translate([0, 0, -eps]) rrect(in_x[0], in_y[0], in_x[1], in_y[1], 1, h - roof_t + eps);
        // +X: USB-A x4 + Ethernet
        translate([in_x[1] - 1, 1, pcb_t - 0.5]) cube([20, pi_w - 2, port_h - 0.5]);
        // -Y: USB-C + 2x micro-HDMI
        translate([3, in_y[0] - 15, pcb_t - 0.5]) cube([47, 16, 9]);
        // +Y: wire slot over GPIO pins 9/11 (ignition sense from the DIY power kit) and 4/6 (fan)
        translate([wire_slot_x - wire_slot_w/2, in_y[1] - 1, -1]) cube([wire_slot_w, 15, pcb_t + 6]);
        // -X: microSD (top half of the slot)
        translate([in_x[0] - 15, 21, -1]) cube([16, 14, 2.5]);
        // fan: 28 mm opening, 4 holes on 24 mm, wire hole
        translate([fan_at[0], fan_at[1], h - roof_t - 1]) {
            cylinder(d = 28, h = roof_t + 2);
            for (dx = [-12, 12], dy = [-12, 12]) translate([dx, dy, 0]) cylinder(d = 3.4, h = roof_t + 2);
            translate([17, 12, 0]) cylinder(d = 5, h = roof_t + 2);
        }
        // roof exhaust over the +X end
        translate([0, 0, h - roof_t - 1]) intersection() {
            slots(57, 80, 8, pi_w - 8);
            cube([200, 200, roof_t + 2]);
        }
        // screws: clearance + counterbore so an M3 x screw_len ends in the insert
        for (p = holes) {
            seat = (z_b - insert_deep + 1) + screw_len - z_m;   // head seat height within the top
            translate([p[0], p[1], -1]) cylinder(d = m3_clear, h = h + 2);
            translate([p[0], p[1], seat]) cylinder(d = cb_d, h = h);
        }
    }
}

/* ---------- reference boards (assembly views) ---------- */
module boards() {
    color("DimGray") translate([n07_x0, 0, z_ledge]) cube([n07_l, n07_w, pcb_t]);
    color("Silver") translate([20, 17, z_ledge - 2.4]) cube([60, 22, 2.4]);       // SSD under the N07
    color("Gold") for (x = [3.5, 61.5], y = [3.5, 52.5]) translate([x, y, z_b]) cylinder(d = 4.5, h = gap, $fn = 6);
    color("Green") translate([0, 0, z_m]) cube([pi_l, pi_w, pcb_t]);
    color("Silver") translate([pi_l - 21, 2, z_pi]) cube([22, 52, 16]);           // USB + Ethernet
    color("Gainsboro") translate([fan_at[0] - 10, fan_at[1] - 10, z_pi]) cube([20, 20, 10]); // heatsink
    color("Black") translate([fan_at[0] - 15, fan_at[1] - 15, z_t]) cube([30, 30, 8]);  // fan on the roof
}

if (part == "bottom") bottom();
else if (part == "middle") translate([0, 0, -z_b]) middle();
else if (part == "top") translate([0, 0, z_t]) rotate([180, 0, 0]) top();   // roof on the bed
else if (part == "exploded") {
    color("RoyalBlue") bottom();
    color("Orange") translate([0, 0, 30]) middle();
    color("RoyalBlue") translate([0, 0, 75]) top();
    translate([0, 0, 50]) boards();
} else { color("RoyalBlue", 0.5) bottom(); color("Orange", 0.6) middle(); color("RoyalBlue", 0.35) top(); boards(); }

echo(str("heights: N07 underside ", z_ledge, ", split1 ", z_b, ", split2 ", z_m, ", total ", z_t,
         "; footprint ", in_x[1] - in_x[0] + 2*wall + 2*hole_off, " x ", in_y[1] - in_y[0] + 2*hole_off + boss_d));
