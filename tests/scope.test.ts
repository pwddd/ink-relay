import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { App } from 'obsidian'
import type { Config } from '../src/main'
import { Disk } from '../src/local'
import { coverage } from '../src/health'
import { connect } from '../src/channels'

const paths = [
  '项目/记录.jsonl',
  '项目/文稿.md',
  '项目/草稿/a.md',
  '项目集/b.JSONL',
  '其他.jsonl',
  '超大.jsonl',
  '.jsonl',
  '.cache/log.jsonl',
  'Config/a.jsonl',
  'WebDAV-Recovery/a.jsonl',
]
const app = {
  vault: {
    configDir: 'Config',
    adapter: { getBasePath: () => '/tmp' },
    getFiles: () =>
      paths.map((path) => ({
        path,
        stat: { size: path === '超大.jsonl' ? 1048577 : 1048576 },
      })),
  },
} as unknown as App
const config = {
  include: '',
  exclude: '',
  maxMB: 1,
  notesOnly: false,
  channel: 'folder',
  url: '/tmp/repo',
} as Config

test('scope identifies JSONL attachments, hidden entries, config, recovery and exact size threshold', () => {
  const report = coverage(app, config)
  assert.equal(report.included, 5)
  assert.deepEqual(
    report.files.map((f) => f.reason),
    [
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'size',
      'hidden',
      'hidden',
      'config',
      'recovery',
    ],
  )
  for (const lazy of [false, true])
    for (const reviewEach of [false, true])
      assert.deepEqual(coverage(app, { ...config, lazy, reviewEach }), report)
  const notes = coverage(app, { ...config, notesOnly: true })
  assert.equal(notes.included, 2)
  assert.equal(notes.files[0].reason, 'notesOnly')
})

test('include and exclude use identical boundaries in the settings and disk adapter, exclusion wins', () => {
  const cfg = {
    ...config,
    include: '项目/\n其他.JSONL',
    exclude: '项目/草稿/\n其他.jsonl',
  }
  const disk = new Disk(
    app,
    '.plugin',
    'test',
    cfg.exclude.split('\n'),
    () => true,
    undefined,
    undefined,
    1048576,
    false,
    cfg.include.split('\n'),
  )
  const report = coverage(app, cfg)
  assert.deepEqual(disk.list(), ['项目/记录.jsonl', '项目/文稿.md'])
  assert.deepEqual(
    report.files.filter((f) => !f.reason).map((f) => f.path),
    disk.list(),
  )
  assert.equal(report.files[2].reason, 'excluded')
  assert.equal(report.files[3].reason, 'outside')
  assert.equal(report.files[4].reason, 'excluded')
})

test('devices detect different include lists, but ignore order and blank lines', () => {
  const policy = (include: string) =>
    connect({ ...config, include }, '', '/tmp/vault').policy
  assert.equal(policy(''), policy('  \n'))
  assert.equal(policy('a\nb'), policy(' b \na'))
  assert.notEqual(policy('a'), policy('b'))
  assert.notEqual(policy(''), policy('a'))
})
