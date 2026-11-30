const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const { Profiles } = require('../desktop/profiles.cjs')
const { Extensions } = require('../desktop/extensions.cjs')
const { Servers } = require('../desktop/servers.cjs')

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tournamenter-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const profiles = new Profiles(root)
  const runtime = path.join(root, 'runtime')
  const extensions = new Extensions(root, runtime, () => {})
  return { profiles, runtime, extensions, root }
}

test('old profile keeps its data location, custom settings and enabled extensions', t => {
  const { profiles, root } = setup(t)
  const database = path.join(root, 'old.db')
  const data = { custom: true, env: { PORT: 12345, DB_FOLDER: database, PASSWORD: 'pw', CUSTOM: 'abc' },
    extensions: { existing: true } }
  fs.writeFileSync(path.join(profiles.directory, 'legacy.json'), JSON.stringify(data))
  const edit = profiles.get('legacy')
  assert.equal(edit.env.PASSWORD, 'pw')
  edit.env.APP_NAME = 'Renamed'
  profiles.save('legacy', edit)
  const saved = profiles.get('legacy')
  assert.deepEqual(saved.extensions, data.extensions)
  assert.equal(saved.env.DB_FOLDER, database)
  assert.equal(saved.env.CUSTOM, 'abc')
  assert.equal(saved.custom, true)
  fs.writeFileSync(database, 'keep')
  profiles.remove('legacy')
  assert.equal(fs.readFileSync(database, 'utf8'), 'keep')
})

test('new instances get unique ports, no extensions and safe filenames', t => {
  const { profiles, extensions } = setup(t)
  const a = profiles.create('A')
  const b = profiles.create('b')
  assert.notEqual(profiles.get(a).env.PORT, profiles.get(b).env.PORT)
  assert.deepEqual(extensions.list(), [])
  assert.deepEqual(profiles.get(a).extensions, {})
  assert.throws(() => profiles.create('a'), /already/)
  assert.throws(() => profiles.create('../outside'))
  assert.throws(() => profiles.create('con'))
  const edit = profiles.get(a)
  edit.env.PORT = 'not a port'
  assert.throws(() => profiles.save(a, edit))
  assert.equal(profiles.get(a).env.PORT, 3000)
})

test('user packages resolve by profile, including OBR, scoped names and missing legacy selections', t => {
  const { extensions } = setup(t)
  const modules = path.join(extensions.root, 'node_modules')
  const direct = ['tournamenter-obr', '@example/timer', 'incomplete']
  fs.writeFileSync(path.join(extensions.root, 'package.json'), JSON.stringify({
    dependencies: Object.fromEntries(direct.map(name => [name, '1.0.0']))
  }))
  for (const name of [...direct, 'transitive']) {
    const folder = path.join(modules, name)
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'package.json'), name === 'incomplete' ? '{' : JSON.stringify({name,version:'1.0.0'}))
  }
  assert.deepEqual(extensions.list().map(ext => ext.name).sort(), ['@example/timer','tournamenter-obr'])
  assert.deepEqual(extensions.resolve({'tournamenter-obr':true,'@example/timer':false,missing:true,incomplete:true}), {
    paths:[path.join(modules,'tournamenter-obr')], missing:['missing','incomplete']
  })
})

test('an independently packaged OBR installs, updates from the same source and uninstalls offline', async t => {
  const { root, runtime, extensions } = setup(t)
  const npm = path.dirname(require.resolve('npm/package.json'))
  fs.mkdirSync(runtime)
  fs.symlinkSync(npm, path.join(runtime, 'npm'), 'junction')
  const source = path.join(root, 'local package')
  fs.mkdirSync(source)
  const name = 'tournamenter-obr', version = '99.0.0-qa.1'
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ name, version }))
  fs.writeFileSync(path.join(source, 'index.js'), "module.exports = { source: 'operator fork' }")
  const previous = { npm_config_offline: process.env.npm_config_offline, npm_config_cache: process.env.npm_config_cache }
  Object.assign(process.env, { npm_config_offline: 'true', npm_config_cache: path.join(root, 'cache') })
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  const packed = execFileSync(process.execPath, [path.join(npm, 'bin', 'npm-cli.js'), 'pack',
    '--ignore-scripts', '--json', '--pack-destination', root], {cwd: source, encoding: 'utf8'})
  await extensions.run('install', path.join(root, JSON.parse(packed)[0].filename))
  assert.deepEqual(extensions.list().map(pkg => [pkg.name, pkg.version]), [[name, version]])
  const { paths } = extensions.resolve({ [name]:true })
  assert.deepEqual(require(paths[0]), { source:'operator fork' })
  const manifest = () => JSON.parse(fs.readFileSync(path.join(extensions.root, 'package.json'), 'utf8'))
  const recorded = manifest().dependencies[name]
  assert.match(recorded, /^file:/)
  await extensions.run('update', name)
  assert.equal(manifest().dependencies[name], recorded)
  assert.equal(extensions.list()[0].version, version)
  await extensions.run('uninstall', name)
  assert.deepEqual(extensions.list(), [])
})

