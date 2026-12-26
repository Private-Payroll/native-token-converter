// SPDX-License-Identifier: Apache-2.0

/** An application using the library, as an outside developer would write one. The local chain tests run it. */

import { FetchZkConfigProvider } from '@midnightntwrk/midnight-js-fetch-zk-config-provider';
import { submitTx } from '@midnightntwrk/midnight-js-contracts';
import {
  ConverterError,
  converterDeploy,
  converterOn,
  landed,
  poolBalance,
  readTokenList,
  redeemRequest,
  send,
  tokenBehind,
  wrapRequest,
  type ConverterProviders,
  type ConverterRequest,
  type RequestStore,
} from '../src/index.js';

/** The converter's keys, from the package's `converter/` folder served by the application at `origin`. */
export function converterKeys(origin: string, networkId: string) {
  const { address, manifestHash } = converterOn(networkId);
  return new FetchZkConfigProvider<'wrap' | 'redeem'>(`${origin}/converter/${address}/`, {
    expectedManifestHash: manifestHash,
    fetchFunc: (...args) => fetch(...args),
  });
}

/** One open request, as the application keeps it. */
export interface Entry {
  readonly request: ConverterRequest;
  readonly txIds: readonly string[];
  readonly closed: boolean;
}

/** The application's database. `update` changes one entry in one transaction and resolves once it is written. */
export interface Database {
  get(nonce: string): Promise<Entry | undefined>;
  all(): Promise<readonly Entry[]>;
  update(nonce: string, change: (entry: Entry | undefined) => Entry): Promise<void>;
}

/** The application's open requests. */
export class OpenRequests implements RequestStore {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  /** Keeps a request the person has just settled, before anything is sent. */
  async open(request: ConverterRequest): Promise<void> {
    await this.#database.update(
      request.nonce,
      (entry) => entry ?? { request, txIds: [], closed: false },
    );
  }

  /** The requests to offer when the application starts, before a new one. */
  async stillOpen(): Promise<readonly ConverterRequest[]> {
    return (await this.#database.all())
      .filter(({ closed }) => !closed)
      .map(({ request }) => request);
  }

  async attempts(request: ConverterRequest): Promise<readonly string[]> {
    return (await this.#database.get(request.nonce))?.txIds ?? [];
  }

  async save(request: ConverterRequest, txId: string): Promise<void> {
    await this.#database.update(request.nonce, (entry) => {
      if (entry?.closed === true) {
        throw new Error('this request is closed');
      }
      return { request, txIds: [...(entry?.txIds ?? []), txId], closed: false };
    });
  }

  /** Closes a request that cannot have been paid, and says whether this call closed it: only then may its place be taken
   * by a new one. For a wallet provider that asks the person's own wallet and nobody else. */
  async closeIfUnpaid({ request, stage, txId, walletCode }: ConverterError): Promise<boolean> {
    const unfinished =
      stage === 'not asked' || walletCode === 'Rejected' || walletCode === 'InsufficientFunds';
    let closedHere = false;
    await this.#database.update(request.nonce, (entry) => {
      const txIds = (entry?.txIds ?? []).filter((id) => !(unfinished && id === txId));
      closedHere = entry?.closed !== true && txIds.length === 0;
      return { request, txIds, closed: entry?.closed === true || closedHere };
    });
    return closedHere;
  }

  /** Closes a request that was paid, or that the person gives up. `seen` is what `attempts` answered before anybody
   * looked for the payment. Says whether this call closed it: it does not when another attempt was saved since. */
  async close(request: ConverterRequest, seen: readonly string[]): Promise<boolean> {
    let closedHere = false;
    await this.#database.update(request.nonce, (entry) => {
      const txIds = entry?.txIds ?? [];
      closedHere = entry?.closed !== true && txIds.every((id) => seen.includes(id));
      return { request, txIds, closed: entry?.closed === true || closedHere };
    });
    return closedHere;
  }

  /** Closes a request known to be paid, so it is not offered again. One left open by a failure here is found paid the
   * next time the application starts. */
  async closePaid(request: ConverterRequest): Promise<void> {
    await this.attempts(request)
      .then((ids) => this.close(request, ids))
      .catch(() => false);
  }
}

/** What the person settled on a form, made into a request once and kept. The button that pays only calls `pay`. */
export async function settle(
  store: OpenRequests,
  kind: 'wrap' | 'redeem',
  wanted: { networkId: string; token: string; amount: bigint; to: string },
): Promise<ConverterRequest> {
  const request = kind === 'wrap' ? wrapRequest(wanted) : redeemRequest(wanted);
  await store.open(request);
  return request;
}

/** Sends a kept request, and says how it went in words for a person. Pressing again sends the same one. */
export async function pay(
  providers: ConverterProviders,
  store: OpenRequests,
  request: ConverterRequest,
): Promise<{ readonly said: string; readonly error?: ConverterError }> {
  try {
    const { txHash } = await send(providers, request, store);
    await store.closePaid(request);
    return { said: `Paid in the transaction ${txHash}` };
  } catch (error) {
    if (!(error instanceof ConverterError)) {
      throw error;
    }
    return { said: error.message, error };
  }
}

/** Whether a request kept from before has landed, asked when the application starts and before it offers a new one. */
export async function isPaid(
  providers: ConverterProviders,
  store: OpenRequests,
  request: ConverterRequest,
): Promise<'paid' | 'not known'> {
  if ((await landed(providers, request, store)) === undefined) {
    return 'not known';
  }
  await store.closePaid(request);
  return 'paid';
}

/** What a private coin of type `colour` is called, and how much the converter holds of the token behind it. */
export async function describeCoin(
  { publicDataProvider, config }: Pick<ConverterProviders, 'publicDataProvider' | 'config'>,
  colour: string,
  list: unknown,
): Promise<string> {
  const { tokens } = readTokenList(list, config.networkId);
  const behind = tokenBehind(colour, tokens);
  if (behind === undefined) {
    return 'an unknown coin';
  }
  const { symbol, token } = behind.entry;
  const held = await poolBalance(publicDataProvider, config.networkId, token);
  return `wrapped ${symbol} (${token}); the converter holds ${String(held)}`;
}

/** Puts the converter on a local chain, which starts without it. `file` is the package's `deploy` file. */
export async function standUp(providers: ConverterProviders, file: Uint8Array): Promise<string> {
  const { txHash } = await submitTx(providers, {
    unprovenTx: converterDeploy(file, providers.config),
  });
  return txHash;
}
