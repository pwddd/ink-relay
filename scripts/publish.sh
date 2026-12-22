#!/usr/bin/env bash
# Publish a reviewed, committed InkRelay update. Do not stage local files.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
fail() { echo "$*" >&2; exit 1; }
case "$(git remote get-url --push origin)" in
  git@github.com:pwddd/ink-relay.git|https://github.com/pwddd/ink-relay.git|https://github.com/pwddd/ink-relay) ;;
  *) fail 'Unexpected push destination' ;;
esac
[[ "$(git branch --show-current)" == main ]] || fail 'Switch to main first'
head=$(git rev-parse HEAD)
check_tree() {
  [[ -z "$(git status --porcelain)" && "$(git rev-parse HEAD)" == "$head" ]] || fail 'Review and commit changes before publishing'
}
check_tree
version=$(node <<'JS'
const assert = require('node:assert/strict')
const m = require('./manifest.json')
assert.equal(m.id,'ink-relay')
assert.match(m.version,/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
assert.equal(require('./package.json').version, m.version)
const lock = require('./package-lock.json')
assert.equal(lock.version, m.version)
assert.equal(lock.packages[''].version, m.version)
assert.equal(require('./versions.json')[m.version],m.minAppVersion)
assert.ok(require('node:fs').readFileSync('RELEASE.md','utf8').includes('ink-relay-'+m.version+'.zip'))
console.log(m.version)
JS
)
git fetch --tags origin main
git merge-base --is-ancestor FETCH_HEAD "$head" || fail 'Integrate upstream changes first'
latest=$(git tag --list --sort=-version:refname | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sed -n '1p' || true)
if [[ -n "$latest" ]]; then
  node -e 'const [a,b]=process.argv.slice(1).map(v=>v.split(".").map(Number)); const i=a.findIndex((n,i)=>n!==b[i]); if(i<0||a[i]<=b[i]) throw Error("Increment the version before publishing")' "$version" "$latest"
fi
npm run package
node tests/cli.cjs
npm test
check_tree
# Create the remote tag only if the branch and tag can both be pushed.
git push --atomic origin "$head:refs/heads/main" "$head:refs/tags/$version"
echo "Check the release workflow at https://github.com/pwddd/ink-relay/actions"