test('server waits for its own health response and stops without restarting', async t => {
  const { runtime, profiles, extensions } = setup(t)
  profiles.create('a')
  profiles.create('b')
  const config = profiles.get('b')
  config.env.DB_FOLDER = profiles.get('a').env.DB_FOLDER
  profiles.save('b', config)
  let launch, child, ownResponse = false
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true, json: async () => ({ instance: ownResponse ? launch.env.TOURNAMENTER_INSTANCE_TOKEN : 'other' })
  }))
  const servers = new Servers(profiles, extensions, runtime, (_entry, _args, options) => {
    launch = options
    child = new EventEmitter()
    child.postMessage = message => {
      assert.equal(message, 'shutdown')
      queueMicrotask(() => child.emit('exit', 0))
    }
    child.kill = () => assert.fail('Expected graceful shutdown')
    return child
  }, () => {})
  const selected = profiles.get('a')
  selected.extensions = { unavailable: true }
  profiles.save('a', selected)
  assert.throws(() => servers.start('a'), /Install or deselect.*unavailable/)
  assert.equal(launch, undefined)
  selected.extensions.unavailable = false
  profiles.save('a', selected)
  servers.start('a')
  assert.throws(() => servers.start('b'), /database/)
  assert.equal(servers.status('a'), 'Starting')
  assert.deepEqual(JSON.parse(launch.env.TOURNAMENTER_EXTENSIONS_JSON), [])
  ownResponse = true
  await delay(300)
  assert.equal(servers.status('a'), 'Running')
  await servers.stopAll()
  assert.equal(servers.status('a'), 'Stopped')
})

test('an unreadable legacy definition keeps its original bytes and other servers remain available', t => {
  const { profiles } = setup(t)
  const file = path.join(profiles.directory, 'interrupted.json')
  fs.writeFileSync(file, '{"env":')
  assert.ok(profiles.inspect('interrupted').error)
  assert.equal(profiles.create('new'), 'new')
  assert.equal(fs.readFileSync(file, 'utf8'), '{"env":')
})

test('a legacy directory and an explicit file lock the database actually passed to the core', async t => {
  const { profiles, runtime, extensions, root } = setup(t)
  const folder = path.join(root, 'archive.db')
  const alias = path.join(root, 'archived-events')
  fs.mkdirSync(folder)
  fs.symlinkSync(folder, alias, 'junction')
  const file = path.join(folder, 'original-uid.db')
  fs.writeFileSync(file, '{"data":{},"schema":{},"counters":{}}')
  const duplicate = path.join(folder, 'hard-link.db')
  fs.linkSync(file, duplicate)
  const profilesToTest = {
    renamed: { APP_UID: 'original-uid', DB_FOLDER: folder, PORT: 4000 },
    copy: { APP_UID: 'different-uid', DB_FOLDER: path.join(alias, 'original-uid.db'), PORT: 4001 },
    linked: { DB_FOLDER: duplicate, PORT: 4002 }
  }
  for (const [id, env] of Object.entries(profilesToTest)) {
    fs.writeFileSync(profiles.filename(id), JSON.stringify({ env, extensions: {} }))
  }
  const launches = []
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false }))
  const servers = new Servers(profiles, extensions, runtime, (_entry, _args, options) => {
    launches.push(options.env)
    const child = new EventEmitter()
    child.postMessage = () => queueMicrotask(() => child.emit('exit', 0))
    return child
  }, () => {})
  t.after(() => servers.stopAll())
  servers.start('renamed')
  assert.equal(launches[0].APP_UID, 'original-uid')
  assert.equal(launches[0].DB_FOLDER, fs.realpathSync.native(file))
  assert.throws(() => servers.start('copy'), /already uses this database/)
  assert.throws(() => servers.start('linked'), /already uses this database/)
  await servers.stop('renamed')
  servers.start('copy')
  assert.equal(launches[1].APP_UID, 'different-uid')
  assert.equal(launches[1].DB_FOLDER, fs.realpathSync.native(file))
  assert.throws(() => servers.start('renamed'), /already uses this database/)
  assert.equal(profiles.get('renamed').env.DB_FOLDER, folder)
  assert.equal(fs.existsSync(path.join(folder, 'renamed.db')), false)
  await servers.stop('copy')

  // The core creates an event file on its first write, after startup. Profiles
  // must already agree on database identity before either event writes data.
  const freshFolder = path.join(folder, 'new events')
  const upper = path.join(freshFolder, 'Evento.db'), lower = path.join(freshFolder, 'evento.db')
  for (const [id, db] of [['renamed', upper], ['copy', lower]]) {
    const edit = profiles.get(id)
    edit.env.DB_FOLDER = db
    profiles.save(id, edit)
  }
  servers.start('renamed')
  assert.deepEqual(fs.readdirSync(freshFolder), [])
  if (fs.existsSync(path.join(folder, 'ORIGINAL-UID.DB'))) {
    assert.throws(() => servers.start('copy'), /already uses this database/)
  } else {
    servers.start('copy')
    assert.equal(servers.status('copy'), 'Starting')
  }
  assert.deepEqual(fs.readdirSync(freshFolder), [])
})
