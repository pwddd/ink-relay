import { test } from 'node:test'
import assert from 'node:assert/strict'
import { merge, compare, assemble, asText, highlights } from '../src/merge'
import { counts, explain } from '../src/feedback'
test('text comparison round trips both columns including CRLF, empty files, insertions and Unicode', () => {
  for (const a of ['', '一\r\n\r\n二', 'A\n\nB', '\n', '😃', 'D\n\nC\n\nA'])
    for (const b of ['', 'A\n\nB', '一\r\n\r\n三', 'D\n\nA', '🙂']) {
      const parts = compare(a, b)
      assert.equal(
        assemble(
          parts,
          parts.map(() => 'left'),
        ),
        a,
      )
      assert.equal(
        assemble(
          parts,
          parts.map(() => 'right'),
        ),
        b,
      )
    }
  const parts = compare('甲\n\n乙', '丙\n\n丁')
  assert.equal(assemble(parts, ['left', 'right']), '甲\n\n丁')
  assert.equal(assemble(parts, ['both', 'left']), '甲\n\n丙\n\n乙')
  assert.throws(() => assemble(parts, []))
  assert(highlights(parts[0])?.some((x) => x.added))
})
test('ambiguous and structured merges are never automatic', () => {
  for (const s of [
    '# a',
    '- [ ] a',
    '~~~',
    '|a|',
    '>a',
    '[[a]]',
    '  indented',
    '---',
    '1. a',
    '\uFEFFa',
    '<tag>',
    '%%',
    'a\r',
  ]) {
    assert.equal(merge(s + '\n\nb', 'x\n\nb', s + '\n\ny'), undefined)
  }
  for (const a of ['b\n\na', 'a\n\na', 'x', 'x\n\ny\n\nz', 'x\n\ny'])
    assert.equal(merge('a\n\nb', a, 'a\n\nz'), undefined)
  assert.equal(asText(Buffer.from([255])), undefined)
  assert.equal(asText(Buffer.alloc(260000)), undefined)
})
test('removed notes do not inflate warnings and critical errors pause', () => {
  assert.deepEqual(
    counts(
      new Map([
        ['a', { removed: true, message: '' }],
        ['b', { remote: 'abc', message: '' }],
        ['c', { message: 'x' }],
      ]),
    ),
    { removed: 1, conflicts: 1, errors: 1 },
  )
  for (const s of [
    'WebDAV HTTP 401',
    'ENOSPC',
    '提交结果未知',
    '证书',
    '索引被替换',
  ])
    assert(explain(s).critical)
  assert(!explain('WebDAV HTTP 503').critical)
})
import { interval, priority } from '../src/safety'
test('polling adjusts to idle, co-writing, background and failure; active file wins priority', () => {
  assert.deepEqual(
    [
      interval(3, 0, false, false, 0),
      interval(3, 35000, true, false, 0),
      interval(3, 125000, false, false, 0),
      interval(3, 5, false, true, 0),
      interval(3, 0, true, false, 20),
    ],
    [2000, 1000, 30000, 60000, 60000],
  )
  const rank = (p: string) => priority(p, 'active.md', new Set(['open.md']))
  assert.deepEqual(
    ['movie.mp4', 'new.md', 'open.md', 'active.md', 'a.pdf'].sort(
      (a, b) => rank(a) - rank(b),
    ),
    ['active.md', 'open.md', 'new.md', 'a.pdf', 'movie.mp4'],
  )
})
