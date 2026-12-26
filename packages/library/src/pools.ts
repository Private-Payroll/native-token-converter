// SPDX-License-Identifier: Apache-2.0

/** What anyone can read of the converter: a pool's balance, and which token a wrapped coin stands for. */

import { ContractNotFoundError, getUnshieldedBalances } from '@midnightntwrk/midnight-js-contracts';
import type { PublicDataProvider } from '@midnightntwrk/midnight-js-types';
import { RELEASED_CONVERTERS, converterOn } from './released-converter.js';
import { tokenBytes, tokenId } from './token-id.js';
import { isWrappedNoteOf } from './wrapped-colour.js';

/**
 * How much of a token the converter holds, as your own indexer says. It is public, and it says nothing of who holds the
 * private coins against it.
 *
 * @param publicDataProvider The application's indexer.
 * @param networkId The network's id.
 * @param token The public token's id, 64 hex characters.
 * @returns The balance, in the token's smallest unit; 0 for a token nobody has wrapped.
 * @throws When the token's id is malformed, the network has no released converter, or none is there.
 */
export async function poolBalance(
  publicDataProvider: PublicDataProvider,
  networkId: string,
  token: string,
): Promise<bigint> {
  const id = tokenId(token);
  const { address } = converterOn(networkId);
  const balances = await getUnshieldedBalances(publicDataProvider, address).catch(
    (cause: unknown) => {
      throw cause instanceof ContractNotFoundError
        ? new Error(`the indexer finds no converter at ${address} on ${networkId}`, { cause })
        : cause;
    },
  );
  return balances.find(({ tokenType }) => tokenType === id)?.balance ?? 0n;
}

/**
 * Which of the tokens an application knows a private coin stands for. It never guesses, and says nothing of what the
 * token is worth.
 *
 * @param colour The coin's token type, 64 hex characters, as a wallet gives it.
 * @param known What the application knows, such as the tokens of a list; each needs only its `token`.
 * @returns The entry and the address of the converter that made the coin, or undefined for a coin that is none of them.
 * @throws When the colour or an entry's token is not 64 hex characters.
 */
export function tokenBehind<T extends { readonly token: string }>(
  colour: string,
  known: readonly T[],
): { readonly entry: T; readonly converter: string } | undefined {
  const note = tokenBytes(colour);
  for (const entry of known) {
    const backing = tokenBytes(entry.token);
    const made = RELEASED_CONVERTERS.find(({ address }) => isWrappedNoteOf(note, backing, address));
    if (made !== undefined) {
      return { entry, converter: made.address };
    }
  }
  return undefined;
}
