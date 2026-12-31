// Apart from what works on Frames: conditions, which Frame definitions hold, read it as they load.
/** How a Frame is identified, from its own ID settings alone: an 11-bit CAN ID, a 29-bit one, or a PGN. */
export const FRAME_KINDS = ['standard', 'extended', 'pgn'] as const;
export type FrameKind = typeof FRAME_KINDS[number];
