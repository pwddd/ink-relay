import { staged } from './preferences'
import { plainNote } from './safety'
import type { StorageBackend } from './storage'
import { plan, priority, Preview, Snapshot, Intent } from './safety'
import { asText, merge, textLimit } from './merge'
import { extname } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  Contention,
  digest,
  hash,
  heads,
  Index,
  key,
  syncPath as safe,
  preference,
  validHash,
  Version,
} from './dav'

export interface Local {
  release?(p: string, data: Buffer, identity: string): Promise<string>
  lazy?: boolean
  archive?: import('./history').Archive
  identity?(p: string): Promise<string>
  scan?(p: string): Promise<{ length: number; id: string }>
  flushScan?(): Promise<void>
  fingerprint?(p: string): Promise<{ length: number; id: string }>
  chunks?(p: string): AsyncIterable<Buffer>
  receive?(
    p: string,
    id: string,
    size: number,
    chunks: AsyncIterable<Buffer>,
  ): Promise<void>
  assertSaved?(p: string, data: Buffer): void
  recent?(p: string): boolean
  allowed?(p: string): boolean
  size?(path: string): number
  list(): string[]
  refreshExtras?(dirty?: Set<string>): Promise<void>
  read(p: string): Promise<Buffer | null>
  create(p: string, data: Buffer): Promise<void>
  replace(
    p: string,
    old: Buffer,
    data: Buffer,
    explicit?: boolean,
  ): Promise<void>
  copy(p: string, data: Buffer, kind: string): Promise<string>
  readBackup?(path: string): Promise<Buffer>
  recycle?(p: string, expected: Buffer, identity?: string): Promise<string>
  exportFile?(group: string, path: string, b: Buffer): Promise<string>
  save(s: State): Promise<void>
}
export interface State {
  cloud?: string[]
  pinned?: string[]
  lastChecked?: number
  anchors?: [string, number][]
  identities?: [string, string][]
  policyAck?: string
  review?: boolean
  risks?: import('./safety').Risk[]
  id: string
  count: number
  digest: string
  held?: string[]
  snapshots?: Snapshot[]
  seen?: [string, string][]
  firstSeen?: [string, number][]
  trash?: [string, string][]
  intents?: [string, Intent][]
  undo?: Undo[]
  base: [string, string][]
}
export interface Undo {
  path: string
  before: string
  after: string
  backup: string
  time: number
}
export interface Choice {
  path: string
  issue: Issue
  adopt?: boolean
  both?: boolean
  merged?: string
  undo?: Undo
}
export interface EventRow {
  path: string
  action: string
  time: number
}
export interface Issue {
  revision?: number
  tombstone?: boolean
  removed?: boolean
  copy?: string
  base?: string
  time?: number
  message: string
  local?: string
  remote?: string
}

