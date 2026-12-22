export const issueHome = 'https://github.com/pwddd/ink-relay/issues'
export const kinds = [
  [
    'Bug',
    '故障（Bug）',
    'Bug',
    '做了什么？期待什么结果？实际发生了什么？',
    'Steps, expected result and actual result',
  ],
  [
    '建议',
    '反馈建议',
    'Suggestion',
    '哪一步不方便？你希望怎么改进？',
    'What could work better?',
  ],
  [
    '新功能',
    '新功能',
    'Feature request',
    '你想完成什么？希望续墨怎样帮你？',
    'What would you like to do?',
  ],
  [
    '其他',
    '其他问题',
    'Other',
    '请描述你想讨论的问题。',
    'What would you like to discuss?',
  ],
] as const
export type Draft = { title: string; body: string }
export function issueDraft(
  index: number,
  title: string,
  body: string,
  version: string,
): Draft {
  const kind = kinds[index]
  title = title.trim().replace(/[\r\n]+/g, ' ')
  body = body.trim()
  if (!kind || !title || !body || title.length > 120 || body.length > 6000)
    throw Error('input')
  if (
    /github_pat_|gh[pousr]_[a-zA-Z0-9]{12,}|https?:\/\/[^\s/]+:[^\s/]+@|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(
      title + ' ' + body,
    )
  )
    throw Error('private')
  return {
    title: '[' + kind[0] + '] ' + title,
    body: body + '\n\n---\nInkRelay ' + version,
  }
}
export function webDraft(draft: Draft) {
  const qs = new URLSearchParams(draft)
  const full = issueHome + '/new?' + qs
  if (full.length <= 7500) return { url: full, copy: false }
  qs.delete('body')
  return { url: issueHome + '/new?' + qs, copy: true }
}
export async function sendIssue(
  draft: Draft,
  token: string,
  post: typeof fetch = fetch,
) {
  token = token.trim()
  if (!token || /\s/.test(token) || token.length > 512) throw Error('auth')
  if (draft.body.includes(token) || draft.title.includes(token))
    throw Error('private')
  const response = await post(
    'https://api.github.com/repos/pwddd/ink-relay/issues',
    {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(draft),
      signal: AbortSignal.timeout(20000),
    },
  )
  if (response.status === 401) throw Error('auth')
  if (response.status === 403 || response.status === 429) throw Error('denied')
  if (response.status === 422) throw Error('input')
  if (response.status !== 201) throw Error('unknown')
  const { number } = await response.json()
  if (!Number.isSafeInteger(number) || number < 1) throw Error('unknown')
  return issueHome + '/' + number
}
