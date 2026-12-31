import { hash, syncPath as safe, preference, Version } from './dav'
import type { Local } from './engine'
export const plainNote = (p: string) =>
  !p.split('/').some((s) => s.startsWith('.')) &&
  /\.md$/i.test(p) &&
  !/\.excalidraw\.md$/i.test(p)
export interface Preview {
  reason: string
  token: string
  entries: { path: string; action: string }[]
}
export interface Snapshot {
  count: number
  digest: string
  time: number
}
export interface Intent {
  base: string
  target?: string
}
export const priority = (path: string, active: string, open: Set<string>) =>
  path === active
    ? 0
    : open.has(path)
      ? 1
      : /\.(md|canvas|base)$/i.test(path)
        ? 2
        : /\.(pdf|jpe?g|png|webp|gif)$/i.test(path)
          ? 3
          : 4
export function interval(
  preferred: number,
  idle: number,
  shared: boolean,
  background: boolean,
  failures: number,
) {
  if (failures) return Math.min(60000, preferred * 1000 * 2 ** failures)
  if (background) return 60000
  if (shared) return 1000
  if (idle > 120000) return 30000
  return idle < 10000 ? Math.min(2000, preferred * 1000) : preferred * 1000
}
export type Risk = { at: number; id: string; kind: 'loss' | 'shrink' | 'edit' }
export async function plan(
  paths: Set<string>,
  disk: Local,
  base: Map<string, string>,
  remote: Map<string, Version>,
  first: boolean,
  migrate: boolean,
  tag: string,
  intents: Map<string, Intent>,
  seen: Map<string, string>,
  recent: Risk[] = [],
  now = Date.now(),
  checked?: Map<string, string | undefined>,
  force = false,
  cloud = new Set<string>(),
  pinned = new Set<string>(),
) {
  const entries: Preview['entries'] = [],
    signature: string[] = []
  let missing = 0,
    empty = 0,
    modified = 0,
    shrunken = 0,
    newFiles = 0
  const zero = hash('')
  const window = recent.filter(
    (r) => r.at > now - 86400000 && r.at <= now + 60000,
  )
  const tracked = new Set(window.map((r) => r.id))
  let added = 0
  for (const p of paths) {
    if (!safe(p) || disk.allowed?.(p) === false) continue
    const before = [missing, empty, shrunken, modified]
    const old = base.get(p),
      v = remote.get(p)
    let local: string | undefined
    try {
      const large =
        (disk.size?.(p) ?? 0) > 8388608 && disk.fingerprint
          ? await (disk.scan ? disk.scan(p) : disk.fingerprint(p))
          : undefined
      const b = large ?? (await disk.read(p))
      local = large?.id ?? (Buffer.isBuffer(b) ? hash(b) : undefined)
      checked?.set(p, local)
      if (
        old &&
        v?.bytes &&
        b &&
        ((old === v.hash && b.length < v.bytes * 0.2) ||
          (local === old && v.bytes < b.length * 0.2))
      )
        shrunken++
    } catch {
      checked?.set(p, 'unreadable')
      entries.push({ path: p, action: '无法读取' })
      signature.push(JSON.stringify([p, 'unreadable']))
      continue
    }
    let action = ''
    if (v?.deleted) {
      if (
        local &&
        (local !== v.hash || seen.get(p) !== hash(JSON.stringify(v)))
      ) {
        action = local === v.hash ? '收到移除标记' : '删除与修改冲突'
        if (seen.get(p) !== hash(JSON.stringify(v))) missing++
      }
    } else if (local === v?.hash) {
      if (first && local) action = '内容一致'
    } else if (!local && cloud.has(p))
      action = pinned.has(p) ? '下载' : '附件按需下载'
    else if (!local && old && seen.get(p) === v?.hash && !intents.has(p)) {
      continue
    } else if (!local && old) {
      action = intents.get(p)?.target ? '移动' : '本机缺失'
      if (seen.get(p) !== v?.hash) missing++
    } else if (!local)
      action =
        disk.lazy && !pinned.has(p) && !preference(p) && !/\.md$/i.test(p)
          ? '附件按需下载'
          : '下载'
    else if (!v) {
      action = '上传'
      newFiles++
    } else if (local === old) {
      action =
        v.hash === zero
          ? '空文件待确认'
          : plainNote(p)
            ? '更新本机'
            : '保留附件两版'
      modified++
    } else if (v.hash === old) {
      action = local === zero ? '空文件待确认' : '发布修改'
      modified++
    } else action = '保留双方'
    if (old && old !== zero && (local === zero || v?.hash === zero)) empty++
    if (!first && old && action) {
      const kind =
        missing > before[0] || empty > before[1]
          ? 'loss'
          : shrunken > before[2]
            ? 'shrink'
            : modified > before[3]
              ? 'edit'
              : undefined
      if (kind) {
        const id = hash(JSON.stringify([p, kind]))
        if (!tracked.has(id)) {
          window.push({ id, kind, at: now })
          tracked.add(id)
          added++
        }
      }
    }
    if (action) {
      entries.push({ path: p, action })
      signature.push(
        JSON.stringify([p, local, v?.hash, action, intents.get(p)]),
      )
    }
  }
  const losses = window.filter((r) => r.kind === 'loss')
  const cumulative =
    added > 0 &&
    (losses.filter((r) => r.at > now - 300000).length >= 10 ||
      losses.length >= Math.max(20, Math.ceil(base.size * 0.1)) ||
      window.filter((r) => r.kind === 'shrink' && r.at > now - 3600000)
        .length >= 5 ||
      window.filter((r) => r.at > now - 3600000).length >= 100)
  recent.splice(0, recent.length, ...window.slice(-10000))
  const risk =
    newFiles >= 100 ||
    shrunken >= 5 ||
    empty >= 3 ||
    missing >= 10 ||
    (missing >= 3 && missing >= base.size * 0.25) ||
    modified >= 100 ||
    (modified >= 20 && modified >= base.size * 0.5)
  const reason = migrate
    ? '升级远端索引前请确认所有设备均已支持第 2 版索引。旧版将无法继续同步。'
    : first
      ? '第一次同步前，请确认目录和文件范围。'
      : cumulative
        ? '近期批量删除、缩小或集中修改文件，已暂停。请先检查其他同步服务和本机历史。'
        : risk
          ? '发现大批量变动或文件内容明显减少，请核对后继续。'
          : ''
  const suspect =
    entries.filter(
      (e) =>
        /\.(locked|crypt|encrypted|enc|lockbit|ryk)$/i.test(e.path) &&
        e.action !== '内容一致',
    ).length >= 3
  const sensitive = entries.some(
    (e) =>
      e.path.split('/').some((s) => s.startsWith('.')) &&
      !base.has(e.path) &&
      ['上传', '下载'].includes(e.action),
  )
  if (!reason && !force && !suspect && !sensitive) return
  return {
    reason: suspect
      ? '发现多份疑似加密或被改名的文件，请检查后继续。'
      : reason ||
        (sensitive
          ? '包含新增隐藏文件或偏好设置，请确认后再传输。'
          : '文件在执行期间发生变化，请重新核对。'),
    entries,
    token: hash(JSON.stringify([tag, reason, signature.sort()])),
  }
}
