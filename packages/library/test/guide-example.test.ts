// SPDX-License-Identifier: Apache-2.0

/** What the example does with a payment that was made, and with one the person gives up. */

import { describe, expect, it } from 'vitest';

import { type ConverterRequest, OpenRequests } from '../src/index.js';
import { isPaid, pay, settle } from './guide-example.js';
import {
  ChainMadeHere,
  given,
  LOCAL,
  memoryDatabase,
  sendKept,
  shieldedTo,
  TOKEN,
} from './made-here.js';

const newStore = (): OpenRequests => new OpenRequests(memoryDatabase());
const settled = (store: OpenRequests): Promise<ConverterRequest> =>
  settle(store, 'wrap', { networkId: LOCAL, token: TOKEN, amount: 5n, to: shieldedTo(2) });

describe('a payment that was made', () => {
  it('is not offered again, and keeps its ids', async () => {
    // RED WHEN `pay` leaves what it paid open.
    const store = newStore();
    const request = await settled(store);
    expect(await store.stillOpen()).toEqual([request]);
    await pay(new ChainMadeHere().providers, store, request);
    expect(await store.stillOpen()).toEqual([]);
    expect(await store.attempts(request)).toHaveLength(1);
  });

  it('is closed when it is found paid at the next start', async () => {
    // RED WHEN `isPaid` answers paid and leaves the request open.
    const chain = new ChainMadeHere();
    const store = newStore();
    const request = await settled(store);
    expect(await isPaid(chain.providers, store, request)).toBe('not known');
    expect(await store.stillOpen()).toEqual([request]);
    await sendKept(chain.providers, request, store);
    expect(await isPaid(chain.providers, store, request)).toBe('paid');
    expect(await store.stillOpen()).toEqual([]);
  });
});

describe('a payment that was made and could not be closed', () => {
  it('is still told as paid', async () => {
    // RED WHEN a failure to close is taken for a failure to pay.
    const database = memoryDatabase();
    let updates = 0;
    const store = new OpenRequests({
      ...database,
      update: (nonce, change) => {
        updates += 1;
        // The request is opened, its try is saved, and then closing it fails.
        return updates > 2 ? Promise.reject(new Error('full')) : database.update(nonce, change);
      },
    });
    const request = await settled(store);
    const { said, error } = await pay(new ChainMadeHere().providers, store, request);
    expect(said).toMatch(/^Paid in the transaction/);
    expect(error).toBeUndefined();
    expect(await store.stillOpen()).toEqual([request]);
  });
});

describe('a payment the person gives up', () => {
  it('is not offered again and cannot be sent from another tab, though it has an id', async () => {
    // RED WHEN a request replaced after the wait can still reach a wallet.
    const lost = new ChainMadeHere({ submit: () => Promise.reject(new Error('disconnected')) });
    const store = newStore();
    const request = await settled(store);
    const { error } = await pay(lost.providers, store, request);
    expect(await store.closeIfUnpaid(given(error))).toBe(false);
    const seen = await store.attempts(request);
    const closing = await Promise.all([store.close(request, seen), store.close(request, seen)]);
    expect(closing).toEqual([true, false]);
    expect(await store.stillOpen()).toEqual([]);
    const chain = new ChainMadeHere();
    expect((await pay(chain.providers, store, request)).error?.stage).toBe('not asked');
    expect(chain.taken).toEqual([]);
  });
});
