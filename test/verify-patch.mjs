import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join,dirname } from 'node:path'
import { readFile,writeFile,unlink,readdir } from 'node:fs/promises'
import { scratch } from '../cli.js'

const hash=data=>createHash('sha256').update(data).digest('hex')
const tests=["import assert from 'node:assert/strict';", "import { eligible } from './a.js';",
  ...[26,27,28].map(n=>`assert.equal(eligible(${n}), ${n>=27});`)]
export const patchSpec={files:['a.js','b.md'],create:['boundary.mjs'],question:
  `Fix the comparison in a.js per b.md by changing only the operator. Leave b.md unchanged. Create boundary.mjs with exactly five lines: ${tests[0]} then ${tests[1]} then three assertions of the form assert.equal(eligible(N), BOOL); for 26, 27, 28 in order, deriving booleans from b.md. Use literal numbers, booleans and the spacing shown. Echo the exact baseline. Only IDs 1 (edits) and 3 (lines).`}
export const mockPatch=baseline=>({baseline,changes:[{id:1,edits:[{start:1,before:['export const eligible = n => n > 27;'],after:['export const eligible = n => n >= 27;']}]},{id:3,lines:tests}]})

export async function verifyPatch(root,baseline,result) {
  assert.ok(result.baseline===baseline && result.patchDigest===hash(result.patch))
  assert.deepEqual(result.changes.map(c=>c.id),[1,3])
  const originals=['export const eligible = n => n > 27;','Spec: eligible must accept all integers greater than or equal to 27.']
  const expected=['export const eligible = n => n >= 27;',originals[1],tests.join('\n')+'\n']
  const names=[...patchSpec.files,...patchSpec.create]
  for(const c of result.changes) {
    assert.ok(c.name===names[c.id-1] && c.updated===hash(expected[c.id-1]) && c.original===(c.id===1?hash(originals[0]):null),'unexpected candidate bytes')
  }
  const intact=async dir=>{
    assert.deepEqual((await readdir(dir)).sort(),patchSpec.files)
    for(const [i,name] of patchSpec.files.entries()) assert.ok((await readFile(join(dir,name))).equals(Buffer.from(originals[i])))
  }
  await intact(root)
  await scratch(async cwd=>{
    const env={...process.env,GIT_CEILING_DIRECTORIES:dirname(cwd)}
    for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE']) delete env[key]
    const apply=(...args)=>execFileSync('git',['-c','core.autocrlf=false','apply',...args,'-'],{cwd,env,input:result.patch,timeout:10000})
    try {
      for(const [i,name] of patchSpec.files.entries()) await writeFile(join(cwd,name),originals[i],{flag:'wx'})
      apply('--check');apply()
      for(const [i,name] of names.entries()) assert.ok((await readFile(join(cwd,name))).equals(Buffer.from(expected[i])))
      // Only run after independent byte-for-byte comparison with all fixed trusted fixtures.
      execFileSync(process.execPath,['boundary.mjs'],{cwd,env:{...env,ELECTRON_RUN_AS_NODE:'1'},timeout:10000})
      apply('--reverse');await intact(cwd)
    } finally {
      for(const name of names) await unlink(join(cwd,name)).catch(e=>{if(e.code!=='ENOENT')throw e})
    }
  })
  await intact(root)
  console.log('digest, Git apply/reverse, 26/27/28, pristine originals OK')
}
