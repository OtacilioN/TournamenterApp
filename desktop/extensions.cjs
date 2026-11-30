const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

const namePattern = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9][a-z0-9_.-]*$/i
const registrySpec = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9][a-z0-9_.-]*(?:@[a-z0-9~^.*+-]+)?$/i
const githubSpec = /^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+(?:#[a-z0-9_.\/-]+)?$/i

function readPackage(folder) {
  try { return JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')) }
  catch { return null }
}

function directories(folder) {
  try {
    return fs.readdirSync(folder, { withFileTypes: true })
      .filter(entry => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
      .map(entry => entry.name)
  }
  catch { return [] }
}

class Extensions {
  constructor(userData, runtime, notify) {
    this.root = path.join(userData, 'extensions')
    this.runtime = runtime
    this.notify = notify
    this.logs = []
    this.busy = false
    fs.mkdirSync(this.root, { recursive: true })
  }
  list() {
    const modules = path.join(this.root, 'node_modules')
    const manifest = readPackage(this.root)
    if (!manifest && fs.existsSync(path.join(this.root, 'package.json'))) return []
    const declared = manifest?.dependencies
    // npm 3 installations can lack a root manifest.
    const candidates = declared ? Object.keys(declared) : directories(modules).flatMap(name =>
      name.startsWith('@') ? directories(path.join(modules, name)).map(child => name + '/' + child) : [name])
    const extensions = []
    for (const name of candidates) {
      if (!namePattern.test(name)) continue
      const folder = path.join(modules, name)
      const pkg = readPackage(folder)
      if (!pkg || typeof pkg.name !== 'string' || !namePattern.test(pkg.name)) continue
      if (!declared && pkg._requiredBy && !(Array.isArray(pkg._requiredBy) && pkg._requiredBy.includes('#USER'))) continue
      const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name
      extensions.push({ name, version: typeof pkg.version === 'string' ? pkg.version : undefined,
        description: typeof pkg.description === 'string' ? pkg.description : undefined,
        author: typeof author === 'string' ? author : undefined, folder })
    }
    return extensions
  }
  resolve(enabled) {
    const available = new Map(this.list().map(ext => [ext.name, ext.folder]))
    const paths = [], missing = []
    for (const [name, on] of Object.entries(enabled)) {
      if (!on) continue
      if (available.has(name)) paths.push(available.get(name))
      else missing.push(name)
    }
    return { paths, missing }
  }
  async run(action, spec) {
    if (this.busy) throw new Error('An extension command is already running.')
    if (!['install', 'uninstall', 'update'].includes(action)) throw new Error('Unknown extension command.')
    const installed = this.list()
    if (action === 'install') {
      const archive = path.isAbsolute(spec) && /\.tgz$/i.test(spec) && fs.statSync(spec, { throwIfNoEntry: false })?.isFile()
      if (!archive && !registrySpec.test(spec) && !githubSpec.test(spec)) {
        throw new Error('Enter an npm package, a GitHub URL or the absolute path of a .tgz package.')
      }
    } else if (!installed.some(ext => ext.name === spec)) throw new Error('Select an installed extension.')
    if (!fs.existsSync(path.join(this.root, 'package.json'))) {
      const dependencies = Object.fromEntries(installed.map(ext => {
        const pkg = readPackage(ext.folder)
        let source = pkg?._requested?.rawSpec || pkg?._from
        if (typeof source !== 'string' || !source || source === ext.name) source = ext.version || '*'
        return [ext.name, source.startsWith(ext.name + '@') ? source.slice(ext.name.length + 1) : source]
      }))
      fs.writeFileSync(path.join(this.root, 'package.json'), JSON.stringify({ private: true, dependencies }), { flag: 'wx' })
    }
    this.busy = true
    this.logs = []
    this.notify()
    try {
      const cli = path.join(this.runtime, 'npm', 'bin', 'npm-cli.js')
      await new Promise((resolve, reject) => {
        const proc = spawn(process.execPath, [cli, action,
          '--no-audit', '--no-fund', '--ignore-scripts', '--', spec], {
          cwd: this.root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
          windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
        })
        this.child = proc
        const append = chunk => {
          this.logs = [...this.logs, String(chunk).trimEnd().slice(-8192)].slice(-200)
          this.notify()
        }
        proc.stdout.on('data', append)
        proc.stderr.on('data', append)
        proc.on('error', reject)
        proc.on('close', code => code === 0 ? resolve() : reject(new Error('Extension command failed. See Logs.')))
      })
    } finally {
      this.child = null
      this.busy = false
      this.notify()
    }
  }
}

module.exports = { Extensions }
