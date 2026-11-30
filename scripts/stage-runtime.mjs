import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const npm = path.dirname(createRequire(import.meta.url).resolve('npm/package.json'))
const cli = path.join(npm, 'bin', 'npm-cli.js')
const core = path.resolve(process.argv[2] || '../Tournamenter')
const stage = fs.mkdtempSync(path.join(root, '.runtime-build-'))
const destination = path.join(root, 'runtime-local')
try {
  const target = path.join(stage, 'core')
  const result = execFileSync(process.execPath, [cli, 'pack', '--ignore-scripts', '--pack-destination', stage, '--json'], { cwd: core, encoding: 'utf8' })
  const archive = path.join(stage, JSON.parse(result)[0].filename)
  fs.mkdirSync(target)
  execFileSync('tar', ['-xf', archive, '-C', target, '--strip-components', '1'])
  fs.unlinkSync(archive)
  fs.copyFileSync(path.join(core, 'package-lock.json'), path.join(target, 'package-lock.json'))
  const client = path.join(target, 'client')
  // The desktop runtime only serves the exported web application.
  fs.rmSync(client, { recursive: true, force: true })
  fs.cpSync(path.join(core, 'client', 'out'), path.join(client, 'out'), { recursive: true })
  execFileSync(process.execPath, [cli, 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: target, stdio: 'inherit'
  })
  // npm's internal executable links must still resolve after installing on another machine.
  fs.cpSync(npm, path.join(stage, 'npm'), { recursive: true, verbatimSymlinks: true })
  // Replace previous runtime trees, including plugins packaged by older versions.
  const previous = path.join(stage, 'previous')
  if (fs.existsSync(destination)) fs.renameSync(destination, previous)
  try { fs.renameSync(stage, destination) }
  catch (err) { if (fs.existsSync(previous)) fs.renameSync(previous, destination); throw err }
  fs.rmSync(path.join(destination, 'previous'), { recursive: true, force: true })
} finally { fs.rmSync(stage, { recursive: true, force: true }) }
