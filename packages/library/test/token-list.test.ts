// SPDX-License-Identifier: Apache-2.0

/** Which token lists are read, and what is kept of them. */

import { describe, expect, it } from 'vitest';
import { readTokenList } from '../src/token-list.js';

const ENTRY = { token: 'ab'.repeat(32), name: 'A token', symbol: 'TOK', decimals: 6 };
const LIST = { version: 1, networkId: 'preprod', tokens: [ENTRY] };
const with_ = (change: object) => ({ ...LIST, tokens: [{ ...ENTRY, ...change }] });

describe('a token list', () => {
  it('is read with every id in lowercase, and keeps the fields it does not know', () => {
    const list = {
      ...LIST,
      name: 'Ours',
      tokens: [{ ...ENTRY, token: 'AB'.repeat(32), verified: true }],
    };
    expect(readTokenList(list, 'preprod')).toEqual({
      ...list,
      tokens: [{ ...ENTRY, verified: true }],
    });
  });

  it('may name no tokens', () => {
    expect(readTokenList({ ...LIST, tokens: [] }, 'preprod').tokens).toEqual([]);
  });

  it('is refused when it is of another version, or is no list', () => {
    for (const list of [{ ...LIST, version: 2 }, { ...LIST, tokens: {} }, [], null, 'list']) {
      expect(() => readTokenList(list, 'preprod')).toThrow(/not a token list of version 1/);
    }
  });

  it('is refused on another network than its own', () => {
    expect(() => readTokenList(LIST, 'mainnet')).toThrow(
      /for the network "preprod", not "mainnet"/,
    );
  });

  it('is refused when it names one token twice, once in capitals', () => {
    const tokens = [ENTRY, { ...ENTRY, token: 'AB'.repeat(32), symbol: 'KOT' }];
    expect(() => readTokenList({ ...LIST, tokens }, 'preprod')).toThrow(
      `names the token ${ENTRY.token} twice`,
    );
  });

  it('is refused when an entry is malformed, naming which', () => {
    const wrong: [object, RegExp][] = [
      [{ token: 'ab' }, /is not a token's id/],
      [{ token: undefined }, /entry 1 of the token list needs a token, a name and a symbol/],
      [{ name: ' ' }, /entry 1 of the token list needs a token, a name and a symbol/],
      [{ symbol: 7 }, /entry 1 of the token list needs a token, a name and a symbol/],
      [{ decimals: -1 }, /entry 1 of the token list needs decimals from 0 to 38/],
      [{ decimals: 1.5 }, /decimals from 0 to 38/],
      [{ decimals: 39 }, /decimals from 0 to 38/],
      [{ decimals: '6' }, /decimals from 0 to 38/],
    ];
    for (const [change, refusal] of wrong) {
      expect(() => readTokenList(with_(change), 'preprod')).toThrow(refusal);
    }
    expect(() => readTokenList({ ...LIST, tokens: [ENTRY, 'x'] }, 'preprod')).toThrow(
      'entry 2 of the token list is not an object',
    );
  });
});
