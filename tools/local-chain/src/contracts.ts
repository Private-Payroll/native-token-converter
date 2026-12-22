// SPDX-License-Identifier: Apache-2.0

/**
 * Deploys any compiled contract that has no private state, witnesses or constructor arguments on a
 * local chain, calls its circuits, and measures every transaction as the ledger does.
 */

import { CompiledContract, type Contract } from '@midnightntwrk/compact-js';
import { ContractState, type Module, type StateValue } from '@midnight-ntwrk/compact-runtime';
import { bundledContractModuleProvider } from '@midnightntwrk/midnight-js-bundled-contract-module-provider';
import {
  createCircuitCallTxInterface,
  submitTx,
  type Ledger9CircuitCallTxInterface,
  type Ledger9ContractProviders,
} from '@midnightntwrk/midnight-js-contracts';
import { httpClientProofProvider } from '@midnightntwrk/midnight-js-http-client-proof-provider';
import { indexerPublicDataProvider } from '@midnightntwrk/midnight-js-indexer-public-data-provider';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import {
  LedgerTransaction,
  SucceedEntirely,
  ZKConfigRegistry,
  type Ledger9FinalizedTxData,
  type MidnightProvider,
  type MidnightProviders,
  type ProofProvider,
  type WalletProvider,
} from '@midnightntwrk/midnight-js-types';
import { intentTtl } from '@midnightntwrk/midnight-js-utils';
import {
  inMemoryPrivateStateProvider,
  type EnvironmentConfiguration,
} from '@midnightntwrk/testkit-js';
import {
  ContractDeploy,
  ContractState as LedgerContractState,
  Intent,
  LedgerParameters,
  Transaction,
  type NormalizedCost,
  type SyntheticCost,
} from '@midnightntwrk/ledger-v9';
import { importCompiledModule, verifierKeys } from '@native-token-converter/toolchain/keyed-builds';
import {
  deployState,
  type Authority,
  type Constructible,
} from '../../../packages/library/src/deploy-state.js';
import {
  converterDeployState,
  converterProblems,
} from '../../../packages/library/src/released-converter.js';
import type { LocalWallet } from './wallet.js';

/** A compiled contract with no private state, which is every contract this deploys. */
export type StatelessContract = Contract<undefined>;

/** The compiled contract, as Midnight.js takes it. */
export type Compiled<C extends StatelessContract> = CompiledContract.CompiledContract<C, undefined>;

export { importCompiledModule } from '@native-token-converter/toolchain/keyed-builds';

/** A compiled contract as Midnight.js calls it, the contract that builds its deploy state, and the folder of its keys. */
export interface ContractBuild<C extends StatelessContract> {
  readonly compiled: Compiled<C>;
  readonly contract: Constructible<undefined>;
  readonly buildDirectory: string;
}

/** The build of a contract that declares no witnesses, from its generated `Contract` class. */
export function compiledContract<C extends StatelessContract>(
  tag: string,
  constructor: new (witnesses: Record<string, never>) => C & Constructible<undefined>,
  buildDirectory: string,
): ContractBuild<C> {
  const compiled = CompiledContract.make<C, undefined>(tag, constructor).pipe(
    CompiledContract.withVacantWitnesses,
    CompiledContract.withCompiledFileAssets(buildDirectory),
  );
  return { compiled, contract: new constructor({}), buildDirectory };
}

/** How long the slow steps of the last transaction took. */
interface Clock {
  provingMilliseconds: number;
  balancingMilliseconds: number;
  submittedAt: number | undefined;
}

/** The providers one contract is deployed and called through, and the clock they report to. */
export interface ContractProviders {
  readonly providers: MidnightProviders;
  readonly clock: Clock;
}

/** A deployed contract that a circuit calls into, and the folder it was built into. */
export interface Callee {
  readonly address: string;
  readonly buildDirectory: string;
}

/** What else a contract's providers may need. */
export interface ProviderOptions {
  /** The contracts a circuit of this one calls into, each run and proved from its own build folder. */
  readonly callees?: readonly Callee[];
}

function timedProofProvider(inner: ProofProvider, clock: Clock): ProofProvider {
  return {
    supportedEras: inner.supportedEras,
    async proveTx(unproven, config) {
      const started = performance.now();
      const proven = await inner.proveTx(unproven, config);
      clock.provingMilliseconds += performance.now() - started;
      return proven;
    },
  };
}

