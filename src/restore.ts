import { promises as fs, constants } from 'node:fs'
import { join, dirname, resolve, basename } from 'node:path'
import { Dav, heads, safe, validHash, limit } from './dav'
import { related } from './channels'
export async function restore(source: string, target: string, secret = '') {
  const root = await fs.realpath(source)
  const out = join(
    await fs.realpath(dirname(resolve(target))),
    basename(resolve(target)),
  )
  if (related(root, out)) throw Error('请选择独立输出目录')
  const dav = new Dav(
    'https://offline.invalid/',
    '',
    '',
    60000,
    false,
    true,
    '',
    {
      folder: {
        async request(method, name) {
          if (
            method !== 'GET' ||
            !(
              name === 'index.json' ||
              validHash(name) ||
              /^parts-[a-f0-9]{64}\.json$/.test(name)
            )
          )
            throw Error('对象名异常')
          const path = join(root, name)
          try {
            const st = await fs.lstat(path)
            if (!st.isFile() || st.nlink !== 1 || st.size > limit + 64)
              throw Error('对象异常')
            return {
              status: 200,
              data: await fs.readFile(path, {
                flag: constants.O_RDONLY | constants.O_NOFOLLOW,
              }),
            }
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT')
              return { status: 404, data: Buffer.alloc(0) }
            throw error
          }
        },
      },
    },
  ).configure(!!secret, secret)
  const files = heads(await dav.audit())
  await fs.mkdir(out, { mode: 0o700 })
  let count = 0
  for (const v of files.values()) {
    if (v.deleted) continue
    const data = await dav.get(v.hash, true)
    const file = join(
      out,
      ...(safe(v.path) ? [] : ['WebDAV-Recovery', '可选配置']),
      v.path,
    )
    await fs.mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await fs.writeFile(file, data, { flag: 'wx', mode: 0o600 })
    count++
  }
  return count
}
if (require.main === module) {
  const [source, target] = process.argv.slice(2)
  if (!source || !target)
    throw Error('node ink-relay-restore.cjs <远端镜像目录> <新目录>')
  restore(source, target, process.env.INK_RELAY_KEY)
    .then((count) => console.log('已校验并恢复', count, '个文件'))
    .catch((e) => {
      console.error('恢复未完成，请保留源目录。', e.message)
      process.exitCode = 1
    })
}
