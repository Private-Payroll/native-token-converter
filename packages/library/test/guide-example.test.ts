// SPDX-License-Identifier: Apache-2.0

/** What the example's store does with a payment that was made, and with one the person gives up. */

import { describe, expect, it } from 'vitest';
import { send, type ConverterError, type ConverterRequest } from '../src/index.js';
import { OpenRequests, isPaid, pay, settle } from './guide-example.js';
import { ChainMadeHere, LOCAL, TOKEN, memoryDatabase, shieldedTo } from './made-here.js';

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
    await send(chain.providers, request, store);
    expect(await isPaid(chain.providers, store, request)).toBe('paid');
    expect(await store.stillOpen()).toEqual([]);
  });
});

describe('a payment the person gives up', () => {
  it('is not offered again and cannot be sent from another tab, though it has an id', async () => {
    // RED WHEN a request replaced after the wait can still reach a wallet.
    const lost = new ChainMadeHere({ submit: () => Promise.reject(new Error('disconnected')) });
    const store = newStore();
    const request = await settled(store);
    const { error } = await pay(lost.providers, store, request);
    expect(await store.closeIfUnpaid(error as ConverterError)).toBe(false);
    const seen = await store.attempts(request);
    const closing = await Promise.all([store.close(request, seen), store.close(request, seen)]);
    expect(closing).toEqual([true, false]);
    expect(await store.stillOpen()).toEqual([]);
    const chain = new ChainMadeHere();
    expect((await pay(chain.providers, store, request)).error?.stage).toBe('not asked');
    expect(chain.taken).toEqual([]);
  });

  it('stays open when another attempt was saved while its owner was looking', async () => {
    // RED WHEN `close` ignores the ids nobody waited for.
    const store = newStore();
    const request = await settled(store);
    const seen = await store.attempts(request);
    await store.save(request, 'an attempt from another tab');
    expect(await store.close(request, seen)).toBe(false);
    expect(await store.stillOpen()).toEqual([request]);
  });
});
