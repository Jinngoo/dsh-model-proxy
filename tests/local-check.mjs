// 本地验证（不访问外网）：假 ctx + 真 undici + 127.0.0.1/[::1] 回环 mock 服务器。
//
// 覆盖：
// 1) 纯函数（matchesHost / normalizeProxy）。
// 2) 与 DSH 0.3.0-rc.2 的真实组合：优先用 DSH 的 @deepseek-ai/dsh-http-proxy 安装宿主
//    dispatcher（自带 undici 8.12.4），再装本插件（自带 undici 8.14.0），用 Node 内置
//    `fetch` 验证「命中白名单 → mock 代理、未命中 → 直连、卸载 → 还原」。
// 3) 死代理：命中主机必须失败，未命中主机照常直连。
// 4) enabled=false：命中主机也退回原有路由。
// 5) client.js 的注册契约（mock __ModuleLoader__ / React / ctx，不渲染 DOM）。
// 6) 可选：用 DSH 0.3.0-rc.2 的 settings volatileForm 读取插件 Config（验证 schemastery 跨版本兼容）。
//
// 没有 DSH checkout 时，第 2 步退化为「仅插件自带 undici」，其余检查照常运行。
import http from 'node:http'
import vm from 'node:vm'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { getGlobalDispatcher } from 'undici'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const HARNESS = process.env.DSH_HARNESS_CHECKOUT ?? path.resolve(ROOT, '..', '..', 'deepseek-harness')
const require = createRequire(import.meta.url)

let failures = 0
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`)
  if (!ok) failures++
}
const info = (...args) => console.log('  ', ...args)

const { apply, matchesHost, normalizeProxy, Config } = await import('../index.js')

// ---------------------------------------------------------------- 1) 纯函数
check(matchesHost('api.commandcode.ai', ['api.commandcode.ai']), 'exact host')
check(matchesHost('api.commandcode.ai', ['commandcode.ai']), 'suffix host')
check(!matchesHost('notcommandcode.ai', ['commandcode.ai']), 'no false suffix')
check(matchesHost('a.b.example.com', ['.example.com']), 'leading dot')
check(matchesHost('x.example.com', ['*.example.com']), 'leading star-dot')
check(normalizeProxy(' socks5://127.0.0.1:1080 ') === undefined, 'socks rejected')
check(normalizeProxy('http://127.0.0.1:30080') !== undefined, 'http accepted')
check(normalizeProxy('   ') === undefined, 'blank rejected')

// ---------------------------------------------------------------- 回环 mock 服务器
const hits = { origin: [], proxy: [] }
const origin = http.createServer((req, res) => {
  hits.origin.push(req.url)
  res.writeHead(200, { 'content-type': 'text/plain', 'x-via': 'origin' })
  res.end('origin')
})
const proxy = http.createServer((req, res) => {
  hits.proxy.push(req.url)
  res.writeHead(200, { 'content-type': 'text/plain', 'x-via': 'mock-proxy' })
  res.end('proxied')
})
const listen = (server, host) => new Promise((resolve, reject) => {
  server.once('error', reject)
  if (host === undefined) server.listen(0, () => resolve(server.address().port))
  else server.listen(0, host, () => resolve(server.address().port))
})
const closeServer = async (server) => {
  server.closeAllConnections?.()
  await new Promise(resolve => server.close(resolve))
}
const originPort = await listen(origin)
const proxyPort = await listen(proxy, '127.0.0.1')
// 同一个回环 origin，用两个不同主机名区分白名单命中与否：127.0.0.1 命中，[::1]/localhost 不命中。
const otherHost = origin.address().family === 'IPv6' ? '[::1]' : 'localhost'
const ALLOWED = `http://127.0.0.1:${originPort}/allowed`
const OTHER = `http://${otherHost}:${originPort}/other`

const attempt = async (url) => {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
    const body = await res.text()
    return { status: res.status, via: res.headers.get('x-via'), body }
  } catch (error) {
    return { error: error?.cause?.code ?? error?.message ?? String(error) }
  }
}

// ---------------------------------------------------------------- 宿主环境模拟
// 找到 DSH 自带的 undici（8.12.4）。找到时，优先调用 DSH 自己的 installProxyFromEnvironment
// 安装一个只代理 HTTPS 的宿主 dispatcher（HTTP 目标不受宿主策略影响），让本插件叠在它上面。
function findHostUndici() {
  const candidates = []
  if (process.env.DSH_UNDICI_PATH) candidates.push(process.env.DSH_UNDICI_PATH)
  if (process.env.DSH_INSTALL_DIR) {
    candidates.push(path.join(process.env.DSH_INSTALL_DIR, 'node_modules', '@deepseek-ai', 'dsh-http-proxy', 'node_modules', 'undici'))
  }
  candidates.push(path.join(HARNESS, 'packages', 'util', 'http-proxy', 'node_modules', 'undici'))
  candidates.push(path.join(HARNESS, 'vendor', 'http', 'node_modules', 'undici'))
  for (const dir of candidates) {
    try {
      const meta = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
      if (String(meta.version).startsWith('8.')) return { dir, version: meta.version }
    } catch { /* 试下一个 */ }
  }
  return undefined
}

