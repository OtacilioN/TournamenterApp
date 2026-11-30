import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { _electron as electron } from 'playwright-core'

const executable = process.argv[2] && path.resolve(process.argv[2])
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tournamenter-smoke-'))
const fixtureName = 'tournamenter-smoke-extension'
const socket = net.createServer()
socket.listen(0, '127.0.0.1')
await once(socket, 'listening')
const port = socket.address().port
await new Promise(resolve => socket.close(resolve))

let app, page
const args = ['--user-data-dir=' + profile]
if (!executable) args.push('.')
async function launch() {
  app = await electron.launch({ executablePath: executable || createRequire(import.meta.url)('electron'), args,
    cwd: path.resolve(import.meta.dirname, '..'), timeout: 45000 })
  page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  await page.getByRole('button', { name: 'Configure' }).waitFor()
  assert.equal(fs.realpathSync(await app.evaluate(({ app }) => app.getPath('userData'))), fs.realpathSync(profile))
}
async function ready() {
  await page.getByRole('switch', { name: 'Start server' }).click()
  await page.locator('.status.running:visible').waitFor({ timeout: 65000 })
}
const base = 'http://127.0.0.1:' + port
async function stop() {
  await page.getByRole('switch', { name: 'Start server' }).click()
  await page.locator('.status.stopped:visible').waitFor()
}
function packFixture() {
  const folder = path.join(profile, 'fixture source')
  fs.mkdirSync(folder)
  fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name:fixtureName, version:'1.0.0', main:'index.js' }))
  fs.writeFileSync(path.join(folder, 'index.js'), "module.exports = { initialize({server}) { server.get('/fixture-status', (req, res) => res.json({ active: true })) } }")
  const npm = path.dirname(createRequire(import.meta.url).resolve('npm/package.json'))
  execFileSync(process.execPath, [path.join(npm, 'bin', 'npm-cli.js'), 'pack', '--ignore-scripts', '--offline', '--pack-destination', profile], {cwd: folder})
  return path.join(profile, fixtureName + '-1.0.0.tgz')
}

