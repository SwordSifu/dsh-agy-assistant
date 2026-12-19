import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,writeFile,readFile,unlink,rmdir,realpath} from 'node:fs/promises'
import {join} from 'node:path'
import {checkCustomizations,scratch,settings,streamArgs} from '../cli.js'

async function fixture(relative,body,check) {
  await scratch(async home=>{
    const base=join(home,'.gemini'), [folder,name]=relative.split('/')
    const dir=join(base,folder), path=join(dir,name)
    await mkdir(dir,{recursive:true});await writeFile(path,body,{flag:'wx'})
    try {
      await check(home,path)
    } finally {
      assert.equal(await realpath(path),path);await unlink(path)
      await rmdir(dir);await rmdir(base)
    }
  })
}
const prefs='antigravity-cli/settings.json'
test('known CLI preferences coexist without being modified or copied into the execution policy',async()=>{
  await fixture(prefs,'{}',async(home,path)=>{
    await checkCustomizations(home)
    const text=JSON.stringify({colorScheme:'light',model:'Orchestrator (Neon)',trustedWorkspaces:[home]},null,2)
    await writeFile(path,text);await checkCustomizations(home)
    assert.equal(await readFile(path,'utf8'),text)
    assert.deepEqual(JSON.parse(settings).trustedWorkspaces,[])
    const args=streamArgs('gemini-4-hydrogen-high')
    assert(!args.join(' ').includes(home));assert(!args.join(' ').includes('Orchestrator'))
    assert.equal(args[args.indexOf('--model')+1],'gemini-4-hydrogen-high')
    await writeFile(path,JSON.stringify({colorScheme:'dark',trustedWorkspaces:[]}));await checkCustomizations(home)
  })
})
test('reject malformed, duplicate, oversized and unreviewed settings including changed trust and permissions',async()=>{
  await fixture(prefs,'',async(home,path)=>{
    await checkCustomizations(home)
    for(const raw of ['null','[1]','{','{"model":"a","model":"b"}','{"model":"a","mo\\u0064el":"b"}',
      Buffer.from([0xff]),' '.repeat(16385)+'{}',...[
        {permissions:{allow:['command(*)']}},{trustedWorkspaces:[home,'D:\\']},{trustedWorkspaces:['*']},
        {model:{name:'Neon'}},{model:'--auto'},{colorScheme:false},{useG1Credits:true},{allowNonWorkspaceAccess:true},
        {agentMode:'auto'},{hooks:[]},{unknown:42},{toolPermission:'always-proceed'},
      ].map(v=>JSON.stringify(v))]) {
      await writeFile(path,raw);await assert.rejects(checkCustomizations(home),/检测到自定义/)
    }
  })
})
test('nonempty global and CLI hooks or MCP settings still stop before any launch',async()=>{
  for(const dir of ['config','antigravity-cli']) for(const name of ['hooks.json','mcp_config.json']) {
    await fixture(`${dir}/${name}`,'{}',home=>assert.rejects(checkCustomizations(home),/检测到自定义/))
  }
})
