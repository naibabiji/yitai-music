export const scriptLimit = 4 << 20
export class LXLimitError extends Error {
  constructor() { super('音源请求次数或数据量超过限制，请更换音源') }
}

export class LXBudget {
  private requests = 0
  private bytes = 0
  start(pending:number) {
    if (pending >= 6 || ++this.requests > 32) throw new LXLimitError()
  }
  consume(bytes:number) {
    this.bytes += bytes
    if (this.bytes > 8 << 20) throw new LXLimitError()
  }
}

// Count decoded bytes as they arrive. Content-Length may be absent or
// describe compressed bytes, so it cannot replace streaming enforcement.
export async function limitedText(response:Response, budget?:LXBudget) {
  const limit = budget ? 2 << 20 : scriptLimit
  const reader = response.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let size = 0
  const parts:string[] = []
  try {
    if (Number(response.headers.get('content-length')) > limit) throw new LXLimitError()
    for (;;) {
      const {value,done} = await reader.read()
      if (done) return parts.join('') + decoder.decode()
      size += value.byteLength
      budget?.consume(value.byteLength)
      if (size > limit) throw new LXLimitError()
      parts.push(decoder.decode(value,{stream:true}))
    }
  } catch (error) {
    void reader.cancel().catch(()=>{})
    throw error
  } finally {
    reader.releaseLock()
  }
}
