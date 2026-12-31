// Browser-only bindings for the protocol bundle. Network I/O uses requestUrl.
import { sha256 } from '@noble/hashes/sha256'
import { hmac } from '@noble/hashes/hmac'
import { hkdf } from '@noble/hashes/hkdf'
import { gcm } from '@noble/ciphers/aes'
export const randomUUID = () => crypto.randomUUID()
export const randomBytes = (n: number) =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(n)))
function digest(
  d: ReturnType<typeof sha256.create> | ReturnType<typeof hmac.create>,
) {
  return {
    update(input: string | Buffer) {
      d.update(Buffer.from(input))
      return this
    },
    digest() {
      return Buffer.from(d.digest()).toString('hex')
    },
  }
}
export const createHash = () => digest(sha256.create())
export const createHmac = (_: string, key: Buffer) =>
  digest(hmac.create(sha256, key))
export const hkdfSync = (
  _: string,
  key: Buffer,
  salt: string,
  label: string,
  n: number,
) => hkdf(sha256, key, salt, label, n)
function cipher(key: Buffer, iv: Buffer, open: boolean) {
  let aad: Buffer, tag: Buffer
  return {
    setAAD(b: Buffer) {
      aad = b
    },
    setAuthTag(b: Buffer) {
      tag = b
    },
    getAuthTag() {
      return tag
    },
    update(b: Buffer) {
      const box = gcm(
        Uint8Array.from(key),
        Uint8Array.from(iv),
        Uint8Array.from(aad),
      )
      if (open)
        return Buffer.from(
          box.decrypt(Uint8Array.from(Buffer.concat([b, tag]))),
        )
      const sealed = Buffer.from(box.encrypt(Uint8Array.from(b)))
      tag = sealed.subarray(-16)
      return sealed.subarray(0, -16)
    },
    final() {
      return Buffer.alloc(0)
    },
  }
}
export const createCipheriv = (_: string, k: Buffer, i: Buffer) =>
  cipher(k, i, false)
export const createDecipheriv = (_: string, k: Buffer, i: Buffer) =>
  cipher(k, i, true)
export const extname = (p: string) => p.match(/\.[^./]*$/)?.[0] || ''
export function sign() {
  throw Error('移动版仅支持 WebDAV')
}
export default { request: sign }
