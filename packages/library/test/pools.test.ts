// SPDX-License-Identifier: Apache-2.0

/** What anyone can read: a pool, and the token a private coin stands for. */

import { toHex } from '@midnight-ntwrk/compact-runtime';
import type { PublicDataProvider } from '@midnightntwrk/midnight-js-types';
import { describe, expect, it } from 'vitest';
import { poolBalance, tokenBehind } from '../src/pools.js';
import { wrappedColour } from '../src/wrapped-colour.js';
import { CONVERTER, LOCAL } from './made-here.js';

const TOKEN = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);

/** An indexer that knows these balances of the converter, and of nothing else. */
const indexer = (balances: { tokenType: string; balance: bigint }[] | null): PublicDataProvider =>
  ({
    queryUnshieldedBalances: (address: string) =>
      Promise.resolve(address === CONVERTER ? balances : null),
  }) as unknown as PublicDataProvider;

const colourOf = (token: string): string =>
  toHex(wrappedColour(Buffer.from(token, 'hex'), CONVERTER));

describe('the balance of a pool', () => {
  it('is what the converter holds of that token, however its id is written', async () => {
    const chain = indexer([
      { tokenType: OTHER, balance: 9n },
      { tokenType: TOKEN, balance: 5n },
    ]);
    expect(await poolBalance(chain, LOCAL, TOKEN)).toBe(5n);
    expect(await poolBalance(chain, LOCAL, TOKEN.toUpperCase())).toBe(5n);
  });

  it('is nothing for a token nobody has wrapped, which is not the same as no converter', async () => {
    expect(await poolBalance(indexer([]), LOCAL, TOKEN)).toBe(0n);
    await expect(poolBalance(indexer(null), LOCAL, TOKEN)).rejects.toThrow(
      `finds no converter at ${CONVERTER} on ${LOCAL}`,
    );
  });

  it('is refused for a malformed token and a network with no converter, asking nobody', async () => {
    const never = {
      queryUnshieldedBalances: () => Promise.reject(new Error('asked')),
    } as unknown as PublicDataProvider;
    await expect(poolBalance(never, LOCAL, 'ab')).rejects.toThrow(/is not a token's id/);
    await expect(poolBalance(never, 'mainnet', TOKEN)).rejects.toThrow(/names no converter/);
    await expect(poolBalance(never, LOCAL, TOKEN)).rejects.toThrow('asked');
  });
});

describe('the token behind a private coin', () => {
  const known = [
    { token: OTHER, name: 'Other' },
    { token: TOKEN.toUpperCase(), name: 'Token' },
  ];

  it('is the entry whose pool made the coin, with the converter that made it', () => {
    expect(tokenBehind(colourOf(TOKEN), known)).toEqual({ entry: known[1], converter: CONVERTER });
    expect(tokenBehind(colourOf(TOKEN).toUpperCase(), known)?.entry).toBe(known[1]);
  });

  it('is unknown for a coin that matches nothing, and is never guessed', () => {
    for (const colour of [colourOf('12'.repeat(32)), TOKEN, OTHER]) {
      expect(tokenBehind(colour, known)).toBeUndefined();
    }
    expect(tokenBehind(colourOf(TOKEN), [])).toBeUndefined();
  });

  it('is refused for what is not a colour', () => {
    expect(() => tokenBehind('ab', known)).toThrow(/is not a token's id/);
  });
});
