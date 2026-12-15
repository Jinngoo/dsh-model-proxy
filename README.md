# @jinngoo/dsh-model-proxy

只让**名单内的主机**经由 HTTP 代理发出请求，其余出站请求保持原有路由。用于「国外模型走代理、国内模型直连」这类分流，而不必维护一长串 `NO_PROXY`。

带设置界面，改完即时生效，无需重启。

## 兼容性

- 当前版本 **0.2.0**，面向 **DSH 0.3.0-rc.2**（`engines.dsh: ^0.3.0-rc.2`）；0.1.x 面向 DSH 0.2.x。
- 0.3.0-rc.2 源码核对结论：代理安装、模型请求路径与设置界面接口都沿用原机制，本插件不需要改调用点，只需更新 `engines.dsh` 与本地验证。
  - DSH 仍在启动时安装进程级代理：`apps/cli/src/profile-boot.ts` 的 `runProfile()` 调用 `installProxyFromEnvironment`；`packages/util/http-proxy/src/install.ts` 的 `installGlobalProxy()` 仍用 `undici.setGlobalDispatcher()` 接管全局 dispatcher、卸载时还原。
  - 模型请求仍经 `globalThis.fetch` 受全局 dispatcher 管辖：`packages/util/http-proxy/src/index.ts` 顶部注释明确 LLM adapters 等出站请求都由该 dispatcher 覆盖；`packages/llm/llm-pi-ai/tests/egress.spec.ts` 与 `packages/llm/llm-deepseek/tests/egress.spec.ts` 正是用 `installProxyFromEnvironment` 验证模型请求 egress 的。
  - DSH 0.3.0-rc.2 固定 `undici: 8.12.4`（`packages/util/http-proxy/package.json`），undici 8 仍是 CJS 包。本插件依赖 `^8.12.4`（本地实际安装 8.14.0），同属 8.x。
  - undici 8.x 的全局 dispatcher 有两个进程级槽位：主槽 `Symbol.for('undici.globalDispatcher.2')`，以及兼容槽 `Symbol.for('undici.globalDispatcher.1')`（`Dispatcher1Wrapper`，供 Node 内置的 undici 7 `fetch` 使用）。DSH 自带的 8.12.4 与插件自带的 8.14.0 不是同一个模块实例，但共用这两个 `globalThis` 槽位，所以 link 安装下接管、分流、还原都能生效；`npm run check` 已按「宿主 8.12.4 + 插件 8.14.0」组合实测。
  - 设置界面用到的 Client 接口在 0.3.0-rc.2 仍成立：`dsh.client` 仍读取 `platform` / `immediately` / `inject`（`packages/client/modules/src/client/manifest.ts`）；`window.__ModuleLoader__.load({ id, factory })` 的纯 JS 写法仍被接受；`ctx.slots.inject('settings.section', ...)`、`ctx.slots.register({ name, id, order, label }, Component)`、`ctx.locale.bind/register`、`ctx.configForms.get(entryId)` 的 `getSnapshot/subscribe/mutate` 均保留。设置命名空间仍是 Host 插件行 id（`model-proxy`）。
  - `Config` 仍用 `@deepseek-ai/schemastery` 的 `.volatile()` 字段；DSH 0.3.0-rc.2 的 settings `volatileForm()` 仍按 `meta.volatile` 选取实时字段，已用插件自带 schemastery 3.19.0 生成的 Config 对 DSH 3.20.0 的 `volatileForm` 实测通过。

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

- 用 `undici.setGlobalDispatcher()` 接管全局 dispatcher。undici 8 会同时写主槽 `Symbol.for('undici.globalDispatcher.2')` 与兼容槽 `Symbol.for('undici.globalDispatcher.1')`（`Dispatcher1Wrapper`）；DSH 自带的 undici（8.12.4）与插件自带的 undici 8.x 共用这两个 `globalThis` 槽位。模型请求都走 `globalThis.fetch`，所以**不需要改动任何调用点**。
- 插件自带 `undici` 依赖（`^8.12.4`，本地实测 8.14.0，与 DSH 0.3.0-rc.2 自带的 8.12.4 同属 8.x），并用 `createRequire` 加载：undici 8 是纯 CJS 包，静态命名导入在插件被 `link:` 安装时取不到导出。插件加载的不是 DSH 的那个模块实例，而是靠进程级 `globalThis` 槽位共享全局 dispatcher，因此依赖需要留在 undici 8.x。
- 不继承 undici 的 `Dispatcher` 类——`setGlobalDispatcher` 只做形状检查，普通对象实现 `dispatch`/`close`/`destroy` 即可。
- `close()` / `destroy()` 只作用于本插件创建的 agent；全局 dispatcher 与上一个 dispatcher 都不归本插件所有。
- 卸载或重建时，只在全局 dispatcher 仍是本插件那一个的情况下还原，不覆盖别人后装的。

## 验证

`npm run check` 是**离线**自检：只连本机回环 mock 服务器，不访问外网，也不发真实模型请求。覆盖：

- **纯函数**：主机匹配与代理地址规范化。
- **与 DSH 0.3.0-rc.2 的组合**：优先用 DSH 的 `@deepseek-ai/dsh-http-proxy`（undici 8.12.4）安装宿主 dispatcher，再装本插件（undici 8.14.0），用 Node 内置 `fetch` 请求两个回环地址，断言：白名单内的主机经 mock 代理返回、白名单外的主机直连返回；卸载后还原到宿主 dispatcher，宿主策略仍有效。
- **死代理**：白名单内的主机得到 `ECONNREFUSED`（证明确实走了代理），白名单外的主机仍直连成功。
- **`enabled=false`**：白名单内主机也退回宿主路由。
- **`client.js` 注册契约**：用 mock 的 `window.__ModuleLoader__` / React / `ctx` 校验模块 id、`inject`、`configForms.get('model-proxy')`、`settings.section` 注册项与 label。
- **可选**：用 DSH 的 settings `volatileForm()` 读取插件 `Config`，验证 schemastery 跨版本可用。

宿主模拟通过 `DSH_HARNESS_CHECKOUT` / `DSH_UNDICI_PATH` / `DSH_INSTALL_DIR` 定位 DSH checkout 或安装目录；找不到时相关项会降级/跳过，其余检查照常运行。

## 限制

- 粒度是 **origin**（scheme + host + port），不是 provider。两个模型共用一个网关域名时，无法只让其中一个走代理。
- 只对**本进程内**的 `fetch` 生效。workflow worker 与 PTC 运行时是独立 `globalThis`，不受影响（它们本来也不接收代理配置）。
- 子进程（bash 工具、`git`、`gh`）不算在内：它们读环境变量，本插件不改环境；需要的话另配 `HTTPS_PROXY`。
- 遥测（OTLP）走 `node:http`，本来就绕开全局 dispatcher，本插件也管不到。

## 关闭

把 `enabled` 置为 `false`，或在 profile 的 `cordis.patch.yml` 里把这一行改成 `disabled: true`。

## 许可

MIT
