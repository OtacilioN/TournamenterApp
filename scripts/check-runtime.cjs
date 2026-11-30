const fs = require('node:fs')
const path = require('node:path')

module.exports = async function checkRuntime() {
  const root = path.join(__dirname, '..', 'runtime-local')
  for (const name of ['core/bin/tournamenter.js', 'core/client/out/index.html', 'npm/bin/npm-cli.js']) {
    if (!fs.existsSync(path.join(root, name))) {
      throw new Error('Missing ' + name + '. Build Tournamenter and run npm run stage.')
    }
  }
  if (fs.readdirSync(root).some(name => !['core', 'npm'].includes(name))) {
    throw new Error('Unexpected bundled runtime. Run npm run stage before packaging.')
  }
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue
    const link = path.join(entry.parentPath, entry.name)
    const relative = path.relative(fs.realpathSync(root), fs.realpathSync(link))
    if (path.isAbsolute(fs.readlinkSync(link)) || path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') {
      throw new Error('Runtime link points outside the installed application: ' + path.relative(root, link))
    }
  }
}
