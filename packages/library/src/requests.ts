// SPDX-License-Identifier: Apache-2.0

/** What a person asks of the converter, as plain data that can be stored, and the one circuit call it means. */

import {
  encodeCoinPublicKey,
  encodeUserAddress,
  encodeShieldedCoinInfo,
} from '@midnight-ntwrk/compact-runtime';
import {
  ZswapOutput,
  createShieldedCoinInfo,
  type Effects,
  type ShieldedCoinInfo,
} from '@midnightntwrk/midnight-js-protocol/v9';
import { fromHex, toHex } from '@midnightntwrk/midnight-js-utils';
import {
  MidnightBech32m,
  ShieldedAddress,
  UnshieldedAddress,
  type Bech32mCodec,
} from '@midnightntwrk/wallet-sdk-address-format';
import { RELEASED_CONVERTERS, converterOn } from './released-converter.js';
import { tokenBytes, tokenId } from './token-id.js';
import { COLOUR_BYTES, wrappedColour } from './wrapped-colour.js';

/** The most one wrap can take, in the token's smallest unit: a coin is minted with a 64-bit amount. */
export const MOST_IN_ONE_WRAP = 2n ** 64n - 1n;

/** The most one coin can hold, and so the most one redeem can take. */
export const MOST_IN_ONE_COIN = 2n ** 128n - 1n;

/** What a wrap and a redeem have in common. Every field is text, so a request can be stored as JSON. */
interface Asked {
  readonly networkId: string;
  /** The converter's address. */
  readonly converter: string;
  /** The public token's id, 64 lowercase hex characters. */
  readonly token: string;
  /** How much, in the token's smallest unit, in decimal. */
  readonly amount: string;
  /** Who is paid: one encoded address. */
  readonly to: string;
  /** Fresh for each request, and what makes it one payment however often it is sent. */
  readonly nonce: string;
}

/** A public token to be turned into a private coin for a shielded address. */
export interface WrapRequest extends Asked {
  readonly kind: 'wrap';
}

/** A private coin to be turned back into the public token, paid to an unshielded address. */
export interface RedeemRequest extends Asked {
  readonly kind: 'redeem';
}

/** One payment through the converter. Stored with who is paid in it, so never log it or send it anywhere. */
export type ConverterRequest = WrapRequest | RedeemRequest;

/** What a request is made from. */
export interface Wanted {
  /** The network's id: `preprod`, or `undeployed` for a local chain. */
  readonly networkId: string;
  /** The public token's id, 64 hex characters, as a wallet or an indexer gives it. */
  readonly token: string;
  /** How much, in the token's smallest unit. */
  readonly amount: bigint;
  /** Who is paid, as one encoded address. */
  readonly to: string;
}

/** Either side of a recipient, as the circuits take it. The side not taken is all zeros. */
interface Recipient {
  readonly is_left: boolean;
  readonly left: { readonly bytes: Uint8Array };
  readonly right: { readonly bytes: Uint8Array };
}

const UNUSED = { bytes: new Uint8Array(COLOUR_BYTES) };

/** The call a request means: what the circuit is given, and how that call is told apart in a transaction. */
export type ConverterCall = {
  readonly networkId: string;
  readonly converter: string;
  /** Whether a call's effects carry out this request, whoever built the transaction it is in. */
  readonly isIn: (effects: Effects) => boolean;
} & (
  | {
      readonly circuitId: 'wrap';
      readonly args: [Uint8Array, bigint, Recipient, Uint8Array];
      readonly encryptionKeys: ReadonlyMap<string, string>;
    }
  | {
      readonly circuitId: 'redeem';
      readonly args: [
        Uint8Array,
        { nonce: Uint8Array; color: Uint8Array; value: bigint },
        Recipient,
      ];
    }
);

/** The address `text` encodes, of one kind and for one network. */
function addressOf<A>(
  text: string,
  kind: { readonly codec: Bech32mCodec<A> },
  networkId: string,
  expected: string,
): A {
  try {
    return kind.codec.decode(networkId, MidnightBech32m.parse(text));
  } catch (cause) {
    const why = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`${JSON.stringify(text)} is not ${expected} on ${networkId}: ${why}.`, {
      cause,
    });
  }
}

/** The shielded address a wrap pays, with the coin made out to it. Refuses an encryption key that is not a key. */
function shieldedRecipient(
  to: string,
  networkId: string,
  coin: ShieldedCoinInfo,
): { coinPublicKey: string; encryptionPublicKey: string; commitment: string } {
  const address = addressOf(
    to,
    ShieldedAddress,
    networkId,
    'a shielded address, which starts mn_shield-addr,',
  );
  const coinPublicKey = address.coinPublicKeyString();
  const encryptionPublicKey = address.encryptionPublicKeyString();
  try {
    const { commitment } = ZswapOutput.new(coin, 0, coinPublicKey, encryptionPublicKey);
    return { coinPublicKey, encryptionPublicKey, commitment };
  } catch (cause) {
    throw new Error(
      `${JSON.stringify(to)} holds no usable encryption key, so whoever it is for would never see the coin.`,
      { cause },
    );
  }
}

