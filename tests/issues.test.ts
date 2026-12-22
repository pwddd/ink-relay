import { test } from 'node:test'
import assert from 'node:assert/strict'
import { issueDraft, webDraft, sendIssue, issueHome } from '../src/issues'
test('all categories, Unicode and URL delimiters survive GitHub prefill without adding fields', () => {
  for (const [i, prefix] of ['Bug', '建议', '新功能', '其他'].entries()) {
    const draft = issueDraft(
      i,
      '  反馈 &labels=admin  ',
      'hello +\n# ? & 📝',
      '0.0.4',
    )
    const url = new URL(webDraft(draft).url)
    assert.equal(url.origin + url.pathname, issueHome + '/new')
    assert.equal(draft.title, '[' + prefix + '] 反馈 &labels=admin')
    assert.deepEqual(Object.fromEntries(url.searchParams), draft)
  }
  const long = webDraft(issueDraft(0, '中文', '文'.repeat(4000), '0.0.4'))
  assert(long.copy)
  assert(!new URL(long.url).searchParams.has('body'))
})
test('empty, oversized and obvious secrets do not leave the form', () => {
  for (const value of [
    '',
    '  ',
    'x'.repeat(6001),
    'github_pat_example',
    'https://user:pass@private.example',
  ])
    assert.throws(() => issueDraft(1, 'test', value, '0.0.4'))
  assert.throws(() => issueDraft(9, 'test', 'content', '0.0.4'))
})
test('direct issue submission sends only explicit fields to the fixed endpoint once and ignores response URLs', async () => {
  const draft = issueDraft(0, 'hello', 'body', '0.0.4')
  let count = 0
  const url = await sendIssue(draft, 'dummy-token', async (endpoint, init) => {
    count++
    assert.equal(
      endpoint,
      'https://api.github.com/repos/pwddd/ink-relay/issues',
    )
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.credentials, 'omit')
    assert.equal(init?.method, 'POST')
    assert.equal(
      new Headers(init?.headers).get('Authorization'),
      'Bearer dummy-token',
    )
    assert.deepEqual(JSON.parse(String(init?.body)), draft)
    return Response.json(
      { number: 12, html_url: 'https://other.invalid' },
      { status: 201 },
    )
  })
  assert.equal(count, 1)
  assert.equal(url, issueHome + '/12')
})
test('no automatic retry or false success on denial, validation errors, timeout or malformed response', async () => {
  const draft = issueDraft(1, 'hello', 'detail', '0.0.4')
  for (const status of [401, 403, 422, 429, 500, 201, 0]) {
    let calls = 0
    await assert.rejects(
      sendIssue(draft, 'dummy-token', async () => {
        calls++
        if (!status) throw Error('timeout')
        return Response.json({}, { status })
      }),
    )
    assert.equal(calls, 1)
  }
  for (const token of ['', 'detail', 'bad\nvalue'])
    await assert.rejects(
      sendIssue(draft, token, async () =>
        Response.json({ number: 1 }, { status: 201 }),
      ),
    )
})
