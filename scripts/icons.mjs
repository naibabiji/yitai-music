// Export all PWA icons from the same vector master with the project's Chrome.
import { chromium } from 'playwright'
import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const dir=new URL('../public/',import.meta.url)
const svg=await readFile(new URL('icon.svg',dir))
const browser=await chromium.launch({channel:'chrome'})
try {
  const page=await browser.newPage()
  for (const size of [180,192,512]) {
    const png=await page.evaluate(async({source,size})=>{
      const image=new Image()
      image.src=source
      await image.decode()
      const c=document.createElement('canvas')
      c.width=c.height=size
      const ctx=c.getContext('2d')
      ctx.drawImage(image,0,0,size,size)
      const pixels=ctx.getImageData(0,0,size,size).data
      for(let i=0;i<pixels.length;i+=4){
        if(pixels[i+3]!==255) throw Error('图标背景未铺满')
        const x=i/4%size+0.5-size/2, y=Math.floor(i/4/size)+0.5-size/2
        if(pixels[i]>150 && Math.hypot(x,y)>size*0.4) throw Error('图形超出圆形裁切安全区')
      }
      return c.toDataURL('image/png').split(',')[1]
    },{size,source:'data:image/svg+xml;base64,'+svg.toString('base64')})
    const content=Buffer.from(png,'base64')
    assert.equal(content.readUInt32BE(16),size)
    assert.equal(content.readUInt32BE(20),size)
    await writeFile(new URL('icon-'+size+'.png',dir),content)
    console.log(size+' × '+size+' OK')
  }
} finally { await browser.close() }
