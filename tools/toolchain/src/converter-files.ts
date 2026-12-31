// SPDX-License-Identifier: Apache-2.0

/** Fills `packages/library/converter/<address>/` with the released converter's build, and refuses to pack the library
 * without all of it. Run by itself, it does only the second. */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import {
  assertManifestHash,
  parseZkArtifactManifest,
  verifyZkArtifactIntegrity,
  ZK_MANIFEST_DIR,
  ZK_MANIFEST_FILE_NAME,
  type ZkArtifactManifest,
} from '@midnightntwrk/midnight-js-utils';

import { keptManifest, newestConverter, RELEASED_FOLDER } from './released-deploy.js';

const MANIFEST_PATH = join(ZK_MANIFEST_DIR, ZK_MANIFEST_FILE_NAME);
const DEPLOY = 'deploy';

const CONTRACT = 'contract';
/** The generated module, the one file the library runs that a build without keys writes differently. */
const MODULE = `${CONTRACT}/index.js`;
const TYPES = `${CONTRACT}/index.d.ts`;

const { address: RELEASED_ADDRESS, manifestHash } = newestConverter();
const KEPT_DEPLOY = join(RELEASED_FOLDER, `${RELEASED_ADDRESS}.deploy`);
const releasedManifest = (): ZkArtifactManifest =>
  parseZkArtifactManifest(keptManifest(RELEASED_ADDRESS));

/** The folder the package carries every converter in. */
export const CONVERTERS = resolve(import.meta.dirname, '../../../packages/library/converter');
/** The released converter's own folder there. */
export const CONVERTER_FILES = join(CONVERTERS, RELEASED_ADDRESS);

/** Whether `check` refuses nothing. */
function passes(check: () => void): boolean {
  try {
    check();
    return true;
  } catch {
    // Midnight.js says which byte or length is wrong; here the file is named as missing or changed.
    return false;
  }
}

/** Whether `bytes` are the released build's file at `path`, by Midnight.js's own check. */
const isReleased = (manifest: ZkArtifactManifest, relativePath: string, bytes: Uint8Array) =>
  passes(() => {
    verifyZkArtifactIntegrity({ manifest, relativePath, bytes, mode: 'require' });
  });

/** The module of a build without keys, with the released verifier keys' digests where the compiler writes them. */
function withReleasedDigests(source: string, { files }: ZkArtifactManifest): string {
  const digests = [...files]
    .filter(([path]) => path.endsWith('.verifier'))
    .map(
      ([path, { hash }]) => `  '${path.slice('keys/'.length, -'.verifier'.length)}': '${hash}',\n`,
    )
    .sort();
  return source.replace(
    'export const expectedVk = {};',
    `export const expectedVk = {\n${digests.join('')}};`,
  );
}

/** Every file of the released build that `folder` lacks or holds changed, by its path in the build. */
export function missingFrom(folder: string): string[] {
  const manifest = releasedManifest();
  const holds = (path: string, isRight: (bytes: Buffer) => boolean): boolean =>
    existsSync(join(folder, path)) && isRight(readFileSync(join(folder, path)));
  const pinned = holds(MANIFEST_PATH, (bytes) =>
    passes(() => {
      assertManifestHash(bytes, manifestHash);
    }),
  );
  return [
    ...[...manifest.files.keys()].filter(
      (path) => !holds(path, (bytes) => isReleased(manifest, path, bytes)),
    ),
    ...(pinned ? [] : [MANIFEST_PATH]),
    ...(holds(DEPLOY, (bytes) => bytes.equals(readFileSync(KEPT_DEPLOY))) ? [] : [DEPLOY]),
  ];
}

/** Puts the build in `build` into `folder`, each file only if it is the released one, and returns what is still
 * missing: the keys, for a build without them. A folder already holding the whole release is left alone. */
export function fillConverterFiles(build: string, folder = CONVERTER_FILES): string[] {
  if (missingFrom(folder).length === 0) {
    return [];
  }
  const manifest = releasedManifest();
  const files = [...manifest.files.keys()].flatMap((path) => {
    const from = join(build, path);
    if (!existsSync(from)) {
      return [];
    }
    const read = readFileSync(from);
    const bytes =
      path === MODULE ? Buffer.from(withReleasedDigests(read.toString('utf8'), manifest)) : read;
    return isReleased(manifest, path, bytes) ? [{ path, bytes }] : [];
  });
  for (const needed of [MODULE, TYPES]) {
    if (!files.some(({ path }) => path === needed)) {
      throw new Error(
        `the converter compiled here is not the released one: its ${needed} differs. The library carries only the ` +
          `build released at ${RELEASED_ADDRESS}, so nothing was changed in ${folder}. Once the source or the compiler ` +
          `has moved on, that build comes from the converter/ folder of the last published native-token-converter, ` +
          'as CONTRIBUTING.md says.',
      );
    }
  }
  rmSync(folder, { recursive: true, force: true });
  for (const { path, bytes } of [
    ...files,
    { path: MANIFEST_PATH, bytes: keptManifest(RELEASED_ADDRESS) },
  ]) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), bytes);
  }
  cpSync(KEPT_DEPLOY, join(folder, DEPLOY));
  return missingFrom(folder);
}

/** Refuses a folder of converters that holds anything but the whole released build and its deploy. */
export function requireWhole(converters = CONVERTERS): void {
  const missing = missingFrom(join(converters, RELEASED_ADDRESS));
  if (missing.length > 0) {
    throw new Error(
      `the library is not packed without the whole released converter, and ${missing.join(', ')} is missing or changed. ` +
        'Run npm run compile:keys first.',
    );
  }
  const expected = new Set(
    [...releasedManifest().files.keys(), MANIFEST_PATH, DEPLOY].map((path) =>
      join(RELEASED_ADDRESS, path),
    ),
  );
  const extra = readdirSync(converters, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(converters, join(entry.parentPath, entry.name)))
    .filter((path) => !expected.has(path));
  if (extra.length > 0) {
    throw new Error(
      `the library is packed with the released converter and nothing beside it, and ${extra.join(', ')} is there too. Remove it.`,
    );
  }
}

if (process.argv[1] === import.meta.filename) {
  requireWhole();
}
