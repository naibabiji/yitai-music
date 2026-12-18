import test from 'node:test'
import assert from 'node:assert/strict'
import {LXBudget, LXLimitError, limitedText, scriptLimit} from '../.test-build/lxLimits.js'

test('LX budgets apply independently per worker and across responses',async()=>{
  const budget=new LXBudget()
  for(let n=0;n<32;n++) budget.start(0)
  assert.throws(()=>budget.start(0),LXLimitError)
  assert.throws(()=>new LXBudget().start(6),LXLimitError)
  budget.consume(8<<20)
  await assert.rejects(limitedText(new Response('a'),budget),LXLimitError)
  assert.equal(await limitedText(new Response('歌'),new LXBudget()),'歌')
})
test('LX script and response streams stop at byte limits',async()=>{
  let cancelled=false
  const response=new Response(new ReadableStream({
    pull(c){c.enqueue(new Uint8Array(1024*1024))},
    cancel(){cancelled=true}
  }))
  await assert.rejects(limitedText(response,new LXBudget()),LXLimitError)
  assert.ok(cancelled)
  await assert.rejects(limitedText(new Response(new Uint8Array(scriptLimit+1))),LXLimitError)
  await assert.rejects(limitedText(new Response('a',{headers:{'Content-Length':scriptLimit+1}})),LXLimitError)
})
