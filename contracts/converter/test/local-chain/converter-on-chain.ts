// SPDX-License-Identifier: Apache-2.0

// The converter deployed and used on a local chain, held by nobody, for every chain test that needs it.

import { sampleSigningKey, toHex } from '@midnight-ntwrk/compact-runtime';
import {
  createContractMaintenanceTxInterface,
  type Ledger9ContractProviders,
} from '@midnightntwrk/midnight-js-contracts';
import type { WalletProvider } from '@midnightntwrk/midnight-js-types';
import { MidnightBech32m, UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';
import { afterAll, beforeAll } from 'vitest';
import {
  contractBalances,
  contractProviders,
  deploy,
  deployedState,
  measure,
  measurementSummary,
  resetClock,
  type ContractBuild,
  type Deployed,
  type Measurement,
} from '@native-token-converter/local-chain/contracts';
import {
  converterBuild,
  deployConverter,
  type DeployedConverter,
} from '@native-token-converter/local-chain/deploy-converter';
import type { LocalChain } from '@native-token-converter/local-chain/services';
import { chainSession } from '@native-token-converter/local-chain/session';
import type { LocalWallet, ShieldedCoin } from '@native-token-converter/local-chain/wallet';
import { converterProblems } from '@native-token-converter/toolchain/released-deploy';
import { OWNERLESS } from '../../../../packages/library/src/deploy-state.js';
import type { RequestStore } from '../../../../packages/library/src/landed.js';
import { poolBalance } from '../../../../packages/library/src/pools.js';
import {
  redeemRequest,
  walletRecipient,
  wrapRequest,
  type ConverterRequest,
} from '../../../../packages/library/src/requests.js';
import { send, type ConverterProviders } from '../../../../packages/library/src/send.js';
import { wrappedColour } from '../../../../packages/library/src/wrapped-colour.js';
import { OpenRequests } from '../../../../packages/library/test/guide-example.js';
import { memoryDatabase, shieldedAddress } from '../../../../packages/library/test/made-here.js';

/** The converter declares no private state. */
export type Converter =
  import('../../managed-keys/NativeTokenConverter/contract/index.js').Contract<undefined>;

/** The key a change to the converter is signed with: nobody's, and not in its committee. */
export const OUTSIDE_KEY = sampleSigningKey();

/** The shielded address of a wallet, as a person gives it. */
export const shieldedAddressOf = (
  { walletProvider }: { readonly walletProvider: WalletProvider },
  networkId: string,
): string =>
  shieldedAddress(
    walletProvider.getCoinPublicKey(),
    walletProvider.getEncryptionPublicKey(),
    networkId,
  );

/** What a request sent through the harness came to. */
export interface Sent {
  /** The request's nonce: a wrap's coin has it too. */
  readonly nonce: string;
  readonly measurement: Measurement;
}

/** Every message in an error and the errors it was caused by, outermost first. */
export function errorMessages(error: unknown): string {
  const found: string[] = [];
  for (let at: unknown = error; at instanceof Error && found.length < 8; at = at.cause) {
    found.push(`${at.name}: ${at.message}`);
  }
  return found.length === 0 ? String(error) : found.join('\n  caused by ');
}

/** `value`, or a refusal saying the chain was never started. */
function started<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('the chain was not started; its beforeAll failed or has not run');
  }
  return value;
}

/** A chain, a genesis wallet and the converter, once `start` has run. */
export class ConverterOnChain {
  /** Everything measured, printed once the file's tests have run; no test reads it. */
  readonly measurements: Measurement[] = [];
  #chain: LocalChain | undefined;
  #wallet: LocalWallet | undefined;
  #converter: DeployedConverter<Converter> | undefined;
  #build: ContractBuild<Converter> | undefined;

