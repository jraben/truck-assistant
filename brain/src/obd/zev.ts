// What the reader asks for, and how to read the answers. The standard is SAE
// J1979-3 (ZEVonUDS): an old OBD PID with F4 in front, read with service 22.
//
// Sources: the PID numbers and scaling were checked against OBDb's public list
// (github.com/OBDb/SAEJ1979) and, for speed, SoC and odometer, Wikipedia's PID
// table; the F4 prefix against CSS Electronics' UDS guide. SAE's own document
// (J1979-DA) is paid and has NOT been read. Check against it, or a real truck,
// before trusting these.

export type ZevValues = {
  speedMph: number | null;
  odometerMi: number | null;
  soc: number | null;           // %
  sohPct: number | null;        // battery state of health
  cellMinV: number | null;
  cellMaxV: number | null;
  packV: number | null;
  packA: number | null;         // sign as the truck reports it; not verified
  chargeKw: number | null;
  chargeLimitKw: number | null;
};
export const NO_VALUES: ZevValues = {
  speedMph: null, odometerMi: null, soc: null, sohPct: null, cellMinV: null, cellMaxV: null,
  packV: null, packA: null, chargeKw: null, chargeLimitKw: null,
};

const KM_PER_MI = 1.609344;
const u16 = (d: number[], i: number) => d[i] * 256 + d[i + 1];
const s16 = (d: number[], i: number) => { const v = u16(d, i); return v > 0x7fff ? v - 0x10000 : v; };
const r = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;

export type DidDef = { did: number; label: string; bytes: number; keys: (keyof ZevValues)[]; decode: (d: number[]) => Partial<ZevValues> };

export const DIDS: DidDef[] = [
  { did: 0xf40d, label: 'Speed', bytes: 1, keys: ['speedMph'], decode: (d) => ({ speedMph: r(d[0] / KM_PER_MI, 1) }) },
  { did: 0xf45b, label: 'Charge level', bytes: 1, keys: ['soc'], decode: (d) => ({ soc: r((d[0] * 100) / 255, 1) }) },
  { did: 0xf4a6, label: 'Odometer', bytes: 4, keys: ['odometerMi'], decode: (d) => ({ odometerMi: r((u16(d, 0) * 65536 + u16(d, 2)) / 10 / KM_PER_MI, 1) }) },
  { did: 0xf4b2, label: 'Battery health', bytes: 1, keys: ['sohPct'], decode: (d) => ({ sohPct: r((d[0] * 100) / 255, 1) }) },
  { did: 0xf4b9, label: 'Cell voltage', bytes: 4, keys: ['cellMinV', 'cellMaxV'], decode: (d) => ({ cellMinV: u16(d, 0) / 1000, cellMaxV: u16(d, 2) / 1000 }) },
  { did: 0xf4d1, label: 'Charge power', bytes: 4, keys: ['chargeLimitKw', 'chargeKw'], decode: (d) => ({ chargeLimitKw: r(u16(d, 0) / 20, 2), chargeKw: r(u16(d, 2) / 20, 2) }) },
  // Byte 0 says which of the rest are real: 0x02 voltage, 0x04 current.
  { did: 0xf49a, label: 'Pack voltage', bytes: 6, keys: ['packV', 'packA'], decode: (d) => ({ packV: d[0] & 2 ? r(u16(d, 2) / 64, 1) : null, packA: d[0] & 4 ? s16(d, 4) / 10 : null }) },
];

/** Decode a "62 F4 xx ..." answer to `def`. Null when it is not one, or is the wrong size. */
export function decodeAnswer(def: DidDef, p: number[]): Partial<ZevValues> | null {
  if (p[0] !== 0x62 || p[1] !== def.did >> 8 || p[2] !== (def.did & 0xff) || p.length !== 3 + def.bytes) return null;
  return def.decode(p.slice(3));
}
