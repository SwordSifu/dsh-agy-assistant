import test from 'node:test'
import assert from 'node:assert/strict'
import {createStatistics} from '../statistics.js'
import {turn} from '../cli.js'

test('stream failure categories never include raw CLI material',()=>{
  for(const [result,label] of [[null,'缺少最终事件'],[{status:'ERROR',error:'sensitive'},'未返回成功状态'],
    [{status:'SUCCESS',num_turns:2},'轮数异常'],[{status:'SUCCESS',num_turns:1},'缺少回答文本']]){
    const record=createStatistics().begin({},'research',false)
    const t=turn('mock',process.cwd(),'sensitive',undefined,record.stage)
    t.line(JSON.stringify({event:'init',init:{cwd:process.cwd(),model:'mock',permission_mode:'request-review'}}),()=>record.submitted())
    if(result) t.line(JSON.stringify({event:'result',result}))
    assert.throws(()=>t.result());assert.ok(record.diagnostic().includes(label))
    assert.doesNotMatch(record.diagnostic(),/sensitive/)
  }
})

test('bounded summary, eight details, no double finish or persistence',()=>{
  const stats=createStatistics(), session={}
  for(let i=0;i<51;i++) {
    const r=stats.begin(session,'delegate',false)
    r.stage('submit');r.finish(i===0?'取消':'失败');r.finish('成功')
  }
  const report=stats.report(session)
  assert.match(report,/最近 50 次.*成功 0.*失败 50 · 取消 0/)
  assert.equal(report.match(/提交状态未知/g).length,8)
  assert.match(createStatistics().report(session),/暂无/)
})