const pluginUndiciVersion = JSON.parse(readFileSync(require.resolve('undici/package.json'), 'utf8')).version
const hostInfo = findHostUndici()
let host
let disposeHost
let hostMode = 'none'
if (hostInfo !== undefined) {
  const hostRequire = createRequire(path.join(hostInfo.dir, 'package.json'))
  const loaded = hostRequire(hostInfo.dir)
  const mod = { ...loaded, ...(loaded.default ?? {}) }
  host = { ...hostInfo, mod }
  const dshProxyEntry = path.join(HARNESS, 'packages', 'util', 'http-proxy', 'lib', 'index.js')
  if (existsSync(dshProxyEntry)) {
    try {
      const dshProxy = await import(pathToFileURL(dshProxyEntry).href)
      const env = {
        get: name => (name === 'HTTPS_PROXY' ? { value: `http://127.0.0.1:${proxyPort}` } : undefined),
      }
      disposeHost = await dshProxy.installProxyFromEnvironment(env, (message) => info(`[dsh-http-proxy] ${message}`))
      hostMode = 'dsh-http-proxy'
    } catch (error) {
      info(`DSH http-proxy 装载失败，退回裸 Agent 模拟：${error?.message ?? error}`)
    }
  }
  if (disposeHost === undefined) {
    host.mod.setGlobalDispatcher(new host.mod.Agent())
    hostMode = 'undici-agent'
  }
  info(`宿主 dispatcher：${hostMode}（undici ${host.version}，${hostInfo.dir}）；插件自带 undici ${pluginUndiciVersion}`)
} else {
  info(`未找到 DSH 自带 undici，跳过宿主模拟（插件自带 undici ${pluginUndiciVersion}）；可用 DSH_HARNESS_CHECKOUT / DSH_UNDICI_PATH 指定`)
}

