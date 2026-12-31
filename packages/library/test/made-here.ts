// SPDX-License-Identifier: Apache-2.0

/** A chain, a wallet and a database made here, for tests that need no node. The transactions are the ledger's own, but
 * their proofs are empty, so nothing here shows what a node accepts. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { versionString } from '@midnight-ntwrk/compact-runtime';
import {
  CostModel,
  LedgerParameters,
  type ProvingProvider,
  Transaction,
  ZswapChainState,
  ZswapSecretKeys,
} from '@midnightntwrk/midnight-js-protocol/v9';
import {
  createLedger9MidnightProvider,
  createLedger9WalletProvider,
  LedgerTransaction,
  type SegmentStatus,
  SerializedContractState,
  SerializedLedgerParameters,
  SerializedZswapChainState,
  SucceedEntirely,
  type TxStatus,
  WatchTimeoutError,
} from '@midnightntwrk/midnight-js-types';
import {
  MidnightBech32m,
  ShieldedAddress,
  ShieldedCoinPublicKey,
  ShieldedEncryptionPublicKey,
  UnshieldedAddress,
} from '@midnightntwrk/wallet-sdk-address-format';

import { deployFrom } from '../src/converter-deploy.js';
import { type KeptRequest, OpenRequests, type RequestDatabase } from '../src/index.js';
import type { RequestStore } from '../src/landed.js';
import { converterOn } from '../src/released-converter.js';
import type { ConverterRequest } from '../src/requests.js';
import { type ConverterProviders, send } from '../src/send.js';

export type Finalized = LedgerTransaction<'Finalized', 'v9'>;
export type Unbound = LedgerTransaction<'Unbound', 'v9'>;

export const LOCAL = 'undeployed';
export const TOKEN = '00'.repeat(32);
export const CONVERTER = converterOn(LOCAL).address;

/** A shielded address as a person gives it, from a wallet's two keys in hex. */
export function shieldedAddress(
  coinPublicKey: string,
  encryptionPublicKey: string,
  networkId: string,
): string {
  const address = new ShieldedAddress(
    ShieldedCoinPublicKey.fromHexString(coinPublicKey),
    ShieldedEncryptionPublicKey.fromHexString(encryptionPublicKey),
  );
  return MidnightBech32m.encode(networkId, address).asString();
}

/** The shielded address of the wallet with this seed byte. */
export function shieldedTo(seed: number, networkId = LOCAL): string {
  const keys = ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(seed));
  return shieldedAddress(keys.coinPublicKey, keys.encryptionPublicKey, networkId);
}

/** An unshielded address of one repeated byte. */
export const unshieldedTo = (byte: number, networkId = LOCAL): string =>
  MidnightBech32m.encode(networkId, new UnshieldedAddress(Buffer.alloc(32, byte))).asString();

/** A database in memory, whose every update is one step, over `entries`. */
export function memoryDatabase(entries = new Map<string, KeptRequest>()): RequestDatabase {
  return {
    get: (nonce) => Promise.resolve(entries.get(nonce)),
    all: () => Promise.resolve([...entries.values()]),
    update: (nonce, change) =>
      Promise.resolve().then(() => {
        entries.set(nonce, change(entries.get(nonce)));
      }),
  };
}

/** `send` for a request the application keeps first, as every application must. */
export async function sendKept(
  providers: ConverterProviders,
  request: ConverterRequest,
  store: RequestStore = new OpenRequests(memoryDatabase()),
): ReturnType<typeof send> {
  if (store instanceof OpenRequests) {
    await store.open(request);
  }
  return send(providers, request, store);
}

/** `value`, which this test has made sure is there. */
export function given<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('nothing was given');
  }
  return value;
}

/** Whether `value` holds every provider an application gives `send`. A test reads only the parts of each made here. */
const areProviders = (value: unknown): value is ConverterProviders =>
  typeof value === 'object' &&
  value !== null &&
  [
    'config',
    'publicDataProvider',
    'zkConfigProvider',
    'proofProvider',
    'walletProvider',
    'midnightProvider',
  ].every((name) => name in value);

/** An error with a code, as a wallet connector throws. */
export const walletError = (code: string | undefined, message: string): Error =>
  Object.assign(new Error(message), code === undefined ? {} : { code });

/** Answers enough about either circuit for the ledger to go on to the proof; a real proof server gives as many. */
const CHECKED = 67;

/** The protocol version of a ledger 9 network. */
const PROTOCOL = 2_001_300;

/** An empty proof, as the ledger writes one. */
const NO_PROOF = new Uint8Array(Buffer.from('midnight:proof-versioned:\u0001\u0000', 'latin1'));

const released = deployFrom(
  readFileSync(join(import.meta.dirname, '../converter', CONVERTER, 'deploy')),
  CONVERTER,
).initialState;

/** What a test changes about the chain and the wallet made here. */
export interface Changes {
  readonly networkId?: string;
  /** Whether the chain has the converter. */
  readonly there?: boolean;
  readonly prove?: () => Promise<void>;
  /** What the wallet does with a payment, given how it would have finished it. */
  readonly balance?: (tx: Unbound, finish: (tx: Unbound) => Finalized) => Promise<Finalized>;
  /** What the node does with a transaction, given how it would have taken it. */
  readonly submit?: (tx: Finalized, take: () => string) => Promise<string>;
  /** How the chain applies what it takes. */
  readonly status?: TxStatus;
  readonly segments?: (tx: Finalized) => Map<number, SegmentStatus> | undefined;
  /** Whether the indexer answers nothing at all. */
  readonly indexerDown?: () => boolean;
}

