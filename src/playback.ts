export type Mode = 'order' | 'list' | 'one'
export type Action = 'previous' | 'next' | 'ended'

// -1 means no transition, including an empty queue and the end of a playlist.
export function destination(mode: Mode, size: number, index: number, action: Action): number {
  if (index < 0 || index >= size) return -1
  if (mode === 'one' && action === 'ended') return index
  const next = index + (action === 'previous' ? -1 : 1)
  if (mode === 'list') return (next + size) % size
  return next >= size ? -1 : next
}

type Track = { id: string }

// Keep queue positions separate from playback order, including duplicate entries.
export class Shuffle {
  private pending: number[] = []
  private history: number[] = []
  private forward: number[] = []

  get canGoBack() {
    return this.history.length > 0
  }

  reset(size: number, current: number) {
    this.pending = Array.from({ length: size }, (_, i) => i).filter(i => i !== current)
    this.history = []
    this.forward = []
  }

  append(index: number) {
    this.pending.push(index)
  }

  insertNext(index: number) {
    const shift = (positions: number[]) => positions.map(i => i >= index ? i + 1 : i)
    this.history = shift(this.history)
    this.pending = shift(this.pending)
    this.forward = shift(this.forward)
    this.forward.push(index)
  }

  remove(index: number) {
    const reindex = (items: number[]) => items.filter(i => i !== index).map(i => i > index ? i - 1 : i)
    this.pending = reindex(this.pending)
    this.history = reindex(this.history)
    this.forward = reindex(this.forward)
  }

  previous(current: number) {
    const previous = this.history.pop()
    if (previous === undefined) return -1
    this.forward.push(current)
    return previous
  }

  // Only reserve inside the current round. A late append must precede a reshuffle.
  peek(queue: Track[], current: number) {
    if (!this.forward.length && this.pending.some(i => queue[i].id !== queue[current]?.id)) {
      const drawn = this.draw(queue, queue[current]?.id)
      if (drawn >= 0) this.forward.push(drawn)
    }
    return this.forward.at(-1) ?? -1
  }

  next(queue: Track[], current: number, lastId = queue[current]?.id) {
    if (!queue.length) return -1
    if (current >= 0) {
      this.history.push(current)
      if (this.history.length > queue.length) this.history.shift()
    }
    const replay = this.forward.pop()
    if (replay !== undefined) return replay
    return this.draw(queue,lastId)
  }

  private draw(queue:Track[],lastId?:string) {
    if (!queue.length) return -1
    if (!this.pending.length) this.pending = queue.map((_, i) => i)

    // Draw without replacement. If one ID fills more than half the remaining slots,
    // prioritise it when necessary so duplicate entries don't pile up at the end.
    const counts = new Map<string, number>()
    for (const i of this.pending) {
      const id = queue[i].id
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    let candidates = this.pending.filter(i => queue[i].id !== lastId)
    if (!candidates.length) candidates = this.pending
    const dominant = candidates.filter(i => counts.get(queue[i].id)! * 2 > this.pending.length)
    if (dominant.length) candidates = dominant
    const choice = candidates[Math.floor(Math.random() * candidates.length)]
    const position = this.pending.indexOf(choice)
    this.pending[position] = this.pending[this.pending.length - 1]
    this.pending.pop()
    return choice
  }
}
