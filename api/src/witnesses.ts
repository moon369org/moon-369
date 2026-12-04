/**
 * The Tideline's witnesses. Public data only: each operator's name and public key.
 * To become a witness, run witness/moon-witness.mjs (see witness/README.md) and send its public key
 * to moon369org@proton.me. Every change to this list is a public commit.
 *
 * A tide is final once QUORUM witnesses have co-signed it.
 */
import type { WitnessSet } from './witness.js';

export const WITNESSES: WitnessSet = {
  quorum: 2,
  witnesses: [],
};
