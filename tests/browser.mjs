// Local-only smoke tests. Do not print signed URLs, account data or page traces.
import { chromium, firefox, webkit } from 'playwright'
import assert from 'node:assert/strict'

const port = Number(process.env.PLAYER_PORT || 8863)
const user = process.env.NAVIDROME_TEST_USER
const password = process.env.NAVIDROME_TEST_PASSWORD
const seconds = Number(process.argv[3] || 3600)
const continuous = process.argv[2] === 'continuous'
const names = Array.from({ length: 12 }, (_, i) =>
  'Tone ' + String(i + 1).padStart(2, '0') + ' (' + ['mp3','flac','ogg'][i % 3] + ')')
const engine = process.env.TEST_BROWSER || 'chrome'
let stage = '启动浏览器'
let browser

try {
  assert(user && password, '需要配置本机测试账号')
  assert(Number.isInteger(seconds) && seconds > 0)
  assert(['chrome', 'firefox', 'webkit'].includes(engine))
  if (engine === 'chrome') browser = await chromium.launch({ channel: 'chrome' })
  else browser = await (engine === 'firefox' ? firefox : webkit).launch({ executablePath: process.env.TEST_BROWSER_PATH })
  const page = await browser.newPage(process.argv[2] === 'touch' ? {
    isMobile: engine !== 'firefox', hasTouch: true, viewport: {width: 390, height: 844}, deviceScaleFactor: 2
  } : process.argv[2]===undefined ? {serviceWorkers:'block'} : {})
  if (process.argv[2] === undefined) {
    await page.addInitScript(() => {
      const session = navigator.mediaSession
      const register = session.setActionHandler.bind(session)
      session.setActionHandler = (key, callback) => {
        register(key, callback)
        if (key === 'play') window.systemPlay = callback
      }
    })
  }
  page.setDefaultTimeout(10000)
  const button = name => page.getByRole('button', { name, exact: true })
  stage = '本机登录'
  await page.goto('http://127.0.0.1:' + port)
  await page.getByLabel('用户名').fill(user)
  await page.getByLabel('密码').fill(password)
  await button('登录').click()
  stage = '核对 Smoke 专辑和排序'
  await page.locator('.track').first().waitFor()
  assert.deepEqual(await page.locator('.track strong').allTextContents(), names)
  assert((await page.locator('.track .album').allTextContents()).every(album => album === 'Smoke'))
  await page.locator('audio').evaluate(el => { el.volume = 0.01 })
  console.log(engine, browser.version(), 'Smoke × 12')
  if (continuous) await endurance(page)
  else if (process.argv[2] === "catalog") await catalog(page, button)
  else if (process.argv[2] === 'touch') await touch(page, button)
  else if (process.argv[2] === 'lyrics') await lyrics(page, button)
  else if (process.argv[2] === 'daily') await daily(page, button)
  else await recovery(page, button)
} catch (error) {
  console.error('验证失败：' + stage, error.name, error.stack?.match(/browser\.mjs:\d+/g))
  process.exitCode = 1
} finally {
  await browser?.close()
}

