import { test } from 'node:test'
import { once } from 'node:events'
import { createServer, AddressInfo } from 'node:net'
import { spawn } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { Dav } from '../src/dav'
import { Engine } from '../src/engine'
import { Presence } from '../src/presence'
import { Disk } from '../src/local'
import type { App } from 'obsidian'

test(
  'macOS Apache mod_dav + two separate on-disk vaults',
  { skip: !existsSync('/usr/libexec/apache2/mod_dav_fs.so'), timeout: 20000 },
  async (t) => {
    const root = await fs.mkdtemp(join(tmpdir(), 'sync-dav-'))
    t.after(() => fs.rm(root, { recursive: true, force: true }))
    const web = join(root, 'remote')
    await fs.mkdir(web)
    const s = createServer().listen(0, '127.0.0.1')
    await once(s, 'listening')
    const port = (s.address() as AddressInfo).port
    s.close()
    await once(s, 'close')
    const config = join(root, 'httpd.conf')
    const modules = [
      'mpm_event',
      'authz_core',
      'authz_host',
      'unixd',
      'dav',
      'dav_fs',
    ]
    await fs.writeFile(
      config,
      `ServerRoot "${root}"
Listen 127.0.0.1:${port}
ServerName localhost
PidFile "${root}/pid"
ErrorLog "${root}/log"
${modules.map((m) => 'LoadModule ' + m + '_module /usr/libexec/apache2/mod_' + m + '.so').join('\n')}
DavLockDB "${root}/locks"
DocumentRoot "${web}"
<Directory "${web}">
  Require local
  Dav On
  FileETag Digest
</Directory>
`,
    )
    const proc = spawn('/usr/sbin/httpd', ['-X', '-f', config])
    let err = ''
    proc.stderr.on('data', (b) => (err += b))
    t.after(async () => {
      if (proc.exitCode === null && proc.signalCode === null) {
        const done = once(proc, 'exit')
        proc.kill()
        await done
      }
    })
    const url = 'http://127.0.0.1:' + port + '/'
    const grant = JSON.stringify([url, 'test'])
    for (let i = 0; i < 50; i++) {
      if (proc.exitCode !== null)
        throw Error(
          err + (await fs.readFile(join(root, 'log'), 'utf8').catch(() => '')),
        )
      try {
        await fetch(url, { method: 'OPTIONS' })
        break
      } catch {
        await new Promise((r) => setTimeout(r, 40))
      }
    }
    const device = async (name: string) => {
      const dir = join(root, name)
      await fs.mkdir(dir)
      const app = {
        vault: {
          adapter: { getBasePath: () => dir },
          getFiles: () => [{ path: 'note.md' }],
          getFileByPath: (path: string) => ({ path }),
          process: async (
            { path }: { path: string },
            fn: (s: string) => string,
          ) =>
            fs.writeFile(
              join(dir, path),
              fn(await fs.readFile(join(dir, path), 'utf8')),
            ),
        },
        workspace: { getLeavesOfType: () => [], iterateAllLeaves: () => {} },
      } as unknown as App
      const disk = new Disk(app, '.', 'test', [], () => true)
      return {
        engine: new Engine(
          new Dav(url, 'test', 'test', 60000, false, false, grant),
          disk,
        ),
        file: join(dir, 'note.md'),
        disk,
      }
    }
    const a = await device('a'),
      b = await device('b')
    await fs.writeFile(a.file, 'init')
    await a.engine.run()
    await b.engine.run()
    assert.equal(await fs.readFile(b.file, 'utf8'), 'init')
    const probe = new Dav(url, 'test', 'test', 60000, false, false, grant)
    await probe.test()
    probe.close()
    const alice = new Presence(
      new Dav(url, 'test', 'test', 60000, false, false, grant),
    )
    const bob = new Presence(
      new Dav(url, 'test', 'test', 60000, false, false, grant),
    )
    const typing = {
      alias: '家用电脑',
      phase: '输入中' as const,
      line: 4,
      total: 16,
    }
    const view = { alias: '办公电脑', phase: '查看中' as const }
    assert.deepEqual(await alice.update('note.md', typing), [])
    assert.deepEqual(await bob.update('note.md', view), [typing])
    assert.deepEqual(await alice.update('note.md', typing), [view])
    assert.deepEqual(await bob.update('other.md', view), [])
    assert.deepEqual(await alice.update('note.md', typing), [])
    await bob.update('note.md', view)
    await alice.update('', typing)
    assert.deepEqual(await bob.update('note.md', view), [])
    await fs.writeFile(a.file, 'edit')
    await a.engine.run()
    await b.engine.run(new Set())
    assert.equal(await fs.readFile(b.file, 'utf8'), 'edit')
    await fs.writeFile(a.file, 'left')
    await fs.writeFile(b.file, 'right')
    await Promise.all([a.engine.run(), b.engine.run()])
    await Promise.all([a.engine.run(), b.engine.run()])
    assert.equal(await fs.readFile(b.file, 'utf8'), 'right')
    assert.equal(a.engine.issues.size + b.engine.issues.size, 1)
    await fs.unlink(b.file)
    await b.engine.run()
    assert(!existsSync(b.file))
    assert.equal(await fs.readFile(a.file, 'utf8'), 'left')
    const dav = new Dav(url, 'test', 'test', 60000, false, true, grant)
    const large = Buffer.alloc(65 * 1048576 + 51)
    for (let i = 0; i < large.length; i += 8 * 1048576)
      large[i] = i / (8 * 1048576) + 1
    await dav.put(large)
    const { hash } = await import('../src/dav')
    const id = hash(large)
    assert.equal(hash(await dav.get(id)), id)
    dav.close()
  },
)
