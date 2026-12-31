import {
  randomUUID,
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  hkdfSync,
} from 'node:crypto'
import type { Config } from './main'

const magic = Buffer.from('INKRELAY1\0')
const encode = (b: Buffer) =>
  b
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
export const generateKey = () => encode(randomBytes(32))
export type Keys = { recovery?: string; session?: string }
export function storedKeys(
  c: Config,
  get: (id: string) => string | null,
): Keys {
  return {
    recovery: c.encrypted && c.keyRef ? (get(c.keyRef) ?? '') : '',
    session: c.channel === 's3' && c.tokenRef ? (get(c.tokenRef) ?? '') : '',
  }
}
export class Envelope {
  private dataKey: Buffer
  private nameKey: Buffer
  constructor(encoded: string) {
    if (
      !/^[\w-]{43}$/.test(encoded) ||
      encode(Buffer.from(encoded, 'base64')) !== encoded
    )
      throw Error('请输入完整的 43 位恢复密钥')
    const derive = (label: string) =>
      Buffer.from(
        hkdfSync(
          'sha256',
          Buffer.from(encoded, 'base64'),
          'ink-relay-v1',
          label,
          32,
        ),
      )
    this.dataKey = derive('data')
    this.nameKey = derive('names')
  }
  name(logical: string) {
    if (logical === 'index.json') return logical
    return createHmac('sha256', this.nameKey).update(logical).digest('hex')
  }
  seal(name: string, b: Buffer) {
    const iv = randomBytes(12)
    const c = createCipheriv('aes-256-gcm', this.dataKey, iv)
    c.setAAD(Buffer.from(name))
    const ciphertext = Buffer.concat([c.update(b), c.final()])
    return Buffer.concat([magic, iv, c.getAuthTag(), ciphertext])
  }
  static wrapped(b: Buffer) {
    return b.subarray(0, magic.length).equals(magic)
  }
  open(name: string, b: Buffer) {
    if (!Envelope.wrapped(b))
      throw Error('加密设置与远端不一致，请选择新的专用目录')
    const n = magic.length
    try {
      const d = createDecipheriv(
        'aes-256-gcm',
        this.dataKey,
        b.subarray(n, n + 12),
        { authTagLength: 16 },
      )
      d.setAAD(Buffer.from(name))
      d.setAuthTag(b.subarray(n + 12, n + 28))
      return Buffer.concat([d.update(b.subarray(n + 28)), d.final()])
    } catch {
      throw Error('恢复密钥不匹配或加密内容校验失败')
    }
  }
}

type Store = { setSecret(id: string, value: string): void }
export async function persistCredentials(
  store: Store,
  previous: Config,
  next: Config,
  values: { secret?: string; keyRef?: string; tokenRef?: string },
  save: () => Promise<void>,
) {
  const fields = ['secret', 'keyRef', 'tokenRef'] as const
  const created: string[] = []
  const clear = (id: string) => {
    if (/^ink-relay-[0-9a-f-]{36}$/.test(id)) store.setSecret(id, '')
  }
  try {
    for (const field of fields) {
      const v = values[field]
      if (v === undefined) continue
      if (!v) {
        next[field] = ''
        continue
      }
      const id = 'ink-relay-' + randomUUID()
      created.push(id)
      store.setSecret(id, v)
      next[field] = id
    }
    await save()
  } catch (e) {
    for (const id of created) clear(id)
    throw e
  }
  for (const field of fields) {
    const id = previous[field]
    if (id && !fields.some((k) => next[k] === id)) clear(id)
  }
}
