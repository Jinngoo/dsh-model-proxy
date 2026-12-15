/**
 * @jinngoo/dsh-model-proxy — 只让白名单主机的出站请求走代理。
 *
 * 为什么需要它：DSH 的代理策略是进程级的一件事（`@deepseek-ai/dsh-http-proxy` 装一个
 * undici 全局 dispatcher），`NO_PROXY` 只能做「绕过名单」，表达不了「只有这个模型域名走
 * 代理、其余全部直连」这种白名单语义。
 *
 * 做法：在 DSH 自己的安装之上再套一层 dispatcher —— **接管而不是覆盖**。命中的 origin
 * 交给本插件的 `ProxyAgent`，未命中的一律委托给上一个 dispatcher，于是用户原有的
 * `HTTPS_PROXY` 策略与 DSH 的 loopback 绕过全部原样保留。
 *
 * 已验证（DSH 0.3.0-rc.2）：DSH 仍在启动时由 `@deepseek-ai/dsh-http-proxy` 调用
 * `undici.setGlobalDispatcher()` 安装进程级 dispatcher（`packages/util/http-proxy/src/install.ts`，
 * 由 `apps/cli/src/profile-boot.ts` 的 `installProxyFromEnvironment` 触发），而模型请求
 * （pi-ai / llm-deepseek 都走 `globalThis.fetch`）无需改动任何调用点。
 *
 * undici 8.x 的 `setGlobalDispatcher()` 会同时写两个 `globalThis` 槽位：主槽
 * `Symbol.for('undici.globalDispatcher.2')`，以及兼容槽
 * `Symbol.for('undici.globalDispatcher.1')`（`Dispatcher1Wrapper`，Node 内置的旧版
 * undici 7 fetch 经它进入）。DSH 自带的 undici（0.3.0-rc.2 固定 8.12.4）与本插件依赖的
 * undici 8.x 不是同一个模块实例，但共用这两个进程级槽位，因此接管与还原都能生效。
 *
 * @module @jinngoo/dsh-model-proxy
 */

import { createRequire } from 'node:module'
import z from '@deepseek-ai/schemastery'

export const name = '@jinngoo/dsh-model-proxy'

/**
 * undici 用 Node 自己的解析器加载，而不是交给打包/加载器转换成 ESM 命名空间。
 *
 * 两个原因：一是 undici 8 仍是 CJS，裸名解析在插件被链接安装（`file:`/`link:`）时
 * 拿不到命名导出，运行期表现为 `getGlobalDispatcher is not a function`；二是这里加载的是
 * 插件自己依赖的那份 undici（与 DSH 自带的 8.12.4 可以不是同一个模块实例），必须走
 * CJS `require` 才能稳定拿到 `getGlobalDispatcher` / `setGlobalDispatcher` / `ProxyAgent`。
 *
 * 两份副本能互通，靠的是全局 dispatcher 存在进程级 `globalThis` 槽位上（主槽
 * `Symbol.for('undici.globalDispatcher.2')` + 兼容槽 `.1`），而不是模块单例本身；所以
 * 依赖必须留在 undici 8.x。`npm run check` 用「宿主 8.12.4 + 插件 8.14.0」验证了
 * 接管、分流与还原。
 *
 * @returns 可用的 undici 模块。
 */
function loadUndici() {
  const require = createRequire(import.meta.url)
  const resolved = require.resolve('undici')
  const loaded = require(resolved)
  return { ...loaded, ...loaded.default }
}

/** 字段一律 `.volatile()`：设置界面只编辑这类字段，且它们在我们读取时才生效，改完不必重启。 */
export const Config = z.object({
  /** 总开关；关掉即完全退回 DSH 原有策略。 */
  enabled: z.boolean().default(false).volatile(),
  /** 代理地址，只接受 http(s)://（与 DSH 自身策略一致，不支持 socks）。 */
  proxyUrl: z.string().default('http://127.0.0.1:30080').volatile(),
  /** 走代理的主机白名单：精确主机名或其后缀。 */
  hosts: z.array(z.string()).default([]).volatile(),
})

/**
 * 主机是否命中白名单。
 * @param host - 小写主机名。
 * @param hosts - 白名单条目；`example.com` 同时匹配 `api.example.com`。
 * @returns 命中为 true。
 */
export function matchesHost(host, hosts) {
  for (const raw of hosts) {
    const entry = String(raw).trim().toLowerCase().replace(/^\*?\.?/, '')
    if (entry.length === 0) continue
    if (host === entry || host.endsWith('.' + entry)) return true
  }
  return false
}

