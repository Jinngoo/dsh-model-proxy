// 本地验证 Host 半：假 ctx + 真 undici。
// 用「假代理」判定是否真的走了代理：把 proxyUrl 指向一个必然连不上的端口，
// 命中白名单的主机应当失败，未命中的主机应当照常成功。
import { getGlobalDispatcher } from 'undici'
import { apply, matchesHost, normalizeProxy } from '../index.js'

const REAL_PROXY = 'http://127.0.0.1:30080'
const DEAD_PROXY = 'http://127.0.0.1:9'
const ALLOWED = 'https://api.commandcode.ai/provider/v1/models'
const OTHER = 'https://registry.npmmirror.com/undici/latest'

let failures = 0
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`)
  if (!ok) failures++
}

// 纯函数
check(matchesHost('api.commandcode.ai', ['api.commandcode.ai']), 'exact host')
check(matchesHost('api.commandcode.ai', ['commandcode.ai']), 'suffix host')
check(!matchesHost('notcommandcode.ai', ['commandcode.ai']), 'no false suffix')
check(matchesHost('a.b.example.com', ['.example.com']), 'leading dot')
check(matchesHost('x.example.com', ['*.example.com']), 'leading star-dot')
check(normalizeProxy(' socks5://127.0.0.1:1080 ') === undefined, 'socks rejected')
check(normalizeProxy('http://127.0.0.1:30080') !== undefined, 'http accepted')
check(normalizeProxy('   ') === undefined, 'blank rejected')

const values = { enabled: true, proxyUrl: REAL_PROXY, hosts: ['api.commandcode.ai'] }
const config = {
  enabled: { get: () => values.enabled },
  proxyUrl: { get: () => values.proxyUrl },
  hosts: { get: () => values.hosts },
}
const disposers = []
const ctx = {
  logger: { warn: (...a) => console.log('  [warn]', ...a) },
  effect: (fn) => { disposers.push(fn()) },
}
const attempt = async (url) => {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) })
    return res.status
  } catch (error) {
    return `ERR ${error.cause?.code ?? error.message}`
  }
}

// 1) 真代理：两个目标都应可达
const before = getGlobalDispatcher()
apply(ctx, config)
check(getGlobalDispatcher() !== before, 'global dispatcher replaced')
const okAllowed = await attempt(ALLOWED)
const okOther = await attempt(OTHER)
console.log(`  allowed → ${okAllowed} | other → ${okOther}`)
check(okAllowed === 200, 'allowed host reachable through proxy')
check(okOther === 200, 'other host reachable directly')
for (const dispose of disposers) dispose()
await new Promise(r => setTimeout(r, 300))
check(getGlobalDispatcher() === before, 'dispatcher restored on dispose')

// 2) 死代理：命中白名单必须失败，未命中的必须照常成功 —— 这才证明分流真的生效
values.proxyUrl = DEAD_PROXY
const disposers2 = []
apply({ ...ctx, effect: (fn) => { disposers2.push(fn()) } }, config)
const deadAllowed = await attempt(ALLOWED)
const deadOther = await attempt(OTHER)
console.log(`  dead-proxy allowed → ${deadAllowed} | other → ${deadOther}`)
check(deadAllowed !== 200, 'allowed host is really routed through the (dead) proxy')
check(deadOther === 200, 'other host is NOT routed through the proxy')
for (const dispose of disposers2) dispose()
await new Promise(r => setTimeout(r, 300))

// 3) 关闭开关后，命中白名单的主机也应恢复直连
values.proxyUrl = DEAD_PROXY
values.enabled = false
const disposers3 = []
apply({ ...ctx, effect: (fn) => { disposers3.push(fn()) } }, config)
const offAllowed = await attempt(ALLOWED)
console.log(`  disabled allowed → ${offAllowed}`)
check(offAllowed === 200, 'disabled falls back to the previous route')
for (const dispose of disposers3) dispose()

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
