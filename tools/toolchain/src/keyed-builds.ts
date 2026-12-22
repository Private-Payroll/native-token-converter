// SPDX-License-Identifier: Apache-2.0

/** Where each contract's build with proving and verifier keys goes, `contracts/<workspace>/managed-keys/<Name>/`, and
 * what is read from one: whether it is there, its verifier keys and its generated module. */

import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';

/** The folder in each contract workspace that its builds with keys go into. */
export const KEYED_BUILD_FOLDER = 'managed-keys';

/** The command that writes every build with keys. */
export const COMPILE_WITH_KEYS_COMMAND = 'npm run compile:keys';

/** One contract source, and the workspace it belongs to. */
export interface ContractSource {
  /** The workspace folder, absolute. */
  readonly workspace: string;
  /** The source file's name without `.compact`. */
  readonly name: string;
  /** The source file, absolute. */
  readonly source: string;
}

/** Every `contracts/*\/src/*.compact` under `root`, in a stable order. */
export function contractSources(root: string): ContractSource[] {
  const contracts = join(root, 'contracts');
  const found: ContractSource[] = [];
  for (const entry of readdirSync(contracts).sort()) {
    const sources = join(contracts, entry, 'src');
    if (!existsSync(sources)) {
      continue;
    }
    for (const file of readdirSync(sources).sort()) {
      if (file.endsWith('.compact')) {
        const name = file.slice(0, -'.compact'.length);
        found.push({ workspace: join(contracts, entry), name, source: join(sources, file) });
      }
    }
  }
  return found;
}

/** The folder a contract's build with keys goes into. */
export function keyedBuildDirectory(workspace: string, name: string): string {
  return join(workspace, KEYED_BUILD_FOLDER, name);
}

/** The refusal for a build that is not there. */
export function missingBuild(directory: string, root: string): string {
  return (
    `there is no build with keys at ${relative(root, directory)}. ` +
    `Run ${COMPILE_WITH_KEYS_COMMAND} first; the tests read the builds and compile nothing.`
  );
}

/** The build with keys of contract `name` in `workspace`, or a refusal naming the command that writes it. A build is
 * there once it holds the generated module and a verifier key. */
export function keyedBuild(workspace: string, name: string): string {
  const directory = keyedBuildDirectory(workspace, name);
  const keys = join(directory, 'keys');
  const hasVerifier =
    existsSync(keys) && readdirSync(keys).some((file) => file.endsWith('.verifier'));
  if (!existsSync(join(directory, 'contract', 'index.js')) || !hasVerifier) {
    throw new Error(missingBuild(directory, join(workspace, '..', '..')));
  }
  return directory;
}

/** The converter's source, by the workspace and name its keyed build is found under. */
export const CONVERTER = {
  workspace: join('contracts', 'converter'),
  name: 'NativeTokenConverter',
};

/** The verifier key of every circuit `contract` proves, by name, from its build at `directory`, each checked by
 * Midnight.js against the compiler's own manifest of that build. */
export async function verifierKeys(
  contract: { readonly provableCircuits: object },
  directory: string,
): Promise<Record<string, Uint8Array>> {
  const circuits = Object.keys(contract.provableCircuits);
  return Object.fromEntries(await new NodeZkConfigProvider(directory).getVerifierKeys(circuits));
}

/** The generated module in a build folder, as `import()` returns it. The caller names its type; nothing at run time
 * checks that it is right. */
export async function importCompiledModule<M>(buildDirectory: string): Promise<M> {
  const loaded: unknown = await import(
    pathToFileURL(join(buildDirectory, 'contract', 'index.js')).href
  );
  return loaded as M;
}
