// Only an isolated installed instance with a generated Compose name is touched.
import {execFileSync,spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,existsSync,rmSync,copyFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {createServer} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'

const root=mkdtempSync(join(tmpdir(),'music-manage-'))
const app=join(root,'播放器 test'),music=join(root,'曲库 test')
const backup=join(root,'backup'),restored=join(root,'restored'),candidate=join(root,'next')
const release=process.argv[2]?resolve(process.argv[2]):execFileSync('bash',['scripts/prepare-local.sh'],{encoding:'utf8',env:{...process.env,TMPDIR:root}}).trim()
const env={...process.env}
// Keep maintenance rehearsals off the host panel.
writeFileSync(join(root,"wpp"),"#!/bin/sh\nexit 1\n",{mode:0o700})
env.PATH=root+":"+env.PATH
for(const key of Object.keys(env)) if(/^(COMPOSE_|YITAI_|PLAYER_|NAVIDROME_|PROXY_NETWORK)/.test(key)) delete env[key]
function manage(dir,args=[],input,fail=false,extra={}){
  const r=spawnSync('bash',['manage.sh',...args],{cwd:dir,input,encoding:'utf8',env:{...env,...extra}})
  if(r.error) throw r.error
  if((fail && r.status!==1) || (!fail && r.status!==0)) throw Error(args[0]+' failed: '+r.stderr.slice(-450))
  return r.stdout+r.stderr
}
const compose=(...args)=>execFileSync('docker',['compose','--profile','player',...args],{cwd:app,encoding:'utf8',env}).trim()
const port=()=>Number(compose('port','player','8080').split(':').at(-1))
const health=async()=>{
  const url='http://127.0.0.1:'+port()+'/api/health'
  for(let n=0;n<40;n++){
    try{if(await (await fetch(url,{signal:AbortSignal.timeout(1200)})).json()===true)return}catch{}
    await delay(500)
  }
  throw Error('health timeout')
}
async function reserve(){
  const s=createServer()
  await new Promise((resolve,reject)=>s.once('error',reject).listen(0,'127.0.0.1',resolve))
  return s
}
const settings=()=>readFileSync(join(app,'.env'),'utf8')
let clean=false
try{
  mkdirSync(music)
  writeFileSync(join(music,'test.lrc'),'[00:00] sample')
  const menu=manage(release,[],['1',app,'1','0',music,'','6','0',''].join('\n'))
  assert.match(menu,/管理命令/)
  assert(menu.includes('曲库目录  '+music))
  assert.match(settings(),/^COMPOSE_PROJECT_NAME=music-[a-f0-9-]+\n/)
  manage(release,['install',app],undefined,true)
  manage(release,['install',join(root,'bad'),'65536'],undefined,true)
  manage(release,['install',join(root,'bad'),'0',root],undefined,true)
  assert(!existsSync(join(root,'bad')))
  console.log('菜单安装、独立曲库、中文空格路径、重复安装和无效端口通过')
  manage(app,['start'])
  await health()
  const admin=compose('port','navidrome','4533')
  const before=port()
  assert.match(admin,/^127\.0\.0\.1:/)
  const status=manage(app,['status'],undefined,false,{COMPOSE_PROJECT_NAME:'ambient-override',PLAYER_PORT:'1',YITAI_MUSIC_DIR:'/unexpected'})
  assert(status.includes('http://127.0.0.1:'+before+'/') && status.includes('http://'+admin+'/') && status.includes(music))
  for(const service of ['navidrome','music-api','player']){
    const id=compose('ps','-q',service)
    const inspect=JSON.parse(execFileSync('docker',['inspect',id],{encoding:'utf8'}))[0]
    assert.equal(inspect.HostConfig.RestartPolicy.Name,'unless-stopped')
    if(service==='player') continue
    const bind=inspect.Mounts.find(m=>m.Destination==='/music')
    assert.equal(bind.Source,music)
    assert.equal(bind.RW,service==='music-api')
  }
  const other=join(root,'conflict')
  manage(release,['install',other])
  copyFileSync(join(app,'.env'),join(other,'.env'))
  assert.match(manage(other,['stop'],undefined,true),/其他目录/)
  const occupied=await reserve()
  const old=settings()
  try{
    manage(app,['port',String(occupied.address().port)],undefined,true)
    assert.equal(settings(),old)
    assert.equal(port(),before)
    await health()
  }finally{occupied.close()}
  const free=await reserve()
  const target=free.address().port
  await new Promise(resolve=>free.close(resolve))
  manage(app,[],['5',target,'0',''].join('\n'))
  assert.equal(port(),target)
  assert.equal(admin,compose('port','navidrome','4533'))
  await health()
  console.log('项目归属、挂载权限、重启策略、地址、端口占用与在线换端口通过')
  manage(app,['logs'])
  manage(app,['restart'])
  await health()
  manage(app,['backup',join(music,'nested')],undefined,true)
  assert(!existsSync(join(music,'nested')))
  const original=settings()
  writeFileSync(join(app,'.env'),original.replace(music,root+'/other'))
  mkdirSync(join(root,'other'))
  assert.match(manage(app,['backup',backup],undefined,true),/当前挂载/)
  writeFileSync(join(app,'.env'),original)
  manage(app,['backup',backup])
  await health()
  const entries=execFileSync('tar',['-tf',join(backup,'runtime.tar')],{encoding:'utf8'}).split('\n')
  assert(entries.includes('./music/test.lrc'))
  assert(!entries.some(p=>p.startsWith('./sessions')))
  manage(release,['restore',backup,restored])
  manage(release,['upgrade',backup,candidate])
  for(const path of [restored,candidate]){
    assert(!readFileSync(join(path,'.env'),'utf8').includes(music))
    assert.equal(readFileSync(join(path,'music/test.lrc'),'utf8'),'[00:00] sample')
  }
  writeFileSync(join(candidate,'music/test.lrc'),'edited')
  assert.equal(readFileSync(join(music,'test.lrc'),'utf8'),'[00:00] sample')
  console.log('日志、重启、停机备份、自动恢复运行及还原升级副本隔离通过')
  manage(app,['stop'])
  manage(app,['port','0'])
  assert.equal(compose('ps','--status','running','--services'),'')
  manage(app,['restart'])
  await health()
  assert.equal(compose('port','player','8080').split(':')[0],'127.0.0.1')
  manage(app,['uninstall'])
  assert.equal(compose('ps','--all','-q'),'')
  assert(existsSync(join(app,'data/navidrome.db')))
  assert(existsSync(join(music,'test.lrc')))
  assert(settings().includes('PLAYER_PORT=0'))
  console.log('停机改端口、移除服务保留数据通过')
}finally{
  if(existsSync(join(app,'.env')) && /^COMPOSE_PROJECT_NAME=music-[a-f0-9-]+\n/.test(settings())){
    manage(app,['uninstall'])
    clean=true
  }
  if(clean || !existsSync(join(app,'.env'))) rmSync(root,{force:true,recursive:true})
  else console.error('保留演练目录',root)
}
