import type { State } from '../../../brain/src/types.ts';

/**
 * The range every screen shows: the one learned from your own driving when the brain has it, else the
 * plain estimate. CarPlay and the Inverter tile read rangeMi alone and disagreed with Drive and Gauges
 * (136 vs 155 mi at the same 74%, 2027-01-02).
 */
export function rangeOf(s: Partial<Pick<State, 'drive' | 'rangeMi'>> | null | undefined): number | null {
  return s?.drive?.range?.current ?? s?.rangeMi ?? null;
}