const baseline = getGlobalDispatcher()
if (host !== undefined) {
  check(host.mod.getGlobalDispatcher() === baseline, 'host and plugin undici copies see the same primary global dispatcher slot')
}
const newRun = () => {
  const disposers = []
  const ctx = {
    logger: { warn: (...args) => console.log('  [warn]', ...args) },
    effect: (fn) => {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
  }
  return { ctx, disposers }
}
const disposeRun = async (run) => {
  for (const dispose of run.disposers) await dispose()
  await new Promise(resolve => setTimeout(resolve, 150))
}

const values = { enabled: true, proxyUrl: `http://127.0.0.1:${proxyPort}`, hosts: ['127.0.0.1'] }
const config = {
  enabled: { get: () => values.enabled },
  proxyUrl: { get: () => values.proxyUrl },
  hosts: { get: () => values.hosts },
}

// ---------------------------------------------------------------- 2) 命中走代理 / 未命中直连
const run1 = newRun()
apply(run1.ctx, config)
check(getGlobalDispatcher() !== baseline, 'global dispatcher replaced by the plugin')
if (host !== undefined) {
  check(host.mod.getGlobalDispatcher() === getGlobalDispatcher(), 'host copy observes the plugin dispatcher through the shared slot')
}
hits.origin.length = 0
hits.proxy.length = 0
const okAllowed = await attempt(ALLOWED)
const okOther = await attempt(OTHER)
info(`allowed → ${JSON.stringify(okAllowed)} | other → ${JSON.stringify(okOther)}`)
check(okAllowed.status === 200 && okAllowed.via === 'mock-proxy', 'allowed host goes through the local mock proxy')
check(okOther.status === 200 && okOther.via === 'origin', 'non-listed host goes direct')
check(hits.proxy.some(url => String(url).includes('/allowed')), 'mock proxy received the allowed absolute-form request')
check(hits.origin.includes('/other') && !hits.origin.includes('/allowed'), 'origin only saw the direct request')
await disposeRun(run1)
check(getGlobalDispatcher() === baseline, 'dispatcher restored to the host dispatcher on dispose')
if (host !== undefined) {
  check(host.mod.getGlobalDispatcher() === baseline, 'host copy observes the restored dispatcher')
  // 宿主策略（只代理 HTTPS）在插件卸载后仍然有效：HTTP 请求继续直连。
  if (hostMode === 'dsh-http-proxy') {
    const after = await attempt(OTHER)
    check(after.status === 200 && after.via === 'origin', 'host policy still serves non-listed traffic after plugin dispose')
  }
}

// ---------------------------------------------------------------- 3) 死代理
const dead = http.createServer()
const deadPort = await listen(dead, '127.0.0.1')
await new Promise(resolve => dead.close(resolve))
values.proxyUrl = `http://127.0.0.1:${deadPort}`
const run2 = newRun()
apply(run2.ctx, config)
hits.origin.length = 0
hits.proxy.length = 0
const deadAllowed = await attempt(ALLOWED)
const deadOther = await attempt(OTHER)
info(`dead-proxy allowed → ${JSON.stringify(deadAllowed)} | other → ${JSON.stringify(deadOther)}`)
check(deadAllowed.error !== undefined && String(deadAllowed.error).includes('ECONNREFUSED'), 'allowed host really goes to the (dead) proxy: ECONNREFUSED')
check(deadOther.status === 200 && deadOther.via === 'origin', 'non-listed host is still direct while the proxy is dead')
await disposeRun(run2)
check(getGlobalDispatcher() === baseline, 'dispatcher restored after the dead-proxy run')

// ---------------------------------------------------------------- 4) enabled=false 回退
values.enabled = false
const run3 = newRun()
apply(run3.ctx, config)
hits.origin.length = 0
const offAllowed = await attempt(ALLOWED)
info(`disabled allowed → ${JSON.stringify(offAllowed)}`)
check(offAllowed.status === 200 && offAllowed.via === 'origin', 'disabled falls back to the previous (host) route')
await disposeRun(run3)
check(getGlobalDispatcher() === baseline, 'dispatcher restored after the disabled run')

// 还原本地状态
values.enabled = true
values.proxyUrl = `http://127.0.0.1:${proxyPort}`
if (disposeHost !== undefined) {
  await disposeHost()
  await new Promise(resolve => setTimeout(resolve, 150))
}

// ---------------------------------------------------------------- 5) client.js 注册契约
function checkClientContract() {
  const source = readFileSync(path.join(ROOT, 'client.js'), 'utf8')
  let registration
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load: (value) => { registration = value } } },
  }, { filename: 'client.js' })
  check(registration?.id === '@jinngoo/dsh-model-proxy' && typeof registration.factory === 'function', 'client.js registers a factory under the package id')
  if (registration === undefined) return

  const React = { createElement: (type, props, ...children) => ({ type, props, children }) }
  const mod = registration.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected client require: ${id}`)
  })
  check(Array.isArray(mod.inject) && mod.inject.join(',') === 'slots,locale,configForms', 'client injects slots/locale/configForms')

  const dicts = new Map()
  const effects = []
  const registered = []
  const requestedForms = []
  const form = {
    getSnapshot: () => ({ status: 'ready', writable: true, value: { enabled: false, proxyUrl: 'http://127.0.0.1:30080', hosts: [] } }),
    subscribe: () => () => {},
    mutate: async () => true,
  }
  const fakeCtx = {
    locale: {
      bind: (ns) => (key, params) => {
        const dict = dicts.get(ns) ?? {}
        let text = dict[key] ?? key
        if (params) for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, String(value))
        return text
      },
      register: (ns, locale, dict) => {
        dicts.set(ns, { ...(dicts.get(ns) ?? {}), ...dict })
        return () => {}
      },
    },
    effect: (fn) => {
      const dispose = fn()
      effects.push(dispose)
      return dispose
    },
    configForms: { get: (id) => { requestedForms.push(id); return form } },
    slots: {
      inject: (name, callback) => callback(),
      register: (options, component) => { registered.push({ options, component }); return () => {} },
    },
  }
  mod.apply(fakeCtx)
  check(requestedForms.length === 1 && requestedForms[0] === 'model-proxy', 'configForms.get uses the Host row id (model-proxy)')
  const entry = registered[0]
  check(registered.length === 1 && entry.options.name === 'settings.section' && entry.options.id === 'model-proxy', 'registers one settings.section entry with id model-proxy')
  check(typeof entry.options.label === 'function' && entry.options.label() === 'Model proxy', 'section label resolves through the locale dictionary')
  const element = entry.component()
  check(element?.props?.form === form && typeof element?.props?.t === 'function' && element.props.t('nav') === 'Model proxy', 'section component receives the config form and the bound translator')
  check(effects.length >= 1 && typeof effects[0] === 'function', 'dictionary registration is disposed through ctx.effect')
}
checkClientContract()

// ---------------------------------------------------------------- 6) schemastery → DSH settings
if (existsSync(path.join(HARNESS, 'packages', 'settings', 'settings', 'src', 'schema.ts'))) {
  try {
    const { volatileForm } = await import(pathToFileURL(path.join(HARNESS, 'packages', 'settings', 'settings', 'src', 'schema.ts')).href)
    const form = volatileForm(Config)
    const fields = Object.keys(form?.dict ?? {})
    check(fields.join(',') === 'enabled,proxyUrl,hosts', 'DSH 0.3.0-rc.2 settings volatileForm reads the plugin Config schema')
  } catch (error) {
    console.log(`SKIP DSH settings volatileForm check (${error?.message ?? error})`)
  }
} else {
  console.log('SKIP DSH settings volatileForm check (DSH checkout not found)')
}

await closeServer(proxy)
await closeServer(origin)

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