async function checkLegacyEvent(team) {
  await app.close()
  app = undefined
  const directory = path.join(profile, 'events')
  const database = path.join(directory, 'original-event.db')
  fs.mkdirSync(directory)
  fs.copyFileSync(path.join(profile, 'smoke.db'), database)
  const definitions = path.join(profile, 'FileModels', 'servers')
  const writeProfile = (id, env) => fs.writeFileSync(path.join(definitions, id + '.json'), JSON.stringify({env, extensions:{}}))
  writeProfile('legacy', { APP_UID:'original-event', DB_FOLDER:directory, PORT:port })
  writeProfile('same-database', { DB_FOLDER:database, PORT:port === 65535 ? port - 1 : port + 1 })
  await launch()
  await page.getByRole('button', { name: /legacy Port/ }).click()
  await ready()
  assert.equal((await (await fetch(base + '/teams/' + team.id)).json()).name, team.name)
  await page.getByRole('button', { name: /same-database Port/ }).click()
  await page.getByRole('switch', { name: 'Start server' }).click()
  await page.getByRole('alert').filter({ hasText:'Another server already uses this database' }).waitFor()
  const response = await fetch(base + '/teams', {method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({name:'Legacy event update'})})
  assert.ok(response.ok)
  const added = await response.json()
  await page.getByRole('button', { name: /legacy Port/ }).click()
  await stop()
  await ready()
  assert.equal((await (await fetch(base + '/teams/' + added.id)).json()).name, 'Legacy event update')
  await stop()
  assert.equal(fs.existsSync(path.join(directory, 'legacy.db')), false)
}
try {
  await launch()
  const runtime = executable
    ? path.join(await app.evaluate(() => process.resourcesPath), 'runtime')
    : path.resolve(import.meta.dirname, '../runtime-local')
  assert.deepEqual(fs.readdirSync(runtime).sort(), ['core', 'npm'], 'Installer must contain only the server and npm')
  assert.ok(!fs.existsSync(path.join(runtime, 'core', 'node_modules', 'tournamenter-obr')))
  assert.deepEqual(await page.evaluate(async () => (await window.tournamenter.snapshot()).extensions), [])
  await page.getByText('Servers', { exact: true }).click()
  await page.getByRole('button', { name: 'New Server' }).click()
  await page.getByRole('textbox', { name: 'ID', exact: true }).fill('smoke')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await page.getByLabel('PORT', { exact: true }).fill(String(port))
  await page.getByLabel('Server Name').fill('Offline smoke')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await ready()
  const health = await (await fetch(base + '/health')).json()
  assert.equal(health.status, 'ok')
  const ui = await (await fetch(base + '/api/ui')).json()
  assert.equal(ui.appName, 'Offline smoke')
  assert.ok(!ui.evaluateMethodsNames.includes('resgate2026nacional'))
  assert.equal((await fetch(base + '/tournamenter-obr/')).status, 404)
  for (const url of ['/', '/teams/manage']) {
    const response = await fetch(base + url)
    assert.ok(response.ok, url + ': ' + response.status)
    const html = await response.text()
    assert.match(html, /<html/i)
    const scripts = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map(m => new URL(m[1], response.url))
    assert.ok(scripts.length, 'Missing JavaScript at ' + url)
    for (const asset of scripts) {
      assert.equal(asset.origin, base, 'Web application depends on an external script')
      assert.ok((await fetch(asset)).ok, 'Missing ' + asset.pathname)
    }
  }
  const created = await fetch(base + '/teams', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Persistence smoke' }) })
  assert.ok(created.ok)
  const team = await created.json()
  await app.close()
  app = undefined
  await launch()
  await page.getByRole('button', { name: /smoke Port/ }).click()
  assert.equal(await page.getByLabel('PORT', { exact: true }).inputValue(), String(port))
  await ready()
  const record = await (await fetch(base + '/teams/' + team.id)).json()
  assert.equal(record.name, 'Persistence smoke')
  await stop()

  await page.getByRole('button', {name:'Configure'}).click()
  await page.getByLabel('npm package, GitHub URL or .tgz path').fill(packFixture())
  await page.getByRole('button', {name:'Install', exact:true}).click()
  const card = page.locator('article.extension').filter({hasText: fixtureName})
  const managerReady = page.getByRole('button', {name:'Install', exact:true}).and(page.locator(':enabled'))
  await card.waitFor()
  await managerReady.waitFor({timeout:65000})
  await page.getByRole('button', { name: /smoke Port/ }).click()
  const enabled = page.getByRole('switch', {name:fixtureName, exact:true})
  assert.equal(await enabled.isChecked(), false)
  await enabled.check()
  await page.getByRole('button', {name:'Save', exact:true}).click()
  await ready()
  assert.deepEqual(await (await fetch(base+'/fixture-status')).json(), {active:true})
  await stop()
  await page.getByRole('button', {name:'Configure'}).click()
  await card.getByRole('button',{name:'Uninstall'}).click()
  await card.waitFor({state:'detached'})
  await managerReady.waitFor({timeout:65000})
  await page.getByRole('button', {name:/smoke Port/}).click()
  const missing = page.getByRole('switch', {name:fixtureName + ' (not installed)'})
  assert.equal(await missing.isChecked(), true)
  assert.equal(await page.getByRole('switch',{name:'Start server'}).isDisabled(), true)
  await missing.uncheck()
  await page.getByRole('button', {name:'Save', exact:true}).click()
  await missing.waitFor({state:'detached'})
  await ready()
  assert.equal((await fetch(base+'/fixture-status')).status,404)
  await stop()
  await checkLegacyEvent(team)
  console.log('Desktop smoke passed: clean offline server, optional package, legacy event persistence and shared database protection.')
} catch (err) {
  if (page && !page.isClosed()) {
    console.error(await page.locator('body').innerText().catch(() => 'Dashboard unavailable'))
    const logs = await page.evaluate(() => window.tournamenter.snapshot()).then(m => m.servers.map(s => s.logs)).catch(() => [])
    console.error(logs)
  }
  throw err
} finally {
  await app?.close()
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
}