const emptyHash = hash('')
export class Engine {
  roundInfo?: import('./diagnosis').Round
  forcePreview = false
  reviewEach = false
  offlineDays = 30
  cloud = new Set<string>()
  pinned = new Set<string>()
  async manage(p: string, mode: 'release' | 'pin' | 'unpin') {
    if (
      !this.previous ||
      !safe(p) ||
      /\.(md|base|canvas)$/i.test(p) ||
      p.split('/').some((x) => x.startsWith('.')) ||
      this.disk.allowed?.(p) === false ||
      this.preview ||
      this.issues.has(p)
    )
      throw Error('请先完成附件同步')
    if (mode !== 'release') {
      if (mode === 'pin') this.pinned.add(p)
      else this.pinned.delete(p)
      this.lifecycleDirty = true
      await this.checkpoint(this.previous)
      if (this.deferred.has(p) && mode === 'pin') this.requested.add(p)
      return ''
    }
    if (!this.disk.release || !this.disk.identity || this.pinned.has(p))
      throw Error('请先取消常驻')
    const identity = await this.disk.identity(p)
    const b = await this.disk.read(p)
    if (!b || !this.synced(p, hash(b))) throw Error('附件还有未同步的修改')
    const current = (await this.dav.read(true)).index
    const v = heads(current).get(p)
    if (
      current.id !== this.previous.id ||
      digest(current.versions) !== digest(this.previous.versions) ||
      !v ||
      v.deleted ||
      v.hash !== hash(b) ||
      !(await this.dav.get(v.hash, true)).equals(b)
    )
      throw Error('远端版本有变化，请重新同步')
    this.cloud.add(p)
    this.intents.delete(p)
    this.lifecycleDirty = true
    await this.checkpoint(this.previous)
    const dest = await this.disk.release(p, b, identity)
    this.deferred.add(p)
    return dest
  }
  deferred = new Set<string>()
  requested = new Set<string>()
  guard = false
  private risks: import('./safety').Risk[] = []
  smart = false
  delay = 86400000
  active = ''
  open = new Set<string>()
  preview?: Preview
  approved = ''
  snapshots: Snapshot[] = []
  retention = 30
  // Journal positions are immutable within a verified append-only index.
  private positions = new Map<string, number>()
  private anchors = new Map<string, number>()
  private identities = new Map<string, string>()
  private policyAck?: string
  private needsReview = false
  auditPaths = new Map<string, string>()
  private lifecycleDirty = false
  get waiting() {
    return [...this.issues.values()].filter(
      (x) => x.removed && x.message.includes('最早于'),
    ).length
  }
  noteActivity(path: string) {
    if (this.remote.get(path)?.deleted || this.identities.has(path)) {
      this.held.add(path)
      this.lifecycleDirty = true
    }
  }
  private intents = new Map<string, Intent>()
  private seen = new Map<string, string>()
  private firstSeen = new Map<string, number>()
  private trash = new Map<string, string>()
  queued = new Set<string>()
  inFlight = new Set<string>()
  get retries() {
    return [...this.retry]
  }
  get initialized() {
    return !!this.state
  }
  get versionCount() {
    return this.previous?.versions.length ?? 0
  }
  private spaceFor?: Index
  private summary?: ReturnType<Engine['measureSpace']>
  get space() {
    if (!this.summary || this.spaceFor !== this.previous) {
      this.summary = this.measureSpace()
      this.spaceFor = this.previous
    }
    return this.summary
  }
  private measureSpace() {
    const unique = new Set(this.history.map((v) => v.hash)),
      current = new Set(
        [...this.remote.values()].filter((v) => !v.deleted).map((v) => v.hash),
      )
    const objects = new Map(
      this.history
        .filter((v) => v.bytes !== undefined)
        .map((v) => [v.hash, v.bytes!]),
    )
    const old = [...unique].filter((k) => !current.has(k))
    return {
      unique: unique.size,
      old: old.length,
      oldBytes: old.reduce((n, k) => n + (objects.get(k) ?? 0), 0),
      unknown: old.filter((k) => !objects.has(k)).length,
      bytes: this.history.reduce(
        (n, v) => n + Buffer.byteLength(JSON.stringify(v)) + 1,
        1,
      ),
    }
  }
  noteRemoval(path: string, target?: string) {
    if (
      this.cloud.has(path) ||
      preference(path) ||
      (target && preference(target))
    )
      return
    const old = this.base.get(path)
    if (
      !old ||
      !safe(path) ||
      this.disk.allowed?.(path) === false ||
      (target &&
        (!safe(target) ||
          this.disk.allowed?.(target) === false ||
          key(path) === key(target)))
    )
      return
    if (this.remote.get(path)?.deleted) {
      this.noteActivity(path)
      return
    }
    if (this.smart && this.dav.segmented)
      this.intents.set(path, { base: old, target })
  }
  async audit(
    signal?: AbortSignal,
    progress?: (done: number, total: number) => void,
  ) {
    signal?.throwIfAborted()
    if (!this.previous || !this.dav.audit) throw Error('请先完成同步')
    const current = await this.dav.audit()
    if (
      current.id !== this.previous.id ||
      digest(current.versions.slice(0, this.history.length)) !==
        digest(this.history)
    )
      throw Error('索引校验失败')
    const ids = new Set(current.versions.map((v) => v.hash))
    let done = 0
    for (const id of ids) {
      signal?.throwIfAborted()
      if (hash(await this.dav.get(id, true)) !== id) throw Error('历史校验失败')
      progress?.(++done, ids.size)
    }
    const currentHeads = heads(current)
    await this.disk.refreshExtras?.()
    const findings = new Map<string, string>()
    const paths = new Set([
      ...this.disk.list(),
      ...this.base.keys(),
      ...currentHeads.keys(),
    ])
    for (const p of paths) {
      signal?.throwIfAborted()
      if (!safe(p) || this.disk.allowed?.(p) === false) continue
      const version = currentHeads.get(p)
      const base = this.base.get(p)
      let local: string | undefined
      try {
        if ((this.disk.size?.(p) ?? 0) > 8388608 && this.disk.fingerprint)
          local = (await this.disk.fingerprint(p)).id
        else {
          const bytes = await this.disk.read(p)
          local = bytes === null ? undefined : hash(bytes)
        }
      } catch {
        findings.set(p, '无法读取')
        continue
      }
      if (version?.deleted) {
        if (local) findings.set(p, '其他设备已移除，本机仍保留')
      } else if (!version && local) findings.set(p, '等待上传')
      else if (
        version &&
        !local &&
        ((this.disk.lazy && !base) || this.cloud.has(p)) &&
        !this.pinned.has(p) &&
        !preference(p) &&
        !/\.md$/i.test(p)
      )
        continue
      else if (version && !local)
        findings.set(p, base ? '本机缺失' : '等待下载')
      else if (version && local !== version.hash)
        findings.set(
          p,
          local === base
            ? '等待下载'
            : base === version.hash
              ? '等待上传'
              : '待确认',
        )
    }
    this.auditPaths = findings
    const drift = findings.size
    for (const u of this.undo)
      if (
        this.disk.readBackup &&
        hash(await this.disk.readBackup(u.backup)) !== u.before
      )
        throw Error('撤销备份校验失败')
    return { objects: ids.size, drift }
  }
  async exportCurrent() {
    if (!this.previous || !this.disk.exportFile) throw Error('请先完成同步')
    const group = '当前版本-' + randomUUID()
    let count = 0
    for (const v of heads(this.previous).values()) {
      if (v.deleted || this.disk.allowed?.(v.path) === false) continue
      await this.disk.exportFile(
        group,
        v.path,
        await this.dav.get(v.hash, true),
      )
      count++
    }
    return { group, count }
  }
  async recover(s: Snapshot) {
    if (!this.disk.exportFile || !this.previous || !this.snapshots.includes(s))
      throw Error('快照不可用')
    const versions = this.history.slice(0, s.count)
    if (versions.length !== s.count || digest(versions) !== s.digest)
      throw Error('快照校验失败')
    const group = '快照-' + randomUUID()
    let count = 0
    for (const v of heads({ id: this.previous.id, versions }).values()) {
      if (v.deleted || this.disk.allowed?.(v.path) === false) continue
      await this.disk.exportFile(group, v.path, await this.dav.get(v.hash))
      count++
    }
    return { group, count }
  }
  autoMerge = false
  device = ''
  undo: Undo[] = []
  activity: EventRow[] = []
  private log(path: string, action: string) {
    const r = this.roundInfo
    if (r) r.actions[action] = (r.actions[action] || 0) + 1
    this.activity.unshift({ path, action, time: Date.now() })
    if (this.activity.length > 100) this.activity.pop()
  }
  private held = new Set<string>()
  private base = new Map<string, string>()
  private previous?: Index
  private folders = new Map<string, string>()
  private names = new Map<string, string>()
  private ambiguous = new Set<string>()
  private remote = new Map<string, Version>()
  private retry = new Map<string, number>()
  issues = new Map<string, Issue>()
  synced(p: string, h: string) {
    return (
      !this.remote.get(p)?.deleted &&
      this.base.get(p) === h &&
      this.remote.get(p)?.hash === h
    )
  }
  get history() {
    return this.previous?.versions ?? []
  }
  constructor(
    private dav: StorageBackend,
    private disk: Local,
    private state?: State,
  ) {
    if (state) {
      this.snapshots = (state.snapshots ?? []).filter(
        (s) =>
          Number.isSafeInteger(s.count) &&
          s.count > 0 &&
          validHash(s.digest) &&
          Number.isSafeInteger(s.time),
      )
      this.risks = (state.risks ?? [])
        .filter(
          (r) =>
            validHash(r.id) &&
            Number.isSafeInteger(r.at) &&
            ['loss', 'shrink', 'edit'].includes(r.kind),
        )
        .slice(-10000)
      this.cloud = new Set(state.cloud)
      this.pinned = new Set(state.pinned)
      for (const p of [...this.cloud, ...this.pinned])
        if (
          !safe(p) ||
          /\.(md|base|canvas)$/i.test(p) ||
          p.split('/').some((x) => x.startsWith('.'))
        )
          throw Error('附件记录损坏')
      this.anchors = new Map(state.anchors)
      this.identities = new Map(state.identities)
      this.policyAck = state.policyAck
      this.needsReview = !!state.review
      for (const [p, n] of this.anchors)
        if (!safe(p) || !Number.isSafeInteger(n) || n <= 0 || n > state.count)
          throw Error('本地基线版本损坏')
      this.seen = new Map(state.seen)
      this.firstSeen = new Map(state.firstSeen)
      this.trash = new Map(state.trash)
      this.intents = new Map(state.intents)
      for (const [p, i] of this.intents)
        if (
          !safe(p) ||
          !validHash(i.base) ||
          (i.target !== undefined && !safe(i.target))
        )
          throw Error('移除记录损坏')
      for (const [p, d] of this.trash)
        if (
          !safe(p) ||
          typeof d !== 'string' ||
          !d.startsWith('WebDAV-Recovery/回收站-') ||
          !safe(d.split('/').slice(1).join('/'))
        )
          throw Error('回收站记录损坏')
      for (const [h, t] of this.firstSeen)
        if (!validHash(h) || !Number.isSafeInteger(t) || t < 0)
          throw Error('移除时间记录损坏')
      this.held = new Set(state.held ?? [])
      this.undo = (state.undo ?? []).filter(
        (x) =>
          safe(x.path) &&
          validHash(x.before) &&
          validHash(x.after) &&
          typeof x.backup === 'string',
      )
      if (
        !state.id ||
        !Number.isSafeInteger(state.count) ||
        state.count < 0 ||
        !validHash(state.digest) ||
        !Array.isArray(state.base)
      )
        throw Error('本地同步记录损坏')
      for (const [p, h] of state.base) {
        if (!safe(p) || !validHash(h)) throw Error('本地基线异常')
        this.base.set(p, h)
      }
    }
  }
  private async checkpoint(index: Index) {
    this.snapshots.length = Math.min(this.retention, this.snapshots.length)
    const state = {
      cloud: [...this.cloud],
      pinned: [...this.pinned],
      lastChecked: Date.now(),
      id: index.id,
      count: index.versions.length,
      digest: digest(index.versions),
      anchors: [...this.anchors] as [string, number][],
      identities: [...this.identities] as [string, string][],
      review: this.needsReview,
      policyAck: this.policyAck,
      risks: this.risks,
      held: [...this.held],
      snapshots: [...this.snapshots],
      seen: [...this.seen],
      firstSeen: [...this.firstSeen],
      trash: [...this.trash],
      intents: [...this.intents],
      undo: [...this.undo],
      base: [...this.base] as [string, string][],
    }
    await this.disk.save(state)
    this.state = state
  }
  async inspect(p: string, issue: Issue) {
    const data = await this.disk.read(p)
    if (!data || !issue.remote || hash(data) !== issue.local)
      throw Error('文件发生变化')
    const remote = await this.dav.get(issue.remote)
    const localText = asText(data),
      remoteText = asText(remote)
    let proposed: string | undefined
    if (
      plainNote(p) &&
      issue.base &&
      localText !== undefined &&
      remoteText !== undefined &&
      localText &&
      remoteText
    ) {
      const base = asText(
        await this.dav.get(issue.base).catch(() => Buffer.alloc(0)),
      )
      if (base) proposed = merge(base, localText, remoteText)
    }
    return {
      localText,
      remoteText,
      proposed,
      leftSize: data.length,
      rightSize: remote.length,
    }
  }
  async restoreNote(v: Version) {
    if (!safe(v.path)) throw Error('文件名无效')
    const ext = extname(v.path),
      stem = v.path.slice(0, v.path.length - ext.length)
    const path = stem + ' (恢复 ' + randomUUID().slice(0, 8) + ')' + ext
    if (!safe(path) || this.disk.allowed?.(path) === false)
      throw Error('文件名超出同步范围')
    await this.disk.create(path, await this.dav.get(v.hash))
    this.log(path, '已另存')
    return path
  }
  async restore(v: Version) {
    return this.disk.copy(v.path, await this.dav.get(v.hash), '历史')
  }
  // Serialized by the plugin. Missing dirty set means a full reconciliation.
  async run(dirty?: Set<string>, choice?: Choice) {
    await this.disk.refreshExtras?.(
      this.previous && !this.forcePreview ? dirty : undefined,
    )
    const verified = new Set<string>()
    const copies = new Map<string, string>()
    const applied = new Map<string, string>()
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.round(verified, dirty, choice, copies, applied)
      } catch (e) {
        if (!(e instanceof Contention) || attempt >= 4) throw e
        // A locally applied merge must not be applied twice on a publish retry.
        if (choice && applied.has(choice.path))
          choice = {
            path: choice.path,
            issue: { ...choice.issue, local: applied.get(choice.path) },
          }
        for (const p of applied.keys()) dirty?.add(p)
        await new Promise((r) =>
          setTimeout(r, Math.round((30 + Math.random() * 60) * 2 ** attempt)),
        )
      }
    }
  }
  private async round(
    verified: Set<string>,
    dirty: Set<string> | undefined,
    choice: Choice | undefined,
    copies: Map<string, string>,
    applied: Map<string, string>,
  ) {
    this.roundInfo?.step('读取索引')
    const { index, tag } = await this.dav.read(!!this.state)
    if (this.state && index.id !== this.state.id) throw Error('索引被替换')
    this.roundInfo?.step('对比变化')
    const paths = new Set(dirty)
    for (const path of this.requested) paths.add(path)
    for (const [p, at] of this.retry) if (at <= Date.now()) paths.add(p)
    if (
      index === this.previous &&
      dirty &&
      !paths.size &&
      !choice &&
      !this.needsReview &&
      !this.forcePreview &&
      !this.lifecycleDirty &&
      !this.intents.size
    )
      return
    const overdue = !!(
      this.guard &&
      this.state?.lastChecked &&
      Date.now() - this.state.lastChecked >
        Math.max(1, this.offlineDays) * 86400000
    )
    const full =
      !dirty ||
      !this.previous ||
      this.needsReview ||
      overdue ||
      this.forcePreview
    if (index !== this.previous) {
      const s = this.state
      if (
        s &&
        (s.id !== index.id ||
          index.versions.length < s.count ||
          digest(index.versions.slice(0, s.count)) !== s.digest)
      )
        throw Error('远端索引被替换、回滚或截断，已停止同步')
      this.remote = heads(index)
      this.positions.clear()
      for (const [i, v] of index.versions.entries()) {
        this.positions.set(v.path, i + 1)
        if (
          !this.previous &&
          !s?.anchors &&
          i < (s?.count ?? 0) &&
          !v.deleted &&
          this.base.get(v.path) === v.hash
        )
          this.anchors.set(v.path, i + 1)
      }
      for (const v of index.versions.slice(s?.count ?? 0)) paths.add(v.path)
    }
    if (choice) paths.add(choice.path)
    if (full) {
      this.folders.clear()
      this.names.clear()
      this.ambiguous.clear()
      for (const p of this.disk.list()) paths.add(p)
      for (const p of this.remote.keys()) paths.add(p)
      for (const p of this.base.keys()) paths.add(p)
    }
    for (const [p, intent] of this.intents) {
      paths.add(p)
      if (intent.target) paths.add(intent.target)
    }
    const checked = new Map<string, string | undefined>()
    let approvedBatch = false
    let recheck = false
    if (this.guard) {
      const pair =
        this.dav.policy && this.dav.remotePolicy
          ? this.dav.policy + this.dav.remotePolicy
          : undefined
      const mismatch =
        pair &&
        this.dav.policy !== this.dav.remotePolicy &&
        this.policyAck !== pair
      const recent = this.risks.slice()
      let view = await plan(
        paths,
        this.disk,
        this.base,
        this.remote,
        !this.state,
        !!this.dav.upgrade,
        tag,
        this.intents,
        this.seen,
        recent,
        Date.now(),
        checked,
        this.needsReview ||
          !!this.approved ||
          !!mismatch ||
          overdue ||
          this.forcePreview ||
          this.reviewEach,
        this.cloud,
        this.pinned,
      )
      await this.disk.flushScan?.()
      if (
        view &&
        this.reviewEach &&
        view.entries.every(
          (x) => x.action === '附件按需下载' && !this.requested.has(x.path),
        ) &&
        !overdue &&
        !this.forcePreview &&
        !this.needsReview &&
        !mismatch &&
        this.state &&
        !this.dav.upgrade &&
        !this.approved
      )
        view = undefined
      if (
        view &&
        (overdue || this.forcePreview || this.reviewEach) &&
        view.token
      ) {
        if (overdue)
          view.reason = '这台设备已长时间未同步，请核对远端更新和本机改动。'
        else if (view.reason === '文件在执行期间发生变化，请重新核对。')
          view.reason = '同步预演。确认前不会发布或替换笔记。'
        view.token = hash(view.token + view.reason)
      }
      if (view)
        for (const row of view.entries)
          if (staged(row.path) && row.action === '下载')
            row.action = '另存配置副本'
      if (view && this.requested.size) {
        for (const x of view.entries)
          if (this.requested.has(x.path) && x.action === '附件按需下载')
            x.action = '下载'
        view.token = hash(
          view.token + JSON.stringify([...this.requested].sort()),
        )
      }
      if (view && mismatch) {
        view.reason =
          '同步范围或删除策略与最近写入设备不同，请核对两端设置后再继续。'
        view.token = hash(view.token + pair)
      }
      if (view && view.token && view.token !== this.approved) {
        this.approved = ''
        this.preview = view
        return
      }
      if (mismatch) this.policyAck = pair
      this.forcePreview = false
      approvedBatch = !!view?.token
      this.needsReview = false
      this.risks = approvedBatch ? [] : recent
      this.preview = undefined
      this.approved = ''
    }
    const { names, ambiguous } = this
    for (const p of paths) {
      if (!safe(p) || this.disk.allowed?.(p) === false) continue
      const k = key(p)
      if ((names.has(k) && names.get(k) !== p) || this.folders.has(k))
        ambiguous.add(k)
      let dir = ''
      for (const segment of p.split('/').slice(0, -1)) {
        dir = dir ? dir + '/' + segment : segment
        const prefix = key(dir)
        if (
          names.has(prefix) ||
          (this.folders.has(prefix) && this.folders.get(prefix) !== dir)
        )
          ambiguous.add(prefix)
        this.folders.set(prefix, dir)
      }
      names.set(k, p)
    }
    const changes: Version[] = []
    const rewritten = new Map<string, string>()
    const paired = new Map<string, string>()
    const removals = new Map<string, Intent>()
    const fileId = (p: string) =>
      this.remote.get(p)?.fileId ?? hash(index.id + '\0' + p)
    const record = (path: string, id: string, bytes: number) =>
      changes.push({
        path,
        hash: id,
        ...(this.dav.segmented ? { fileId: fileId(path), bytes } : {}),
        time: Date.now(),
        ...(this.device ? { device: this.device } : {}),
      })
    const uploaded = new Map<string, Promise<void>>()
    let changed =
      index !== this.previous ||
      this.lifecycleDirty ||
      approvedBatch ||
      !!(
        full &&
        this.state &&
        Date.now() - (this.state.lastChecked || 0) > 86400000
      )
    this.lifecycleDirty = false
    const checkRead = (p: string, value: string | undefined) => {
      if (this.guard && checked.has(p) && checked.get(p) !== value) {
        recheck = true
        throw Error('文件在执行期间发生变化，请重新核对。')
      }
    }
    const snapshot = () => {
      const last = this.snapshots[0]
      if (!index.versions.length || last?.count === index.versions.length)
        return
      this.snapshots.unshift({
        time: Date.now(),
        count: index.versions.length,
        digest: digest(index.versions),
      })
      this.snapshots.length = Math.min(this.snapshots.length, this.retention)
      changed = true
    }
    if (
      this.previous &&
      this.previous.versions.length < index.versions.length &&
      this.previous.versions.length &&
      this.snapshots[0]?.count !== this.previous.versions.length
    ) {
      this.snapshots.unshift({
        time: Date.now(),
        count: this.previous.versions.length,
        digest: digest(this.previous.versions),
      })
      this.snapshots.length = Math.min(this.snapshots.length, this.retention)
    }
    if (
      !this.previous &&
      this.state?.count &&
      index.versions.length > this.state.count &&
      this.snapshots[0]?.count !== this.state.count
    ) {
      this.snapshots.unshift({
        time: Date.now(),
        count: this.state.count,
        digest: this.state.digest,
      })
    }
    // Store the last committed restore point before applying any incoming edits.
    if (
      this.state &&
      this.state.count &&
      this.snapshots[0]?.count === this.state.count &&
      this.state.snapshots?.[0]?.count !== this.state.count
    ) {
      await this.disk.save({ ...this.state, snapshots: [...this.snapshots] })
    }
    const reconcile = async (p: string) => {
      if (!safe(p) || this.disk.allowed?.(p) === false) return
      this.retry.delete(p)
      const remote = this.remote.get(p)?.hash
      const base = this.base.get(p)
      try {
        let prefix = ''
        for (const part of key(p).split('/')) {
          prefix = prefix ? prefix + '/' + part : part
          if (ambiguous.has(prefix))
            throw Error('文件、目录、大小写或 Unicode 路径冲突')
        }
        const item = this.remote.get(p)
        const revision = this.positions.get(p)
        const stale =
          !!item &&
          !item.deleted &&
          base === remote &&
          this.anchors.get(p) !== revision
        this.deferred.delete(p)
        if (!item?.deleted && this.identities.delete(p)) changed = true
        if (
          !item?.deleted &&
          !stale &&
          p !== choice?.path &&
          this.dav.segmented &&
          (this.disk.size?.(p) ?? 0) > 8388608 &&
          this.disk.chunks &&
          this.disk.fingerprint &&
          this.dav.upload
        ) {
          const large = await this.disk.fingerprint(p)
          if (this.cloud.delete(p)) changed = true
          checkRead(p, large.id)
          if (large.length > 8388608)
            await this.disk.archive?.captureStream(
              p,
              large.id,
              large.length,
              this.disk.chunks(p),
            )
          if (
            large.length > 8388608 &&
            (large.id === remote || !remote || remote === base)
          ) {
            if (large.id !== remote) {
              await this.dav.upload(large.id, large.length, this.disk.chunks(p))
              record(p, large.id, large.length)
            } else if (base !== remote) {
              this.base.set(p, large.id)
              this.anchors.set(p, revision!)
              changed = true
            }
            this.issues.delete(p)
            if (this.held.delete(p)) changed = true
            if (this.seen.delete(p)) changed = true
            if (this.intents.delete(p)) changed = true
            return
          }
        }
        let data = await this.disk.read(p)
        checkRead(p, data === null ? undefined : hash(data))
        if (data) await this.disk.archive?.capture(p, data)
        else await this.disk.archive?.absent(p)
        let local = data === null ? undefined : hash(data)
        const selected = choice?.path === p
        let publish = selected && !choice.adopt
        const adopt = selected && choice.adopt
        if (
          selected &&
          (!local ||
            !remote ||
            (choice.issue.revision !== undefined &&
              choice.issue.revision !== revision) ||
            !!choice.issue.tombstone !== !!this.remote.get(p)?.deleted ||
            (choice.issue.time !== undefined &&
              choice.issue.time !== this.remote.get(p)?.time) ||
            choice.issue.local !== local ||
            choice.issue.remote !== remote)
        )
          throw Error('选择后文件发生变化，请重新检查')
        this.issues.delete(p)
        const head = this.remote.get(p)
        if (data) {
          if (this.cloud.delete(p)) changed = true
          if (this.intents.delete(p)) changed = true
          if (!head?.deleted && this.seen.delete(p)) changed = true
        }
        if (head?.deleted && !selected) {
          const remoteId = hash(JSON.stringify(head))
          // A file appearing after an observed deletion is a new local branch,
          // even when it happens to contain exactly the previous bytes.
          if (!data && !this.held.has(p)) {
            this.held.add(p)
            changed = true
          }
          if (this.intents.delete(p)) changed = true
          if (!this.smart && this.firstSeen.delete(remoteId)) changed = true
          if (data && this.smart && this.disk.identity) {
            const identity = await this.disk.identity(p)
            if (
              this.firstSeen.has(remoteId) &&
              identity !== this.identities.get(p)
            )
              this.held.add(p)
            if (!this.firstSeen.has(remoteId)) {
              this.identities.set(p, identity)
              changed = true
            }
          }
          if (this.smart && !this.firstSeen.has(remoteId)) {
            this.firstSeen.set(remoteId, Date.now())
            changed = true
          }
          const due = this.firstSeen.get(remoteId)! + this.delay
          if (
            data &&
            (local !== remote ||
              local !== base ||
              this.held.has(p) ||
              this.disk.recent?.(p))
          ) {
            if (!this.held.has(p)) {
              this.held.add(p)
              changed = true
            }
            const copy = await this.disk.copy(
              p,
              await this.dav.get(head.hash),
              '移除前',
            )
            await this.disk.copy(p, data, '本地')
            this.issues.set(p, {
              message: '另一台设备移除了这篇笔记，你的版本已保留。',
              local,
              remote,
              copy,
              time: head.time,
              tombstone: true,
              revision,
            })
            return
          }
          let msg = head.movedTo ? '已移至 ' + head.movedTo : '其他设备已移除'
          if (data && this.smart && !plainNote(p)) {
            msg += '，已保留本机文件，请核对后手动移除'
          } else if (data && this.smart && this.disk.recycle) {
            if (Date.now() < due) {
              this.retry.set(p, due)
              msg +=
                '，最早于 ' + new Date(due).toLocaleString() + ' 移入回收站'
            } else {
              if (head.movedTo) {
                const target = this.remote.get(head.movedTo),
                  other = await this.disk.read(head.movedTo)
                if (
                  !other ||
                  !target ||
                  target.deleted ||
                  hash(other) !== target.hash ||
                  target.fileId !== head.fileId
                ) {
                  this.retry.set(p, Date.now() + 5000)
                  this.issues.set(p, {
                    message: '请先核对移动后的文件，已保留原件。',
                  })
                  return
                }
              }
              await this.dav.get(head.hash, true)
              this.disk.assertSaved?.(p, data)
              snapshot()
              if (this.held.has(p))
                throw Error('文件已重新建立，请保留本地副本')
              const dest = await this.disk.recycle(
                p,
                data,
                this.identities.get(p),
              )
              this.held.add(p)
              this.trash.set(p, dest)
              this.log(p, '已移入回收站')
              changed = true
            }
          } else if (data) msg += '，安全模式保留本机文件'
          if (this.seen.get(p) !== remoteId) {
            this.seen.set(p, remoteId)
            changed = true
          }
          this.issues.set(p, {
            removed: true,
            copy: this.trash.get(p),
            message: msg,
            time: head.time,
          })
          return
        }
        if (head?.deleted && selected && choice.adopt)
          throw Error('请选择保留本机内容或从历史另存')
        if (
          !head?.deleted &&
          local === remote &&
          this.held.has(p) &&
          !selected
        ) {
          this.held.delete(p)
          changed = true
        }

        if (selected && choice.both && data && remote) {
          this.disk.assertSaved?.(p, data)
          const incoming = await this.dav.get(remote)
          const ext = extname(p),
            stem = p.slice(0, p.length - ext.length)
          const other =
            copies.get(p) ??
            stem + ' (另一版本 ' + randomUUID().slice(0, 10) + ')' + ext
          if (
            !safe(other) ||
            this.disk.allowed?.(other) === false ||
            ambiguous.has(key(other)) ||
            this.folders.has(key(other)) ||
            (names.has(key(other)) && names.get(key(other)) !== other) ||
            (!copies.has(p) && paths.has(other))
          )
            throw Error('保留两份时遇到文件名冲突')
          const existing = this.remote.get(other)
          if (existing && existing.hash !== remote)
            throw Error('同名副本已存在')
          const prior = await this.disk.read(other)
          if (prior && !prior.equals(incoming)) throw Error('同名副本已存在')
          if (!prior) await this.disk.create(other, incoming)
          copies.set(p, other)
          if (!existing) paired.set(p, other)
          this.log(other, '已另存')
        }
        const automatic =
          !selected &&
          !stale &&
          this.autoMerge &&
          base &&
          remote &&
          local &&
          local !== base &&
          remote !== base &&
          local !== remote &&
          remote !== emptyHash &&
          local !== emptyHash &&
          !this.held.has(p) &&
          !this.disk.recent?.(p)
        if (
          data &&
          remote &&
          local &&
          plainNote(p) &&
          (automatic ||
            (selected && (choice.merged !== undefined || choice.undo)))
        ) {
          const incoming = await this.dav.get(remote)
          let next: Buffer | undefined
          if (selected && choice.undo) {
            const undo = choice.undo
            if (
              !this.undo.includes(undo) ||
              undo.after !== local ||
              undo.after !== remote ||
              undo.path !== p ||
              !this.disk.readBackup
            )
              throw Error('撤销记录不可用')
            next = await this.disk.readBackup(undo.backup)
            if (hash(next) !== undo.before) throw Error('撤销副本发生变化')
          } else if (selected && choice.merged !== undefined) {
            if (
              !choice.merged.trim() ||
              Buffer.byteLength(choice.merged) > textLimit ||
              asText(data) === undefined ||
              asText(incoming) === undefined
            )
              throw Error('合并结果无效')
            next = Buffer.from(choice.merged)
          } else if (automatic && base) {
            const left = asText(data),
              right = asText(incoming)
            if (left && right) {
              const old = asText(await this.dav.get(base))
              const merged = old && merge(old, left, right)
              if (merged) next = Buffer.from(merged)
            }
          }
          if (next) {
            this.disk.assertSaved?.(p, data)
            const backup = await this.disk.copy(p, data, '合并前')
            await this.disk.copy(p, incoming, '服务器原稿')
            const nextHash = hash(next)
            if (!verified.has(nextHash)) {
              await this.dav.put(next)
              verified.add(nextHash)
            }
            await this.disk.replace(p, data, next, !!selected)
            if (selected && choice.undo)
              this.undo = this.undo.filter((x) => x !== choice.undo)
            else
              this.undo.unshift({
                path: p,
                before: local,
                after: nextHash,
                backup,
                time: Date.now(),
              })
            rewritten.set(p, nextHash)
            applied.set(p, nextHash)
            this.held.add(p)
            changed = true
            data = next
            local = nextHash
            publish = true
            this.log(p, selected && choice.undo ? '已撤销合并' : '已合并')
          }
        }
        if (local === remote && !head?.deleted) {
          if (this.held.delete(p)) changed = true
          if (local && (local !== base || this.anchors.get(p) !== revision)) {
            this.anchors.set(p, revision!)
            this.base.set(p, local)
            changed = true
          }
          return
        }
        if (!data) {
          if (!remote) return
          if (staged(p)) {
            const copy = await this.disk.copy(
              p,
              await this.dav.get(remote),
              '配置待核对',
            )
            this.issues.set(p, {
              copy,
              message: '配置已另存，请核对后手动安装 ' + copy,
            })
            return
          }
          if (base && !this.cloud.has(p)) {
            const intent = this.intents.get(p)
            if (
              intent &&
              this.smart &&
              this.dav.segmented &&
              !stale &&
              intent.base === base &&
              base === remote &&
              !this.held.has(p)
            )
              removals.set(p, intent)
            else if (intent) {
              this.intents.delete(p)
              changed = true
            }
            if (this.seen.get(p) !== remote) {
              this.seen.set(p, remote)
              changed = true
            }
            const copy =
              stale || remote !== base
                ? await this.restore(this.remote.get(p)!)
                : ''
            this.issues.set(p, {
              removed: true,
              copy,
              time: this.remote.get(p)?.time,
              message: copy
                ? '本地已删，远端更新已保存至 ' + copy
                : '本地缺失，保留远端',
            })
            return
          }
          if (
            (this.disk.lazy || this.cloud.has(p)) &&
            !this.pinned.has(p) &&
            !preference(p) &&
            !/\.md$/i.test(p) &&
            !this.requested.has(p)
          ) {
            this.deferred.add(p)
            return
          }
          if (
            item?.bytes &&
            item.bytes > 8388608 &&
            this.disk.receive &&
            this.dav.download
          )
            await this.disk.receive(
              p,
              remote,
              item.bytes,
              this.dav.download(remote, item.bytes),
            )
          else await this.disk.create(p, await this.dav.get(remote))
          this.base.set(p, remote)
          this.anchors.set(p, revision!)
          this.cloud.delete(p)
          this.requested.delete(p)
          this.log(p, '已下载')
          changed = true
        } else if (
          !remote ||
          (!stale && remote === base && data.length > 0 && !adopt) ||
          publish
        ) {
          if (!verified.has(local!)) {
            if (!uploaded.has(local!)) uploaded.set(local!, this.dav.put(data))
            await uploaded.get(local!)
            verified.add(local!)
          }
          record(p, local!, data.length)
        } else if (
          (adopt ||
            (local === base &&
              remote !== emptyHash &&
              !this.held.has(p) &&
              !this.disk.recent?.(p))) &&
          (plainNote(p) || (adopt && preference(p) && !staged(p)))
        ) {
          const incoming = await this.dav.get(remote)
          await this.disk.replace(p, data, incoming, !!adopt)
          this.held.delete(p)
          this.base.set(p, remote)
          this.anchors.set(p, revision!)
          this.log(p, '已更新')
          changed = true
        } else {
          const recent = local === base && plainNote(p)
          if (recent && !this.held.has(p)) {
            this.held.add(p)
            changed = true
          }
          const copy = await this.disk.copy(
            p,
            await this.dav.get(remote),
            '远端',
          )
          await this.disk.copy(p, data, '本地')
          this.issues.set(p, {
            message:
              (local === emptyHash || remote === emptyHash
                ? '检测到空文件，需确认。'
                : recent
                  ? '刚在本机编辑，已暂停更新。'
                  : '') +
              '保留双方版本，远端副本在 ' +
              copy,
            local,
            remote,
            copy,
            base,
            revision,
            time: this.remote.get(p)?.time,
          })
        }
      } catch (e) {
        if (
          remote &&
          remote !== base &&
          this.disk.recent?.(p) &&
          !this.held.has(p)
        ) {
          this.held.add(p)
          changed = true
        }
        if (String(e).includes('优先同步当前笔记')) {
          this.retry.set(p, Date.now() + 400)
          return
        }
        this.retry.set(p, Date.now() + 30000)
        this.issues.set(p, { message: String(e) })
      }
    }
    // Bound simultaneous file reads and DAV transfers. Paths are unique per batch.
    const sorted = [...paths].sort(
      (a, b) =>
        priority(a, this.active, this.open) -
        priority(b, this.active, this.open),
    )
    this.queued = new Set(sorted)
    // Only one large payload in memory. Other workers continue processing notes.
    const large = (p: string) =>
      Math.max(this.disk.size?.(p) ?? 0, this.remote.get(p)?.bytes ?? 0) >
      8 * 1048576
    if (this.roundInfo) {
      this.roundInfo.step('处理文件')
      this.roundInfo.total += sorted.length
    }
    const big = sorted.filter(large)
    const queue = sorted.filter((p) => !large(p)).values()
    const running = this.inFlight
    await Promise.all(
      Array.from({ length: 3 }, async (_, worker) => {
        const consume = async (p: string) => {
          this.queued.delete(p)
          running.add(p)
          try {
            await reconcile(p)
          } finally {
            if (this.roundInfo) this.roundInfo.done++
            running.delete(p)
          }
        }
        for (const p of queue) await consume(p)
        if (worker === 0) for (const p of big) await consume(p)
      }),
    )
    await this.disk.archive?.checkpoint()
    this.queued.clear()
    for (const [path, intent] of removals) {
      if ((await this.disk.read(path)) !== null) continue
      if (intent.target) {
        const dest = changes.find((v) => v.path === intent.target)
        if (
          !dest ||
          this.remote.has(intent.target) ||
          this.issues.has(intent.target)
        ) {
          this.intents.delete(path)
          changed = true
          this.issues.set(path, {
            message: '移动目标有变化，原路径已保留。',
            removed: true,
          })
          continue
        }
        const actual = await this.disk.read(intent.target)
        if (!actual || hash(actual) !== dest.hash) continue
        dest.fileId = fileId(path)
      }
      await this.dav.get(intent.base, true)
      changes.push({
        path,
        hash: intent.base,
        deleted: true,
        time: Date.now(),
        fileId: fileId(path),
        ...(intent.target ? { movedTo: intent.target } : {}),
      })
    }
    // Persist recoverability even if publication loses the race or the connection.
    if (rewritten.size) await this.checkpoint(index)
    if (choice && !choice.adopt) {
      const n = changes.findIndex((v) => v.path === choice.path)
      if (n >= 0) {
        try {
          const latest = await this.disk.read(choice.path)
          if (
            !latest ||
            hash(latest) !== (rewritten.get(choice.path) ?? choice.issue.local)
          )
            throw Error('发布前文件发生变化，请重新检查')
          this.disk.assertSaved?.(choice.path, latest)
        } catch (e) {
          changes.splice(n, 1)
          this.issues.set(choice.path, { message: String(e) })
          this.retry.set(choice.path, Date.now() + 5000)
        }
      }
    }
    for (const [original, other] of paired) {
      if (
        changes.some((v) => v.path === original) &&
        !changes.some((v) => v.path === other)
      ) {
        const otherData = await this.disk.read(other)
        const expected = this.remote.get(original)!.hash
        if (!otherData || hash(otherData) !== expected)
          throw Error('副本发生变化，请重新比较')
        record(other, expected, otherData.length)
      }
    }
    for (const [p, expected] of rewritten) {
      if (!changes.some((v) => v.path === p)) continue
      const current = await this.disk.read(p)
      if (!current || hash(current) !== expected)
        throw Error('合并后笔记发生变化，请重新比较')
      this.disk.assertSaved?.(p, current)
    }
    let next = index
    if (changes.length || !tag || this.dav.upgrade) {
      snapshot()
      next = { id: index.id, versions: index.versions.concat(changes) }
      heads(next)
      if (
        this.guard &&
        this.state &&
        this.snapshots[0]?.count === index.versions.length
      )
        await this.disk.save({ ...this.state, snapshots: [...this.snapshots] })
      this.roundInfo?.step('提交索引')
      await this.dav.commit(next, tag)
      changes.forEach((v, i) =>
        this.positions.set(v.path, index.versions.length + i + 1),
      )
      for (const v of changes) {
        if (v.deleted) {
          this.held.add(v.path)
          this.intents.delete(v.path)
          this.seen.set(v.path, hash(JSON.stringify(v)))
          this.issues.set(v.path, {
            message: v.movedTo
              ? '已移至 ' + v.movedTo
              : '已记录移除，历史仍可找回',
            removed: true,
            time: v.time,
          })
          this.log(v.path, v.movedTo ? '已移动' : '已移除')
          continue
        }
        if (!rewritten.has(v.path))
          this.log(v.path, this.remote.has(v.path) ? '已同步' : '已新增')
        this.held.delete(v.path)
        this.base.set(v.path, v.hash)
        this.anchors.set(v.path, this.positions.get(v.path)!)
      }
      changed = true
    }
    if (recheck) {
      this.needsReview = true
      changed = true
    }
    this.roundInfo?.step('保存进度')
    if (changed || this.lifecycleDirty) await this.checkpoint(next)
    this.previous = next
    if (next !== index) for (const v of changes) this.remote.set(v.path, v)
    if (recheck) {
      const all = new Set([
        ...this.disk.list(),
        ...this.base.keys(),
        ...this.remote.keys(),
      ])
      const updated = await this.dav.read(true)
      this.preview = await plan(
        all,
        this.disk,
        this.base,
        heads(updated.index),
        false,
        false,
        updated.tag,
        this.intents,
        this.seen,
        this.risks.slice(),
        Date.now(),
        undefined,
        true,
        this.cloud,
        this.pinned,
      )
    }
  }
}
