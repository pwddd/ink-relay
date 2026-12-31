const fs = require('node:fs')
const { buildSync } = require('esbuild')
const { execFileSync } = require('node:child_process')
const manifest = require('../manifest.json')
const target = 'dist/mobile/ink-relay'
fs.mkdirSync(target, { recursive: true })
buildSync({
  entryPoints: ['src/mobile.ts'],
  outfile: target + '/main.js',
  platform: 'browser',
  inject: ['src/polyfill.ts'],
  alias: Object.fromEntries(
    ['node:http', 'node:https', 'node:crypto', 'node:path', 'aws4'].map((k) => [
      k,
      './src/webPlatform.ts',
    ]),
  ),
  format: 'cjs',
  external: ['obsidian'],
  bundle: true,
  target: 'es2022',
})
fs.writeFileSync(
  target + '/manifest.json',
  JSON.stringify(
    {
      ...manifest,
      name: '续墨 · InkRelay 移动版',
      isDesktopOnly: false,
      description:
        '在前台通过 HTTPS WebDAV 同步笔记与附件，支持预演、加密和协作草稿。',
    },
    null,
    2,
  ),
)
for (const name of ['styles.css', 'THIRD_PARTY_NOTICES.txt'])
  fs.copyFileSync(name, target + '/' + name)
execFileSync(
  'zip',
  [
    '-q',
    '../ink-relay-mobile-' + manifest.version + '.zip',
    ...[
      'styles.css',
      'manifest.json',
      'main.js',
      'THIRD_PARTY_NOTICES.txt',
    ].map((n) => 'ink-relay/' + n),
  ],
  { cwd: 'dist/mobile' },
)
buildSync({
  entryPoints: ['src/server.ts'],
  bundle: true,
  platform: 'node',
  outfile: 'dist/ink-relay-server.cjs',
  target: 'node22',
})
fs.copyFileSync(
  'dist/ink-relay.zip',
  'dist/ink-relay-' + manifest.version + '.zip',
)
execFileSync('zip', [
  '-qj',
  'dist/ink-relay-server-' + manifest.version + '.zip',
  'dist/ink-relay-server.cjs',
  'SERVER.md',
  'THIRD_PARTY_NOTICES.txt',
])
buildSync({
  entryPoints: ['src/restore.ts'],
  bundle: true,
  platform: 'node',
  outfile: 'dist/ink-relay-restore.cjs',
  target: 'node22',
})
