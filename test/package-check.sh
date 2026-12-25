#!/usr/bin/env bash
# Run from the checkout in Git Bash. No installation, external requests or live turns.
set -euo pipefail
: "${DSH_NODE_EXECUTABLE:?Run from DSH Desktop}"
desktop=$(cygpath -u "$DSH_NODE_EXECUTABLE")
root=$(pwd -P)
temp=$(mktemp -d)
echo "Isolated package check: $temp"
archive=$(npm pack --ignore-scripts --offline --silent --pack-destination "$(cygpath -w "$temp")")
tar -xzf "$temp/$archive" -C "$temp"
cd "$temp/package"
ELECTRON_RUN_AS_NODE=1 "$desktop" --input-type=module - <<'JS'
import assert from 'node:assert/strict'
import {readFile,readdir} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import manifest from './package.json' with {type:'json'}
const req=createRequire(join(process.env.DSH_INSTALL_DIR,'package.json'))
const expected=manifest.files.flatMap(f=>f==='locale/*.json'?['locale/en.json','locale/zh.json']:[f])
const files=(await readdir('.',{recursive:true,withFileTypes:true})).filter(e=>!e.isDirectory())
assert.ok(files.every(f=>f.isFile()))
const {relative}=await import('node:path')
const names=files.map(f=>relative('.',join(f.parentPath,f.name)).replaceAll('\\','/'))
assert.deepEqual(names.sort(),[...expected,'package.json'].sort())
for(const lang of ['zh','en']) JSON.parse(await readFile(`locale/${lang}.json`,'utf8'))
const plugin=await import(manifest.name)
assert.equal(typeof plugin.apply,'function')
assert.equal(plugin.Config({}).workspaceAuto.get(),false)
let registration
globalThis.window={__ModuleLoader__:{load(entry){registration=entry}}}
await import(manifest.name+'/client')
assert.equal(typeof registration.factory,'function')
assert.ok(req('@deepseek-ai/cordis').Context)
console.log(manifest.version,names.length,'packed files, Desktop entries and defaults OK')
JS
# Add the test harness only AFTER verifying both standalone package entry points.
cp -R "$root/test" ./test
export ELECTRON_RUN_AS_NODE=1
"$desktop" test/research-host.mjs
"$desktop" test/research-runtime.mjs
"$desktop" --test --test-isolation=none --test-reporter=spec test/patch.test.js test/client.test.js
