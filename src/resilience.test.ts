import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import * as main from './worker'

async function waitUntil(check: () => Promise<boolean>, attempts = 800, pause = 20) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await check()) return
    await delay(pause)
  }
  throw new Error('等待条件超时')
}

async function createResilienceFixture() {
  const directory = await mkdtemp(join(tmpdir(), 'orca-dingtalk-resilience-'))
  const binary = join(directory, 'fixture')
  const source = `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
const value = flag => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : '' }
const output = result => console.log(JSON.stringify({ ok: true, result }))
const readStdin = callback => {
  let text = ''
  process.stdin.on('data', chunk => text += chunk)
  process.stdin.on('end', () => callback(text))
}
const file = suffix => __filename + '.' + suffix
const logEvent = value => fs.appendFileSync(file('events'), JSON.stringify(value) + '\\n')
if (args.includes('+listen-im') || (args.includes('event') && args.includes('consume'))) {
  const key = value('--chat-id') || value('--open-dingtalk-id') || value('--kind') || 'scope'
  logEvent({ event: 'start', key, pid: process.pid, at: Date.now() })
  let failMode = false
  let failNeedle = ''
  try {
    failNeedle = fs.readFileSync(file('fail-listener'), 'utf8').trim()
    failMode = true
  } catch {}
  if (failMode && (!failNeedle || failNeedle === '*' || key === failNeedle)) {
    fs.appendFileSync(file('failures'), JSON.stringify({ key, pid: process.pid }) + '\\n')
    const killer = setTimeout(() => process.exit(3), 15)
    process.on('SIGTERM', () => { clearTimeout(killer); process.exit(0) })
  } else {
    let exiting = false
    let processed = 0
    let readyTimer = null
    let readyDelay = 0
    try {
      const parsed = Number(fs.readFileSync(file('ready-delay'), 'utf8'))
      if (Number.isFinite(parsed) && parsed >= 0) readyDelay = parsed
    } catch {}
    readyTimer = setTimeout(() => {
      if (!exiting) console.error('[event] ready event_key=fixture')
    }, readyDelay)
    const timer = setInterval(() => {
      if (fs.existsSync(file('crash-once'))) {
        try { fs.unlinkSync(file('crash-once')) } catch {}
        clearInterval(timer)
        clearTimeout(readyTimer)
        process.exit(2)
      }
      if (!fs.existsSync(file('inbox'))) return
      const lines = fs.readFileSync(file('inbox'), 'utf8').split('\\n').filter(Boolean)
      for (; processed < lines.length; processed += 1) console.log(lines[processed])
    }, 25)
    const stop = () => {
      if (exiting) return
      exiting = true
      clearInterval(timer)
      clearTimeout(readyTimer)
      logEvent({ event: 'exit', key, pid: process.pid, at: Date.now() })
      fs.appendFileSync(file('exits'), JSON.stringify(args) + '\\n')
      process.exit(0)
    }
    process.on('SIGTERM', stop)
  }
} else if (args.includes('orchestration') && args.includes('send')) {
  readStdin(text => {
    fs.appendFileSync(file('send'), JSON.stringify({ args, text }) + '\\n')
    let delayMs = 10
    try {
      const parsed = Number(fs.readFileSync(file('send-delay'), 'utf8'))
      if (Number.isFinite(parsed)) delayMs = parsed
    } catch {}
    const requestId = 'request-' + Date.now() + '-' + Math.random().toString(16).slice(2, 6)
    fs.appendFileSync(file('requests'), requestId + '\\n')
    setTimeout(() => output({ message: { id: requestId, to_handle: 'orca_session_id:chat-1' } }), delayMs)
  })
} else if (args.includes('agent') && args.includes('read')) {
  let answer = 'fixture answer'
  try { answer = fs.readFileSync(file('answer'), 'utf8') } catch {}
  let requestId = 'request'
  try {
    const lines = fs.readFileSync(file('requests'), 'utf8').trim().split('\\n')
    requestId = lines[lines.length - 1] || requestId
  } catch {}
  output({
    orcaSessionId: 'chat-1', state: 'done', limited: false,
    entries: [
      { kind: 'message', role: 'user', text: 'question [Reply: msg ' + requestId + ']' },
      { kind: 'message', role: 'assistant', text: answer }
    ]
  })
} else if (args.includes('agent') && args.includes('show')) {
  output({ state: 'done' })
} else if (args.includes('+messages-reply')) {
  readStdin(text => {
    fs.appendFileSync(file('reply'), JSON.stringify({ args, text }) + '\\n')
    output({ deliveryStatus: 'DELIVERED', openMessageId: 'reply' })
  })
} else if (args.includes('+messages-add-emoji')) {
  output({ ok: true })
} else if (args.includes('profile') && args.includes('list')) {
  output({ profiles: [{ profile: 'corp:user', corpName: '测试公司', userName: 'Alice', status: 'active', refreshExpAt: '2099-01-01T00:00:00Z' }] })
} else if (args.includes('bot') && args.includes('list')) {
  output({ bots: [{ name: 'FakeBot' }] })
} else if (args.includes('get-self')) {
  output([])
} else {
  process.exit(1)
}
`
  await writeFile(binary, source)
  await chmod(binary, 0o700)
  return { directory, binary }
}

