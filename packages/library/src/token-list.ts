// SPDX-License-Identifier: Apache-2.0

/** The format of a list of tokens an application names. What is on a list, and why, is its maker's. */

import { MOST_IN_ONE_COIN } from './requests.js';
import { tokenId } from './token-id.js';

/** One token on a list. Fields this library does not know are kept. */
export interface ListedToken {
  /** The public token's id, 64 lowercase hex characters. */
  readonly token: string;
  readonly name: string;
  readonly symbol: string;
  /** How many decimals an amount in the smallest unit is shown with. */
  readonly decimals: number;
}

/** A list of tokens on one network. Fields this library does not know are kept. */
export interface TokenList {
  readonly version: 1;
  readonly networkId: string;
  readonly tokens: readonly ListedToken[];
}

/** The most decimals a list may name: with more, no coin could hold one whole token. */
const MOST_DECIMALS = String(MOST_IN_ONE_COIN).length - 1;

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

/** One entry, with its token's id in the one spelling the library compares. */
function entry(value: unknown, at: number): ListedToken {
  const where = `entry ${String(at + 1)} of the token list`;
  if (!isObject(value)) {
    throw new Error(`${where} is not an object`);
  }
  const { token, name, symbol, decimals } = value;
  if (!isText(token) || !isText(name) || !isText(symbol)) {
    throw new Error(`${where} needs a token, a name and a symbol, each as text`);
  }
  if (
    typeof decimals !== 'number' ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > MOST_DECIMALS
  ) {
    throw new Error(`${where} needs decimals from 0 to ${String(MOST_DECIMALS)}`);
  }
  return { ...value, token: tokenId(token), name, symbol, decimals };
}

/**
 * Reads a token list for one network.
 *
 * @param list The list, parsed from JSON.
 * @param networkId The network the application is on.
 * @returns The list, with every token's id in lowercase.
 * @throws When it is of another version or network, an entry is malformed, or one token is listed twice.
 */
export function readTokenList(list: unknown, networkId: string): TokenList {
  if (!isObject(list) || list['version'] !== 1 || !Array.isArray(list['tokens'])) {
    throw new Error('this is not a token list of version 1');
  }
  if (list['networkId'] !== networkId) {
    throw new Error(
      `this token list is for the network ${JSON.stringify(list['networkId'])}, not ${JSON.stringify(networkId)}`,
    );
  }
  const tokens = (list['tokens'] as unknown[]).map(entry);
  const seen = new Set<string>();
  for (const { token } of tokens) {
    if (seen.has(token)) {
      throw new Error(`the token list names the token ${token} twice`);
    }
    seen.add(token);
  }
  return { ...list, version: 1, networkId, tokens };
}