async function recovery(page, button) {
  const click = name => button(name).click()
  const audio = page.locator('audio')
  const waitPlaying = n => page.waitForFunction(name => {
    const audio = document.querySelector('audio')
    return document.querySelector('.now strong').textContent === name &&
      audio.readyState >= 3 && !audio.paused && audio.currentTime > 0
  }, names[n-1])
  const stream = '**/rest/stream?*'
  stage = '断网及联网重试'
  await page.getByLabel('播放模式').selectOption('list')
  await click('播放全部')
  await waitPlaying(1)
  stage = '已播放和多段缓冲轨道'
  await page.locator('.rail .buffered').first().waitFor()
  await page.waitForFunction(() => document.querySelector('.played').offsetWidth > 0)
  const ranges = await audio.evaluate(el => {
    const d = el.duration
    Object.defineProperty(el, 'buffered', {configurable:true, value:{
      length:2, start:i=>i ? d*.75 : 0, end:i=>i ? d : d*.5
    }})
    el.dispatchEvent(new Event('progress'))
    return Promise.resolve().then(() => {
      const result = [...document.querySelectorAll('.buffered')].map(s=>[s.style.left,s.style.width])
      delete el.buffered
      el.dispatchEvent(new Event('progress'))
      return result
    })
  })
  assert.deepEqual(ranges,[['0%','50%'],['75%','25%']])
  stage = '断网及联网重试'
  const before = await audio.evaluate(el => el.currentTime)
  await page.context().setOffline(true)
  await page.getByText(/网络已断开/).waitFor()
  await page.waitForFunction(t => document.querySelector('audio').currentTime > t + 0.25, before)
  await click('下一首')
  await button('重试').waitFor()
  await page.context().setOffline(false)
  await click('重试')
  await waitPlaying(2)
  console.log('断网后恢复原曲通过')

  stage = '单曲失效、连续重试和跳过'
  const missing = route => route.fulfill({status:404,body:''})
  await page.route(stream, missing)
  await click('下一首')
  await click('重试')
  await button('重试').waitFor()
  await page.unroute(stream, missing)
  await click('跳过')
  await waitPlaying(4)
  console.log('404 手动重试和跳过通过')

  stage = '模拟已播放片段的音源中断'
  await page.waitForFunction(() => document.querySelector('audio').currentTime > 2)
  const position = await audio.evaluate(el => {
    const previous = el.currentTime
    el.src = '/rest/stream?missing'
    return previous
  })
  await page.route(stream, missing)
  await click('重试')
  await button('重试').waitFor()
  await page.unroute(stream, missing)
  await click('重试')
  await waitPlaying(4)
  const restored = await audio.evaluate(el => el.currentTime)
  assert(restored >= position - .5 && restored < position + 1)
  console.log('重试进度',position.toFixed(2),'→',restored.toFixed(2))

  stage = '慢请求、缓冲提示和队列完整性'
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route(stream, async route => {
    await gate
    await route.continue()
  }, { times: 1 })
  await click('下一首')
  try {
    await page.locator('.buffer-spinner').waitFor()
    assert.equal(await page.locator('.buffered').count(), 0)
    await page.getByText(/正在缓冲/).waitFor()
  } finally {
    release()
  }
  await waitPlaying(5)
  await page.locator('.buffer-spinner').waitFor({state:'hidden'})
  await page.locator('.buffered').first().waitFor()
  await page.locator('.recovery').waitFor({state:'hidden'})
  stage = '快速切歌后过期请求不影响当前曲'
  let finish
  const pending = new Promise(resolve => { finish = resolve })
  await page.route(stream, async route => {
    await pending
    await route.abort()
  }, { times: 1 })
  const request = page.waitForRequest(stream)
  await click('下一首')
  await request
  await click('下一首')
  finish()
  await waitPlaying(7)
  await page.locator('.recovery').waitFor({state:'hidden'})
  await click('查看播放队列')
  assert.deepEqual(await page.locator('.track strong').allTextContents(), names)
  assert.equal(await page.getByLabel('播放模式').inputValue(), 'list')
  console.log('慢请求恢复、快速切歌、队列和播放模式通过')

  stage = '重复的系统播放指令不误报缓冲'
  await page.evaluate(() => window.systemPlay())
  await page.waitForTimeout(4300)
  assert.equal(await page.locator('.recovery').count(), 0)
  await waitPlaying(7)
  console.log('重复播放指令通过')

  stage = '窄屏展开页播放失败恢复'
  await page.setViewportSize({ width:320, height:700 })
  await click('展开播放页')
  await page.route(stream, missing)
  await click('下一首')
  await button('重试').waitFor()
  assert(await page.locator('.recovery').evaluate(el => {
    const box = el.getBoundingClientRect()
    return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
  }))
  await page.unroute(stream, missing)
  await click('重试')
  await waitPlaying(8)
  await click('收起播放页')
  console.log('窄屏展开与重试通过')
}

