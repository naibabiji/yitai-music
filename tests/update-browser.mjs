// Receive only the temporary container's test session over a private local socket.
import { chromium } from 'playwright'
import { createServer } from 'node:net'
import { once } from 'node:events'
import assert from 'node:assert/strict'

const server=createServer({allowHalfOpen:true})
server.listen(process.argv[2])
const [socket]=await once(server,'connection')
server.close()
let payload=''
socket.on('data',part=>{payload+=part})
await once(socket,'end')
const {port,cookie}=JSON.parse(payload)
const url='http://127.0.0.1:'+Number(port)
const browser=await chromium.launch({channel:'chrome'})
try {
  const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'})
  const [name,value]=cookie.split('=')
  await page.context().addCookies([{name,value,url,httpOnly:true}])
  await page.route('**/api/checkUpdate',route=>route.fulfill({json:{
    current:'v1.0.1',latest:'v1.0.2',available:true,notes:'本地更新演练'
  }}))
  const button=name=>page.getByRole('button',{name,exact:true})
  await page.goto(url)
  await button('设置').click()
  await button('版本更新').click()
  await button('检查更新').click()
  await button('立即更新').click()
  await button('刷新播放器').waitFor({timeout:120000})
  await button('刷新播放器').click()
  await button('设置').click()
  await button('版本更新').click()
  assert.equal(await page.getByText('v1.0.2',{exact:true}).count(),1)
  socket.end('ok')
} finally {
  await browser.close()
}
