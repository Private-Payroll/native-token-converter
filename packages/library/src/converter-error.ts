// SPDX-License-Identifier: Apache-2.0

/** What a person is told when a request is not known to have landed. */

import { hasErrorCode } from '@midnightntwrk/midnight-js-utils';

import type { ConverterRequest } from './requests.js';

/**
 * How far one try got. `not asked`: the wallet was never asked, so this try paid nothing. `asked`: the wallet was asked
 * and gave no finished transaction back. `finished`: it gave one back, and what became of it is not known.
 */
export type Stage = 'not asked' | 'asked' | 'finished';

/** An error whose message was written for a person, by this library. */
export class Explained extends Error {
  override readonly name: string = 'Explained';
}

/** What a store's `save` rejects with for a request it has closed. */
export class ClosedRequest extends Error {
  override readonly name = 'ClosedRequest';

  constructor() {
    super('this request is closed');
  }
}

/** What a store rejects with for a request it was given once and holds nothing of. */
export class LostRequest extends Error {
  override readonly name = 'LostRequest';

  constructor() {
    super('nothing is kept for this request: it was never opened, or it was lost');
  }
}

/** One that will meet the same request again wherever this application sends it, so it is not told to try again. */
export class Unsendable extends Explained {
  override readonly name = 'Unsendable';
}

/** `same`: send this same request again, unless the network was upgraded since it was made. `no`: this application, as it
 * is now, would only refuse it again. Neither says whether an earlier try was paid. */
export type Again = 'same' | 'no';

/** What is known when a try ends without its request known to have landed. */
export interface Failure {
  readonly request: ConverterRequest;
  readonly stage: Stage;
  readonly sentBefore: boolean;
  readonly txId: string | undefined;
  readonly cause: unknown;
}

/** The longest a wallet's own words are repeated to a person at. */
const MOST_WORDS = 200;

/** The wallet connector's codes for a person who said no, and a wallet that holds too little. */
export const DECLINED: readonly string[] = ['Rejected', 'InsufficientFunds'];

/** The text `error` holds under `field`. A wallet may throw an object of another realm, or no `Error` at all. */
function textOf(error: unknown, field: 'code' | 'message'): string | undefined {
  const value: unknown =
    typeof error === 'object' && error !== null ? Reflect.get(error, field) : undefined;
  return typeof value === 'string' ? value : undefined;
}

/** The wallet's own code in `error`, and never one of Midnight.js's. */
const walletCodeOf = (error: unknown): string | undefined =>
  hasErrorCode(error) ? undefined : textOf(error, 'code');

/** What `cause` says, when it was written for a person or came from their wallet. */
function wordsOf({ stage, cause }: Failure): string {
  if (cause instanceof Explained) {
    return `${cause.message} `;
  }
  const words = (textOf(cause, 'message') ?? '').trim().replace(/\.$/, '');
  return stage === 'asked' && words !== '' && words.length <= MOST_WORDS
    ? `The wallet said: ${words}. `
    : '';
}

/** What a wallet needs to finish `request`. */
function needsOf({ kind }: ConverterRequest): string {
  const what = kind === 'wrap' ? 'of the token' : 'of the private coin';
  return (
    `Your wallet needs enough ${what}, and enough DUST for the fee. ` +
    'An earlier attempt may still be holding some of them. '
  );
}

/** What `cause` leaves to do with the request. */
const againAfter = (cause: unknown): Again => (cause instanceof Unsendable ? 'no' : 'same');

/** The sentences for `failure`: each is about what this try did, and stays true whatever happens later. */
function sentences(failure: Failure): string {
  const { request, stage, sentBefore, cause } = failure;
  const words = wordsOf(failure);
  const again = againAfter(cause) === 'same';
  if (sentBefore || stage === 'finished') {
    return again
      ? `${words}This may have been paid. Try this same payment again; do not start a new one, which could pay a second time.`
      : `${words}This may have been paid. Do not start a new payment in its place, which could pay a second time.`;
  }
  if (stage === 'not asked') {
    const nothing = `${words}This attempt did not reach your wallet, so it paid nothing.`;
    return again ? `${nothing} You can try this same payment again.` : nothing;
  }
  const code = walletCodeOf(cause);
  const needs = code === 'Rejected' ? '' : needsOf(request);
  return code !== undefined && DECLINED.includes(code)
    ? `Your wallet did not complete this payment. ${words}${needs}You can try this same payment again.`
    : `We did not get a finished payment back from your wallet. ${words}${needs}Try this same payment again, not a new one: a new one would be a separate payment.`;
}

/** Thrown by `send` when a request is not known to have landed, and by `landed` when it cannot look. Its message can be
 * shown to a person. */
export class ConverterError extends Error {
  override readonly name = 'ConverterError';
  /** Private, so that logging the error does not log who is paid. */
  readonly #request: ConverterRequest;
  /** How far this try got. */
  readonly stage: Stage;
  /** Whether the store held, or may have held, another try of the same request. */
  readonly sentBefore: boolean;
  /** The id this try gave the store, if it got that far. */
  readonly txId: string | undefined;
  /** The wallet's own code for what it answered, when it was asked and gave one. */
  readonly walletCode: string | undefined;
  /** Whether to offer sending this same request again. Never read `no` as not paid. */
  readonly again: Again;

  constructor(failure: Failure) {
    super(sentences(failure), { cause: failure.cause });
    this.#request = failure.request;
    this.stage = failure.stage;
    this.sentBefore = failure.sentBefore;
    this.txId = failure.txId;
    this.walletCode = failure.stage === 'asked' ? walletCodeOf(failure.cause) : undefined;
    this.again = againAfter(failure.cause);
  }

  /** The request, to be sent again as it is. */
  get request(): ConverterRequest {
    return this.#request;
  }
}
