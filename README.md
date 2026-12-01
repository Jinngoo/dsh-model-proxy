# @jinngoo/dsh-model-proxy

只让**名单内的主机**经由 HTTP 代理发出请求，其余出站请求保持原有路由。用于「国外模型走代理、国内模型直连」这类分流，而不必维护一长串 `NO_PROXY`。

带设置界面，改完即时生效，无需重启。

## 它解决什么问题

DSH 的代理策略是**进程级的一件事**：启动时读一次环境变量，装一个 undici 全局 dispatcher。`NO_PROXY` 只能表达「这些不走代理」，表达不了「**只有**这个模型域名走代理，其余全部直连」。

本插件在 DSH 自己的安装之上再套一层 dispatcher —— **接管而不是覆盖**：

- 命中 `hosts` 的 origin → 本插件的 `ProxyAgent`
- 未命中的一切 → 原样委托给上一个 dispatcher

因此原有的 `HTTPS_PROXY` 策略、loopback 绕过、Web 界面、插件安装全部不受影响。

## 安装

从 npm 安装（推荐）：

```sh
dsh plugin --profile web add @jinngoo/dsh-model-proxy
```

也可以直接装 GitHub 仓库：

```sh
dsh plugin --profile web add https://github.com/Jinngoo/dsh-model-proxy
```

或在 Plugin Manager 里搜索包名安装。

## 配置

```yaml
- insert:
    - id: model-proxy
      name: '@jinngoo/dsh-model-proxy'
      config:
        enabled: true
        proxyUrl: http://127.0.0.1:30080
        hosts:
          - api.commandcode.ai
```

| 字段 | 说明 |
|---|---|
| `enabled` | 总开关。关闭即完全退回 DSH 原有策略。 |
| `proxyUrl` | 只接受 `http://` / `https://`。socks 地址会被忽略（与 DSH 自身策略一致）。 |
| `hosts` | 主机白名单。写域名即覆盖子域名：`example.com` 也匹配 `api.example.com`。 |

三个字段都可以在设置页里改，改动**即时生效**。

## 设置界面

**设置 → 模型代理**：开关、代理地址、主机名单的增删改，以及当前是否生效。

## 实现要点

- 用 `undici.setGlobalDispatcher()` 接管全局 dispatcher。它经 `Symbol.for('undici.globalDispatcher.1')` 作用到 Node 内置 `fetch`，而模型请求都走 `globalThis.fetch`，所以**不需要改动任何调用点**。
- 插件自带 `undici` 依赖，并用 `createRequire` 加载：undici 8 是纯 CJS 包，用静态命名导入在插件被 `link:` 安装时取不到导出；同时必须拿到**本进程**里的那一个 undici，换副本就改不到共享槽位。
- 不继承 undici 的 `Dispatcher` 类——`setGlobalDispatcher` 只做形状检查，普通对象实现 `dispatch`/`close`/`destroy` 即可。
- `close()` / `destroy()` 只作用于本插件创建的 agent；全局 dispatcher 与上一个 dispatcher 都不归本插件所有。
- 卸载或重建时，只在全局 dispatcher 仍是本插件那一个的情况下还原，不覆盖别人后装的。

## 验证

`npm run check` 会跑一组本地检查，其中关键的一项是把代理指向一个必然连不上的端口，然后断言：

- 白名单内的主机 → `ECONNREFUSED`（证明确实走了代理）
- 白名单外的主机 → 正常 200（证明不受影响）

## 限制

- 粒度是 **origin**（scheme + host + port），不是 provider。两个模型共用一个网关域名时，无法只让其中一个走代理。
- 只对**本进程内**的 `fetch` 生效。workflow worker 与 PTC 运行时是独立 `globalThis`，不受影响（它们本来也不接收代理配置）。
- 子进程（bash 工具、`git`、`gh`）不算在内：它们读环境变量，本插件不改环境；需要的话另配 `HTTPS_PROXY`。
- 遥测（OTLP）走 `node:http`，本来就绕开全局 dispatcher，本插件也管不到。

## 关闭

把 `enabled` 置为 `false`，或在 profile 的 `cordis.patch.yml` 里把这一行改成 `disabled: true`。

## 许可

MIT