/**
 * 规范化代理地址。不可用的值返回 undefined —— 与 DSH 的策略一致：坏值跳过而
 * 不阻止启动，该请求退回直连。
 * @param raw - 配置里的代理地址。
 * @returns 规范化 URL 字符串，或 undefined。
 */
export function normalizeProxy(raw) {
  const text = String(raw ?? '').trim()
  if (text.length === 0) return undefined
  let url
  try {
    url = new URL(text)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  return url.toString()
}

/**
 * 安装路由 dispatcher。
 * @param ctx - 插件上下文。
 * @param config - 已校验的 volatile 配置引用。
 */
export function apply(ctx, config) {
  const warn = (message) => {
    try {
      ctx.logger?.warn?.(`model-proxy: ${message}`)
    } catch { /* 日志不可用时静默 */ }
  }

  let undici
  try {
    undici = loadUndici()
  } catch (error) {
    warn(`无法加载 undici，插件不生效：${error?.message ?? String(error)}`)
    return
  }
  const { ProxyAgent, getGlobalDispatcher, setGlobalDispatcher } = undici
  if (typeof getGlobalDispatcher !== 'function' || typeof setGlobalDispatcher !== 'function') {
    warn('加载到的 undici 缺少 dispatcher 接口，插件不生效')
    return
  }

  /** 未命中的请求全部交给它，因此它不是我们创建的，也不能由我们关闭。 */
  const previous = getGlobalDispatcher()

  /** origin → ProxyAgent。 */
  const agents = new Map()
  /** 这些 agent 是按哪个代理地址建的；地址变了就整体作废。 */
  let cachedProxy

  const agentFor = (origin, proxy) => {
    if (proxy !== cachedProxy) {
      for (const stale of agents.values()) void stale.close().catch(() => {})
      agents.clear()
      cachedProxy = proxy
    }
    let agent = agents.get(origin)
    if (agent === undefined) {
      agent = new ProxyAgent({ uri: proxy })
      agents.set(origin, agent)
    }
    return agent
  }

  /**
   * 只需实现 dispatch/close/destroy 的鸭子类型 dispatcher（undici 的
   * `setGlobalDispatcher` 只做形状检查）。不继承其 `Dispatcher` 类，是为了在拿到的
   * undici 没有该导出时也不至于整个插件挂掉。
   */
  const router = {
    dispatch(options, handler) {
      if (!config.enabled.get()) return previous.dispatch(options, handler)
      const proxy = normalizeProxy(config.proxyUrl.get())
      if (proxy === undefined) return previous.dispatch(options, handler)
      const origin = options.origin?.toString()
      if (origin === undefined) return previous.dispatch(options, handler)
      let host
      try {
        host = new URL(origin).hostname.toLowerCase()
      } catch {
        return previous.dispatch(options, handler)
      }
      if (!matchesHost(host, config.hosts.get() ?? [])) return previous.dispatch(options, handler)
      return agentFor(origin, proxy).dispatch(options, handler)
    },

    /** 只关本插件建的 agent；全局 dispatcher 与上一个 dispatcher 都不归我们所有。 */
    async close() {
      const all = [...agents.values()]
      agents.clear()
      await Promise.allSettled(all.map(agent => agent.close()))
    },

    /** 同上，强制终止。 */
    async destroy() {
      const all = [...agents.values()]
      agents.clear()
      await Promise.allSettled(all.map(agent => agent.destroy()))
    },
  }

  // undici 8 的 setGlobalDispatcher 除了主槽 .2，还会把兼容槽 .1 写成
  // Dispatcher1Wrapper(router)；Node 内置 fetch（undici 7）正是经兼容槽进入这里。
  setGlobalDispatcher(router)

  // 卸载或 HMR 重建时只还原自己装的这一层。
  ctx.effect(() => () => {
    if (getGlobalDispatcher() === router) setGlobalDispatcher(previous)
    void router.close()
  }, 'model-proxy: dispatcher')

  const hosts = config.hosts.get() ?? []
  if (config.enabled.get() && normalizeProxy(config.proxyUrl.get()) !== undefined && hosts.length > 0) {
    warn(`已接管 ${hosts.join(', ')} → ${config.proxyUrl.get()}`)
  } else {
    warn('已就绪但未启用：enabled / proxyUrl / hosts 未配全，当前没有任何请求被代理')
  }
}