function rule(id: string, name: string, target: string) {
  return {
    id, name, enabled: true, kind: 'group', targets: [target],
    bot: 'FakeBot', prefix: '#ai ', allowedSenders: '', mode: 'review',
    sessionMode: 'single', matchMode: 'prefix', replyPrompt: ''
  }
}

function baseConfig(binary: string, rules: any[], extra: Record<string, unknown> = {}) {
  return {
    profile: 'corp:user', dwsPath: binary, orcaPath: binary, timeoutSeconds: 30, rules, ...extra
  }
}

function captureTimers() {
  const originalSetInterval = globalThis.setInterval
  const originalClearInterval = globalThis.clearInterval
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  const trackedDelays = new Set([3000, 10000, 30000, 60000, 300000])
  const intervals: Array<{ delay: number; handler: () => void; timer: any; cleared: boolean }> = []
  const timeouts: Array<{ delay: number; handler: () => void; timer: any; cleared: boolean; fired: boolean }> = []
  ;(globalThis as any).setInterval = (handler: any, interval?: number, ...args: any[]) => {
    const timer = (originalSetInterval as any)(handler, interval, ...args)
    if (interval === 30000) intervals.push({ delay: interval, handler: () => handler(...args), timer, cleared: false })
    return timer
  }
  ;(globalThis as any).clearInterval = (timer: any) => {
    for (const item of intervals) if (item.timer === timer) item.cleared = true
    return originalClearInterval(timer)
  }
  ;(globalThis as any).setTimeout = (handler: any, timeout?: number, ...args: any[]) => {
    const timer = (originalSetTimeout as any)(handler, timeout, ...args)
    if (timeout !== undefined && trackedDelays.has(Number(timeout))) {
      ;(timer as any).unref?.()
      timeouts.push({ delay: Number(timeout), handler: () => handler(...args), timer, cleared: false, fired: false })
    }
    return timer
  }
  ;(globalThis as any).clearTimeout = (timer: any) => {
    for (const item of timeouts) if (item.timer === timer) item.cleared = true
    return originalClearTimeout(timer)
  }
  return {
    intervals,
    timeouts,
    fireTimeout(item: { timer: any; handler: () => void; fired: boolean }) {
      item.fired = true
      originalClearTimeout(item.timer)
      item.handler()
    },
    wakeInterval() {
      return intervals.find(item => item.delay === 30000 && !item.cleared)
    },
    restore() {
      globalThis.setInterval = originalSetInterval
      globalThis.clearInterval = originalClearInterval
      globalThis.setTimeout = originalSetTimeout
      globalThis.clearTimeout = originalClearTimeout
    }
  }
}