async function endurance(page) {
  stage = '列表循环自然播放'
  await page.getByLabel('播放模式').selectOption('list')
  await page.evaluate(expected => {
    const audio = document.querySelector('audio')
    const state = window.probe = { start:0, count:0, ends:0, errors:0, maxGap:0, gapStart:0, mismatch:0, lastProgress:0, interruptions:0, hidden:0 }
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) state.hidden++
    })
    audio.addEventListener('timeupdate', () => {
      if (!audio.paused) state.lastProgress = performance.now()
    })
    audio.addEventListener('playing', () => {
      if (state.count !== state.ends) return
      const now = performance.now()
      if (!state.start) state.start = state.lastProgress = now
      if (state.gapStart) state.maxGap = Math.max(state.maxGap, now - state.gapStart)
      if (document.querySelector('.now strong').textContent !== expected[state.count % expected.length]) state.mismatch++
      state.count++
    })
    audio.addEventListener('ended', () => {
      state.ends++
      state.gapStart = performance.now()
    })
    audio.addEventListener('error', () => state.errors++)
    new MutationObserver(() => {
      if (document.querySelector('.recovery')) state.interruptions++
    }).observe(document.querySelector('footer'), {childList:true})
  }, names)
  await page.getByRole('button', { name:'播放全部' }).click()
  await page.waitForFunction(() => window.probe.start > 0)
  let lastReport = -1
  for (;;) {
    await page.waitForTimeout(1000)
    const result = await page.evaluate(() => {
      const p = window.probe
      return {
        seconds: Math.floor((performance.now() - p.start) / 1000),
        changes: p.count - 1, ends: p.ends,
        errors: p.errors, mismatch: p.mismatch, maxGapMs: Math.round(p.maxGap),
        stalledMs: Math.round(performance.now() - p.lastProgress),
        interruptions: p.interruptions, visible: !p.hidden && document.visibilityState === 'visible'
      }
    })
    if (Math.floor(result.seconds / 60) !== lastReport || result.seconds >= seconds) {
      console.log(JSON.stringify(result))
      lastReport = Math.floor(result.seconds / 60)
    }
    assert.equal(result.errors + result.mismatch + result.interruptions, 0)
    assert(result.visible)
    assert(result.stalledMs < 12000)
    if (result.seconds >= seconds) {
      if (seconds >= 100) assert(result.changes >= 10)
      break
    }
  }
}

