/**
 * The chain rule's two numbers, on their own so that readers of the recorded
 * line (`cleanup/collapse.ts`) can use the same stay radius without pulling in
 * the chain step's database and lookup code.
 */

/** A shorter stop is a red light or a drive-through queue, not a visit worth a place. */
export const CHAIN_MIN_MINUTES = 10;
/** How far from the stop a branch may stand: a restaurant's door, not the next block. */
export const CHAIN_RADIUS_M = 75;
