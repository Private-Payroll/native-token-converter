// SPDX-License-Identifier: Apache-2.0

/** Which converter a client is given for a network. That each address is the converter held by nobody, and each hash
 * its build's, is proved beside the kept deploys, in the toolchain's tests. */

import { describe, expect, it } from 'vitest';
import {
  RELEASED_CONVERTERS,
  converterOn,
  newestOn,
  type ReleasedConverter,
} from '../src/released-converter.js';

const OLDER: ReleasedConverter = {
  address: 'cd'.repeat(32),
  networks: ['preprod', 'preview'],
  manifestHash: '01'.repeat(32),
};
const NEWER: ReleasedConverter = {
  address: 'ab'.repeat(32),
  networks: ['preprod'],
  manifestHash: '02'.repeat(32),
};

describe('the converters a release names', () => {
  it('are one, on preprod and on a local chain, by an address and a hash of 64 lowercase hex characters', () => {
    expect(RELEASED_CONVERTERS.map(({ networks }) => networks)).toEqual([
      ['preprod', 'undeployed'],
    ]);
    for (const { address, manifestHash } of RELEASED_CONVERTERS) {
      expect(address).toMatch(/^[0-9a-f]{64}$/);
      expect(manifestHash).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe('the converter on a network', () => {
  it('is the newest the release names there', () => {
    expect(newestOn('preprod', [OLDER, NEWER])).toBe(NEWER);
  });

  it('is an older one where the newest is not named', () => {
    expect(newestOn('preview', [OLDER, NEWER])).toBe(OLDER);
  });

  it('is refused on a network the release names none on', () => {
    for (const networkId of ['mainnet', 'constructor', '__proto__', '']) {
      expect(() => newestOn(networkId, [OLDER, NEWER])).toThrow(
        `names no converter on the network ${JSON.stringify(networkId)}`,
      );
    }
    expect(() => newestOn('preprod', [])).toThrow(/names no converter/);
  });

  it('is chosen among the converters this release names', () => {
    expect(converterOn('preprod')).toBe(RELEASED_CONVERTERS.at(-1));
    expect(() => converterOn('mainnet')).toThrow(/names no converter/);
  });
});