function timedWalletProvider(inner: WalletProvider, clock: Clock): WalletProvider {
  return {
    supportedEras: inner.supportedEras,
    async balanceTx(tx, ttl) {
      const started = performance.now();
      const balanced = await inner.balanceTx(tx, ttl);
      clock.balancingMilliseconds += performance.now() - started;
      return balanced;
    },
    getCoinPublicKey: () => inner.getCoinPublicKey(),
    getEncryptionPublicKey: () => inner.getEncryptionPublicKey(),
  };
}

function timedMidnightProvider(inner: MidnightProvider, clock: Clock): MidnightProvider {
  return {
    supportedEras: inner.supportedEras,
    submitTx(tx) {
      clock.submittedAt = performance.now();
      return inner.submitTx(tx);
    },
  };
}

/**
 * The providers for the contract built into `buildDirectory`, through
 * `wallet`. Private state is held in memory and is gone with the process.
 */
export function contractProviders(
  wallet: LocalWallet,
  configuration: EnvironmentConfiguration,
  buildDirectory: string,
  options: ProviderOptions = {},
): ContractProviders {
  const clock: Clock = { provingMilliseconds: 0, balancingMilliseconds: 0, submittedAt: undefined };
  const zkConfigProvider = new NodeZkConfigProvider(buildDirectory);
  const callees = options.callees ?? [];
  // A call into another contract carries one proof per contract it reaches, so the proof server is
  // served the keys of every one of them.
  const keys = new ZKConfigRegistry([
    zkConfigProvider,
    ...callees.map((callee) => new NodeZkConfigProvider(callee.buildDirectory)),
  ]);
  const proofProvider = httpClientProofProvider({
    url: configuration.proofServer,
    zkConfigProvider: keys,
  });
  const providers: MidnightProviders = {
    privateStateProvider: inMemoryPrivateStateProvider(),
    publicDataProvider: indexerPublicDataProvider({
      queryURL: configuration.indexer,
      subscriptionURL: configuration.indexerWS,
    }),
    zkConfigProvider,
    proofProvider: timedProofProvider(proofProvider, clock),
    walletProvider: timedWalletProvider(wallet.provider, clock),
    midnightProvider: timedMidnightProvider(wallet.provider, clock),
    config: { networkId: configuration.networkId, ttlSeconds: 3600 },
    // Given only when a callee was named, so a forgotten one is reported as no provider at all.
    ...(callees.length === 0
      ? {}
      : {
          contractModuleProvider: bundledContractModuleProvider(
            new Map(
              callees.map(({ address, buildDirectory }) => [
                address,
                () => importCompiledModule<Module>(buildDirectory),
              ]),
            ),
          ),
        }),
  };
  return { providers, clock };
}

/** What one finalized transaction measured. */
export interface Measurement {
  /** What the transaction did: `deploy`, or the circuit it called. */
  readonly label: string;
  /** The finalized transaction, serialized, in bytes. */
  readonly bytes: number;
  /** The ledger's modelled cost of the transaction under its block's parameters. */
  readonly cost: SyntheticCost;
  /** Each part of that cost as a share, from 0 to 1, of what one block may hold under the same parameters. */
  readonly blockShare: NormalizedCost;
  /** The fee the ledger computes for it under those parameters, in SPECKs of DUST. */
  readonly fees: bigint;
  /** The fee the indexer records as paid. */
  readonly paidFees: string;
  /** Proving the contract's own circuits, on the proof server. */
  readonly provingSeconds: number;
  /**
   * The wallet balancing the transaction: choosing the coins that pay for it
   * and pay the fee, proving their spends on the proof server, and signing.
   */
  readonly balancingSeconds: number;
  /** From handing the transaction to the node to the indexer reporting it final. */
  readonly submitToFinalSeconds: number;
  readonly blockHeight: number;
  readonly blockHash: string;
  readonly txId: string;
}

async function measure(
  label: string,
  record: Ledger9FinalizedTxData,
  contractAddress: string,
  { providers, clock }: ContractProviders,
  finalizedAt: number,
): Promise<Measurement> {
  const read = await providers.publicDataProvider.queryContractState(contractAddress, {
    type: 'blockHash',
    blockHash: record.blockHash,
  });
  if (read === null) {
    throw new Error(
      `the indexer has no state for ${contractAddress} at block ${record.blockHash}, where it reported the ${label} final`,
    );
  }
  const parameters = read.ledgerParameters.deserialize({ v9: LedgerParameters });
  const tx = record.tx.deserialize({ v9: Transaction });
  const cost = tx.cost(parameters);
  return {
    label,
    bytes: record.tx.serialize().length,
    cost,
    blockShare: parameters.normalizeFullness(cost),
    fees: tx.fees(parameters),
    paidFees: record.fees.paidFees,
    provingSeconds: clock.provingMilliseconds / 1_000,
    balancingSeconds: clock.balancingMilliseconds / 1_000,
    submitToFinalSeconds:
      clock.submittedAt === undefined ? Number.NaN : (finalizedAt - clock.submittedAt) / 1_000,
    blockHeight: record.blockHeight,
    blockHash: record.blockHash,
    txId: record.txId,
  };
}

