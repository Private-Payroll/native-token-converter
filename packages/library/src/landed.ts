// SPDX-License-Identifier: Apache-2.0

/** Whether a request has landed, as the application's own indexer says. */

import { Transaction } from '@midnightntwrk/midnight-js-protocol/v9';
import {
  FailEntirely,
  type FinalizedTxRead,
  type Ledger9FinalizedTxData,
  type LedgerTransaction,
  type MidnightProviders,
  SegmentSuccess,
  SucceedEntirely,
} from '@midnightntwrk/midnight-js-types';

import { ConverterError, Explained, LostRequest, Unsendable } from './converter-error.js';
import { callOf, type ConverterCall, type ConverterRequest } from './requests.js';

/** How long `landed` waits for the indexer, in milliseconds, unless it is told otherwise. */
const SHORT_WAIT = 5_000;

/** The longest wait a timer holds, in milliseconds. */
export const LONGEST_WAIT = 2 ** 31 - 1;

/** Where an application keeps its open requests, by `request.nonce`. A store of your own keeps the rules in the guide,
 * `docs/building-on-the-converter.md`, so that one payment does not become two when it is open twice or stops half way. */
export interface RequestStore {
  /** Every id saved for this request, read when asked and never from a copy. Rejects when the application's record of the
   * request cannot be read, and with `LostRequest` when it is gone: no ids means that it was never tried. */
  attempts(request: ConverterRequest): Promise<readonly string[]>;
  /** Keeps the request with one more id. Resolves only once both would survive a crash, and rejects, with `ClosedRequest`
   * for a request that was closed: the wallet is asked nothing until it resolves. */
  save(request: ConverterRequest, txId: string): Promise<void>;
}

/** A request's call in `tx`, and the part of the transaction it is in, or undefined when `tx` does not hold it. */
function callIn(
  tx: LedgerTransaction<'Finalized', 'v9'>,
  call: ConverterCall,
): { segment: number; whole: boolean } | undefined {
  for (const [segment, { actions }] of tx.deserialize({ v9: Transaction }).intents ?? []) {
    for (const action of actions) {
      if (!('entryPoint' in action) || action.address !== call.converter) {
        continue;
      }
      const parts = [action.guaranteedTranscript, action.fallibleTranscript];
      if (parts.some((part) => part !== undefined && call.isIn(part.effects))) {
        return { segment, whole: action.fallibleTranscript === undefined };
      }
    }
  }
  return undefined;
}

/** Whether `tx` holds the call `call`, whatever its ids are. */
export const holds = (tx: LedgerTransaction<'Finalized', 'v9'>, call: ConverterCall): boolean =>
  callIn(tx, call) !== undefined;

/** Refuses a record that does not show `call` applied: another request's, one the chain refused, or one whose part of the
 * transaction holding the call failed. */
export function requireLanded(
  record: FinalizedTxRead,
  call: ConverterCall,
): Ledger9FinalizedTxData {
  if (record.era === 'v9' && record.status !== FailEntirely) {
    const found = callIn(record.tx, call);
    if (
      found !== undefined &&
      (record.status === SucceedEntirely ||
        found.whole ||
        record.segmentStatusMap?.get(found.segment) === SegmentSuccess)
    ) {
      return record;
    }
  }
  throw new Error(`the transaction ${record.txHash} does not show this request applied`);
}

/** The first record among `txIds` that shows `call` applied, asked for all at once, or undefined when none does within
 * `maxWaitMs`. An indexer that is down reads the same as one that has not seen it. */
export async function firstLanded(
  { publicDataProvider }: Pick<MidnightProviders, 'publicDataProvider'>,
  call: ConverterCall,
  txIds: readonly string[],
  maxWaitMs = SHORT_WAIT,
): Promise<Ledger9FinalizedTxData | undefined> {
  const asked = txIds.map(async (txId) =>
    requireLanded(await publicDataProvider.watchForTxData(txId, { maxWaitMs }), call),
  );
  return Promise.any(asked).catch(() => undefined);
}

/** The call `request` means on the providers' own network. The converter has one address on every network, so nothing
 * else would stop a request for one being paid on another. */
export function callOn(
  { config }: Pick<MidnightProviders, 'config'>,
  request: ConverterRequest,
): ConverterCall {
  if (config.networkId !== request.networkId) {
    throw new Unsendable(
      `This payment is for the network ${request.networkId}, and this application is on ${config.networkId}.`,
    );
  }
  try {
    return callOf(request);
  } catch (cause) {
    throw new Unsendable(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

/** What a person is told of a payment whose record is gone: only their wallet can still show it. */
export const lost = (cause: LostRequest): Unsendable =>
  new Unsendable(
    "This application has lost its record of this payment. Look at your wallet's history for it.",
    { cause },
  );

/** The ids `store` holds for `request`, or a refusal that is never read as none. */
export async function attemptsIn(
  store: Pick<RequestStore, 'attempts'>,
  request: ConverterRequest,
): Promise<readonly string[]> {
  try {
    return [...(await store.attempts(request))];
  } catch (cause) {
    throw cause instanceof LostRequest
      ? lost(cause)
      : new Explained('This application could not read its own record of this payment.', { cause });
  }
}

/**
 * The chain's record of a request that landed, as your own indexer gives it.
 *
 * @param providers The application's Midnight.js providers; only the indexer and the network's id are used.
 * @param request The request, exactly as it was made.
 * @param store Where the application keeps its open requests.
 * @param maxWaitMs How long to wait for the indexer, in milliseconds; five seconds unless given.
 * @returns The finalized record, or undefined when that is not known. Not known is never "did not land".
 * @throws ConverterError When the request cannot be used here, or the store cannot be read.
 * @throws RangeError When `maxWaitMs` is not a whole number a timer can wait for.
 */
export async function landed(
  providers: Pick<MidnightProviders, 'publicDataProvider' | 'config'>,
  request: ConverterRequest,
  store: Pick<RequestStore, 'attempts'>,
  maxWaitMs = SHORT_WAIT,
): Promise<Ledger9FinalizedTxData | undefined> {
  // The indexer's own refusal of a bad wait would read as a request that is not known.
  if (!Number.isInteger(maxWaitMs) || maxWaitMs <= 0 || maxWaitMs > LONGEST_WAIT) {
    throw new RangeError(
      `maxWaitMs is a whole number from 1 to ${String(LONGEST_WAIT)}; got ${String(maxWaitMs)}`,
    );
  }
  let sentBefore = true;
  try {
    const ids = await attemptsIn(store, request);
    sentBefore = ids.length > 0;
    return await firstLanded(providers, callOn(providers, request), ids, maxWaitMs);
  } catch (cause) {
    throw new ConverterError({
      request,
      stage: 'not asked',
      sentBefore,
      txId: undefined,
      cause,
    });
  }
}
