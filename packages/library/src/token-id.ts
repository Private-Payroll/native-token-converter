// SPDX-License-Identifier: Apache-2.0

/** The one way a public token's id is read, so one token is never taken for two. */

import { decodeRawTokenType, encodeRawTokenType } from '@midnight-ntwrk/compact-runtime';

/** The 32 bytes of a token's id. Refuses anything but 64 hex characters, in either case. */
export function tokenBytes(token: string): Uint8Array {
  try {
    return encodeRawTokenType(token);
  } catch (cause) {
    throw new Error(
      `${JSON.stringify(token)} is not a token's id, which is 64 hex characters with no prefix, as a wallet or an indexer gives it.`,
      { cause },
    );
  }
}

/** A token's id in the one spelling this library stores and compares. */
export const tokenId = (token: string): string => decodeRawTokenType(tokenBytes(token));