function resetClock(clock: Clock): void {
  clock.provingMilliseconds = 0;
  clock.balancingMilliseconds = 0;
  clock.submittedAt = undefined;
}

/** A deployed contract, the providers it was deployed through, and what deploying it measured. */
export interface Deployed<C extends StatelessContract> {
  readonly callTx: Ledger9CircuitCallTxInterface<C>;
  readonly address: string;
  readonly through: ContractProviders;
  readonly measurement: Measurement;
}

/** `never` when the constructor of `C` takes arguments, so passing such a contract to `deploy` does not typecheck. */
export type ArgumentlessBuild<C extends StatelessContract> =
  Contract.InitializeParameters<C> extends [] ? ContractBuild<C> : never;

/**
 * Sends `state` as the deploy of `build`'s contract and waits until it is final. Never through
 * Midnight.js's `deployContract`, which always holds the contract by one key.
 */
async function sendDeploy<C extends StatelessContract>(
  through: ContractProviders,
  build: ContractBuild<C>,
  state: ContractState,
): Promise<Deployed<C>> {
  resetClock(through.clock);
  const { config } = through.providers;
  const deploy = new ContractDeploy(LedgerContractState.deserialize(state.serialize()));
  const tx = Transaction.fromParts(
    config.networkId,
    undefined,
    undefined,
    Intent.new(intentTtl(config)).addDeploy(deploy),
  );
  // The address is known before anything is sent, so a failure says which
  // contract may or may not now exist, and a second attempt is not a blind one.
  const record = await submitTx(through.providers, {
    unprovenTx: LedgerTransaction.seal('v9', 'Unproven', tx),
  }).catch((error: unknown) => {
    throw new Error(
      `the deploy of ${deploy.address} failed, and the chain may or may not hold it: ` +
        (error instanceof Error ? error.message : String(error)),
      { cause: error },
    );
  });
  const finalizedAt = performance.now();
  if (record.era !== 'v9' || record.status !== SucceedEntirely) {
    throw new Error(
      `the deploy of ${deploy.address} was not applied in full: ${record.era} ${record.status}`,
    );
  }
  const address = deploy.address;
  const measurement = await measure('deploy', record, address, through, finalizedAt);
  // The providers serve every circuit of any contract with no private state,
  // which is all this deploys; Midnight.js types them by one contract's.
  const callTx = createCircuitCallTxInterface(
    through.providers as Ledger9ContractProviders<C>,
    build.compiled,
    address,
    undefined,
  );
  return { callTx, address, through, measurement };
}

/**
 * Refuses `build` when it is the converter the library releases, which only
 * `deployConverter` deploys: what it is decides, not where it was built.
 */
async function refuseTheConverter<C extends StatelessContract>(
  build: ContractBuild<C>,
  keys: Readonly<Record<string, Uint8Array>>,
): Promise<void> {
  const asTheConverter = await converterDeployState(build.contract, keys).catch(() => undefined);
  if (
    asTheConverter !== undefined &&
    (await converterProblems(asTheConverter.serialize())).length === 0
  ) {
    throw new Error(
      'the converter is deployed only by deployConverter, which refuses anything but the released converter. Nothing was sent.',
    );
  }
}

/**
 * Deploys `build` held by `authority` and waits until it is final. Refuses the converter's build,
 * which only `deployConverter` deploys.
 */
export async function deploy<C extends StatelessContract>(
  through: ContractProviders,
  build: ArgumentlessBuild<C>,
  authority: Authority,
): Promise<Deployed<C>> {
  const plain: ContractBuild<C> = build;
  const keys = verifierKeys(plain.buildDirectory);
  await refuseTheConverter(plain, keys);
  const { state } = await deployState({
    contract: plain.contract,
    args: [],
    initialPrivateState: undefined,
    coinPublicKey: through.providers.walletProvider.getCoinPublicKey(),
    verifierKeys: keys,
    authority,
  });
  return sendDeploy(through, plain, state);
}

/**
 * Deploys the converter held by nobody and waits until it is final. Refuses anything but the converter
 * the library releases, before it is sent and as the chain then holds it.
 */
