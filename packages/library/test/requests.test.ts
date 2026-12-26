// SPDX-License-Identifier: Apache-2.0

/** What a request holds, what it refuses before anything is built, and which transactions are its own. */

import { describe, expect, it } from 'vitest';
import {
  MOST_IN_ONE_WRAP,
  callOf,
  redeemRequest,
  wrapRequest,
  type ConverterRequest,
} from '../src/requests.js';
import { CONVERTER, LOCAL, TOKEN, shieldedTo, unshieldedTo } from './made-here.js';

const WRAP = { networkId: LOCAL, token: TOKEN, amount: 5n, to: shieldedTo(2) };
const REDEEM = { ...WRAP, to: unshieldedTo(7) };

/** `text` with its last character changed, which its checksum refuses. */
const mistyped = (text: string): string => text.slice(0, -1) + (text.endsWith('q') ? 'p' : 'q');

describe('a request', () => {
  it('is plain text that comes back from storage as it was, and means the same call', () => {
    for (const request of [wrapRequest(WRAP), redeemRequest(REDEEM)]) {
      const stored = JSON.parse(JSON.stringify(request)) as ConverterRequest;
      expect(stored).toEqual(request);
      expect(callOf(stored).args).toEqual(callOf(request).args);
    }
  });

  it('names the converter, the token in lowercase, and who is paid', () => {
    const request = wrapRequest({ ...WRAP, token: 'AB'.repeat(32) });
    expect(request).toEqual({
      kind: 'wrap',
      networkId: LOCAL,
      converter: CONVERTER,
      token: 'ab'.repeat(32),
      amount: '5',
      to: WRAP.to,
      nonce: request.nonce,
    });
  });

  it('has a nonce nobody chose, never the same twice', () => {
    const chosen = { ...WRAP, nonce: '11'.repeat(32) };
    const nonces = [wrapRequest(chosen), wrapRequest(chosen), redeemRequest(REDEEM)].map(
      ({ nonce }) => nonce,
    );
    expect(new Set([...nonces, chosen.nonce]).size).toBe(4);
    for (const nonce of nonces) {
      expect(nonce).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('is refused on a network with no released converter', () => {
    expect(() => wrapRequest({ ...WRAP, networkId: 'mainnet' })).toThrow(
      /names no converter on the network "mainnet"/,
    );
  });

  it('is refused for what is not a token id', () => {
    for (const token of ['', 'ab', `0x${TOKEN}`, 'zz'.repeat(32), `${TOKEN}00`]) {
      expect(() => wrapRequest({ ...WRAP, token })).toThrow(
        `${JSON.stringify(token)} is not a token's id`,
      );
    }
  });

  it('is refused for nothing, or less', () => {
    for (const amount of [0n, -1n]) {
      expect(() => wrapRequest({ ...WRAP, amount })).toThrow(
        /An amount is a whole number above zero/,
      );
      expect(() => redeemRequest({ ...REDEEM, amount })).toThrow(
        /An amount is a whole number above zero/,
      );
    }
  });

  it('is refused when what was stored was changed into something this library would not make', () => {
    const request = wrapRequest(WRAP);
    const changes: [Partial<ConverterRequest>, RegExp][] = [
      [{ converter: 'cd'.repeat(32) }, /which this application does not know/],
      [{ networkId: 'mainnet', to: shieldedTo(2, 'mainnet') }, /does not know on mainnet/],
      [{ amount: '1e3' }, /An amount is a whole number above zero/],
      [{ amount: '05' }, /An amount is a whole number above zero/],
      [{ nonce: '11' }, /details are damaged or were changed/],
      [{ networkId: 'preprod' }, /is not a shielded address.* on preprod/],
    ];
    for (const [change, refusal] of changes) {
      expect(() => callOf({ ...request, ...change })).toThrow(refusal);
    }
  });
});

describe('a wrap', () => {
  it('takes the most one coin can hold and refuses one more, naming the token and the most', () => {
    expect(wrapRequest({ ...WRAP, amount: MOST_IN_ONE_WRAP }).amount).toBe('18446744073709551615');
    expect(() => wrapRequest({ ...WRAP, amount: MOST_IN_ONE_WRAP + 1n })).toThrow(
      `One wrap takes at most 18446744073709551615 of the token ${TOKEN}`,
    );
  });

  it('is made out to a shielded address on its own network and nothing else', () => {
    const wrong = [unshieldedTo(7), shieldedTo(2, 'preprod'), mistyped(WRAP.to), CONVERTER, ''];
    for (const to of wrong) {
      expect(() => wrapRequest({ ...WRAP, to })).toThrow(
        `${JSON.stringify(to)} is not a shielded address, which starts mn_shield-addr, on undeployed`,
      );
    }
  });

  it('is refused to an address whose encryption key is not a key, whose owner would never see the coin', async () => {
    const { MidnightBech32m, ShieldedAddress, ShieldedCoinPublicKey, ShieldedEncryptionPublicKey } =
      await import('@midnightntwrk/wallet-sdk-address-format');
    const good = ShieldedAddress.codec.decode(LOCAL, MidnightBech32m.parse(WRAP.to));
    const noKey = new ShieldedAddress(
      new ShieldedCoinPublicKey(good.coinPublicKey.data),
      new ShieldedEncryptionPublicKey(Buffer.alloc(32, 0xff)),
    );
    const to = MidnightBech32m.encode(LOCAL, noKey).asString();
    expect(() => wrapRequest({ ...WRAP, to })).toThrow(/holds no usable encryption key/);
  });

  it('gives Midnight.js the encryption key of the address it pays', () => {
    const call = callOf(wrapRequest(WRAP));
    expect(call.circuitId === 'wrap' && call.encryptionKeys.size).toBe(1);
  });
});

describe('a redeem', () => {
  it('is paid to an unshielded address on its own network and nothing else', () => {
    for (const to of [shieldedTo(2), unshieldedTo(7, 'preprod'), mistyped(REDEEM.to)]) {
      expect(() => redeemRequest({ ...REDEEM, to })).toThrow(
        `${JSON.stringify(to)} is not an unshielded address, which starts mn_addr, on undeployed`,
      );
    }
  });

  it('may be of more than one wrap can take, and of no more than a coin can hold', () => {
    const most = 2n ** 128n - 1n;
    expect(redeemRequest({ ...REDEEM, amount: MOST_IN_ONE_WRAP + 1n }).amount).toBe(
      '18446744073709551616',
    );
    expect(redeemRequest({ ...REDEEM, amount: most }).amount).toBe(String(most));
    expect(() => redeemRequest({ ...REDEEM, amount: most + 1n })).toThrow(/at most/);
  });
});