async function catalog(page, button) {
  const click = name => button(name).click()
  const query = page.getByLabel('搜索曲库')
  await page.route('**/rest/search3', async route => {
    const response = await route.fetch()
    const data = (await response.json())['subsonic-response']
    const songs = data.searchResult3?.song ?? []
    if (songs.length === 12) {
      const byTrack = n => songs.find(song => song.track === n)
      example = [byTrack(8), byTrack(3), byTrack(8)]
    }
    await route.fulfill({ response })
  })
  let example
  const artist = page.locator('.artist').filter({ hasText: 'Yitai Test' })
  const album = page.locator('.record').filter({ hasText: 'Smoke' })
  const tracks = page.locator('.track strong')
  const first = page.locator('.track').first()
  // Advance the page clock past the previous result before changing fixtures.
  const expire=()=>page.evaluate(()=>{
    const now=Date.now
    Date.now=()=>now()+61000
  })
  stage = '首次扫描空库后手动刷新'
  await expire()
  await page.route('**/rest/search3', route => route.fulfill({
    json: { 'subsonic-response': { status: 'ok', searchResult3: {} } }
  }), {times:1})
  await click('我的曲库')
  await click('刷新曲库')
  await first.waitFor()
  assert.deepEqual(await tracks.allTextContents(), names)
  stage = '歌手、专辑、详情和返回'
  await page.setViewportSize({ width: 320, height: 700 })
  await click('播放全部')
  await button('暂停').waitFor()
  const player = await page.locator('audio').elementHandle()
  await click('歌手')
  await artist.click()
  await album.click()
  await first.waitFor()
  assert.deepEqual(await tracks.allTextContents(), names)
  assert(await player.evaluate(el => el === document.querySelector('audio') && !el.paused))
  await click('返回歌手页')
  await album.waitFor()
  await click('返回歌手列表')
  await artist.waitFor()
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  console.log('从歌手进入专辑并返回，播放不中断')

  stage = '分类搜索、空状态和恢复'
  await query.fill('Yitai')
  await click('搜索')
  await artist.waitFor()
  await click('专辑')
  await album.waitFor()
  await query.fill('no-album-192337')
  await click('搜索')
  await page.getByText(/没有找到相关结果/).waitFor()
  await query.fill('')
  await album.waitFor()

  stage = '专辑加载失败后重试'
  await expire()
  await page.route('**/rest/getAlbum', route => route.abort(), { times: 1 })
  await album.click()
  await click('重试加载')
  await first.waitFor()
  assert.deepEqual(await tracks.allTextContents(), names)
  await click('播放全部')
  await button('暂停').waitFor()
  await click('查看播放队列')
  assert.deepEqual(await tracks.allTextContents(), names)
  console.log('分类搜索、失败恢复、整张专辑播放和队列通过')

  stage = '服务器歌单读取'
  await click('我的曲库')
  await first.waitFor()
  const response = page.waitForResponse('**/rest/getPlaylists')
  await click('歌单')
  const actual = (await (await response).json())['subsonic-response']
  assert.equal(actual.status,'ok')
  console.log('歌单读取成功，数量', actual.playlists?.playlist?.length ?? 0)

  stage = '模拟歌单重复项、原顺序和队列'
  await expire()
  const playlist = { id:'demo', name:'Demo Mix', songCount:3 }
  const fixture = data => route => route.fulfill({
    json: { 'subsonic-response': { status:'ok', ...data } }
  })
  await page.route('**/rest/getPlaylists', fixture({playlists:{playlist:[playlist]}}))
  await page.route('**/rest/getPlaylist', fixture({playlist:{...playlist,entry:example}}))
  await query.fill('mix')
  await click('搜索')
  await page.locator('.playlist').filter({hasText:'Demo Mix'}).click()
  await first.waitFor()
  const expected = [names[7],names[2],names[7]]
  assert.deepEqual(await tracks.allTextContents(),expected)
  await click('播放全部')
  await button('暂停').waitFor()
  assert.equal(await page.locator('.row.selected').count(),1)
  await click('下一首')
  await button('暂停').waitFor()
  await click('下一首')
  await button('暂停').waitFor()
  await page.locator('.track').last().locator('.sound').waitFor()
  await click('查看播放队列')
  assert.deepEqual(await tracks.allTextContents(),expected)
  console.log('模拟歌单 08 → 03 → 08 通过')
}