  /** Starts the chain with the genesis wallet `genesisWallet` paying, does `first` on it, and deploys the converter. */
  async start(
    session: ReturnType<typeof chainSession>,
    genesisWallet: number,
    first?: (on: ConverterOnChain) => Promise<void>,
  ): Promise<void> {
    const { chain, wallet } = await session.start(genesisWallet);
    this.#chain = chain;
    this.#wallet = wallet;
    this.#build = await converterBuild<Converter>();
    await first?.(this);
    this.#converter = await this.runDeployment();
    if (this.#converter.measurement !== undefined) {
      this.measurements.push(this.#converter.measurement);
    }
  }

  get chain(): LocalChain {
    return started(this.#chain);
  }

  get wallet(): LocalWallet {
    return started(this.#wallet);
  }

  get converter(): DeployedConverter<Converter> {
    return started(this.#converter);
  }

  /** The converter's build with keys, for a contract that calls it to be proved against. */
  get build(): ContractBuild<Converter> {
    return started(this.#build);
  }

  /** Runs the converter's deployment, as anybody who does not know it was already run would. */
  runDeployment(): Promise<DeployedConverter<Converter>> {
    return deployConverter(
      contractProviders(this.wallet, this.chain.configuration, this.build.buildDirectory),
      this.build,
    );
  }

  /** The converter's build sent through the deploy for every other contract, which refuses it. */
  deployThroughTheGeneralDeploy(): Promise<Deployed<Converter>> {
    return deploy(
      contractProviders(this.wallet, this.chain.configuration, this.build.buildDirectory),
      this.build,
      OWNERLESS,
    );
  }

  /** Asks the chain to hand the converter to a new key, signed by a key that is not in its committee, as anybody
   * holding a key could. */
  async changeWithAKeyOutsideItsCommittee(): Promise<unknown> {
    const { providers } = this.converter.through;
    await providers.privateStateProvider.setSigningKey(this.converter.address, OUTSIDE_KEY);
    return createContractMaintenanceTxInterface(
      providers as Ledger9ContractProviders,
      this.build.compiled,
      this.converter.address,
    ).replaceAuthority(sampleSigningKey());
  }

  /** Who may change the converter, as the chain holds it now. */
  async authority(): Promise<{ committee: number; threshold: number; counter: bigint }> {
    const held = (await deployedState(this.converter.through, this.converter.address))
      .maintenanceAuthority;
    return {
      committee: held.committee.length,
      threshold: held.threshold,
      counter: held.counter,
    };
  }

  /** Every way the contract the chain holds now differs from the converter the library releases. */
  async problems(): Promise<string[]> {
    const state = await deployedState(this.converter.through, this.converter.address);
    return converterProblems(state.serialize());
  }

  /** The colour of the converter's pool for `backing`, as 64 hex characters. */
  colourOf(backing: Uint8Array): string {
    return toHex(wrappedColour(backing, this.converter.address));
  }

  /** The converter's public balance of each backing colour: its pools, as the ledger holds them. */
  pools(): Promise<Readonly<Record<string, bigint>>> {
    return contractBalances(this.converter.through, this.converter.address);
  }

  /** What the pool for `backing` holds on the ledger. */
  async pool(backing: Uint8Array): Promise<bigint> {
    const { publicDataProvider, config } = this.converter.through.providers;
    return poolBalance(publicDataProvider, config.networkId, toHex(backing));
  }

  /** The wallet's coin key as a mint recipient, for a call the library does not make. */
  toWallet(): ReturnType<typeof walletRecipient> {
    return walletRecipient(this.wallet.coinPublicKey);
  }

  /** The wallet's own addresses, private and public, as a person gives them. */
  addresses(): { readonly shielded: string; readonly unshielded: string } {
    const { networkId } = this.chain.configuration;
    const user = new UnshieldedAddress(Buffer.from(this.wallet.unshieldedAddress, 'hex'));
    return {
      shielded: shieldedAddressOf(this.wallet, networkId),
      unshielded: MidnightBech32m.encode(networkId, user).asString(),
    };
  }

  /** `done`, with what it measured kept for the summary under `label`, or the circuit's name. */
  async measured<T extends { readonly measurement: Measurement }>(
    done: Promise<T>,
    label?: string,
  ): Promise<T> {
    const result = await done;
    this.measurements.push(
      label === undefined ? result.measurement : { ...result.measurement, label },
    );
    return result;
  }

  /** Sends `request` through the library, and measures the transaction it landed in. */
  async sendRequest(request: ConverterRequest): Promise<Sent> {
    const { through, address } = this.converter;
    resetClock(through.clock);
    const store: RequestStore = new OpenRequests(memoryDatabase());
    const record = await send(through.providers as ConverterProviders, request, store);
    const measurement = await measure(request.kind, record, address, through, performance.now());
    return { nonce: request.nonce, measurement };
  }

  /** Wraps `amount` of `backing` to the wallet. */
  async wrap(backing: Uint8Array, amount: bigint, label?: string): Promise<Sent> {
    const { networkId } = this.chain.configuration;
    const token = toHex(backing);
    const request = wrapRequest({ networkId, token, amount, to: this.addresses().shielded });
    return this.measured(this.sendRequest(request), label);
  }

  /** Redeems `amount` of the pool for `backing` to the wallet's own public address. */
  async redeem(backing: Uint8Array, amount: bigint, label?: string): Promise<Sent> {
    const { networkId } = this.chain.configuration;
    const token = toHex(backing);
    const request = redeemRequest({ networkId, token, amount, to: this.addresses().unshielded });
    return this.measured(this.sendRequest(request), label);
  }

  /** Waits until the wallet holds the coin with the nonce `wanted`, and returns it. */
  async walletCoin(wanted: string): Promise<ShieldedCoin> {
    const holdings = await this.wallet.waitFor(`the coin with nonce ${wanted}`, (held) =>
      held.shieldedCoins.some((each) => each.nonce === wanted),
    );
    const found = holdings.shieldedCoins.find((each) => each.nonce === wanted);
    if (found === undefined) {
      throw new Error(`the wallet reported the coin with nonce ${wanted} and then did not hold it`);
    }
    return found;
  }

  /** Wraps `amount` of `backing` to the wallet, and waits until the wallet holds the coin. */
  async wrapToWallet(backing: Uint8Array, amount: bigint): Promise<ShieldedCoin> {
    const { nonce } = await this.wrap(backing, amount);
    return this.walletCoin(nonce);
  }
}

/** Starts a chain with the converter on it before the file's tests and stops it after them. A file may do
 * something `first`, before the converter is there. */
export function converterOnChain(
  genesisWallet: number,
  first?: (on: ConverterOnChain) => Promise<void>,
): ConverterOnChain {
  const session = chainSession();
  const on = new ConverterOnChain();
  beforeAll(() => on.start(session, genesisWallet, first));
  afterAll(async () => {
    console.log(measurementSummary(on.measurements));
    await session.stop();
  });
  return on;
}
