// SPDX-License-Identifier: Apache-2.0

/** Sends a request so that one request is one payment, however often it is sent and wherever a try stops. */

import {
  ContractNotFoundError,
  createLedger9UnprovenCallTx,
  type Ledger9SubmitTxProviders,
  submitTxAsync,
} from '@midnightntwrk/midnight-js-contracts';
import { Transaction } from '@midnightntwrk/midnight-js-protocol/v9';
import {
  createLedger9MidnightProvider,
  createLedger9WalletProvider,
  type FinalizedTxRead,
  type Ledger9FinalizedTxData,
  type UnprovenTx,
} from '@midnightntwrk/midnight-js-types';

import { compiledConverter, type Converter } from './compiled-converter.js';
import {
  ClosedRequest,
  ConverterError,
  Explained,
  LostRequest,
  type Stage,
  Unsendable,
} from './converter-error.js';
import {
  attemptsIn,
  callOn,
  firstLanded,
  holds,
  LONGEST_WAIT,
  lost,
  type RequestStore,
  requireLanded,
} from './landed.js';
import type { ConverterCall, ConverterRequest } from './requests.js';

/** What an application already has: Midnight.js's providers, without a private state provider. The proof provider must
 * only prove: one that hands the transaction to a wallet is not supported, because the try is not saved yet. */
export type ConverterProviders = Ledger9SubmitTxProviders<Converter, 'wrap' | 'redeem'>;

/** How long the chain is asked about a request once a try has failed, and the least a try is watched for, in
 * milliseconds: longer than a transaction takes to be final. */
const LONG_WAIT = 60_000;

/** What one try has come to. */
interface Try {
  stage: Stage;
  /** The id of this try's own call, once it is built, and whether the store was given it. */
  ownId: string | undefined;
  saved: boolean;
  /** Every id the store has shown, other tries' included. */
  readonly seen: Set<string>;
  /** Whether the store could not be read at some point, so that another try may be unknown. */
  unread: boolean;
  /** What stopped the try, before Midnight.js reports it without its code. */
  stoppedBy: { readonly error: unknown } | undefined;
}

/** A request's transaction before it is proved, the id its call is found by, and when it expires. */
interface Built {
  readonly unprovenTx: UnprovenTx;
  readonly txId: string;
  readonly expires: Date;
}

/** Builds the transaction for `call`. Nothing is proved and nobody is asked anything. */
async function build(providers: ConverterProviders, call: ConverterCall): Promise<Built> {
  const target = { compiledContract: compiledConverter, contractAddress: call.converter };
  const { circuitId } = call;
  const made = await (
    circuitId === 'wrap'
      ? createLedger9UnprovenCallTx<Converter, 'wrap'>(providers, {
          ...target,
          circuitId,
          args: call.args,
          additionalCoinEncPublicKeyMappings: call.encryptionKeys,
        })
      : createLedger9UnprovenCallTx<Converter, 'redeem'>(providers, {
          ...target,
          circuitId,
          args: call.args,
        })
  ).catch((cause: unknown) => {
    throw cause instanceof ContractNotFoundError
      ? new Explained(
          `This application's indexer finds no converter at ${call.converter} on ${call.networkId}.`,
          { cause },
        )
      : cause;
  });
  const { unprovenTx } = made.private;
  const [intent, ...others] = [
    ...(unprovenTx.deserialize({ v9: Transaction }).intents?.values() ?? []),
  ];
  // The id of the call's own intent is the one id its proof is bound to, so no wallet can change it.
  const [txId] =
    intent === undefined
      ? []
      : Transaction.fromParts(call.networkId, undefined, undefined, intent).identifiers();
  if (intent === undefined || txId === undefined || others.length > 0) {
    throw new Error('Midnight.js built something other than one call');
  }
  return { unprovenTx, txId, expires: intent.ttl };
}

/** Saves the try, and refuses to go on unless the store then gives it back. */
async function saveTry(
  store: RequestStore,
  request: ConverterRequest,
  txId: string,
  state: Try,
): Promise<void> {
  // Noted first: a store may keep the id and still fail.
  state.saved = true;
  try {
    await store.save(request, txId);
  } catch (cause) {
    if (cause instanceof LostRequest) {
      state.unread = true;
      throw lost(cause);
    }
    throw cause instanceof ClosedRequest
      ? new Unsendable(
          'This application has closed this payment: it was made, or it was given up for another.',
          { cause },
        )
      : new Explained('This application could not save this attempt.', { cause });
  }
  const ids = await readTries(store, request, state);
  if (!ids.includes(txId)) {
    throw new Explained('This application saved this attempt and then could not find it.');
  }
}

