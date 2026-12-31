// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  createConstructorContext,
  sampleContractAddress,
  versionString,
} from '@midnight-ntwrk/compact-runtime';
import { COMPACTC_VERSION } from '@native-token-converter/toolchain';
import { MOST_IN_ONE_COIN, MOST_IN_ONE_WRAP } from 'native-token-converter/internal/requests';
import { describe, expect, it } from 'vitest';

import { Contract, ledger } from '../managed/contract/index.js';

interface Argument {
  readonly name: string;
  readonly type: {
    readonly 'type-name': string;
    readonly length?: number;
    readonly maxval?: string;
    readonly name?: string;
    readonly elements?: readonly Argument[];
  };
}
interface CircuitInfo {
  readonly name: string;
  readonly arguments: readonly Argument[];
  readonly 'result-type': { readonly 'type-name': string; readonly name?: string };
}
interface ContractInfo {
  readonly 'compiler-version': string;
  readonly 'language-version': string;
  readonly 'runtime-version': string;
  readonly circuits: readonly CircuitInfo[];
}

// Every `maxval` is quoted before parsing: 2^64 - 1 and 2^64 are the same JavaScript number, so a ceiling read as one
// could not be told from the next.
const parsed: unknown = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '..', 'managed', 'compiler', 'contract-info.json'),
    'utf8',
  ).replace(/"maxval":\s*(\d+)/g, '"maxval": "$1"'),
);

/** Whether `value` is the compiler's own account of a contract. Each test's expected shapes check the circuits. */
const isContractInfo = (value: unknown): value is ContractInfo =>
  typeof value === 'object' &&
  value !== null &&
  ['compiler-version', 'language-version', 'runtime-version'].every((name) => name in value) &&
  'circuits' in value &&
  Array.isArray(value.circuits);
if (!isContractInfo(parsed)) {
  throw new Error('contract-info.json is not what the compiler writes');
}
const info = parsed;

const pragma = /^pragma language_version ([^;]+);$/m.exec(
  readFileSync(join(import.meta.dirname, '..', 'src', 'NativeTokenConverter.compact'), 'utf8'),
)?.[1];

const circuit = (name: string): CircuitInfo => {
  const found = info.circuits.find((each) => each.name === name);
  if (found === undefined) {
    throw new Error(`the contract no longer offers a circuit called ${name}`);
  }
  return found;
};

const shapeOf = (each: CircuitInfo): [string, string][] =>
  each.arguments.map((argument) => [
    argument.name,
    argument.type.name ?? argument.type['type-name'],
  ]);

describe('what the deployed contract offers', () => {
  it('is two circuits and no others', () => {
    expect(info.circuits.map((each) => each.name).sort()).toEqual(['redeem', 'wrap']);
  });

  // A circuit can spend a coin this contract holds only through the runtime's input builder and the nullifier it claims,
  // so a compiled contract with neither spends none.
  it('has no circuit that spends a shielded coin, on any path', () => {
    const compiled = readFileSync(
      join(import.meta.dirname, '..', 'managed', 'contract', 'index.js'),
      'utf8',
    );
    expect(compiled).not.toMatch(/createZswapInput/);
    expect(compiled).not.toMatch(/Nullifier/);
  });

  it('was built by the pinned compiler', () => {
    expect(info['compiler-version']).toBe(COMPACTC_VERSION);
  });

  it('asks for one exact language version, and was compiled against that one', () => {
    expect(pragma).toMatch(/^\d+\.\d+\.\d+$/);
    expect(info['language-version']).toBe(pragma);
  });

  it('expects the runtime installed here, and no other', () => {
    expect(info['runtime-version']).toBe(versionString);
  });
});

describe('wrap', () => {
  it('takes one backing colour, one amount, a key or a contract to mint to, and a nonce', () => {
    expect(shapeOf(circuit('wrap'))).toEqual([
      ['backing', 'Bytes'],
      ['amount', 'Uint'],
      ['to', 'Either'],
      ['nonce', 'Bytes'],
    ]);
  });

  it('caps the amount at the protocol mint ceiling, so an over-ceiling wrap cannot be asked for', () => {
    const amount = circuit('wrap').arguments[1];
    expect(BigInt(amount?.type.maxval ?? '0')).toBe(MOST_IN_ONE_WRAP);
  });

  it('hands the minted coin back to the caller', () => {
    expect(circuit('wrap')['result-type'].name).toBe('ShieldedCoinInfo');
  });
});

describe('redeem', () => {
  it('takes one backing colour, the coin, and a contract or a user address to pay', () => {
    expect(shapeOf(circuit('redeem'))).toEqual([
      ['backing', 'Bytes'],
      ['coin', 'ShieldedCoinInfo'],
      ['to', 'Either'],
    ]);
  });

  it('takes a coin of as much as the library lets a redeem be, and no more', () => {
    const coin = circuit('redeem').arguments[1];
    const value = coin?.type.elements?.find(({ name }) => name === 'value');
    expect(BigInt(value?.type.maxval ?? '0')).toBe(MOST_IN_ONE_COIN);
  });
});

describe('construction', () => {
  it('leaves nothing in public state', async () => {
    const built = await new Contract({}).initialState(
      createConstructorContext({}, sampleContractAddress()),
    );
    expect(Object.keys(ledger(built.currentContractState.data))).toEqual([]);
    // A field the contract does not export is still public on the chain, and
    // is not among the names above; the state itself must hold no field at all.
    const held = built.currentContractState.data.state;
    expect(held.type()).toBe('array');
    expect(held.asArray()).toHaveLength(0);
  });
});
