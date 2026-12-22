// SPDX-License-Identifier: Apache-2.0

/** Where builds with keys go and what is read from one, checked against folders made here: every contract source is found,
 * a key the compiler's manifest does not vouch for is refused, and so is a build that is not there. */

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONVERTER,
  contractSources,
  keyedBuild,
  keyedBuildDirectory,
  verifierKeys,
} from '../src/keyed-builds.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');

function folder(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'keyed-builds-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** A path inside a folder made here, from its parts, so it does not read as a citation of a file in this repository. */
const at = (...segments: string[]): string => segments.join('/');

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

describe('the contracts compiled with keys', () => {
  it('are every contracts/<workspace>/src/<Name>.compact, in order, and nothing else', () => {
    const root = folder({
      [at('contracts', 'b', 'src', 'Second.compact')]: '',
      [at('contracts', 'a', 'src', 'First.compact')]: '',
      [at('contracts', 'a', 'src', 'notes.md')]: '',
      [at('contracts', 'a', 'test', 'Fixture.compact')]: '',
      [at('contracts', 'c', 'package.json')]: '{}',
    });
    expect(contractSources(root).map(({ workspace, name }) => [workspace, name])).toEqual([
      [join(root, 'contracts', 'a'), 'First'],
      [join(root, 'contracts', 'b'), 'Second'],
    ]);
  });

  it('include the converter and every test contract in this repository', () => {
    expect(contractSources(ROOT).map(({ name }) => name)).toEqual([
      'NativeTokenConverter',
      'CallingContract',
      'PublicTokenMinter',
    ]);
  });

  it('are each built into their own workspace', () => {
    expect(keyedBuildDirectory('/w', 'Name')).toBe(join('/w', 'managed-keys', 'Name'));
  });
});

describe('a build a test asks for', () => {
  it('is refused when it is not there, naming the command that makes it', () => {
    const workspace = join(
      folder({ [at('contracts', 'w', 'package.json')]: '{}' }),
      'contracts',
      'w',
    );
    expect(() => keyedBuild(workspace, 'Missing')).toThrow(
      /no build with keys at contracts\/w\/managed-keys\/Missing\. Run npm run compile:keys first/,
    );
  });

  it('is refused when it has code but no verifier key, as a build without keys does', () => {
    const workspace = folder({ [at('managed-keys', 'Half', 'contract', 'index.js')]: '' });
    expect(() => keyedBuild(workspace, 'Half')).toThrow(/no build with keys/);
  });

  it('is refused when it has a verifier key but no code', () => {
    const workspace = folder({ [at('managed-keys', 'Keys', 'keys', 'wrap.verifier')]: '' });
    expect(() => keyedBuild(workspace, 'Keys')).toThrow(/no build with keys/);
  });

  it('is its folder when it holds the code and a verifier key', () => {
    const workspace = folder({
      [at('managed-keys', 'Whole', 'contract', 'index.js')]: '',
      [at('managed-keys', 'Whole', 'keys', 'wrap.verifier')]: '',
    });
    expect(keyedBuild(workspace, 'Whole')).toBe(join(workspace, 'managed-keys', 'Whole'));
  });
});

describe('the verifier keys of a build', () => {
  const contract = { provableCircuits: { wrap: undefined, redeem: undefined } };
  const entry = (text: string) => ({ type: 'file', size: text.length, hash: sha(text) });
  /** A build holding `keys`, with the compiler's manifest of a build that held `vouched`. */
  const build = (keys: Readonly<Record<string, string>>, vouched = keys): string =>
    folder({
      ...Object.fromEntries(
        Object.entries(keys).map(([name, text]) => [at('keys', `${name}.verifier`), text]),
      ),
      [at('compiler', 'contract-manifest.json')]: JSON.stringify({
        'manifest-version': '1',
        keys: {
          type: 'directory',
          ...Object.fromEntries(
            Object.entries(vouched).map(([name, text]) => [`${name}.verifier`, entry(text)]),
          ),
        },
      }),
    });

  it('are the key of every circuit the contract proves, by name, byte for byte', async () => {
    const keys = await verifierKeys(contract, build({ wrap: 'wrap key', redeem: 'redeem key' }));
    expect(
      Object.entries(keys).map(([name, bytes]) => [name, Buffer.from(bytes).toString()]),
    ).toEqual([
      ['wrap', 'wrap key'],
      ['redeem', 'redeem key'],
    ]);
  });

  it("are refused when one is missing, or is not the one the compiler's manifest names", async () => {
    await expect(verifierKeys(contract, build({ wrap: 'wrap key' }))).rejects.toThrow();
    const swapped = build(
      { wrap: 'wrap key', redeem: 'other key!' },
      { wrap: 'wrap key', redeem: 'redeem key' },
    );
    await expect(verifierKeys(contract, swapped)).rejects.toThrow(/redeem\.verifier/);
  });
});

describe('a converter built on this machine', () => {
  it("is the converter workspace's own contract", () => {
    expect(contractSources(ROOT).map((each) => [each.workspace, each.name])).toContainEqual([
      join(ROOT, CONVERTER.workspace),
      CONVERTER.name,
    ]);
  });
});
