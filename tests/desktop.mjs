// Keep Chrome's web app registration, shortcuts and profile in a disposable home.
import { chromium } from 'playwright'
import { mkdtemp, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const root = await mkdtemp(join(tmpdir(), 'yitai-desktop-'))
const url = 'http://127.0.0.1:' + Number(process.env.PLAYER_PORT || 8863) + '/'
const manifestId = url
const user = process.env.NAVIDROME_TEST_USER
const password = process.env.NAVIDROME_TEST_PASSWORD
const env = {
  HOME:root, XDG_CONFIG_HOME:join(root,'config'), XDG_DATA_HOME:join(root,'data'),
  XDG_CACHE_HOME:join(root,'cache'), PATH:process.env.PATH, LANG:'C.UTF-8'
}
let ctx, session, installed = false
let stage = '启动临时 Chrome'
async function launchChrome() {
  ctx = await chromium.launchPersistentContext(join(root, 'profile'), {channel:'chrome', env, viewport:null})
  ctx.setDefaultTimeout(12000)
  const page = ctx.pages()[0]
  session = await ctx.newCDPSession(page)
  return page
}

try {
  assert(user && password)
  await mkdir(join(root, 'Desktop'))
  const page = await launchChrome()
  await page.goto(url)
  stage = '检查清单'
  const check = await session.send('Page.getAppManifest')
  assert.equal(check.errors.length,0)
  const manifest=JSON.parse(check.data)
  assert.equal(manifest.display,'standalone')
  assert.equal(manifest.name,'一台音乐')
  const icons=await page.evaluate(async icons=>{
    const paths=[...icons.map(i=>i.src),...Array.from(document.querySelectorAll('link[rel*=icon]'),i=>i.href)]
    return Promise.all(paths.map(async path=>{
      const icon=new Image()
      icon.src=path
      await icon.decode()
      return [icon.naturalWidth,icon.naturalHeight]
    }))
  },manifest.icons)
  assert.deepEqual(icons,[[192,192],[512,512],[512,512],[512,512],[180,180]])
  await page.locator('.login .brand img').evaluate(el=>el.decode())
  console.log(ctx.browser().version(), '清单解析通过')
  stage = '安装'
  await session.send('PWA.install',{manifestId,installUrlOrBundleUrl:url})
  installed = true
  // Chrome can default to opening the installed app in a tab.
  await session.send('PWA.changeAppUserSettings',{manifestId,displayMode:'standalone'})
  console.log('安装通过')
  for (let i=0; i<2; i++) {
    if (i) {
      stage = '重启临时 Chrome'
      await ctx.close()
      await launchChrome()
    }
    stage = '独立窗口启动 ' + (i+1)
    const [win] = await Promise.all([ctx.waitForEvent('page'),session.send('PWA.launch',{manifestId})])
    if (i) await win.locator('.track').first().waitFor()
    else await win.getByLabel('用户名').waitFor()
    assert.equal(win.url(),url)
    if (!i) assert.equal(await win.getByLabel('密码').inputValue(),'')
    assert(await win.evaluate(()=>matchMedia('(display-mode: standalone)').matches))
    console.log(stage, '通过')
    if (!i) {
      stage = '登录播放'
      await win.getByLabel('用户名').fill(user)
      await win.getByLabel('密码').fill(password)
      await win.getByRole('button',{name:'登录'}).click()
      await win.locator('.track').first().waitFor()
      await win.locator('audio').evaluate(el=>{el.volume=0.01})
      await win.locator('.track').first().click()
      await win.waitForFunction(()=>document.querySelector('audio')?.currentTime>1)
      await win.locator('header .brand img').evaluate(el=>el.decode())
      const artwork=await win.evaluate(()=>navigator.mediaSession?.metadata?.artwork[0]?.src)
      assert.equal(new URL(artwork).pathname,'/icon-512.png')
      console.log('独立窗口播放和系统媒体图标通过')
    }
    if (i) {
      await win.getByRole('button',{name:'退出登录'}).click()
      await win.getByLabel('用户名').waitFor()
      console.log('重启后保持登录与退出通过')
    }
    await win.close()
  }
} catch (e) {
  console.error(stage, e.name)
  process.exitCode = 1
} finally {
  if (installed) await session.send('PWA.uninstall',{manifestId}).catch(()=>{process.exitCode=1})
  await ctx?.close()
  await rm(root,{recursive:true,force:true,maxRetries:3})
}
