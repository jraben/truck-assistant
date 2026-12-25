// CAN frames and ISO-TP (ISO 15765-2), the little of it the OBD reader needs,
// plus the guard that keeps the reader read-only. Pure: no hardware here.

export type CanFrame = { id: number; data: number[] };
/** A CAN interface. Only the simulated truck implements it so far (simEcu.ts). */
export interface CanPort {
  send(f: CanFrame): void;
  onFrame(cb: (f: CanFrame) => void): void;
  close(): void;
}

/** 11-bit OBD ids: ask everyone on 7DF; computers answer on 7E8-7EF, and hear flow control on 7E0-7E7. */
export const FUNCTIONAL_ID = 0x7df;
export const isReplyId = (id: number) => id >= 0x7e8 && id <= 0x7ef;
const isDirectId = (id: number) => id >= 0x7e0 && id <= 0x7e7;

/** UDS ReadDataByIdentifier: the only service this reader may send. */
export const READ_DATA = 0x22;

const pad = (d: number[]) => [...d, ...Array(Math.max(0, 8 - d.length)).fill(0)];

/** Ask for one standard identifier (F4xx). */
export const readRequest = (did: number): CanFrame => ({ id: FUNCTIONAL_ID, data: pad([3, READ_DATA, did >> 8, did & 0xff]) });
/** "Go on, send the rest": the answer to a first frame. */
export const flowControl = (replyId: number): CanFrame => ({ id: replyId - 8, data: pad([0x30, 0, 0]) });

/**
 * The read-only rule (docs/plans/plan-pi5.md, Want 1). True only for a one-frame
 * read of a standard F4xx identifier, or a plain flow-control frame. Everything
 * else is refused: clearing codes, writes, routines, security, sessions, resets.
 */
export function isReadOnly(f: CanFrame): boolean {
  const d = f.data;
  if (d.length !== 8 || d.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) return false;
  if (f.id === FUNCTIONAL_ID) return d[0] === 3 && d[1] === READ_DATA && d[2] === 0xf4 && d.slice(4).every((b) => b === 0);
  if (isDirectId(f.id)) return d[0] === 0x30 && d.slice(1).every((b) => b === 0);
  return false;
}

/** Wrap a port so nothing but a read can leave it. The reader never sees the bare port. */
export function readOnlyPort(port: CanPort): CanPort {
  return {
    send(f) {
      if (!isReadOnly(f)) throw new Error(`refused a CAN frame that is not a read request (id ${f.id.toString(16)})`);
      port.send(f);
    },
    onFrame: (cb) => port.onFrame(cb),
    close: () => port.close(),
  };
}

/** Split a payload into frames: one if it fits, else a first frame and the rest. */
export function segment(id: number, payload: number[]): CanFrame[] {
  if (payload.length <= 7) return [{ id, data: pad([payload.length, ...payload]) }];
  const out: CanFrame[] = [{ id, data: [0x10 | (payload.length >> 8), payload.length & 0xff, ...payload.slice(0, 6)] }];
  for (let i = 6, sn = 1; i < payload.length; i += 7, sn = (sn + 1) & 0xf) out.push({ id, data: pad([0x20 | sn, ...payload.slice(i, i + 7)]) });
  return out;
}

/** Put one computer's frames back together. A frame out of order drops the message. */
export class Reassembler {
  private want = 0;
  private sn = 0;
  private buf: number[] = [];

  /** `payload` when a message is complete; `more` when a first frame needs flow control. */
  push(d: number[]): { payload?: number[]; more?: boolean } {
    const kind = d[0] >> 4;
    if (kind === 0) {
      this.want = 0;
      const n = d[0] & 0xf;
      return n > 0 && n <= 7 && d.length > n ? { payload: d.slice(1, 1 + n) } : {};
    }
    if (kind === 1) {
      this.want = ((d[0] & 0xf) << 8) | d[1];
      this.buf = d.slice(2); this.sn = 1;
      return this.want > 7 ? { more: true } : (this.want = 0, {});
    }
    if (kind === 2 && this.want) {
      if ((d[0] & 0xf) !== this.sn) { this.want = 0; return {}; }
      this.sn = (this.sn + 1) & 0xf;
      this.buf.push(...d.slice(1));
      if (this.buf.length >= this.want) { const payload = this.buf.slice(0, this.want); this.want = 0; return { payload }; }
    }
    return {};
  }
}
