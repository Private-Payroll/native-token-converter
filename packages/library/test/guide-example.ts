// SPDX-License-Identifier: Apache-2.0

/** An application using the library, as an outside developer would write one. The local chain tests run it. */

import { submitTx } from '@midnightntwrk/midnight-js-contracts';
import { FetchZkConfigProvider } from '@midnightntwrk/midnight-js-fetch-zk-config-provider';

import {
  converterDeploy,
  ConverterError,
  converterOn,
  type ConverterProviders,
  type ConverterRequest,
  landed,
  type OpenRequests,
  poolBalance,
  readTokenList,
  redeemRequest,
  send,
  tokenBehind,
  wrapRequest,
} from '../src/index.js';

/** The converter's keys, from the package's `converter/` folder served by the application at `origin`. */
export function converterKeys(origin: string, networkId: string) {
  const { address, manifestHash } = converterOn(networkId);
  return new FetchZkConfigProvider<'wrap' | 'redeem'>(`${origin}/converter/${address}/`, {
    expectedManifestHash: manifestHash,
    fetchFunc: (...args) => fetch(...args),
  });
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
