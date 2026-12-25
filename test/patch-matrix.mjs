// Independent expected bytes: do not replay the proposed edits to derive them.
export function matrix() {
  const limit={name:'8 targets and 16 operations',inputs:{},changes:[],expected:{}}
  for(let id=1;id<=8;id++) {
    const name=`src/m${id}.js`, eol=(id-1)%4<2?'\n':'\r\n'
    const text=values=>values.map((v,i)=>`export const ${'abcd'[i]}${id} = ${v};`).join(eol)+(id%2?eol:'')
    limit.inputs[name]=text([1,2,3,4])
    limit.expected[name]=text(id<=4?[10,2,3,40]:[1,20,30,4])
    const edits=(id<=4?[1,4]:[2,3]).map(start=>{
      const prefix=`export const ${'abcd'[start-1]}${id} = `
      return {start,before:[`${prefix}${start};`],after:[`${prefix}${start}0;`]}
    })
    limit.changes.push({id,edits})
  }
  return [limit,{
    name:'cross-file rename, Chinese content, untouched input and new file',
    inputs:{
      'src/calc.js':'// 订单计算模块\nexport function calcTotal(items) {\n  return items.reduce((sum, x) => sum + x.price, 0);\n}\n',
      'src/order.js':"import { calcTotal } from './calc.js';\r\nexport function summary(items) {\r\n  const total = calcTotal(items);\r\n  return '合计：' + total + '元';\r\n}\r\n",
      'src/constants.js':'export const CURRENCY = "CNY";\nexport const LABEL = "人民币";',
      'src/report.js':"import { calcTotal } from './calc.js';\r\nexport const emptyTotal = calcTotal([]);",
    },
    changes:[
      {id:1,edits:[{start:2,before:['export function calcTotal(items) {','  return items.reduce((sum, x) => sum + x.price, 0);'],
        after:['export function computeOrderTotal(items, discount = 0) {','  const subtotal = items.reduce((sum, x) => sum + x.price, 0);','  return Math.max(0, subtotal - discount);']}]},
      {id:2,edits:[
        {start:1,before:["import { calcTotal } from './calc.js';"],after:["import { computeOrderTotal } from './calc.js';"]},
        {start:3,before:['  const total = calcTotal(items);',"  return '合计：' + total + '元';"],after:["  return '合计：' + computeOrderTotal(items) + '元';"]},
      ]},
      {id:4,edits:[{start:1,before:["import { calcTotal } from './calc.js';",'export const emptyTotal = calcTotal([]);'],
        after:["import { computeOrderTotal } from './calc.js';",'export const emptyTotal = computeOrderTotal([]);']}]},
      {id:5,lines:['# 变更说明','- 将 calcTotal 重命名为 computeOrderTotal 并支持折扣参数']},
    ],
    expected:{
      'src/calc.js':'// 订单计算模块\nexport function computeOrderTotal(items, discount = 0) {\n  const subtotal = items.reduce((sum, x) => sum + x.price, 0);\n  return Math.max(0, subtotal - discount);\n}\n',
      'src/order.js':"import { computeOrderTotal } from './calc.js';\r\nexport function summary(items) {\r\n  return '合计：' + computeOrderTotal(items) + '元';\r\n}\r\n",
      'src/constants.js':'export const CURRENCY = "CNY";\nexport const LABEL = "人民币";',
      'src/report.js':"import { computeOrderTotal } from './calc.js';\r\nexport const emptyTotal = computeOrderTotal([]);",
      'docs/changelog-zh.md':'# 变更说明\n- 将 calcTotal 重命名为 computeOrderTotal 并支持折扣参数\n',
    },
  }]
}
