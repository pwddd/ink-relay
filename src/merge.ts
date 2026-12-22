import { diffArrays, diffWordsWithSpace } from 'diff'
export type Part = { left: string; right: string; different: boolean }
export type PickSide = 'left' | 'right' | 'both'
export const textLimit = 256 * 1024
export function asText(bytes: Buffer) {
  if (bytes.length > textLimit || bytes.includes(0)) return
  const text = bytes.toString('utf8')
  if (Buffer.from(text).equals(bytes)) return text
}
// Separators belong to their preceding paragraph. Joining either column
// must reconstruct its source byte for byte, including trailing newlines.
const paragraphs = (s: string) => s.split(/(?<=\n\r?\n)/).filter(Boolean)
export function compare(left: string, right: string): Part[] {
  const changes = diffArrays(paragraphs(left), paragraphs(right), {
    maxEditLength: 500,
    timeout: 80,
  })
  if (!changes || changes.length > 200)
    return [{ left, right, different: left !== right }]
  const parts: Part[] = []
  for (const change of changes) {
    const text = change.value.join('')
    if (!change.added && !change.removed) {
      parts.push({ left: text, right: text, different: false })
      continue
    }
    let part = parts.at(-1)
    if (!part?.different) {
      part = { left: '', right: '', different: true }
      parts.push(part)
    }
    if (change.added) part.right += text
    else part.left += text
  }
  // Offer independent choices when consecutive replacements align.
  return parts.flatMap((p) => {
    if (!p.different) return [p]
    const a = paragraphs(p.left),
      b = paragraphs(p.right)
    if (a.length !== b.length || a.length > 100) return [p]
    return a.map((v, i) => ({ left: v, right: b[i], different: v !== b[i] }))
  })
}
export function assemble(parts: Part[], picks: PickSide[]) {
  return parts
    .map((p, i) => {
      if (!p.different) return p.left
      const which = picks[i]
      if (!which) throw Error('请选择每个不同段落的内容')
      if (which === 'both')
        return p.left && p.right
          ? p.left + (p.left.endsWith('\n\n') ? '' : '\n\n') + p.right
          : p.left || p.right
      return p[which]
    })
    .join('')
}
export function highlights(p: Part) {
  if (!p.different || p.left.length + p.right.length > 8000) return
  return diffWordsWithSpace(p.left, p.right, {
    maxEditLength: 250,
    timeout: 25,
  })
}
// Conservative three-way merge. Never guess alignment across reordered,
// inserted, missing, duplicate, or structured paragraphs.
export function merge(
  base: string,
  local: string,
  remote: string,
): string | undefined {
  const texts = [base, local, remote]
  if (
    texts.some(
      (s) =>
        !s.trim() ||
        Buffer.byteLength(s) > textLimit ||
        /[\r\0\uFEFF`|<>\[\]{}~]/.test(s) ||
        /^(?:[ \t]|[-+*#>:%]|\d+[.)]\s|=+\s*$|_+\s*$)/m.test(s) ||
        /\n{3}/.test(s),
    )
  )
    return
  const [a, b, c] = texts.map(paragraphs)
  if (a.length < 2 || a.length !== b.length || a.length !== c.length) return
  const seen = new Map<string, number>()
  for (const list of [a, b, c])
    for (const [i, part] of list.entries()) {
      const name = part.trim()
      if (!name || (seen.has(name) && seen.get(name) !== i)) return
      seen.set(name, i)
    }
  const result: string[] = []
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i] && a[i] !== c[i] && b[i] !== c[i]) return
    result.push(b[i] === a[i] ? c[i] : b[i])
  }
  const joined = result.join('')
  if (
    joined === local ||
    joined === remote ||
    Buffer.byteLength(joined) > textLimit
  )
    return
  return joined
}
