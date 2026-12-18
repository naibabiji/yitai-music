import { execFileSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { request } from 'node:https'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

// The separate proxy owns its network and survives the music project's stop/start.
export function sharedEntry(root, name, path, cleanups) {
  const image = JSON.parse(execFileSync('docker',['compose','-f','compose.yaml','--profile','player',
    'config','--format','json'],{cwd:path,encoding:'utf8'})).services.player.image
  const cwd = join(root, 'gateway')
  mkdirSync(cwd)
  const alias = name + '-music'
  const network = name + '-web'
  const compose = (...args) => execFileSync('docker', ['compose', '-p', name, '-f', 'compose.yaml', ...args],
    {cwd,encoding:'utf8'}).trim()
  execFileSync('openssl', ['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256',
    '-nodes','-days','1','-subj','/CN=music.localhost','-addext',
    'subjectAltName=DNS:music.localhost,DNS:other.localhost','-keyout','key.pem','-out','cert.pem'],{cwd})
  const ca = readFileSync(join(cwd,'cert.pem'))
  const key = new X509Certificate(ca).publicKey.export({type:'spki',format:'der'})
  const pin = createHash('sha256').update(key).digest('base64')
  writeFileSync(join(cwd,'compose.yaml'),`services:
  gateway:
    image: ${image}
    ports: ["127.0.0.1:0:443"]
    volumes:
      - ./site.conf:/etc/nginx/conf.d/default.conf:ro
      - ./cert.pem:/cert.pem:ro
      - ./key.pem:/key.pem:ro
networks:
  default:
    name: ${network}
`)
  writeFileSync(join(cwd,'site.conf'),`
ssl_certificate /cert.pem;
ssl_certificate_key /key.pem;
server {
    listen 443 ssl;
    server_name other.localhost;
    location / { return 200 "other-site"; }
}
server {
    listen 443 ssl;
    server_name music.localhost;
    location / {
        resolver 127.0.0.11 valid=2s;
        set $player ${alias}:8080;
        proxy_pass http://$player;
        proxy_buffering off;
        proxy_request_buffering off;
        client_max_body_size 0;
        access_log off;
        error_log /dev/null;
    }
}
`)
  cleanups.push(compose)
  compose('up','-d')
  const address = compose('port','gateway','443')
  assert.match(address,/^127\.0\.0\.1:\d+$/)
  const port = Number(address.split(':')[1])
  function probe(host) {
    const servername = host + '.localhost'
    return new Promise((resolve,reject) => {
      const req = request({hostname:'127.0.0.1',port,ca,servername,headers:{Host:servername},agent:false}, res => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', chunk => { body += chunk })
        res.on('end', () => resolve({status:res.statusCode,body}))
        res.on('error', reject)
      })
      req.on('error',reject)
      req.setTimeout(3000,()=>req.destroy(Error('HTTPS timeout')))
      req.end()
    })
  }
  return {
    url:'https://music.localhost:' + port,
    args:['--ignore-certificate-errors-spki-list=' + pin],
    env:{PROXY_NETWORK:network,PLAYER_ALIAS:alias,COMPOSE_FILE:'compose.yaml:compose.proxy.yaml'},
    checkMembers(source, copy) {
      const members = JSON.parse(execFileSync('docker',['network','inspect',network,'-f','{{json .Containers}}']))
      assert.deepEqual(Object.keys(members).sort(),[compose('ps','-q','gateway'),source.compose('ps','-q','player')].sort())
      if (copy) console.log('入口网络仅包含代理和原播放器，恢复副本独立运行')
    },
    async check(online) {
      for (let attempt=0; attempt<24; attempt++) {
        assert.deepEqual(await probe('other'),{status:200,body:'other-site'})
        const music = await probe('music')
        if (online ? music.status===200 && music.body.includes('一台音乐') : music.status===502) {
          console.log('相邻站点 200，音乐入口',music.status)
          return
        }
        await delay(500)
      }
      throw Error('音乐入口未达到预期状态')
    }
  }
}
