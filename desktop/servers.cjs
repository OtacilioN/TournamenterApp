const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { portNumber } = require('./profiles.cjs')

function canonicalPath(input) {
  const resolved = path.resolve(input)
  const parent = path.dirname(resolved)
  return parent === resolved || fs.existsSync(resolved)
    ? fs.realpathSync.native(resolved)
    : path.join(canonicalPath(parent), path.basename(resolved))
}

function eventDatabase(location, uid) {
  if (!path.isAbsolute(location)) throw new Error('Choose an absolute database path.')
  if (/\.db$/i.test(location) && !fs.statSync(location, { throwIfNoEntry: false })?.isDirectory()) return location
  if (typeof uid !== 'string' || path.isAbsolute(uid) || uid.split(/[/\\]/).includes('..')) {
    throw new Error('Choose the full .db file path for this event identifier.')
  }
  return path.join(location, uid + '.db')
}

function sameDatabase(first, second) {
  if (first === second) return true
  const stat = file => fs.statSync(file, { throwIfNoEntry: false, bigint: true })
  const sameEntry = (a, b) => Boolean(a && b && a.dev === b.dev && a.ino === b.ino)
  const a = stat(first), b = stat(second)
  if (a && b) return sameEntry(a, b)
  const directory = path.dirname(first)
  if (!sameEntry(stat(directory), stat(path.dirname(second)))) return false
  // An empty event has no inode yet. Ask this filesystem how it compares the
  // two names, including case and Unicode, without touching either event file.
  const scratch = fs.mkdtempSync(path.join(directory, '.tournamenter-path-'))
  try {
    fs.mkdirSync(path.join(scratch, path.basename(first)))
    return fs.existsSync(path.join(scratch, path.basename(second)))
  } finally { fs.rmSync(scratch, { recursive: true, force: true }) }
}

class Servers {
  constructor(profiles, extensions, runtime, spawnServer, notify) {
    Object.assign(this, { profiles, extensions, runtime, spawnServer, notify })
    this.active = new Map()
    this.logs = new Map()
  }
  status(id) { return this.active.get(id)?.status ?? 'Stopped' }
  append(id, message) {
    const logs = this.logs.get(id) ?? []
    logs.push(String(message).trimEnd().slice(-8192))
    if (logs.length > 500) logs.shift()
    this.logs.set(id, logs)
    this.notify()
  }
  start(id, retries = 0) {
    if (this.active.has(id)) return
    const { env, extensions } = this.profiles.get(id)
    const port = portNumber(env.PORT)
    const uid = env.APP_UID === undefined ? id : (env.APP_UID || env.APP_NAME || id)
    const database = canonicalPath(eventDatabase(env.DB_FOLDER, uid))
    if (!/\.db$/i.test(database)) throw new Error('Choose a database link that points to a .db file.')
    for (const server of this.active.values()) {
      if (server.port === port) throw new Error('Another server already uses this port.')
      if (sameDatabase(server.database, database)) throw new Error('Another server already uses this database.')
    }
    const token = randomUUID()
    const { paths, missing } = this.extensions.resolve(extensions)
    if (missing.length) throw new Error('Install or deselect the missing extensions before starting: ' + missing.join(', '))
    const cwd = path.join(this.runtime, 'core')
    const server = { status: 'Starting', port, database, retries }
    const temp = path.join(this.profiles.userData, 'tmp', id)
    fs.mkdirSync(path.dirname(database), { recursive: true })
    fs.mkdirSync(temp, { recursive: true })
    const child = this.spawnServer(path.join(cwd, 'bin', 'tournamenter.js'), [], {
      cwd, stdio: 'pipe', serviceName: 'Tournamenter ' + id,
      env: { ...process.env, ...env, HOST: '0.0.0.0', PORT: String(port), APP_UID: uid, DB_FOLDER: database,
        TMP_PATH: temp, NODE_ENV: 'production',
        TOURNAMENTER_INSTANCE_TOKEN: token, TOURNAMENTER_EXTENSIONS_JSON: JSON.stringify(paths) }
    })
    server.child = child
    this.active.set(id, server)
    if (!retries) this.logs.set(id, [])
    this.append(id, 'Starting server ' + id)
    child.on('error', err => this.append(id, String(err?.message ?? err)))
    child.stdout?.on('data', data => this.append(id, data))
    child.stderr?.on('data', data => this.append(id, data))
    server.done = new Promise(resolve => {
      child.once('exit', code => {
        clearTimeout(server.forceStop)
        this.active.delete(id)
        this.append(id, 'Server exited (' + code + ')')
        resolve()
        if (server.status === 'Running' && retries < 5) {
          try { this.start(id, retries + 1) } catch (err) { this.append(id, err.message) }
        }
      })
    })
    this.waitForReady(id, server, token).catch(error => {
      if (this.active.get(id) !== server || server.status !== 'Starting') return
      this.append(id, error.message)
      this.stop(id)
    })
  }
  async waitForReady(id, server, token) {
    const until = Date.now() + 60000
    while (Date.now() < until && this.active.get(id) === server && server.status === 'Starting') {
      try {
        const response = await fetch('http://127.0.0.1:' + server.port + '/health', {
          signal: AbortSignal.timeout(1000), redirect: 'error'
        })
        const health = response.ok && await response.json()
        if (health.instance === token && this.active.get(id) === server && server.status === 'Starting') {
          server.status = 'Running'
          this.notify()
          return
        }
      } catch { /* The server may still be loading its database or plugins. */ }
      await delay(200)
    }
    throw new Error('Timed out waiting for Tournamenter. Check the server logs and port.')
  }
  stop(id) {
    const server = this.active.get(id)
    if (!server) return
    if (server.status === 'Stopping') return server.done
    server.status = 'Stopping'
    try {
      server.child.postMessage('shutdown')
      server.forceStop = setTimeout(() => server.child.kill(), 8000)
      server.forceStop.unref()
    } catch {
      server.child.kill()
    }
    this.notify()
    return server.done
  }
  async stopAll() {
    await Promise.all([...this.active.keys()].map(id => this.stop(id)))
  }
}

module.exports = { Servers }
