// SPDX-License-Identifier: Apache-2.0

/** The deploy the package carries: exactly the released converter's, on the networks the library names it on. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ContractDeploy,
  Intent,
  MaintenanceUpdate,
  Transaction,
} from '@midnightntwrk/midnight-js-protocol/v9';
import { describe, expect, it } from 'vitest';
import { CONVERTER_FILES } from '../scripts/converter-files.js';
import { converterDeploy, deployFrom } from '../src/converter-deploy.js';
import { converterOn } from '../src/released-converter.js';

const { address: ADDRESS } = converterOn('undeployed');
const KEPT = readFileSync(join(CONVERTER_FILES, 'deploy'));

describe('the deploy an application sends', () => {
  it('is of the released converter alone, for the network asked, and expires when asked', () => {
    const before = Date.now();
    for (const networkId of ['undeployed', 'preprod']) {
      const sealed = converterDeploy(KEPT, { networkId, ttlSeconds: 600 });
      expect(sealed.stage).toBe('Unproven');
      const tx = sealed.deserialize({ v9: Transaction });
      const intents = [...(tx.intents?.values() ?? [])];
      const actions = intents.flatMap(({ actions: each }) => each);
      expect(actions.map((each) => each instanceof ContractDeploy && each.address)).toEqual([
        ADDRESS,
      ]);
      const [seconds] = intents.map(({ ttl }) => (ttl.getTime() - before) / 1_000);
      expect(seconds).toBeGreaterThan(595);
      expect(seconds).toBeLessThan(660);
      expect(String(tx)).toContain(`network_id: "${networkId}"`);
    }
  });

  it('is refused on a network the library does not name the converter on', () => {
    expect(() => converterDeploy(KEPT, { networkId: 'mainnet', ttlSeconds: 600 })).toThrow(
      /names no converter on the network "mainnet"/,
    );
  });
});

describe('the bytes of a deploy', () => {
  it('are refused as the deploy of any address but their own', () => {
    expect(() => deployFrom(KEPT, 'ab'.repeat(32))).toThrow(
      `hold the deploy of ${ADDRESS}, not of ${'ab'.repeat(32)}`,
    );
  });

  it('are refused when one byte of what they deploy is changed, the address being the hash of that', () => {
    const state = deployFrom(KEPT, ADDRESS).initialState.serialize();
    const refused = [];
    for (let at = 0; at < KEPT.length; at += 25) {
      const bytes = Uint8Array.from(KEPT, (byte, index) => (index === at ? byte ^ 1 : byte));
      try {
        // The few bytes that are not the deploy's, such as the network, leave the same deploy.
        expect(deployFrom(bytes, ADDRESS).initialState.serialize()).toEqual(state);
      } catch (error) {
        expect(String(error)).toMatch(/hold no deploy this ledger can read|hold the deploy of/);
        refused.push(at);
      }
    }
    expect(refused.filter((at) => at < state.length)).toHaveLength(Math.ceil(state.length / 25));
  });

  it('are refused when they do more than deploy one contract, or nothing', () => {
    const deploy = deployFrom(KEPT, ADDRESS);
    const none = Intent.new(new Date(0));
    const two = none.addDeploy(deploy).addDeploy(deploy);
    const update = none.addMaintenanceUpdate(new MaintenanceUpdate(ADDRESS, [], 0n));
    for (const intent of [none, two, update]) {
      const bytes = Transaction.fromParts('undeployed', undefined, undefined, intent).serialize();
      expect(() => deployFrom(bytes, ADDRESS)).toThrow(/something other than one deploy/);
    }
  });
});
