export class LoginRequired extends Error {}
const sample = '/netcheck/sample.wav'
const now = () => performance.now()
const elapsed = (start:number) => Math.max(1, Math.round(now()-start))
const fresh = (path:string) => path+'?check='+Date.now()
type Level = 0|1|2
type Row = {name:string, level:Level, text:string, detail:string, speed?:number}

async function probe(name:string, offset?:number):Promise<Row & {status:number}> {
  const controller = new AbortController()
  const timer = setTimeout(()=>controller.abort(),15000)
  const start = now()
  let status=0, bytes=0, first=0, edge='', error=''
  const size = offset===0 ? 262144 : 131072
  try {
    const response = await fetch(fresh(offset===undefined?'/api/health':sample),{
      signal:controller.signal, cache:'no-store', credentials:'same-origin', redirect:'error',
      headers: offset===undefined ? {} : {Range:'bytes='+offset+'-'+(offset+size-1)}
    })
    status=response.status
    if(status===401 || status===403) throw new LoginRequired()
    const node=response.headers.get('cf-ray')?.match(/^[a-f0-9]+-([A-Z]{3})$/i)
    if(node) edge=' · Cloudflare '+node[1].toUpperCase()
    if(offset===undefined){
      if(!response.ok || (await response.json())!==true) error='音乐服务暂时不可用'
    } else if(status!==206 || response.headers.get('Content-Range')!==`bytes ${offset}-${offset+size-1}/720044`){
      error=status===200 || status===206 ? '未按指定位置返回音频' : '测试音频请求失败'
    } else {
      const reader=response.body!.getReader()
      while(true){
        const {value,done}=await reader.read()
        if(done) break
        if(!bytes) first=elapsed(start)
        bytes+=value.length
        if(bytes>size) break
      }
      if(bytes!==size) error='只收到部分音频或长度异常'
    }
  } catch (err) {
    if(err instanceof LoginRequired) throw err
    error=controller.signal.aborted?'等待 15 秒仍未完成':status?'响应中断或内容异常':'无法连接'
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
  const ms=elapsed(start)
  const speed=bytes ? Math.round(bytes*8/ms) : undefined
  const detail=[status?'HTTP '+status:'未收到响应',ms+' ms']
  if(offset!==undefined) detail.push(bytes+' B',first?'首字节 '+first+' ms':'未收到音频',speed===undefined?'未测速':speed+' kbps')
  const slow=speed!==undefined && speed<192
  const warn=speed===undefined ? ms>2000 : speed<320 || first>2000
  return {name,status,level:error||slow?2:warn?1:0, speed,detail:detail.join(' · ')+edge,
    text:error || (slow?'下载跟不上播放':warn?'响应偏慢或速度余量较小':'正常')}
}

async function playback(rows:Row[], progress:(s:string)=>void) {
  const audio=new Audio()
  audio.muted=true
  audio.src=fresh(sample)
  const stages=['开始播放','连续播放 8 秒','跳到第 20 秒后播放 3 秒']
  try {
    for(const [i,name] of stages.entries()){
      progress(name)
      const start=now()
      let error=''
      if(i===0) audio.play().catch(()=>{error='浏览器未能启动播放'})
      if(i===2) audio.currentTime=20
      const target=[0.05,8.05,23][i]
      while(audio.seeking || audio.currentTime<target){
        if(error || audio.error){error ||= '浏览器无法播放测试音频';break}
        if(elapsed(start)>[15000,18000,13000][i]){error='等待超时';break}
        await new Promise(resolve=>setTimeout(resolve,80))
      }
      const ms=elapsed(start)
      const delay=ms-[0,8000,3000][i]
      rows.push({name,level:error||delay>5000?2:delay>1500?1:0,
        text:error || (delay>1500?'等待较久':'顺畅'),detail:ms+' ms'})
      if(error) break
    }
  } finally {
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }
}

export async function diagnose(progress:(s:string)=>void){
  const rows:Row[]=[]
  await playback(rows,progress)
  progress('检查音乐服务')
  const health=await probe('音乐服务')
  progress('下载歌曲开头')
  const head=await probe('音频开头',0)
  progress('下载歌曲中段')
  const middle=await probe('音频中段',360000)
  const playLevel=Math.max(...rows.map(r=>r.level))
  const transfer=Math.max(head.level,middle.level)
  const level=Math.max(playLevel,transfer,health.level)
  const tips:string[]=[]
  const startupOnly=rows.length===3 && rows[0].level>0 && rows.slice(1).every(r=>r.level===0)
  const checks=[health,head,middle]
  const total=checks.length
  const replies=checks.filter(r=>r.status>0).length
  const percent=Math.round(replies*1000/total)/10
  rows.unshift({
    name:'服务器连接',level:replies===total?0:replies?1:2,
    text:replies===total?'可以访问':replies?'部分请求无响应':'未收到响应',
    detail:`请求次数 ${total} 次 · 收到响应 ${replies} 次 · 连接成功率 ${percent}%`
  },...checks)
  if(!replies) tips.push('未收到服务器响应，请先检查设备联网和站点是否可用。')
  else if(health.level===2) tips.push('音乐服务未通过检查。请管理员检查网关和曲库服务。')
  else if(health.level) tips.push('音乐服务响应慢，打开曲库可能需要多等一会儿。')
  if(transfer){
    if([head,middle].some(r=>r.speed!==undefined && r.speed<192)) tips.push('下载速度低于测试音频的播放速度，可尝试较低码率的歌曲。')
    tips.push(middle.level>head.level?'歌曲开头加载较好，中途可能卡住或无法跳转。':'音频传输不够顺畅，播放时可能需要等待。')
    tips.push('请换用 Wi-Fi 或移动数据再测一次。若始终无法按位置下载，请管理员检查代理的分段下载设置。')
    if(rows.some(r=>r.detail.includes('Cloudflare'))) tips.push('检测到 Cloudflare。管理员可对比直连结果，单次检测无法确定故障在哪一段。')
  } else if(startupOnly) {
    tips.push('开始播放时等待较久，之后连续播放和跳转都很顺畅。')
  } else if(playLevel) tips.push('分段下载正常，但实播不顺畅。请保持页面在前台重测，或换浏览器试试。')
  if(!level) tips.push('本次测试音频播放顺畅。若只有个别歌曲异常，请检查文件格式或在线音源。')
  return {rows,tips,level,title:['良好 · 测试播放顺畅','一般 · 可能需要等待','较差 · 检测到异常'][level]}
}