async function touch(page, button) {
  stage = '触控下专辑、展开页、暂停和进度'
  const tap = name => button(name).tap()
  const audio = page.locator('audio')
  const checkWidth = async () => {
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  await checkWidth()
  await tap('专辑')
  await page.locator('.record').first().tap()
  await page.locator('.track').first().tap()
  await button('暂停').waitFor()
  await tap('展开播放页')
  await tap('暂停')
  await button('播放').waitFor()
  const seek = await page.getByLabel('进度').boundingBox()
  await page.touchscreen.tap(seek.x + seek.width / 2,seek.y + seek.height / 2)
  const progress = await audio.evaluate(el=>el.currentTime)
  assert(progress > 3 && progress < 5)
  await tap('播放')
  await button('暂停').waitFor()
  await tap('下一首')
  await page.getByText(names[1],{exact:true}).last().waitFor()
  await tap('查看播放队列')
  await page.getByRole('heading',{name:'播放队列'}).waitFor()
  await checkWidth()
  console.log('触摸播放、进度跳转、切歌、查看队列通过')
  stage = '折叠屏外屏、单手模式与内屏'
  await tap('展开播放页')
  await tap('暂停')
  for (const [width,height] of [[460,504],[460,750],[320,420],[460,365],[940,666],[844,390]]) {
    await page.setViewportSize({width,height})
    const fit=await page.locator('footer').evaluate(el=>{
      const visible=selector=>{
        const box=el.querySelector(selector).getBoundingClientRect()
        return box.height>=14 && box.top>=0 && box.bottom<=innerHeight+1 && box.width>0
      }
      return el.scrollHeight<=el.clientHeight+1 && el.scrollWidth<=el.clientWidth+1 &&
        ['.cover','.info strong','.info small','.controls','.seek','.queue-link','.mode'].every(visible)
    })
    assert(fit,'播放页溢出或信息不可见 '+width+'×'+height)
    if (width===460 && height===504) {
      await tap('调节音量')
      await tap('静音')
      assert(await audio.evaluate(el=>el.muted))
      await tap('取消静音')
      await page.locator('footer .info').tap()
      assert(!await page.locator('.volume-panel').isVisible())
      await tap('点击封面查看歌词')
      await page.locator('section.lyrics').waitFor()
      await tap('封面')
    }
  }
  await tap('播放')
  await button('暂停').waitFor()
  await tap('收起播放页')
  console.log('折叠屏播放页、音量与歌词切换通过')
  stage = '横屏与窄屏操作'
  for (const [width,height] of [[844,390],[320,640]]) {
    await page.setViewportSize({width,height})
    await checkWidth()
    await tap('展开播放页')
    await checkWidth()
    await tap('上一首')
    await tap('收起播放页')
    await tap('下一首')
    await button('暂停').waitFor()
  }
  assert(await audio.evaluate(el=>!el.paused))
  console.log('横竖屏切换和 320 像素宽触摸控制通过')
}

async function lyrics(page, button) {
  stage = '无歌词和接口失败'
  const click = name => button(name).click()
  await page.setViewportSize({width:375,height:760})
  await click('播放全部')
  await button('暂停').waitFor()
  await click('展开播放页')
  const art=page.locator('footer .cover')
  await page.evaluate(()=>{window.originalAudio=document.querySelector('audio')})
  await art.click()
  await button('封面').waitFor()
  assert(await art.evaluate(el=>getComputedStyle(el).filter.includes('blur')&&getComputedStyle(el).pointerEvents==='none'))
  assert(await page.evaluate(()=>window.originalAudio===document.querySelector('audio')&&!window.originalAudio.paused))
  await click('封面')
  await button('点击封面查看歌词').waitFor()
  await click('歌词')
  await page.getByText('暂无歌词').waitFor()
  const path = '**/rest/getLyricsBySongId'
  await page.route(path,route=>route.abort(),{times:1})
  await click('下一首')
  await button('重新加载歌词').waitFor()
  assert(await page.locator('audio').evaluate(el=>!el.paused))
  await click('暂停')

  stage = '同步歌词定位、滚动与恢复跟随'
  const line = Array.from({length:32},(_,i)=>({ start:i*250, value:'试音第'+(i+1)+'行' }))
  const respond = (route,version) => route.fulfill({ json:{
    'subsonic-response':{status:'ok',lyricsList:{structuredLyrics:[version]}}
  }})
  await page.route(path,route=>respond(route,{synced:true,line}),{times:1})
  await click('重新加载歌词')
  const box = page.locator('.verses')
  await box.locator('button').first().waitFor()
  assert(await box.evaluate(el=>getComputedStyle(el).scrollbarWidth==='none'&&el.scrollHeight>el.clientHeight))
  await box.locator('button').nth(16).click()
  await page.waitForFunction(()=>document.querySelector('.verses [aria-current=true]')?.textContent==='试音第17行')
  assert.equal(await page.locator('audio').evaluate(el=>el.currentTime),4)
  assert(await box.evaluate(el=>el.scrollTop>0 && el.scrollHeight>el.clientHeight))
  await box.dispatchEvent('wheel')
  await click('回到当前行')
  await button('回到当前行').waitFor({state:'hidden'})

  stage = '快速切歌不显示旧歌词'
  const gate = Promise.withResolvers()
  const started = page.waitForRequest(path)
  let first = true
  await page.route(path,async route=>{
    if (first) {
      first = false
      await gate.promise
      await respond(route,{synced:false,line:[{value:'旧歌词'}]})
    } else {
      await respond(route,{synced:false,line:[{value:'纯文本歌词'}]})
    }
  })
  await click('下一首')
  const oldRequest = await started
  await click('下一首')
  await page.getByText('纯文本歌词').waitFor()
  const delivered = page.waitForEvent('requestfinished', req => req === oldRequest)
  gate.resolve()
  await delivered
  await page.waitForLoadState('networkidle')
  assert.equal(await box.innerText(),'纯文本歌词')
  await click('封面')
  await page.locator('footer .cover').waitFor()
  console.log('空歌词、请求失败、定位、滚动、快速切歌与封面切换通过')
}

async function daily(page,button) {
  const click = name => button(name).click()
  const label = name => page.getByLabel(name,{exact:true})
  const audio = page.locator('audio')
  stage = '窄屏设置和播放速度'
  await page.setViewportSize({width:320,height:640})
  await click('设置')
  const dialog = page.locator('dialog')
  assert(await dialog.evaluate(el=>el.scrollWidth===el.clientWidth))
  await label('播放方式').selectOption('shuffle')
  await label('播放速度').selectOption('1.5')
  await label('歌词字号').selectOption('140')
  await label('紧凑歌曲列表').check()
  await click('完成')
  assert.equal(await label('播放模式').inputValue(),'shuffle')
  await page.locator('.compact .track').first().click()
  await button('暂停').waitFor()
  assert.equal(await audio.evaluate(el=>el.playbackRate),1.5)
  stage = '随机插播和键盘'
  await button('下一首播放').nth(7).click()
  assert.equal(await page.locator('.now strong').innerText(),names[0])
  await click('下一首')
  await button('暂停').waitFor()
  assert.equal(await page.locator('.now strong').innerText(),names[7])
  assert.equal(await audio.evaluate(el=>el.playbackRate),1.5)
  assert(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth))
  await label('搜索曲库').press('Space')
  assert(!await audio.evaluate(el=>el.paused))
  await page.evaluate(()=>document.activeElement.blur())
  await page.keyboard.press('Space')
  await button('播放').waitFor()
  await page.keyboard.press('ArrowRight')
  assert(await audio.evaluate(el=>el.currentTime>=5))
  await page.keyboard.press('Shift+ArrowLeft')
  await button('暂停').waitFor()
  assert.equal(await page.locator('.now strong').innerText(),names[0])
  stage = '播完这首与恢复默认'
  await click('设置')
  await label('定时停止').selectOption('-1')
  await click('完成')
  await audio.evaluate(el=>{el.currentTime=el.duration-0.25})
  await page.waitForFunction(()=>document.querySelector('audio').ended)
  await button('播放').waitFor()
  assert.equal(await page.locator('.now strong').innerText(),names[0])
  await click('设置')
  assert.equal(await label('定时停止').inputValue(),'0')
  await click('恢复默认设置')
  await click('完成')
  assert.equal(await label('播放模式').inputValue(),'order')
  assert.equal(await audio.evaluate(el=>el.defaultPlaybackRate),1)
  stage = '定时到点暂停'
  await click('播放')
  await button('暂停').waitFor()
  await page.clock.install()
  await click('设置')
  await label('定时停止').selectOption('15')
  await click('完成')
  await page.clock.fastForward(901000)
  await button('播放').waitFor()
  assert(await audio.evaluate(el=>el.paused))
  console.log('设置、随机插播、快捷键、播完停止、倒计时和重置通过')
}