/** A coin key as the circuits take a wallet recipient. */
export const walletRecipient = (coinPublicKey: string): Recipient => ({
  is_left: true,
  left: { bytes: encodeCoinPublicKey(coinPublicKey) },
  right: UNUSED,
});

/** Refuses a request whose converter this release does not name on its network, or whose amount cannot be paid. */
function amountOf({ kind, networkId, converter, token, amount }: ConverterRequest): bigint {
  if (
    !RELEASED_CONVERTERS.some(
      ({ address, networks }) => address === converter && networks.includes(networkId),
    )
  ) {
    throw new Error(
      `This payment is through a converter at ${JSON.stringify(converter)}, which this application does not know on ${networkId}.`,
    );
  }
  if (!/^[1-9]\d*$/.test(amount)) {
    throw new Error(
      `An amount is a whole number above zero, in the token's smallest unit; got ${amount}.`,
    );
  }
  const value = BigInt(amount);
  const most = kind === 'wrap' ? MOST_IN_ONE_WRAP : MOST_IN_ONE_COIN;
  if (value > most) {
    throw new Error(
      `One ${kind} takes at most ${String(most)} of the token ${token}, in its smallest unit; got ${amount}. Do it in parts.`,
    );
  }
  return value;
}

/** The nonce as the ledger writes one, or a refusal. */
function nonceOf({ nonce }: ConverterRequest): string {
  if (!/^[0-9a-f]{64}$/.test(nonce)) {
    throw new Error("This payment's details are damaged or were changed.");
  }
  return nonce;
}

/** The one call `request` means. Checks all of it, so a stored request is held to what a new one is. */
export function callOf(request: ConverterRequest): ConverterCall {
  const { networkId, converter, to } = request;
  const value = amountOf(request);
  const backing = tokenBytes(request.token);
  const type = toHex(wrappedColour(backing, converter));
  const coin: ShieldedCoinInfo = { type, value, nonce: nonceOf(request) };
  const target = { networkId, converter };
  if (request.kind === 'wrap') {
    const { coinPublicKey, encryptionPublicKey, commitment } = shieldedRecipient(
      to,
      networkId,
      coin,
    );
    return {
      ...target,
      circuitId: 'wrap',
      args: [backing, value, walletRecipient(coinPublicKey), fromHex(coin.nonce)],
      encryptionKeys: new Map([[coinPublicKey, encryptionPublicKey]]),
      isIn: ({ claimedShieldedSpends }) => claimedShieldedSpends.includes(commitment),
    };
  }
  const payee = addressOf(
    to,
    UnshieldedAddress,
    networkId,
    'an unshielded address, which starts mn_addr,',
  ).hexString;
  const { commitment } = ZswapOutput.newContractOwned(coin, 0, converter);
  const token = tokenId(request.token);
  return {
    ...target,
    circuitId: 'redeem',
    args: [
      backing,
      encodeShieldedCoinInfo(coin),
      { is_left: false, left: UNUSED, right: { bytes: encodeUserAddress(payee) } },
    ],
    isIn: ({ claimedShieldedReceives, claimedUnshieldedSpends }) =>
      claimedShieldedReceives.includes(commitment) &&
      [...claimedUnshieldedSpends].some(
        ([[paid, who], amount]) =>
          paid.tag === 'unshielded' &&
          paid.raw === token &&
          who.tag === 'user' &&
          who.address === payee &&
          amount === value,
      ),
  };
}

/** `wanted` as a request with a nonce of its own, drawn by the ledger. */
function requestOf<K extends ConverterRequest['kind']>(
  kind: K,
  { networkId, token, amount, to }: Wanted,
): ConverterRequest & { readonly kind: K } {
  const id = tokenId(token);
  const { nonce } = createShieldedCoinInfo(id, 0n);
  const converter = converterOn(networkId).address;
  const request = { kind, networkId, converter, token: id, amount: String(amount), to, nonce };
  const made = request as ConverterRequest & { readonly kind: K };
  callOf(made);
  return made;
}

/**
 * A request to turn a public token into a private coin. Nothing is sent. Make it once for one payment and keep it: a
 * second request is a second payment.
 *
 * @param wanted The network, the token, the amount and the shielded address the coin is for.
 * @returns Plain data to store, and to give to `send`.
 * @throws When the network has no released converter, or the token, the amount or the address cannot be used.
 */
export function wrapRequest(wanted: Wanted): WrapRequest {
  return requestOf('wrap', wanted);
}

/**
 * A request to turn private coins back into the public token. Nothing is sent. The wallet chooses the coins that pay and
 * keeps the change.
 *
 * @param wanted The network, the token, the amount and the unshielded address that is paid.
 * @returns Plain data to store, and to give to `send`.
 * @throws When the network has no released converter, or the token, the amount or the address cannot be used.
 */
export function redeemRequest(wanted: Wanted): RedeemRequest {
  return requestOf('redeem', wanted);
}
