import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activeLine, prepareLyrics, rankMatches, previewLyrics } from '../.test-build/lyrics.js'

test('从多份歌词中优先选择带时间轴的版本', () => {
  const lines = prepareLyrics([
    { synced:false, line:[{value:'介绍'}] },
    { synced:true, line:[{value:'乙',start:2000},{value:'甲',start:0}] }
  ])
  assert.deepEqual(lines.map(item=>item.value),['甲','乙'])
  assert.equal(activeLine(lines,1.99),0)
  assert.equal(activeLine(lines,2),1)
  assert.equal(activeLine(lines,0),0)
})

test('相同时间的多行同时显示，并支持时间偏移', () => {
  const lines = prepareLyrics([{synced:true,offset:100,line:[
    {start:1000,value:'第一行'},{start:1000,value:'第二行'}
  ]}])
  assert.deepEqual(lines,[{start:900,value:'第一行\n第二行'}])
  assert.equal(activeLine(lines,0),-1)
  assert.equal(activeLine(lines,0.9),0)
})

test('纯文本、时间数据不完整和空歌词不会生成跳转', () => {
  const lines = prepareLyrics([{synced:true,line:[{start:0,value:'甲'},{value:'乙'}]}])
  assert.equal(activeLine(lines,5),-1)
  assert.equal(lines.length,2)
  assert.deepEqual(prepareLyrics([{synced:false,line:[{value:' '}]}]),[])
  assert.deepEqual(prepareLyrics([]),[])
})

test('在线候选忽略空歌词，优先接近的时长和同步版本',()=>{
 const item={trackName:'试音',artistName:'合成',duration:8}
 const synced={...item,syncedLyrics:'[00:01.00]测试'}
 const plain={...item,plainLyrics:'纯文本'}
 const far={...synced,duration:20}
 assert.deepEqual(rankMatches([item,far,plain,synced],8),[synced,plain,far])
 assert.deepEqual(previewLyrics('[ar:合成]\n[00:01.25][00:03.00]一句'),[{start:1250,value:'一句'},{start:3000,value:'一句'}])
 assert.deepEqual(previewLyrics('两\n行'),[{value:'两'},{value:'行'}])
})
