import test from 'node:test'
import assert from 'node:assert/strict'
import {createStatistics} from '../statistics.js'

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