export async function deployConverter<C extends StatelessContract>(
  through: ContractProviders,
  build: ArgumentlessBuild<C>,
): Promise<Deployed<C>> {
  const plain: ContractBuild<C> = build;
  const state = await converterDeployState(plain.contract, verifierKeys(plain.buildDirectory));
  const built = await converterProblems(state.serialize());
  if (built.length > 0) {
    throw new Error(`the converter built here was not sent: ${built.join('; ')}`);
  }
  const deployed = await sendDeploy(through, plain, state);
  const onChain = await deployedState(through, deployed.address);
  const found = await converterProblems(onChain.serialize());
  if (found.length > 0) {
    throw new Error(`the converter the chain holds at ${deployed.address}: ${found.join('; ')}`);
  }
  return deployed;
}

/** What a call returned, and what it measured. */
export interface Called<C extends StatelessContract, K extends Contract.ProvableCircuitId<C>> {
  readonly result: Contract.CircuitReturnType<C, K>;
  readonly measurement: Measurement;
}

/** Calls `circuit` of a deployed contract with `args`, and waits until the call is final. */
export async function call<C extends StatelessContract, K extends Contract.ProvableCircuitId<C>>(
  deployed: Deployed<C>,
  circuit: K,
  args: Contract.CircuitParameters<C, K>,
): Promise<Called<C, K>> {
  resetClock(deployed.through.clock);
  const finalized = await deployed.callTx[circuit](...args);
  const finalizedAt = performance.now();
  const measurement = await measure(
    circuit,
    finalized.public,
    deployed.address,
    deployed.through,
    finalizedAt,
  );
  return { result: finalized.private.result, measurement };
}

/**
 * The whole state of the contract at `address`, balances included, as the
 * indexer last reports it. Refuses when the indexer has no contract there.
 */
export async function deployedState(
  through: ContractProviders,
  address: string,
): Promise<ContractState> {
  const read = await through.providers.publicDataProvider.queryContractState(address);
  if (read === null) {
    throw new Error(
      `the indexer has no contract at ${address}; check that it was deployed on this chain`,
    );
  }
  return read.contractState.deserialize({ v9: ContractState });
}

/** The public state of the contract at `address`, for the generated `ledger` function to read. */
export async function contractState(
  through: ContractProviders,
  address: string,
): Promise<StateValue> {
  return (await deployedState(through, address)).data.state;
}

/**
 * The unshielded tokens the contract at `address` holds, by colour in hex. Refuses when the indexer
 * has no contract there, rather than report every pool empty.
 */
export async function contractBalances(
  through: ContractProviders,
  address: string,
): Promise<Readonly<Record<string, bigint>>> {
  const balances = await through.providers.publicDataProvider.queryUnshieldedBalances(address);
  if (balances === null) {
    throw new Error(
      `the indexer has no contract at ${address}; check that it was deployed on this chain`,
    );
  }
  return Object.fromEntries(balances.map(({ tokenType, balance }) => [tokenType, balance]));
}

/** The part of a block a transaction fills most, named, with its share. */
export function largestShare(share: NormalizedCost): string {
  const [part, value] = Object.entries(share).reduce((most, each) =>
    each[1] > most[1] ? each : most,
  );
  return `${part} ${(value * 100).toFixed(2)}%`;
}

/** Every measurement in `measurements`, one line each, under the machine they were measured on. */
export function measurementSummary(measurements: readonly Measurement[]): string {
  return `\nmeasured on ${process.platform} ${process.arch}\n${measurements.map(measurementLine).join('\n')}\n`;
}

/** One measurement as one line of a table, for a person reading test output. */
function measurementLine(measurement: Measurement): string {
  const cell = (value: string, width: number): string => value.padStart(width);
  return [
    cell(measurement.label, 8),
    cell(`${String(measurement.bytes)} B`, 10),
    cell(`block ${String(measurement.blockHeight)}`, 10),
    cell(`prove ${measurement.provingSeconds.toFixed(1)} s`, 13),
    cell(`balance ${measurement.balancingSeconds.toFixed(1)} s`, 15),
    cell(`final ${measurement.submitToFinalSeconds.toFixed(1)} s`, 13),
    cell(`fee ${String(measurement.fees)}`, 22),
    `read ${String(measurement.cost.readTime)} ps, compute ${String(measurement.cost.computeTime)} ps, ` +
      `block ${String(measurement.cost.blockUsage)} B, written ${String(measurement.cost.bytesWritten)} B, ` +
      `churned ${String(measurement.cost.bytesChurned)} B`,
    `largest share of a block ${largestShare(measurement.blockShare)}`,
  ].join(' | ');
}
