// SPDX-License-Identifier: Apache-2.0

/** When a request is said to have landed, and that nothing else ever is. */

import { toHex } from '@midnight-ntwrk/compact-runtime';
import { Transaction, ZswapOutput } from '@midnightntwrk/midnight-js-protocol/v9';
import {
  FailEntirely,
  FailFallible,
  SegmentFail,
  SegmentSuccess,
  SucceedEntirely,
  type SegmentStatus,
} from '@midnightntwrk/midnight-js-types';
import { describe, expect, it } from 'vitest';
import { ConverterError } from '../src/converter-error.js';
import { holds, landed, requireLanded, type RequestStore } from '../src/landed.js';
import { callOf, redeemRequest, wrapRequest, type ConverterRequest } from '../src/requests.js';
import { send } from '../src/send.js';
import { wrappedColour } from '../src/wrapped-colour.js';
import { OpenRequests } from './guide-example.js';
import {
  CONVERTER,
  ChainMadeHere,
  LOCAL,
  TOKEN,
  memoryDatabase,
  shieldedTo,
  unshieldedTo,
  type Changes,
  type Finalized,
} from './made-here.js';

const wrap = (): ConverterRequest =>
  wrapRequest({ networkId: LOCAL, token: TOKEN, amount: 5n, to: shieldedTo(2) });
const redeem = (): ConverterRequest =>
  redeemRequest({ networkId: LOCAL, token: TOKEN, amount: 5n, to: unshieldedTo(7) });

/** A store that answers these ids for any request. */
const holding = (...ids: string[]): Pick<RequestStore, 'attempts'> => ({
  attempts: () => Promise.resolve(ids),
});

/** `request` sent and landed on a chain of its own. */
async function sent(request: ConverterRequest, changes: Changes = {}) {
  const chain = new ChainMadeHere(changes);
  const store = new OpenRequests(memoryDatabase());
  const record = await send(chain.providers, request, store).catch(() => undefined);
  const [txId = ''] = await store.attempts(request);
  return { chain, store, record, txId };
}

const segmentsOf = (tx: Finalized): number[] => [
  ...(tx.deserialize({ v9: Transaction }).intents?.keys() ?? []),
];

describe('a request that landed', () => {
  it('is answered with its record, waiting five seconds unless told otherwise', async () => {
    const request = redeem();
    const { chain, store, record } = await sent(request);
    expect((await landed(chain.providers, request, store))?.txHash).toBe(record?.txHash);
    await landed(chain.providers, request, store, 90);
    expect(chain.waits.slice(1).map(({ maxWaitMs }) => maxWaitMs)).toEqual([5_000, 90]);
  });

  it('is found by any one of its ids, whatever the others come to', async () => {
    const request = wrap();
    const { chain, txId } = await sent(request);
    const other = await send(chain.providers, wrap(), new OpenRequests(memoryDatabase()));
    const found = await landed(chain.providers, request, holding('gone', other.txId, txId));
    expect(found?.txId).toBe(txId);
  });
});

describe('a request that is not known to have landed', () => {
  it('has no id, or none the indexer has seen, or an indexer that is down', async () => {
    const request = wrap();
    let down = false;
    const { chain, store } = await sent(request, { indexerDown: () => down });
    expect(await landed(chain.providers, request, holding())).toBeUndefined();
    expect(await landed(chain.providers, request, holding('gone'))).toBeUndefined();
    down = true;
    expect(await landed(chain.providers, request, store)).toBeUndefined();
  });

  it("is one whose ids are another request's, or that was edited since", async () => {
    for (const made of [wrap, redeem]) {
      const request = made();
      const { chain, txId } = await sent(request);
      const edits: ConverterRequest[] = [
        made(),
        { ...request, amount: '6' },
        { ...request, token: 'ab'.repeat(32) },
        { ...request, to: request.kind === 'wrap' ? shieldedTo(3) : unshieldedTo(8) },
      ];
      expect(await landed(chain.providers, request, holding(txId))).toBeDefined();
      for (const other of edits) {
        expect(await landed(chain.providers, other, holding(txId))).toBeUndefined();
      }
    }
  });

  it("is a redeem whose call paid another token or amount, though it took this request's coin", () => {
    const call = callOf(redeem());
    if (call.circuitId !== 'redeem') {
      throw new Error('a redeem was made into another call');
    }
    const [, { nonce, value }, { right }] = call.args;
    const type = toHex(wrappedColour(Buffer.from(TOKEN, 'hex'), CONVERTER));
    const coin = { type, nonce: toHex(nonce), value };
    const { commitment } = ZswapOutput.newContractOwned(coin, 0, CONVERTER);
    const effects = (raw: string, amount: bigint) =>
      ({
        claimedShieldedReceives: [commitment],
        claimedUnshieldedSpends: new Map([
          [
            [
              { tag: 'unshielded', raw },
              { tag: 'user', address: toHex(right.bytes) },
            ],
            amount,
          ],
        ]),
      }) as never;
    expect(call.isIn(effects(TOKEN, 5n))).toBe(true);
    expect(call.isIn(effects('ab'.repeat(32), 5n))).toBe(false);
    expect(call.isIn(effects(TOKEN, 4n))).toBe(false);
  });

  it('is one the chain refused in full', async () => {
    const request = wrap();
    const { chain, record, txId } = await sent(request, { status: FailEntirely });
    expect(record).toBeUndefined();
    expect(await landed(chain.providers, request, holding(txId))).toBeUndefined();
  });
});

