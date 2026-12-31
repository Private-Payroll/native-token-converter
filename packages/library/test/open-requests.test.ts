// SPDX-License-Identifier: Apache-2.0

/** That a request is closed, and its place given to a new one, only when no try of it can have been paid. */

import { describe, expect, it } from 'vitest';

import { ClosedRequest, ConverterError, LostRequest, type Stage } from '../src/converter-error.js';
import { type KeptRequest, OpenRequests } from '../src/open-requests.js';
import { type ConverterRequest, wrapRequest } from '../src/requests.js';
import { pay } from './guide-example.js';
import {
  ChainMadeHere,
  given,
  LOCAL,
  memoryDatabase,
  shieldedTo,
  TOKEN,
  walletError,
} from './made-here.js';

const wrap = (): ConverterRequest =>
  wrapRequest({ networkId: LOCAL, token: TOKEN, amount: 5n, to: shieldedTo(2) });
const newStore = (): OpenRequests => new OpenRequests(memoryDatabase());

/** What `send` throws for a try of `request` that saved `txId`. */
const failed = (
  request: ConverterRequest,
  stage: Stage,
  txId: string | undefined,
  { cause, sentBefore = false }: { cause?: unknown; sentBefore?: boolean } = {},
): ConverterError => new ConverterError({ request, stage, sentBefore, txId, cause });

describe('the requests to offer when the application starts', () => {
  it('are those opened and not closed, each kept once however often it is opened', async () => {
    const store = newStore();
    const [first, second] = [wrap(), wrap()];
    await store.open(first);
    await store.open(second);
    await store.save(first, 'a try');
    await store.open(first);
    expect(await store.attempts(first)).toEqual(['a try']);
    expect(await store.stillOpen()).toEqual([first, second]);
    await store.closePaid(first);
    await store.open(first);
    expect(await store.stillOpen()).toEqual([second]);
    expect(await store.attempts(first)).toEqual(['a try']);
  });
});

describe('a request whose last try failed', () => {
  it('is closed once when no wallet finished the try, and then saves no other', async () => {
    const declined = ['Rejected', 'InsufficientFunds'].map(
      (code) => ['asked', walletError(code, 'no')] as const,
    );
    for (const [stage, cause] of [['not asked', new Error('no prover')] as const, ...declined]) {
      const store = newStore();
      const request = wrap();
      await store.open(request);
      await store.save(request, 'a try');
      const error = failed(request, stage, 'a try', { cause });
      const answers = await Promise.all([store.closeIfUnpaid(error), store.closeIfUnpaid(error)]);
      expect(answers).toEqual([true, false]);
      expect(await store.attempts(request)).toEqual([]);
      await expect(store.save(request, 'another')).rejects.toThrow(ClosedRequest);
    }
  });

  it('stays open, with its id, when the wallet may have finished it', async () => {
    // RED WHEN a try whose end is not known is taken for one that paid nothing.
    for (const [stage, code] of [
      ['asked', undefined],
      ['asked', 'InternalError'],
      ['finished', 'Rejected'],
    ] as const) {
      const store = newStore();
      const request = wrap();
      await store.open(request);
      await store.save(request, 'a try');
      const error = failed(request, stage, 'a try', { cause: walletError(code, 'no') });
      expect(await store.closeIfUnpaid(error)).toBe(false);
      expect(await store.attempts(request)).toEqual(['a try']);
      expect(await store.stillOpen()).toEqual([request]);
    }
  });
});

describe('a request the database has lost', () => {
  it('is refused by every call but the one that opens a request', async () => {
    // RED WHEN a database that was emptied reads as a request with no tries.
    const [store, request] = [newStore(), wrap()];
    for (const asked of [
      () => store.attempts(request),
      () => store.save(request, 'a try'),
      () => store.closeIfUnpaid(failed(request, 'not asked', undefined)),
      () => store.close(request, []),
    ]) {
      await expect(asked()).rejects.toThrow(LostRequest);
    }
    expect(await store.stillOpen()).toEqual([]);
  });

  it('is told as lost when it goes while its call is proved, and the wallet is never asked', async () => {
    // RED WHEN a request that vanished before the save is told as one that paid nothing.
    const entries = new Map<string, KeptRequest>();
    const store = new OpenRequests(memoryDatabase(entries));
    const request = wrap();
    await store.open(request);
    const { providers, taken } = new ChainMadeHere({
      prove: () => {
        entries.clear();
        return Promise.resolve();
      },
    });
    const { error } = await pay(providers, store, request);
    expect(error).toMatchObject({ stage: 'not asked', again: 'no', sentBefore: true });
    expect(taken).toEqual([]);
  });

  it("is refused with the store's own error, whatever the database makes of it", async () => {
    // RED WHEN a closed or lost request is told by whatever the database puts in the refusal's place.
    const aborted = () => {
      throw new Error('the transaction was aborted');
    };
    for (const instead of [aborted, () => undefined]) {
      const database = memoryDatabase();
      const store = new OpenRequests({
        ...database,
        update: (nonce, change) => database.update(nonce, change).catch(instead),
      });
      const request = wrap();
      await expect(store.save(request, 'a try')).rejects.toThrow(LostRequest);
      await store.open(request);
      await store.close(request, []);
      await expect(store.save(request, 'a try')).rejects.toThrow(ClosedRequest);
    }
  });

  it('is not sent again, nor given up for another, when its first try may have been paid', async () => {
    // RED WHEN the next try reads as the first one, and a new request then pays a second time.
    const entries = new Map<string, KeptRequest>();
    const store = new OpenRequests(memoryDatabase(entries));
    const request = wrap();
    await store.open(request);
    const chain = new ChainMadeHere({ indexerDown: () => true });
    const first = await pay(chain.providers, store, request);
    expect(first.error).toMatchObject({ stage: 'finished' });
    entries.clear();
    const { said, error } = await pay(chain.providers, store, request);
    expect(chain.taken).toHaveLength(1);
    expect(said).toBe(
      "This application has lost its record of this payment. Look at your wallet's history for it. This may have been " +
        'paid. Do not start a new payment in its place, which could pay a second time.',
    );
    expect(error).toMatchObject({ again: 'no', sentBefore: true });
    await expect(store.closeIfUnpaid(given(error))).rejects.toThrow(LostRequest);
  });
});

describe('a request the person gives up', () => {
  it('stays open when another attempt was saved while its owner was looking', async () => {
    // RED WHEN `close` ignores the ids nobody waited for.
    const store = newStore();
    const request = wrap();
    await store.open(request);
    const seen = await store.attempts(request);
    await store.save(request, 'an attempt from another tab');
    expect(await store.close(request, seen)).toBe(false);
    expect(await store.stillOpen()).toEqual([request]);
  });
});
