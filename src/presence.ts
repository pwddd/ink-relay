import { DOMParser } from '@xmldom/xmldom'
import { randomUUID } from 'node:crypto'
import { Dav, hash, key } from './dav'

const phases = ['查看中', '输入中', '待同步', '待处理', '已同步'] as const
export type Phase = (typeof phases)[number]
export interface Activity {
  alias: string
  phase: Phase
  line?: number
  total?: number
}
interface Beacon extends Activity {
  device?: string
  note: string
}
const ttl = 18000
export function candidates(
  xml: string,
  now: number,
  self: string,
  times = new Map<string, number>(),
) {
  if (
    !Number.isFinite(now) ||
    xml.length > 1024 * 1024 ||
    /<!DOCTYPE/i.test(xml)
  )
    throw Error('在线列表异常')
  const doc = new DOMParser({
    onError: () => {
      throw Error('无效 DAV XML')
    },
  }).parseFromString(xml, 'application/xml')
  if (doc.documentElement?.localName !== 'multistatus')
    throw Error('缺少在线列表')
  const rows = doc.getElementsByTagNameNS('DAV:', 'response')
  const names = new Set<string>()
  for (let i = 0; i < rows.length; i++) {
    const text = (field: string) =>
      rows[i].getElementsByTagNameNS('DAV:', field)[0]?.textContent?.trim()
    const name = text('href')?.split('/').pop()
    if (!name || name === self || !/^([a-f0-9-]{36})\.json$/.test(name))
      continue
    const age = now - Date.parse(text('getlastmodified') ?? '')
    if (!Number.isFinite(age) || age < -2000) throw Error('在线时间异常')
    if (age < ttl) {
      names.add(name)
      times.set(name, now - age)
    }
  }
  if (names.size > 24) throw Error('在线设备过多')
  return [...names]
}
export class Presence {
  private name = randomUUID() + '.json'
  private ready = false
  private visible = false
  online: { id: string; activity: Activity; sameNote: boolean }[] = []
  constructor(
    private dav: Dav,
    private device?: string,
  ) {}
  async leave() {
    this.online = []
    if (this.visible) await this.dav.live('DELETE', this.name).catch(() => {})
    this.visible = false
  }
  async update(path: string, activity: Activity): Promise<Activity[]> {
    if (!path) {
      this.online = []
      if (this.visible) {
        await this.dav.live('DELETE', this.name)
        this.visible = false
      }
      return []
    }
    if (!this.ready) {
      await this.dav.live('MKCOL', '')
      this.ready = true
    }
    const note = hash(key(path))
    const body: Beacon = { ...activity, note, device: this.device }
    await this.dav.live('PUT', this.name, Buffer.from(JSON.stringify(body)))
    this.visible = true
    const listing = await this.dav.live('PROPFIND', '')
    const times = new Map<string, number>()
    const peers = candidates(
      listing.data.toString(),
      Date.parse(listing.date ?? ''),
      this.name,
      times,
    )
    const newest = new Map<
      string,
      { stamp: number; session: string; peer: Activity; sameNote: boolean }
    >()
    const online: typeof this.online = []
    await Promise.all(
      peers.map(async (name) => {
        const r = await this.dav.live('GET', name)
        if (r.status === 404) return
        if (r.data.length > 2048) throw Error('在线信息过大')
        const b: Beacon = JSON.parse(r.data.toString())

        if (!phases.includes(b.phase) || typeof b.alias !== 'string')
          throw Error('无效在线信息')
        const peer: Activity = {
          phase: b.phase,
          alias: b.alias
            .replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, '')
            .slice(0, 24),
        }
        if (
          Number.isSafeInteger(b.line) &&
          Number.isSafeInteger(b.total) &&
          b.line! > 0 &&
          b.line! <= b.total!
        ) {
          peer.line = b.line
          peer.total = b.total
        }
        const id =
          typeof b.device === 'string' && /^[a-f0-9-]{36}$/.test(b.device)
            ? b.device
            : name
        if (id === this.device) return
        const stamp = times.get(name)!,
          prev = newest.get(id)
        if (
          !prev ||
          stamp > prev.stamp ||
          (stamp === prev.stamp && name > prev.session)
        )
          newest.set(id, {
            stamp,
            session: name,
            peer,
            sameNote: b.note === note,
          })
      }),
    )
    for (const [id, d] of newest)
      online.push({ id, activity: d.peer, sameNote: d.sameNote })
    const result = online.filter((x) => x.sameNote).map((x) => x.activity)
    this.online = online
    return result.sort((a, b) => a.alias.localeCompare(b.alias))
  }
}
