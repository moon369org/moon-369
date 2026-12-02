/**
 * Moon's key endorsements: each one is signed by keys clients already trust and names the keys
 * that replace them. Clients that pin Moon's first keys follow these to trust new keys without
 * trusting HTTPS. Public data only. Made with scripts/endorse.ts when keys change.
 */
import type { KeyEndorsement } from './signed-response.js';

export const ENDORSEMENTS: KeyEndorsement[] = [];