test('sleep wake rebuilds listeners scope by scope without interrupting tasks or state', async () => {
  const { directory, binary } = await createResilienceFixture()
  const timers = captureTimers()
  const host = mockHost({ storage: { config: baseConfig(binary, [
    rule('r1', '规则一', 'cid'),
    rule('r2', '规则二', 'cid2')
  ], { labels: { cid: '测试群一', cid2: '测试群二' } }) } })
  const worker = await mountWorker(main, { host })
  let stopped = false
  try {
    await worker.request('bridge.start')
    await waitUntil(async () => {
      const state: any = await worker.request('bridge.state')
      return state.running && state.listeners.r1 === 'ready' && state.listeners.r2 === 'ready'
    })
    const eventsBefore = (await readFile(binary + '.events', 'utf8')).trim().split('\n')
    assert.equal(eventsBefore.length, 2, '两个 scope 首次启动各一条 start')
    const configBefore = JSON.stringify((await worker.request('bridge.state') as any).config)
    await writeFile(binary + '.send-delay', '600')
    await writeFile(binary + '.ready-delay', '350')
    await worker.request('bridge.simulate', { ruleId: 'r1', content: '唤醒期间进行中的任务' })
    await waitUntil(async () => {
      const state: any = await worker.request('bridge.state')
      return state.jobs.some((job: any) => job.status === 'working')
    }, 400, 20)

    const wake = timers.wakeInterval()
    assert.ok(wake, '已注册 30 秒休眠检测定时器')
    const originalNow = Date.now
    const shiftedNow = () => originalNow() + 120000
    Date.now = shiftedNow
    try {
      wake!.handler()
    } finally {
      Date.now = originalNow
    }
    await waitUntil(async () => {
      const state: any = await worker.request('bridge.state')
      return String(state.notice || '').includes('检测到系统休眠唤醒，已自动重连监听')
    }, 200, 10)

    await waitUntil(async () => {
      const state: any = await worker.request('bridge.state')
      if (!(state.running && state.listeners.r1 === 'ready' && state.listeners.r2 === 'ready')) return false
      const events = (await readFile(binary + '.events', 'utf8')).trim().split('\n')
      return events.length >= 6
    }, 600, 20)

    const events = (await readFile(binary + '.events', 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    for (const key of ['cid', 'cid2']) {
      const seq = events.filter((item: any) => item.key === key)
      assert.deepEqual(seq.map((item: any) => item.event), ['start', 'exit', 'start'], `${key} 必须先停旧进程再启新进程`)
      assert.notEqual(seq[0].pid, seq[2].pid)
      assert.ok(seq[2].at >= seq[1].at)
    }

    await waitUntil(async () => {
      const state: any = await worker.request('bridge.state')
      const job = state.jobs.find((item: any) => item.simulated === true)
      return job?.status === 'review' && job.answer === 'fixture answer'
    }, 400, 20)
    const finalState: any = await worker.request('bridge.state')
    assert.equal(JSON.stringify(finalState.config), configBefore, '休眠重连不修改配置')
    assert.deepEqual(finalState.config.labels, { cid: '测试群一', cid2: '测试群二' })
    assert.equal(finalState.jobs.filter((job: any) => job.simulated === true).length, 1, '重连不丢任务且不会重复建任务')
    assert.equal(finalState.counts.unknown, 0)
    assert.ok(JSON.stringify(host.data().storage).includes('唤醒期间进行中的任务'), '持久化存储仍保留任务与去重记录')

    await worker.request('bridge.stop')
    await waitUntil(async () => (await readFile(binary + '.events', 'utf8')).trim().split('\n').length >= 8, 400, 15)
    const eventsAfterStop = (await readFile(binary + '.events', 'utf8')).trim().split('\n')
    const shiftedAgain = () => originalNow() + 240000
    Date.now = shiftedAgain
    try {
      wake!.handler()
    } finally {
      Date.now = originalNow
    }
    await delay(80)
    assert.equal((await readFile(binary + '.events', 'utf8')).trim().split('\n').length, eventsAfterStop.length, '停止监听后休眠检测不重建监听')

    await worker.deactivate()
    stopped = true
    assert.ok(timers.intervals.length > 0 && timers.intervals.every(item => item.cleared), 'deactivate 清理休眠检测定时器')
  } finally {
    if (!stopped) await worker.deactivate().catch(() => {})
    timers.restore()
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('five reconnect failures fall back to low-frequency probing, recover, and stay quiet', async () => {
  const { directory, binary } = await createResilienceFixture()
  const timers = captureTimers()
  const host = mockHost({ storage: { config: baseConfig(binary, [rule('r1', '规则一', 'cid')]) } })
  const worker = await mountWorker(main, { host })
  let stopped = false
  try {
    await writeFile(binary + '.fail-listener', '')
    await worker.request('bridge.start')
    for (let index = 0; index < 5; index += 1) {
      await waitUntil(async () => timers.timeouts.length >= index + 1, 600, 15)
      const latest = timers.timeouts[timers.timeouts.length - 1]
      assert.equal(latest.delay, [3000, 10000, 30000, 60000, 300000][index])
      if (index < 4) {
        assert.equal((await worker.request('bridge.state') as any).listeners.r1, 'reconnecting')
        timers.fireTimeout(latest)
      }
    }
    await waitUntil(async () => {
      const state: any = await worker.request('bridge.state')
      return state.listeners.r1 === 'error' && /连续失败 5 次/.test(state.notice)
    }, 600, 15)
    const afterExhausted: any = await worker.request('bridge.state')
    assert.equal(afterExhausted.running, true, '低频探活期间保持监听运行')
    assert.match(afterExhausted.notice, /低频探活重试/)
    const alertCalls = () => host.calls.filter(call => call.method === 'notifications.show' && String((call.params as any)?.title).includes('监听异常')).length
    assert.equal(alertCalls(), 1, '第 5 次失败仅告警一次')
    const lowFrequency = timers.timeouts[timers.timeouts.length - 1]
    assert.equal(lowFrequency.delay, 300000)
    assert.equal((await readFile(binary + '.failures', 'utf8')).trim().split('\n').length, 5)

    timers.fireTimeout(lowFrequency)
    await waitUntil(async () => timers.timeouts.length >= 6, 600, 15)
    const retryAfterFailure = timers.timeouts[timers.timeouts.length - 1]
    assert.equal(retryAfterFailure.delay, 300000, '低频探活失败后继续保持 5 分钟间隔')
    await waitUntil(async () => {
      const state: any = await worker.request('bridge.state')
      return state.listeners.r1 === 'error' && /累计失败 6 次/.test(state.notice)
    }, 600, 15)
    assert.equal(alertCalls(), 1, '后续低频失败不重复弹告警')
    assert.equal((await readFile(binary + '.failures', 'utf8')).trim().split('\n').length, 6)

    await rm(binary + '.fail-listener', { force: true })
    timers.fireTimeout(retryAfterFailure)
    await waitUntil(async () => {
      const state: any = await worker.request('bridge.state')
      return state.running && state.listeners.r1 === 'ready'
    }, 600, 20)
    const recovered: any = await worker.request('bridge.state')
    assert.match(recovered.notice, /监听已连接/)
    assert.equal(alertCalls(), 1)
    assert.ok(host.calls.filter(call => call.method === 'statusBar.update').slice(-1)
      .some(call => (call.params as any)?.tone === 'success'), '恢复 ready 后状态栏为绿色')

    await writeFile(binary + '.crash-once', '1')
    await waitUntil(async () => timers.timeouts.length >= 7, 600, 15)
    const afterRecoveryCrash = timers.timeouts[timers.timeouts.length - 1]
    assert.equal(afterRecoveryCrash.delay, 3000, 'ready 后重置失败计数，再次断线回到快速退避')
    await waitUntil(async () => (await worker.request('bridge.state') as any).listeners.r1 === 'reconnecting', 400, 15)

    await worker.request('bridge.stop')
    assert.equal((await worker.request('bridge.state') as any).running, false)
    assert.equal(afterRecoveryCrash.cleared, true, 'stop 时清理重连定时器')

    await worker.deactivate()
    stopped = true
    assert.ok(timers.intervals.every(item => item.cleared), 'deactivate 清理全部定时器')
  } finally {
    if (!stopped) await worker.deactivate().catch(() => {})
    timers.restore()
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('stopScope clears a scope low-frequency retry timer without touching healthy scopes', async () => {
  const { directory, binary } = await createResilienceFixture()
  const timers = captureTimers()
  const host = mockHost({ storage: { config: baseConfig(binary, [
    rule('r1', '健康规则', 'cid'),
    rule('r2', '故障规则', 'cid2')
  ]) } })
  const worker = await mountWorker(main, { host })
  let stopped = false
  try {
    await writeFile(binary + '.fail-listener', 'cid2')
    await worker.request('bridge.start')
    await waitUntil(async () => {
      const state: any = await worker.request('bridge.state')
      return state.running && state.listeners.r1 === 'ready' && state.listeners.r2 === 'connecting'
    }, 400, 15)
    for (let index = 0; index < 5; index += 1) {
      await waitUntil(async () => timers.timeouts.length >= index + 1, 600, 15)
      const latest = timers.timeouts[timers.timeouts.length - 1]
      assert.equal(latest.delay, [3000, 10000, 30000, 60000, 300000][index])
      if (index < 4) timers.fireTimeout(latest)
    }
    await waitUntil(async () => {
      const state: any = await worker.request('bridge.state')
      return state.listeners.r1 === 'ready' && state.listeners.r2 === 'error'
    }, 600, 15)
    const lowFrequency = timers.timeouts[timers.timeouts.length - 1]
    assert.equal(lowFrequency.delay, 300000)

    const removed: any = await worker.request('bridge.removeRule', { id: 'r2' })
    assert.equal(removed.removed, true)
    assert.equal(removed.running, true)
    assert.equal(lowFrequency.cleared, true, '移除规则 stopScope 时清理低频探活定时器')
    await waitUntil(async () => {
      const state: any = await worker.request('bridge.state')
      return state.listeners.r1 === 'ready' && state.listeners.r2 === undefined
    }, 400, 15)

    await worker.deactivate()
    stopped = true
    assert.ok(timers.intervals.every(item => item.cleared))
  } finally {
    if (!stopped) await worker.deactivate().catch(() => {})
    timers.restore()
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})
