// SPDX-License-Identifier: Apache-2.0

/** The code in the guide and the README is code these tests run, word for word. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { send, wrapRequest, type ConverterProviders, type RequestStore } from '../src/index.js';
import { OpenRequests } from './guide-example.js';
import { ChainMadeHere, LOCAL, TOKEN, memoryDatabase, shieldedTo } from './made-here.js';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

/** The TypeScript in a page, block by block. */
const codeIn = (page: string): string[] =>
  [...page.matchAll(/^```ts\n(.*?)\n```$/gms)].map(([, code]) => code ?? '');

const example = read('guide-example.ts').replace("'../src/index.js'", "'native-token-converter'");

/** The README's example, run as it is written there. */
async function readmeExample(
  providers: ConverterProviders,
  store: RequestStore,
  { networkId, token, to }: { networkId: string; token: string; to: string },
): Promise<string> {
  // One request is one payment. Make it once and keep it. To retry, send the same one again.
  const request = wrapRequest({ networkId, token, amount: 1_000_000n, to });
  const { txHash } = await send(providers, request, store);
  return txHash;
}

describe('the guide', () => {
  const blocks = codeIn(read('../../../docs/building-on-the-converter.md'));

  it('shows the example the local chain tests run, whole and in its order', () => {
    // RED WHEN the example or the guide changes without the other.
    const [, ...shown] = example.split(/(?=^import )/m);
    expect(blocks.join('\n\n')).toBe(shown.join('').trimEnd());
  });
});

describe('the README', () => {
  it('shows an example that pays', async () => {
    const chain = new ChainMadeHere();
    const store = new OpenRequests(memoryDatabase());
    const paid = await readmeExample(chain.providers, store, {
      networkId: LOCAL,
      token: TOKEN,
      to: shieldedTo(2),
    });
    expect(chain.taken).toHaveLength(1);
    expect(paid).toMatch(/^[0-9a-f]{64}$/);
  });

  it('shows that example as it is run here', () => {
    // RED WHEN the README's code is not the code run above.
    const code = codeIn(read('../../../README.md'));
    expect(code).toHaveLength(1);
    const [imported, body = ''] = (code[0] ?? '').split('\n\n');
    expect(imported).toBe("import { send, wrapRequest } from 'native-token-converter';");
    expect(read('guide.test.ts')).toContain(`{\n${body.replace(/^/gm, '  ')}\n  return txHash;`);
  });
});