describe('a transaction applied in part', () => {
  /** A record of `tx`, applied in part, with `segments`. */
  const inPart = (tx: Finalized, segments: Map<number, SegmentStatus> | undefined) =>
    ({ era: 'v9', status: FailFallible, tx, txHash: 'hash', segmentStatusMap: segments }) as never;

  it('has landed a call that had no part able to fail, even with no list of its parts', async () => {
    const request = wrap();
    const { record } = await sent(request);
    const tx = record?.tx as Finalized;
    for (const segments of [undefined, new Map(segmentsOf(tx).map((id) => [id, SegmentFail]))]) {
      expect(requireLanded(inPart(tx, segments), callOf(request))).toBeDefined();
    }
  });

  it('has landed a call with a part able to fail only when that part is known to have applied', async () => {
    const request = wrap();
    const { record } = await sent(request);
    const tx = record?.tx as Finalized;
    const [segment = 0] = segmentsOf(tx);
    // The ledger puts this call wholly in the part that cannot fail, so one that can is written by hand.
    const split = (address = CONVERTER): Finalized => {
      const [intent] = [...(tx.deserialize({ v9: Transaction }).intents?.values() ?? [])];
      const [made] = intent?.actions ?? [];
      const effects =
        made !== undefined && 'guaranteedTranscript' in made
          ? made.guaranteedTranscript
          : undefined;
      const action = {
        address,
        entryPoint: 'wrap',
        guaranteedTranscript: undefined,
        fallibleTranscript: effects,
      };
      const intents = new Map([[segment, { actions: [action] }]]);
      return { deserialize: () => ({ intents }) } as unknown as Finalized;
    };
    const call = callOf(request);
    // Such a payment is sent like any other: refusing it would lock its owner out.
    expect(holds(split(), call)).toBe(true);
    expect(holds(split('cd'.repeat(32)), call)).toBe(false);
    const applied = new Map([[segment, SegmentSuccess]]);
    expect(requireLanded(inPart(split(), applied), call)).toBeDefined();
    for (const segments of [
      undefined,
      new Map<number, SegmentStatus>([[segment, SegmentFail]]),
      new Map<number, SegmentStatus>([[segment + 1, SegmentSuccess]]),
    ]) {
      expect(() => requireLanded(inPart(split(), segments), call)).toThrow(/does not show this/);
    }
    const whole = { era: 'v9', status: SucceedEntirely, tx: split(), txHash: 'hash' } as never;
    expect(requireLanded(whole, call)).toBeDefined();
  });
});

describe('asking whether a request landed', () => {
  it('is refused, and never answered as not landed, when the store cannot be read or the network is another', async () => {
    const { chain } = await sent(wrap());
    const unreadable = { attempts: () => Promise.reject(new Error('locked')) };
    const elsewhere = { ...chain.providers, config: { networkId: 'preprod', ttlSeconds: 60 } };
    for (const [asking, sentence] of [
      [landed(chain.providers, wrap(), unreadable), /could not read its own record/],
      [landed(elsewhere, wrap(), holding('id')), /is for the network undeployed/],
    ] as const) {
      const error: unknown = await asking.catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(ConverterError);
      expect(String(error)).toMatch(sentence);
      expect(error).toMatchObject({ stage: 'not asked', sentBefore: true, txId: undefined });
      expect(String(error)).toContain('This may have been paid.');
    }
  });

  it('does not say that a request never sent may have been paid', async () => {
    // RED WHEN `landed` calls every request it cannot look up one that was sent.
    const elsewhere = {
      ...new ChainMadeHere().providers,
      config: { networkId: 'preprod', ttlSeconds: 60 },
    };
    const error: unknown = await landed(elsewhere, wrap(), holding()).catch(
      (thrown: unknown) => thrown,
    );
    expect(error).toMatchObject({ sentBefore: false });
    expect(String(error)).not.toContain('may have been paid');
  });

  it('refuses a wait no timer holds, and never answers it as not known', async () => {
    // RED WHEN a wait the indexer would refuse is swallowed with the answers that are only late.
    const { providers } = new ChainMadeHere();
    for (const wait of [0, -1, 1.5, NaN, 2 ** 31]) {
      await expect(landed(providers, wrap(), holding('id'), wait)).rejects.toThrow(RangeError);
    }
  });
});
