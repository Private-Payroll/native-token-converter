// SPDX-License-Identifier: Apache-2.0

/** The rules that keep one payment from becoming two, over an application's own database. */

import { ClosedRequest, type ConverterError, DECLINED, LostRequest } from './converter-error.js';
import type { RequestStore } from './landed.js';
import type { ConverterRequest } from './requests.js';

/** One request, as an application's database keeps it. */
export interface KeptRequest {
  readonly request: ConverterRequest;
  readonly txIds: readonly string[];
  readonly closed: boolean;
}

/** What `OpenRequests` asks of an application's database, by `request.nonce`. Each call rejects when an entry is there and
 * cannot be read: one that answered as if there were none could let a payment be made twice. */
export interface RequestDatabase {
  /** The entry as it is now, never from a copy, or undefined when there is none. */
  get(nonce: string): Promise<KeptRequest | undefined>;
  /** Every entry, the closed ones included. */
  all(): Promise<readonly KeptRequest[]>;
  /** Gives `change` the entry as it is now and writes what it returns, in one transaction nothing else can come between.
   * Resolves once that would survive a crash. When `change` throws, it writes nothing and rejects with that error. */
  update(nonce: string, change: (entry: KeptRequest | undefined) => KeptRequest): Promise<void>;
}

/** Open requests, kept so that one payment does not become two while the database keeps what it was given. One it has lost
 * is refused by every call but `open`, with `LostRequest`. */
export class OpenRequests implements RequestStore {
  readonly #database: RequestDatabase;

  constructor(database: RequestDatabase) {
    this.#database = database;
  }

  /** Keeps a request the person has just settled, before anything is sent. Call it once, when the request is made, and
   * never to bring back one that was lost. */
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
    const entry = await this.#database.get(request.nonce);
    if (entry === undefined) {
      throw new LostRequest();
    }
    return entry.txIds;
  }

  async save(request: ConverterRequest, txId: string): Promise<void> {
    await this.#change(request, (entry) =>
      entry.closed ? new ClosedRequest() : { ...entry, txIds: [...entry.txIds, txId] },
    );
  }

  /** Closes a request that cannot have been paid, and says whether this call closed it: only then may its place be taken
   * by a new one. For a wallet provider that asks the person's own wallet and nobody else. */
  async closeIfUnpaid({ request, stage, txId, walletCode }: ConverterError): Promise<boolean> {
    const unfinished =
      stage === 'not asked' || (walletCode !== undefined && DECLINED.includes(walletCode));
    return this.#close(
      request,
      (txIds) => txIds.filter((id) => !(unfinished && id === txId)),
      (left) => left.length === 0,
    );
  }

  /** Closes a request that was paid, or that the person gives up. `seen` is what `attempts` answered before anybody
   * looked for the payment. Says whether this call closed it: it does not when another attempt was saved since. */
  async close(request: ConverterRequest, seen: readonly string[]): Promise<boolean> {
    return this.#close(
      request,
      (txIds) => txIds,
      (left) => left.every((id) => seen.includes(id)),
    );
  }

  /** Closes a request known to be paid, so it is not offered again. One left open by a failure here is found paid the
   * next time the application starts. */
  async closePaid(request: ConverterRequest): Promise<void> {
    await this.attempts(request)
      .then((ids) => this.close(request, ids))
      .catch(() => false);
  }

  /** Writes what `change` makes of the entry there, or rejects with its refusal, whatever the database makes of that. */
  async #change(
    request: ConverterRequest,
    change: (entry: KeptRequest) => KeptRequest | Error,
  ): Promise<void> {
    let refusal: Error | undefined;
    try {
      await this.#database.update(request.nonce, (found) => {
        const made = found === undefined ? new LostRequest() : change(found);
        refusal = made instanceof Error ? made : undefined;
        if (made instanceof Error) {
          throw made;
        }
        return made;
      });
    } catch (error) {
      throw refusal ?? error;
    }
    if (refusal !== undefined) {
      throw refusal;
    }
  }

  /** Keeps the ids `left` leaves, closes the request when `may` allows it, and says whether this call closed it. */
  async #close(
    request: ConverterRequest,
    left: (txIds: readonly string[]) => readonly string[],
    may: (left: readonly string[]) => boolean,
  ): Promise<boolean> {
    let closedHere = false;
    await this.#change(request, (entry) => {
      const txIds = left(entry.txIds);
      closedHere = !entry.closed && may(txIds);
      return { ...entry, txIds, closed: entry.closed || closedHere };
    });
    return closedHere;
  }
}
