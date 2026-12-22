// SPDX-License-Identifier: Apache-2.0

/** What a client is told about the converter on a network: the release's address, once the chain has a contract there.
 * That each address is the converter held by nobody is proved beside the kept deploys, in the toolchain's tests. */

import { describe, expect, it } from 'vitest';
import {
  RELEASED_CONVERTERS,
  checkAgainst,
  checkConverter,
  type ReleasedConverter,
} from '../src/released-converter.js';

const OLDER: ReleasedConverter = { address: 'cd'.repeat(32), networks: ['preprod', 'preview'] };
const NEWER: ReleasedConverter = { address: 'ab'.repeat(32), networks: ['preprod'] };

const there = () => Promise.resolve(true);
const absent = () => Promise.resolve(false);

describe('the converters a release names', () => {
  it('are one, on preprod, by an address of 64 lowercase hex characters', () => {
    expect(RELEASED_CONVERTERS.map(({ networks }) => networks)).toEqual([['preprod']]);
    for (const { address } of RELEASED_CONVERTERS) {
      expect(address).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe('checking the converter on a network', () => {
  it('asks only whether the contract is there, and never reads its state', async () => {
    const asked: unknown[][] = [];
    const isThere = (...given: unknown[]) => {
      asked.push(given);
      return Promise.resolve(true);
    };
    expect(await checkAgainst('preprod', isThere, [NEWER])).toBe(NEWER.address);
    expect(asked).toEqual([[NEWER.address]]);
  });

  it('is of the newest converter the release names on that network', async () => {
    expect(await checkAgainst('preprod', there, [OLDER, NEWER])).toBe(NEWER.address);
  });

  it('is of an older converter when the newest is not named on that network', async () => {
    expect(await checkAgainst('preview', there, [OLDER, NEWER])).toBe(OLDER.address);
  });

  it('refuses when the release names no converter at all', async () => {
    await expect(checkAgainst('preprod', there, [])).rejects.toThrow(
      /names no converter on the network "preprod"/,
    );
  });

  it('refuses a network the release names no converter on, without asking about any address', async () => {
    const asked: string[] = [];
    const isThere = (address: string) => {
      asked.push(address);
      return Promise.resolve(true);
    };
    for (const networkId of ['mainnet', 'constructor', '__proto__', '']) {
      await expect(checkAgainst(networkId, isThere, [OLDER, NEWER])).rejects.toThrow(
        /names no converter on the network/,
      );
    }
    expect(asked).toEqual([]);
  });

  it('refuses when there is no contract at the address', async () => {
    await expect(checkAgainst('preprod', absent, [NEWER])).rejects.toThrow(
      `there is no contract at the converter's address ${NEWER.address} on preprod`,
    );
  });

  it('is against the converters this release names', async () => {
    expect(await checkConverter('preprod', there)).toBe(RELEASED_CONVERTERS.at(-1)?.address);
    await expect(checkConverter('mainnet', there)).rejects.toThrow(/names no converter/);
  });
});
