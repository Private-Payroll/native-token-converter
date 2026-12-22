// SPDX-License-Identifier: Apache-2.0

import {
  canonicalContractAddress,
  decodeRawTokenType,
  encodeRawTokenType,
  rawTokenType,
} from '@midnight-ntwrk/compact-runtime';

/** A colour is 32 bytes, on both sides of the converter. */
export const COLOUR_BYTES = 32;

function requireColour(bytes: Uint8Array, what: string): Uint8Array {
  if (bytes.length !== COLOUR_BYTES) {
    throw new Error(`a ${what} is ${String(COLOUR_BYTES)} bytes; got ${String(bytes.length)}`);
  }
  return bytes;
}

const noteType = (backingColour: Uint8Array, converterAddress: string): string =>
  rawTokenType(
    requireColour(backingColour, 'backing colour'),
    canonicalContractAddress(converterAddress),
  );

/**
 * The colour of the shielded note a converter mints against an unshielded token: fixed by the two,
 * so there is one pool per backing colour and nobody, whoever deployed the converter included, chooses it.
 *
 * @param backingColour The colour of the unshielded token, 32 bytes.
 * @param converterAddress The converter's address, 64 hex characters in either case, with no prefix.
 * @returns The note's colour, 32 bytes.
 * @throws When the colour is not 32 bytes, or the address is not a contract address.
 */
export function wrappedColour(backingColour: Uint8Array, converterAddress: string): Uint8Array {
  return encodeRawTokenType(noteType(backingColour, converterAddress));
}

/**
 * Whether a note came from the pool a converter holds for a backing colour. It does not say the
 * backing colour is worth anything, or is the asset its holder was told it was.
 *
 * @param noteColour The note's colour, 32 bytes.
 * @param backingColour The colour of the unshielded token, 32 bytes.
 * @param converterAddress The converter's address, 64 hex characters in either case, with no prefix.
 * @returns True only when the converter mints that colour against that token.
 * @throws When either colour is not 32 bytes, or the address is not a contract address.
 */
export function isWrappedNoteOf(
  noteColour: Uint8Array,
  backingColour: Uint8Array,
  converterAddress: string,
): boolean {
  return (
    decodeRawTokenType(requireColour(noteColour, 'note colour')) ===
    noteType(backingColour, converterAddress)
  );
}
