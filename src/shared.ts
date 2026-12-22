import * as Y from 'yjs'

export type Exchange = {
  seed?: string
  update?: string
  vector?: string
  cursor?: string
  session: string
}
export type ResponseBody = {
  update: string
  vector: string
  peers: { device: string; cursor: string }[]
}
export function encode(bytes: Uint8Array) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 16384)
    s += String.fromCharCode(...bytes.subarray(i, i + 16384))
  return btoa(s)
}
export const decode = (s: string) =>
  Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
export function notePath(p: string) {
  return (
    typeof p === 'string' &&
    p.length <= 768 &&
    /\.md$/i.test(p) &&
    !/(^|\/)WebDAV-Recovery\//i.test(p) &&
    !p.endsWith('.excalidraw.md') &&
    p
      .split('/')
      .every(
        (s) =>
          s &&
          s.trim() === s &&
          !s.startsWith('.') &&
          !/[\\:*?"<>|\x00-\x1f]/.test(s) &&
          !s.endsWith('.') &&
          !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s),
      )
  )
}
export class SharedText {
  doc = new Y.Doc()
  text = this.doc.getText('body')
  private vector?: Uint8Array
  readonly session = crypto.randomUUID()
  get value() {
    return this.text.toString()
  }
  edit(value: string) {
    const old = this.value
    if (old === value) return
    let i = 0,
      n = 0
    while (i < old.length && i < value.length && old[i] === value[i]) i++
    if (i && /[\uD800-\uDBFF]/.test(old[i - 1])) i--
    while (
      n < Math.min(value.length, old.length) - i &&
      old[old.length - n - 1] === value[value.length - n - 1]
    )
      n++
    if (n && /[\uDC00-\uDFFF]/.test(old[old.length - n])) n--
    this.doc.transact(() => {
      if (old.length > i + n) this.text.delete(i, old.length - n - i)
      this.text.insert(i, value.slice(i, value.length - n))
    })
  }
  cursor(offset: number) {
    return encode(
      Y.encodeRelativePosition(
        Y.createRelativePositionFromTypeIndex(
          this.text,
          Math.min(this.text.length, offset),
        ),
      ),
    )
  }
  offset(pos: string) {
    const rel = Y.decodeRelativePosition(decode(pos))
    return Y.createAbsolutePositionFromRelativePosition(rel, this.doc)?.index
  }
  request(cursor: number, seed?: string): Exchange {
    if (!this.vector) return { seed, session: this.session }
    return {
      session: this.session,
      cursor: this.cursor(cursor),
      vector: encode(Y.encodeStateVector(this.doc)),
      update: encode(Y.encodeStateAsUpdate(this.doc, this.vector)),
    }
  }
  apply(r: ResponseBody) {
    Y.applyUpdate(this.doc, decode(r.update))
    this.vector = decode(r.vector)
  }
}
