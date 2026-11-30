#!/usr/bin/env node
/**
 * Asserts that the OpenFeature bridge's peer range on this SDK names the version
 * being released, not an older one.
 *
 * The bridge is type-checked and tested against the SDK's *source* in this
 * repository, so a member added to the SDK in the same commit resolves locally and
 * everything passes - while a consumer resolves the SDK from the registry at
 * whatever the peer range allows. When the bridge reads a member the allowed older
 * version does not have, the failure is silent rather than loud: the value is
 * `undefined`, no exception is thrown, and a feature simply stops working.
 *
 * Run in CI, so the two versions cannot drift apart unnoticed.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sdk = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const bridge = JSON.parse(readFileSync(join(root, 'openfeature', 'package.json'), 'utf8'));

const range = bridge.peerDependencies?.[sdk.name];
if (range === undefined) {
  console.error(`${bridge.name} declares no peer dependency on ${sdk.name}.`);
  process.exit(1);
}

const floor = /^>=\s*(\d+\.\d+\.\d+(?:-[\w.]+)?)$/.exec(range.trim())?.[1];
if (floor === undefined) {
  console.error(
    `${bridge.name} declares "${sdk.name}": "${range}", which this check cannot read.\n` +
      'Use a ">=X.Y.Z" range so the floor can be compared with the released version.',
  );
  process.exit(1);
}

if (floor !== sdk.version) {
  console.error(
    `${bridge.name} requires ${sdk.name} >=${floor}, but this repository releases ${sdk.version}.\n` +
      `A consumer may resolve ${sdk.name}@${floor}, which does not carry what was added since.\n` +
      `Raise the peer range in openfeature/package.json to ">=${sdk.version}".`,
  );
  process.exit(1);
}

console.log(`${bridge.name} requires ${sdk.name} >=${floor}, matching the released ${sdk.version}`);
