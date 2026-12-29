import { execFileSync } from 'node:child_process'
import test from 'node:test'

// 在独立 Node 进程模拟两种宿主，计时器、进程和源码快照均为夹具，绝不执行实际构建或终止命令。
async function exercise(platform, stopDuringBuild) {
  const { default: childProcess } = await import('node:child_process')
  const { default: fs } = await import('node:fs')
  const { default: assert } = await import('node:assert/strict')
  const { EventEmitter } = await import('node:events')
  const { syncBuiltinESMExports } = await import('node:module')
  const { mock } = await import('node:test')
  const { pathToFileURL } = await import('node:url')
  const entry = pathToFileURL('scripts/dev-hot.mjs')
  const win = platform === 'win32'
  const children = []
  const stops = []
  let revision = 1
  process.env.SERVER_DEV_RESTART_DEBOUNCE_MS = '0'
  delete process.env.SERVER_PROJECT
  Object.defineProperty(process, 'platform', { value: platform })
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  fs.existsSync = name => /src[\\/]Server$/.test(name)
  fs.readdirSync = () => [{ name: 'Example.cs', isDirectory: () => false }]
  fs.statSync = () => ({ mtimeMs: revision, size: 10 })
  childProcess.spawn = (command, args) => {
    const child = new EventEmitter()
    if (command === 'taskkill.exe') {
      assert.equal(win, true)
      assert.deepEqual(args, ['/PID', String(children.at(-1).pid), '/T', '/F'])
      stops.push(children.at(-1).pid)
      return child
    }
    assert.equal(command, 'dotnet')
    Object.assign(child, {
      pid: children.length + 100, exitCode: null, signalCode: null, action: args[0],
      kill(signal) { assert.equal(signal, 'SIGTERM'); stops.push(this.pid) },
      exit(code) { this.exitCode = code; this.emit('exit', code, null) },
    })
    children.push(child)
    return child
  }
  syncBuiltinESMExports()
  await import(entry.href)
  assert.equal(children[0].action, 'build')
  if (stopDuringBuild) {
    process.emit('SIGTERM')
    assert.deepEqual(stops, [100])
    children[0].exit(0)
    mock.timers.tick(4000)
    assert.equal(children.length, 1)
    return
  }
  children[0].exit(1)
  revision++
  mock.timers.tick(1000)
  assert.equal(children[1].action, 'build')
  children[1].exit(0)
  assert.equal(children[2].action, 'run')
  revision++
  mock.timers.tick(1000)
  if (win) assert.equal(children.length, 3)
  else children[3].exit(0)
  assert.deepEqual(stops, [102])
  children[2].exit(0)
  if (win) children[3].exit(1)
  assert.equal(children[4].action, 'run')
  children[4].exit(1)
  mock.timers.tick(1000)
  assert.equal(children[5].action, 'run')
  process.emit('SIGINT')
  process.emit('SIGTERM')
  assert.deepEqual(stops, [102, 105])
  children[5].exit(0)
  revision++
  mock.timers.tick(6000)
  assert.equal(children.length, 6)
}

for (const platform of ['linux', 'win32']) {
  for (const duringBuild of [true, false]) {
    test(`热重启仅停止自己的子进程，对 ${platform} 的${duringBuild ? '构建中断' : '失败恢复与服务退出'}生效`, () => {
      execFileSync(process.execPath, ['--input-type=module', '-e',
        `await (${exercise.toString()})('${platform}', ${duringBuild})`],
      { stdio: 'pipe', timeout: 10_000, windowsHide: true })
    })
  }
}