/** How long the indexer made here is waited on, whatever wait it is asked for, in milliseconds. */
const PATIENCE = 60;

/** A chain with the converter on it, and what an application has to reach it. */
export class ChainMadeHere {
  /** The transactions the node took, in order. */
  readonly taken: Finalized[] = [];
  /** Every wait the indexer was asked for, in order: the id and how long. */
  readonly waits: { readonly txId: string; readonly maxWaitMs: number | undefined }[] = [];
  readonly providers: ConverterProviders;
  readonly #records = new Map<string, unknown>();
  readonly #changes: Changes;

  constructor(changes: Changes = {}) {
    this.#changes = changes;
    this.providers = this.#made();
  }

  /** Puts `tx` on the chain. */
  land(tx: Finalized, status = this.#changes.status ?? SucceedEntirely): string {
    const identifiers = tx.deserialize({ v9: Transaction }).identifiers();
    const txHash = tx.deserialize({ v9: Transaction }).transactionHash();
    this.taken.push(tx);
    const segmentStatusMap = this.#changes.segments?.(tx);
    const record = { era: 'v9', status, tx, txHash, identifiers, segmentStatusMap };
    identifiers.forEach((id) => this.#records.set(id, { ...record, txId: id }));
    return identifiers[0] ?? '';
  }

  async #watch(txId: string, maxWaitMs: number | undefined): Promise<unknown> {
    this.waits.push({ txId, maxWaitMs });
    const until = Date.now() + PATIENCE;
    for (let last = false; !last;) {
      // Looked at once more after the time is up, so a stalled machine does not hide a record that is there.
      last = Date.now() >= until;
      const record = this.#records.get(txId);
      if (record !== undefined && this.#changes.indexerDown?.() !== true) {
        return record;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new WatchTimeoutError('watchForTxData', txId, maxWaitMs ?? 0);
  }

  #made(): ConverterProviders {
    const { balance, submit, prove, there = true, networkId = LOCAL } = this.#changes;
    const keys = ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(1));
    const state = {
      contractState: SerializedContractState.fromBytes('v9', released.serialize()),
      ledgerParameters: SerializedLedgerParameters.fromBytes(
        'v9',
        LedgerParameters.initialParameters().serialize(),
      ),
      zswapChainState: SerializedZswapChainState.fromBytes('v9', new ZswapChainState().serialize()),
    };
    const verifierKey = (circuit: string) => given(released.operation(circuit)).verifierKey;
    const prover: ProvingProvider = {
      check: () => Promise.resolve(Array<undefined>(CHECKED).fill(undefined)),
      prove: () => Promise.resolve(NO_PROOF),
      lookupKey: (location: string) =>
        Promise.resolve(
          location.startsWith('contract:')
            ? {
                proverKey: new Uint8Array(),
                verifierKey: verifierKey(location.includes('/wrap?') ? 'wrap' : 'redeem'),
                ir: new Uint8Array(),
              }
            : undefined,
        ),
    };
    const finish = (tx: Unbound): Finalized =>
      LedgerTransaction.seal('v9', 'Finalized', tx.deserialize({ v9: Transaction }).bind());
    const made: unknown = {
      config: { networkId, ttlSeconds: 3600 },
      publicDataProvider: {
        queryLatestProtocolVersion: () => Promise.resolve(PROTOCOL),
        queryBlock: () => Promise.resolve({ hash: 'cc'.repeat(32), height: 1 }),
        queryZSwapAndContractState: () =>
          Promise.resolve(there ? { protocolVersion: PROTOCOL, ...state } : null),
        watchForTxData: (txId: string, options?: { maxWaitMs?: number }) =>
          this.#watch(txId, options?.maxWaitMs),
      },
      zkConfigProvider: {
        getArtifactRuntimeVersion: () => Promise.resolve(versionString),
        getVerifierKey: (circuit: string) => Promise.resolve(verifierKey(circuit)),
        getVerifierKeys: (circuits: string[]) =>
          Promise.resolve(circuits.map((circuit) => [circuit, verifierKey(circuit)])),
      },
      proofProvider: {
        supportedEras: ['v9'],
        proveTx: async (tx: LedgerTransaction<'Unproven', 'v9'>) => {
          await prove?.();
          const unproven = tx.deserialize({ v9: Transaction });
          const proven = await unproven.prove(prover, CostModel.initialCostModel());
          return LedgerTransaction.seal('v9', 'Unbound', proven);
        },
      },
      walletProvider: createLedger9WalletProvider({
        getCoinPublicKey: () => keys.coinPublicKey,
        getEncryptionPublicKey: () => keys.encryptionPublicKey,
        balanceTx: (tx) => balance?.(tx, finish) ?? Promise.resolve(finish(tx)),
      }),
      midnightProvider: createLedger9MidnightProvider((tx) => {
        const take = (): string => this.land(tx);
        return submit?.(tx, take) ?? Promise.resolve(take());
      }),
    };
    if (!areProviders(made)) {
      throw new Error('a provider is missing');
    }
    return made;
  }
}