/** The ids the store holds now, noted in `state`. */
async function readTries(
  store: RequestStore,
  request: ConverterRequest,
  state: Try,
): Promise<readonly string[]> {
  try {
    const ids = await attemptsIn(store, request);
    ids.forEach((id) => state.seen.add(id));
    return ids;
  } catch (error) {
    state.unread = true;
    throw error;
  }
}

/** Proves, saves, asks the wallet, submits, and answers with the record once the transaction is final. */
function submit(
  providers: ConverterProviders,
  { unprovenTx, txId, expires }: Built,
  call: ConverterCall,
  save: () => Promise<void>,
  state: Try,
): Promise<FinalizedTxRead> {
  const { walletProvider, midnightProvider, publicDataProvider } = providers;
  const watch = async (): Promise<FinalizedTxRead> => {
    const left = Math.max(LONG_WAIT, expires.getTime() - Date.now());
    return publicDataProvider.watchForTxData(txId, { maxWaitMs: Math.min(LONGEST_WAIT, left) });
  };
  // Settled by whichever comes first, the chain or a refusal. A wallet may answer late or never once it has the
  // transaction, and an answer after the first changes nothing.
  return new Promise((resolve, reject) => {
    const asking = createLedger9WalletProvider({
      getCoinPublicKey: () => walletProvider.getCoinPublicKey(),
      getEncryptionPublicKey: () => walletProvider.getEncryptionPublicKey(),
      async balanceTx(tx, ttl) {
        try {
          await save();
          state.stage = 'asked';
          const answer = await walletProvider.balanceTx(tx, ttl);
          state.stage = 'finished';
          return answer;
        } catch (error) {
          state.stoppedBy = { error };
          throw error;
        }
      },
    });
    const submitting = createLedger9MidnightProvider(async (tx) => {
      const ids = tx.deserialize({ v9: Transaction }).identifiers();
      if (!holds(tx, call) || !ids.includes(txId)) {
        const error = new Explained(
          'Your wallet gave back another payment than the one it was asked for, so it was not sent on.',
        );
        state.stoppedBy = { error };
        throw error;
      }
      void watch().then(resolve, reject);
      return midnightProvider.submitTx(tx);
    });
    submitTxAsync(
      { ...providers, walletProvider: asking, midnightProvider: submitting },
      { unprovenTx, circuitId: call.circuitId },
    ).catch(reject);
  });
}

/**
 * Sends a request and waits until it is final, usually under a minute, reporting nothing meanwhile. Sending the same request
 * again is always safe: if it landed, this answers with its record and sends nothing.
 *
 * @param providers The application's Midnight.js providers. A wallet that never answers is waited for without limit.
 * @param request The request, exactly as it was made, for the providers' own network.
 * @param store Where the application keeps its open requests.
 * @returns The chain's record of the transaction the request landed in; `txHash` is what an explorer shows.
 * @throws ConverterError When the request is not known to have landed; one that never lands is waited for until it expires.
 */
export async function send(
  providers: ConverterProviders,
  request: ConverterRequest,
  store: RequestStore,
): Promise<Ledger9FinalizedTxData> {
  const state: Try = {
    stage: 'not asked',
    ownId: undefined,
    saved: false,
    seen: new Set(),
    unread: false,
    stoppedBy: undefined,
  };
  let call: ConverterCall | undefined;
  try {
    call = callOn(providers, request);
    const before = await readTries(store, request, state);
    const earlier = await firstLanded(providers, call, before);
    if (earlier !== undefined) {
      return earlier;
    }
    const built = await build(providers, call);
    state.ownId = built.txId;
    const save = (): Promise<void> => saveTry(store, request, built.txId, state);
    return requireLanded(await submit(providers, built, call, save, state), call);
  } catch (failure) {
    // Read again whatever failed: another tab may have saved a try of its own since.
    await readTries(store, request, state).catch(() => undefined);
    const { stage, ownId } = state;
    const others = [...state.seen].filter((id) => id !== ownId);
    const sentBefore = state.unread || others.length > 0;
    if (call !== undefined && (sentBefore || stage === 'finished')) {
      const ids = ownId === undefined ? others : [...others, ownId];
      const found = await firstLanded(providers, call, ids, LONG_WAIT);
      if (found !== undefined) {
        return found;
      }
    }
    const cause = state.stoppedBy === undefined ? failure : state.stoppedBy.error;
    const txId = state.saved ? ownId : undefined;
    throw new ConverterError({ request, stage, sentBefore, txId, cause });
  }
}
