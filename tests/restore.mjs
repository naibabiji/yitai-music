// Standalone rehearsal. All Compose operations target fresh temporary projects.
import { verifyCache } from './cache.mjs'
import { accounts } from './accounts.mjs'
import { sharedEntry } from './shared-entry.mjs'
import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, existsSync, readFileSync, appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

const root = mkdtempSync(join(tmpdir(), 'music-restore-'))
const password = randomUUID()
const copies = []
const testOnline=process.argv[2]==='--online-setting'
const limited=process.argv[2]==='--permissions'
const shared = process.argv[2] === '--shared'
const caching=process.argv[2]==='--cache'
const playback = process.argv[2] === '--playback'
const catalog=process.argv[2]==='--catalog'
const smoke = catalog || playback || process.argv[2] === '--lyrics'
const large = shared || process.argv[2] === '--large'
const run = (cmd, args, cwd = process.cwd(), env = process.env) =>
  execFileSync(cmd, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()

function instance(path, entry) {
  const env = { ...process.env }
  for (const key of ['COMPOSE_PROJECT_NAME','COMPOSE_FILE','PLAYER_PORT','NAVIDROME_PORT','YITAI_MUSIC_DIR','YITAI_RESTART','PLAYER_ALIAS','PROXY_NETWORK']) delete env[key]
  const settings = readFileSync(join(path,'.env'),'utf8')
  assert.match((limited||testOnline)?settings.replace('ONLINE_MUSIC_ENABLED=true\n',''):settings,/^COMPOSE_PROJECT_NAME=music-[a-f0-9-]+\nCOMPOSE_FILE=compose.yaml\nNAVIDROME_PORT=0\nPLAYER_PORT=0\n(?:YITAI_RESTART=unless-stopped\n)?$/)
  if (entry) writeFileSync(join(path,'.env'), settings.replace('COMPOSE_FILE=compose.yaml\n','') +
    Object.entries(entry.env).map(([k,v])=>k+'='+v+'\n').join(''))
  if(limited&&!settings.includes('ONLINE_MUSIC_ENABLED=')) appendFileSync(join(path,'.env'),'ONLINE_MUSIC_ENABLED=true\n')
  const manage = (...args) => run('bash',['manage.sh',...args],path,env)
  const compose = (...args) => run('docker', ['compose', '--profile', 'player', ...args], path, env)
  const url = (service, port) => {
    const address = compose('port', service, String(port))
    assert.match(address, /^127\.0\.0\.1:\d+$/)
    return 'http://' + address
  }
  copies.push(compose)
  manage('start')
  return {
    compose, entry, manage, hasAPI:existsSync(join(path,"player-api")),
    html:readFileSync(join(path,"dist/index.html"),"utf8"),
    original: () => url('navidrome', 4533),
    player: () => url('player', 8080),
  }
}

async function ready(copy) {
  const base = copy.player()
  for (let n = 0; n < 40; n++) {
    try {
      const result = await fetch(base + (copy.hasAPI ? '/api/health' : '/rest/ping.view?f=json'), {signal:AbortSignal.timeout(1000)})
      if (result.ok) {
        const body=await result.json()
        if(copy.hasAPI ? body===true : body['subsonic-response']) return
      }
    } catch { /* Wait until the same-origin proxy can reach the service. */ }
    await delay(500)
  }
  throw Error('服务启动超时')
}

function generateTrack(path) {
  const dir = join(path,'music')
  run('docker', ['run','--rm','--network=none','--user',process.getuid()+':'+process.getgid(),
    '-v',dir+':/samples','--entrypoint','ffmpeg','deluan/navidrome:0.65.0',
    '-loglevel','error','-nostdin','-f','lavfi','-i','anoisesrc=duration=600:amplitude=0.03:seed=42',
    '-sample_fmt','s16','-metadata','title=Seek Test','/samples/seek.flac'])
  return statSync(join(dir,'seek.flac')).size
}

async function verifySeek(page, size) {
  const session = await page.context().newCDPSession(page)
  await session.send('Network.enable')
  await session.send('Network.emulateNetworkConditions', {
    offline:false, latency:50, downloadThroughput:512*1024, uploadThroughput:512*1024
  })
  const ranges = []
  page.on('response', res => {
    if (new URL(res.url()).pathname !== '/rest/stream' || res.status() !== 206) return
    const parts = /^bytes (\d+)-\d+\/(\d+)$/.exec(res.headers()['content-range'])
    if (parts && Number(parts[2]) === size) ranges.push(Number(parts[1]))
  })
  await page.locator('.track').filter({hasText:'Seek Test'}).click()
  await page.waitForFunction(() => {
    const audio = document.querySelector('audio')
    return audio.duration === 600 && audio.currentTime > 0.25
  })
  await page.waitForFunction(() => {
    const audio = document.querySelector('audio')
    const bars = document.querySelectorAll('.rail .buffered')
    return bars.length > 0 && bars.length === audio.buffered.length &&
      audio.buffered.end(0) < audio.duration && [...bars].every((bar,i) => {
        const start = audio.buffered.start(i), end = audio.buffered.end(i)
        return Math.abs(parseFloat(bar.style.left) - start / audio.duration * 100) < .01 &&
          Math.abs(parseFloat(bar.style.width) - (end-start) / audio.duration * 100) < .01
      })
  })
  console.log('限速缓冲区间与浏览器一致')
  for (const target of [540, 90]) {
    await page.getByLabel('进度',{exact:true}).evaluate((slider,seconds) => {
      slider.value = String(seconds)
      slider.dispatchEvent(new Event('input',{bubbles:true}))
    },target)
    await page.waitForFunction(seconds => {
      const audio = document.querySelector('audio')
      return !audio.paused && !audio.seeking && audio.currentTime > seconds + 0.5 && audio.currentTime < seconds + 3
    },target).catch(async error=>{
      console.log('定位失败',target,'206 起点',ranges,await page.locator('audio').evaluate(el=>({
        time:el.currentTime,seeking:el.seeking,paused:el.paused,error:el.error?.code,ready:el.readyState
      })))
      throw error
    })
    console.log('定位并继续播放',target,'秒')
  }
  console.log('文件字节数',size,'206 起点',ranges)
  assert(ranges.some(n=>n>size*0.8))
  assert(ranges.some(n=>n>size*0.1 && n<size*0.2))
}

function snapshot(copy, phase) {
  const ids = copy.compose('ps','-q').split('\n')
  assert.equal(ids.length,3)
  console.log(phase,run('docker',['stats','--no-stream','--format','{{.Name}} {{.CPUPerc}} {{.MemUsage}}',...ids]))
}

async function verify(browser, copy, create, size, toggle=false) {
  await ready(copy)
  const page = await browser.newPage()
  page.setDefaultTimeout(12000)
  const click = name => page.getByRole('button', { name, exact: true }).click()
  try {
    if (create) {
      await page.goto(copy.original() + '/')
      const fields = page.getByRole('textbox')
      await fields.nth(0).fill('rehearsal')
      await fields.nth(1).fill(password)
      await fields.nth(2).fill(password)
      await click('Create Admin')
      await page.waitForURL('**/#/album/**')
    }
    if (copy.entry) await copy.entry.check(true)
    const response = await page.goto((copy.entry?.url ?? copy.player()) + '/')
    assert.equal(await response.text(),copy.html)
    await page.getByLabel('用户名').fill('rehearsal')
    await page.getByLabel('密码').fill(password)
    await click('登录')
    await page.getByRole('button',{name:(limited||testOnline)?'曲库首页':'我的曲库'}).waitFor()
    // New installations can accept logins before the initial library scan ends.
    const expected=smoke?12:2
    for (let n=0;n<20;n++) {
      await delay(500)
      const count=await page.locator('.track').count()
      if(count>=expected)break
      if (await page.getByRole('button',{name:'刷新曲库'}).isVisible()) await click('刷新曲库')
      else if(count>0)await click((limited||testOnline)?'曲库首页':'我的曲库')
    }
    await page.locator('.track').nth(expected-1).waitFor()
    assert.equal(await page.locator('.track').count(), expected)
    console.log('曲库已载入', await page.locator('.track').count())
    const row = page.locator('.row').filter({hasText:'Tone 01'})
    if (create) await row.getByRole('button', {name:'加入我喜欢'}).click()
    await row.locator('.favorite[aria-pressed="true"]').waitFor()
    console.log('收藏状态已同步')
    await page.locator('audio').evaluate(el => { el.volume = 0.01 })
    await row.locator('.track').click()
    await page.waitForFunction(() => document.querySelector('audio').currentTime > 0.25)
    if(toggle){
      await click('设置')
      const control=page.getByRole('switch',{name:'在线音乐'})
      assert.equal(await control.getAttribute('aria-checked'),'true')
      await control.click()
      await page.locator('.mode-switch').waitFor({state:'detached'})
      assert.equal((await fetch(copy.player()+'/online/')).status,404)
      await control.click()
      await page.locator('.mode-switch').waitFor({state:'attached'})
      assert.equal((await fetch(copy.player()+'/online/')).status,200)
      await control.click()
      await page.locator('.mode-switch').waitFor({state:'detached'})
      console.log('管理员关闭、开启、再次关闭及网关同步通过')
    }
    if (size) await verifySeek(page,size)
    if (copy.entry && create) {
      snapshot(copy,'限速播放中')
      assert(await page.locator('audio').evaluate(el=>!el.paused && el.currentTime>90.5))
      await copy.entry.check(true)
    }
    console.log(create ? '新实例建库、收藏、播放通过' : '已验证原账号、两首歌曲、收藏和播放')
  } finally {
    await page.close()
  }
}

let browser
try {
  const archivePath=process.env.TEST_PACKAGE
  const release = archivePath ? mkdtempSync(join(root,'yitai-music.')) :
    run('bash', ['scripts/prepare-local.sh'], process.cwd(), {...process.env,TMPDIR:root})
  if(archivePath){
    const digest=readFileSync(archivePath+'.sha256','utf8').split(/\s+/)[0]
    assert.equal(createHash('sha256').update(readFileSync(archivePath)).digest('hex'),digest)
    run('tar',['-xzf',archivePath,'-C',release])
    run('sha256sum',['-c','--quiet','SHA256SUMS'],release)
    assert(existsSync(join(release,'THIRD_PARTY_NOTICES.txt')))
  }
  assert(release.startsWith(root + '/yitai-music.'))
  assert.deepEqual(readFileSync(join(release,'LICENSE')),readFileSync('LICENSE'))
  for (const file of ['data', 'music', 'sessions', '.env', '.env.lan', '.git', 'node_modules']) assert(!existsSync(join(release,file)))
  const path = join(root,'installed')
  const prepare = (...args) => run('bash',['manage.sh',...args],release)
  const previous = process.env.TEST_PREVIOUS_RELEASE
  if (previous) {
    run('bash',['manage.sh','install',path],previous)
  } else {
    prepare('install',path)
    // Distinguish the old package from the candidate without a second build.
    writeFileSync(join(path,'BUILD_ID'),'fixture-old\n')
    const manifest = join(path,'SHA256SUMS')
    writeFileSync(manifest,readFileSync(manifest,'utf8').replace(/^.*  BUILD_ID$/m,run('sha256sum',['BUILD_ID'],path)))
  }
  const oldId = readFileSync(join(path,'BUILD_ID'),'utf8')
  const newId = readFileSync(join(release,'BUILD_ID'),'utf8')
  assert.notEqual(oldId,newId)
  console.log('升级前后构建标识',oldId.trim(),newId.trim())
  // The user may have moved the original Smoke samples in the file manager.
  const samples=large?['01.mp3']:['01.mp3','02.flac']
  if(smoke)for(let n=3;n<=12;n++)samples.push(String(n).padStart(2,'0')+'.'+['ogg','mp3','flac'][n%3])
  if(process.argv[2]==='--accounts')samples.push('03.ogg','04.mp3')
  const sampleDir=caching ? join(path,'music','Smoke') : join(path,'music')
  if(caching) mkdirSync(sampleDir)
  for (const file of samples) {
    const n=Number(file.slice(0,2))
    const dir=limited?join(sampleDir,n===1?'Demo/Disc':'Demo2'):smoke||n<=2?sampleDir:root
    if(limited)mkdirSync(dir,{recursive:true})
    run('docker',['run','--rm','--network=none','--user',process.getuid()+':'+process.getgid(),
      '-v',dir+':/samples','--entrypoint','ffmpeg','deluan/navidrome:0.65.0',
      '-loglevel','error','-nostdin','-f','lavfi','-i',caching && n===2?'anoisesrc=duration=8:amplitude=0.03:seed=42':'sine=frequency='+(220+20*n)+':duration=8',
      '-metadata','artist=Yitai Test','-metadata','album=Smoke','-metadata','track='+n,
      '-metadata','title=Tone '+file.slice(0,2)+' ('+file.slice(3)+')',
      ...(dir===root&&n===3?['-metadata','lyrics=内嵌测试句']:[]),'/samples/'+file])
  }
  if(caching){
    writeFileSync(join(sampleDir,'01.lrc'),'[00:00.00]缓存歌词验证')
    cpSync('public/icon-192.png',join(sampleDir,'cover.png'))
  }
  const size = large ? generateTrack(path) : 0
  const entry = shared ? sharedEntry(root,'edge-' + randomUUID().slice(0,12),path,copies) : undefined
  browser = await chromium.launch({channel:'chrome', args:entry?.args})
  if(testOnline)appendFileSync(join(path,'.env'),'ONLINE_MUSIC_ENABLED=true\n')
  const source = instance(path, entry)
  if (entry) {
    entry.checkMembers(source)
    snapshot(source,'启动后')
  }
  await verify(browser, source, true, entry ? size : 0)
  if(limited){
    const {permissions}=await import('./permissions.mjs')
    const checkRestored=await permissions(browser,source.player(),password)
    const backup=join(root,'permission-backup')
    source.manage('backup',backup)
    const restored=join(root,'permission-restore')
    prepare('restore',backup,restored)
    assert.deepEqual(readFileSync(join(path,'data/yitai-access/users.json')),readFileSync(join(restored,'data/yitai-access/users.json')))
    const copy=instance(restored)
    await ready(copy)
    await checkRestored(copy.player())
    console.log('目录权限随备份恢复并重新登录通过')
  }else if(caching){
    await verifyCache(browser,source.player(),password,sampleDir)
  } else if(smoke || process.argv[2]==='--desktop'){
    const desktop=process.argv[2]==='--desktop'
    const suites=catalog ? [['catalog']] : desktop ? [[]] : playback ? [[],['touch'],['daily']] : [['lyrics']]
    const script=desktop?'tests/desktop.mjs':'tests/browser.mjs'
    for(const args of suites) console.log(run('node',[script,...args],process.cwd(),{
      ...process.env,NAVIDROME_TEST_USER:'rehearsal',NAVIDROME_TEST_PASSWORD:password,PLAYER_PORT:new URL(source.player()).port
    }))
    if(catalog){
      const dir=join(sampleDir,'Bulk','Disc')
      mkdirSync(dir,{recursive:true})
      mkdirSync(join(sampleDir,'Destination'))
      for(let i=0;i<193;i++)cpSync(join(sampleDir,'01.mp3'),join(dir,i+'.mp3'))
      writeFileSync(join(dir,'cover.jpg'),'demo')
      const {verifyLibrary}=await import('./full-library.mjs')
      await verifyLibrary(browser,source.player(),password,sampleDir)
    }
  } else if (process.argv[2]==='--accounts') {
    await accounts(browser,source.player(),password,root)
  } else {
  const archive = join(root,'backup')
  source.manage('backup',archive)
  assert(!run('tar',['-tf',join(archive,'runtime.tar')]).includes('./sessions/'))
  await ready(source)
  await entry?.check(true)
  const restored = join(root,'restore')
  prepare('restore',archive,restored)
  assert.equal(readFileSync(join(restored,'BUILD_ID'),'utf8'),oldId)
  const copy = instance(restored)
  entry?.checkMembers(source,copy)
  assert.notEqual(copy.player(), source.player())
  assert.notEqual(copy.original(), source.original())
  await verify(browser, copy, false, size)
  source.manage('stop')
  await entry?.check(false)
  const candidate = join(root,'upgrade')
  prepare('upgrade',archive,candidate)
  assert.equal(readFileSync(join(candidate,'BUILD_ID'),'utf8'),readFileSync(join(release,'BUILD_ID'),'utf8'))
  const upgraded = instance(candidate)
  await verify(browser,upgraded,false,0,testOnline)
  if(testOnline){
    upgraded.manage('restart')
    await ready(upgraded)
    assert.equal((await fetch(upgraded.player()+'/online/')).status,404)
    console.log('重启后网页设置优先于旧环境配置')
  }
  upgraded.manage('stop')
  source.manage('start')
  await verify(browser, source, false)
  assert.equal(source.manage('status').split('\n')[0],oldId.trim())
  const checksum=readFileSync(join(archive,'SHA256SUMS'))
  writeFileSync(join(archive,'SHA256SUMS'),run('sha256sum',['/dev/null'])+'\n')
  assert.throws(()=>execFileSync('bash',['manage.sh','restore',archive,join(root,'missing-checksum')],{cwd:release,stdio:'pipe'}))
  assert(!existsSync(join(root,'missing-checksum')))
  writeFileSync(join(archive,'SHA256SUMS'),checksum)
  appendFileSync(join(archive,'runtime.tar'),'broken')
  assert.throws(()=>execFileSync('bash',['manage.sh','restore',archive,join(root,'broken')],{cwd:release,stdio:'pipe'}),error=>error.stdout.toString().includes('runtime.tar'))
  assert(!existsSync(join(root,'broken')))
  console.log('新版试运行、原版回退与损坏备份拦截通过')
  if (entry) snapshot(source,'关闭播放页后')
  console.log('独立实例并存、备份恢复演练通过')
  }
} catch (error) {
  if(catalog)console.error(error.name,error.stack?.match(/full-library.mjs:\d+/g))
  if(limited) console.error(error.stack?.match(/permissions\.mjs:\d+/g))
  if(caching) console.error(error.stack?.match(/cache\.mjs:\d+/g))
  console.error('演练失败',error.name,error.stack?.match(/restore\.mjs:\d+/)?.[0] ?? '')
  process.exitCode = 1
} finally {
  await browser?.close()
  let cleaned = true
  for (const compose of copies.reverse()) {
    try { compose('down') } catch { cleaned = false }
  }
  if (cleaned) rmSync(root, {recursive:true})
  else {
    console.error('临时目录保留以便排查',root)
    process.exitCode = 1
  }
}
