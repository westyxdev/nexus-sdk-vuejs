#!/usr/bin/env node
/**
 * Verifies that the vendored shared core has not been edited here.
 *
 * `src/core/` is generated from the sdk/internal repository, where the client is
 * written and tested. An edit made here instead would create a second version of
 * it - the exact problem the shared core exists to prevent - and would be
 * invisible to the other SDKs. This recomputes every digest recorded in
 * CORE.manifest.json and fails the pipeline if one differs.
 *
 * To change the core: edit it in sdk/internal, run
 * `node scripts/sync-to-sdks.mjs` there, and commit the result in every SDK.
 */

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const coreDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'core');
const manifest = JSON.parse(readFileSync(join(coreDir, 'CORE.manifest.json'), 'utf8'));

const onDisk = readdirSync(coreDir).filter((n) => n.endsWith('.ts')).sort();
const expected = Object.keys(manifest.files).sort();
const problems = [];

if (onDisk.join(',') !== expected.join(',')) {
  problems.push(`file list differs - expected [${expected}], found [${onDisk}]`);
}

for (const [name, digest] of Object.entries(manifest.files)) {
  let actual;
  try {
    actual = createHash('sha256').update(readFileSync(join(coreDir, name), 'utf8')).digest('hex');
  } catch {
    problems.push(`${name} is missing`);
    continue;
  }
  if (actual !== digest) problems.push(`${name} has been modified`);
}

if (problems.length > 0) {
  console.error(`The vendored core (v${manifest.version}) does not match its manifest:`);
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error('\nEdit the core in the sdk/internal repository and re-run its sync script.');
  process.exit(1);
}

console.log(`vendored core v${manifest.version} matches its manifest (${expected.length} files)`);
