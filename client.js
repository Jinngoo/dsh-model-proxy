/**
 * @jinngoo/dsh-model-proxy 的 Client 半边。
 *
 * 一个设置页（`settings.section`），读写 Host 半边的 volatile 配置：
 * 开关、代理地址、走代理的主机白名单。写入走 `ctx.configForms`（Host 的
 * revision 栅栏 + 校验 + 落盘都在那边），因此这里不直接碰任何配置文件。
 *
 * 组件自带控件与样式，只引用 `--dsw-alias-*` 主题 token；不依赖任何 Harness
 * Client 包的运行时模块（那会在它们改版时把本页打崩）。
 */
window.__ModuleLoader__.load({
  id: '@jinngoo/dsh-model-proxy',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** 本插件的语言命名空间。 */
    const NS = 'dsh-model-proxy'
    /** 设置页条目 id；同时是 Host 侧 profile 条目 id，也就是 configForms 的键。 */
    const ENTRY_ID = 'model-proxy'
    /** 槽位：设置面板里的一整页。 */
    const SECTION_SLOT = 'settings.section'

    const DICTS = {
      zh: {
        nav: '模型代理',
        intro: '只有下列主机会经由代理发出请求；其余一切（Web 界面、网页抓取、插件安装）保持原路由不变。',
        enabled: '启用',
        proxyUrl: '代理地址',
        proxyUrlHint: '只支持 http:// 或 https://，不支持 socks。',
        hosts: '走代理的主机',
        hostsHint: '一行一个。写域名即覆盖其子域名：example.com 也匹配 api.example.com。',
        addHost: '添加主机',
        placeholder: 'api.example.com',
        remove: '删除',
        save: '保存',
        saved: '已保存',
        saveFailed: 'Host 拒绝了这次修改。请检查代理地址与主机名。',
        loading: '正在读取当前配置…',
        unavailable: '当前 profile 不提供该配置表单。',
        status: '当前状态',
        statusOn: '经 {proxy} 转发',
        statusOff: '未启用',
        needBoth: '填好代理地址和至少一个主机后才会生效。',
        invalidProxy: '代理地址不可用（需要 http:// 或 https://）。',
      },
      en: {
        nav: 'Model proxy',
        intro: 'Only the hosts below send requests through the proxy. Everything else — the Web UI, page fetches, plugin installation — keeps its normal route.',
        enabled: 'Enable',
        proxyUrl: 'Proxy address',
        proxyUrlHint: 'http:// or https:// only. SOCKS is not supported.',
        hosts: 'Hosts through the proxy',
        hostsHint: 'One per line. A domain covers its subdomains: example.com also matches api.example.com.',
        addHost: 'Add a host',
        placeholder: 'api.example.com',
        remove: 'Remove',
        save: 'Save',
        saved: 'Saved',
        saveFailed: 'The Host refused this change. Check the proxy address and the host names.',
        loading: 'Loading the current configuration…',
        unavailable: 'This profile exposes no configuration form.',
        status: 'Effective',
        statusOn: 'Through {proxy}',
        statusOff: 'Off',
        needBoth: 'Set a proxy address and at least one host before this takes effect.',
        invalidProxy: 'That proxy address is unusable (http:// or https:// required).',
      },
    }

    /** 页面外观：对齐宿主设置页的标签 / 说明 / 控件行规范，只引用主题 token。 */
    const CSS = [
      '.mp-page{display:flex;flex-direction:column;gap:18px;max-width:640px}',
      '.mp-intro{margin:0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.6}',
      '.mp-field{display:flex;flex-direction:column;gap:6px}',
      '.mp-label{color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500}',
      '.mp-hint{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5}',
      '.mp-row{display:flex;align-items:center;gap:10px}',
      '.mp-input{flex:1 1 auto;min-width:0;padding:6px 10px;border:1px solid var(--dsw-alias-border-l1);',
      'border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);',
      'font:inherit;font-size:13px;line-height:20px}',
      '.mp-input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;',
      'border-color:var(--dsw-alias-brand-primary)}',
      '.mp-input[aria-invalid="true"]{border-color:var(--dsw-alias-state-error-primary)}',
      '.mp-btn{flex:none;padding:5px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;',
      'background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;',
      'font-size:13px;line-height:20px;cursor:pointer}',
      '.mp-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}',
      '.mp-btn:disabled{opacity:.5;cursor:default}',
      '.mp-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.mp-btn-primary{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-brand-primary);',
      'color:var(--dsw-alias-bg-base)}',
      '.mp-btn-icon{padding:2px 8px;line-height:18px}',
      '.mp-switch{display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;',
      'color:var(--dsw-alias-label-primary)}',
      '.mp-switch input{width:16px;height:16px;accent-color:var(--dsw-alias-brand-primary);cursor:pointer}',
      '.mp-hosts{display:flex;flex-direction:column;gap:6px}',
      '.mp-status{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}',
      '.mp-ok{color:var(--dsw-alias-state-success-primary)}',
      '.mp-err{color:var(--dsw-alias-state-error-primary)}',
    ].join('')

    /** 代理地址是否可用（Host 也会校验，这里只求即时反馈）。 */
    function proxyUsable(text) {
      try {
        const url = new URL(String(text).trim())
        return url.protocol === 'http:' || url.protocol === 'https:'
      } catch {
        return false
      }
    }

    /** 把快照里的值读成本组件的草稿形态。 */
    function draftOf(snapshot) {
      const value = snapshot.value ?? {}
      return {
        enabled: value.enabled === true,
        proxyUrl: typeof value.proxyUrl === 'string' ? value.proxyUrl : 'http://127.0.0.1:30080',
        hosts: Array.isArray(value.hosts) ? value.hosts.map(String) : [],
      }
    }

    /**
     * 设置页组件。
     * props 由本次 activation 提供：form（Host 配置表单）、t（翻译）。
     */
    function ModelProxySection(props) {
      const { form, t } = props
      const [snapshot, setSnapshot] = React.useState(() => form.getSnapshot())
      const [draft, setDraft] = React.useState(() => draftOf(form.getSnapshot()))
      const [dirty, setDirty] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [notice, setNotice] = React.useState(undefined)
      /** 用 ref 读最新 dirty，避免 subscribe 闭包拿到过期值。 */
      const dirtyRef = React.useRef(false)
      dirtyRef.current = dirty

      React.useEffect(() => form.subscribe(() => {
        const next = form.getSnapshot()
        setSnapshot(next)
        // 自己没改动时跟随 Host 的权威值；否则保留用户正在编辑的草稿。
        setDraft(current => (dirtyRef.current ? current : draftOf(next)))
      }), [form])

      const patch = (next) => {
        setDirty(true)
        setNotice(undefined)
        setDraft(current => ({ ...current, ...next }))
      }

      const setHostAt = (index, value) => {
        setDirty(true)
        setNotice(undefined)
        setDraft(current => ({
          ...current,
          hosts: current.hosts.map((host, at) => (at === index ? value : host)),
        }))
      }

      const addHost = () => {
        setDirty(true)
        setNotice(undefined)
        setDraft(current => ({ ...current, hosts: [...current.hosts, ''] }))
      }

      const removeHost = (index) => {
        setDirty(true)
        setNotice(undefined)
        setDraft(current => ({ ...current, hosts: current.hosts.filter((_, at) => at !== index) }))
      }

      const save = async () => {
        const hosts = draft.hosts.map(host => host.trim()).filter(host => host.length > 0)
        setBusy(true)
        try {
          const accepted = await form.mutate([
            { op: 'set', path: ['enabled'], value: draft.enabled },
            { op: 'set', path: ['proxyUrl'], value: draft.proxyUrl.trim() },
            { op: 'set', path: ['hosts'], value: hosts },
          ])
          if (accepted) {
            setDirty(false)
            setNotice({ kind: 'ok', text: t('saved') })
          } else {
            setNotice({ kind: 'err', text: t('saveFailed') })
          }
        } catch {
          setNotice({ kind: 'err', text: t('saveFailed') })
        } finally {
          setBusy(false)
        }
      }

      if (snapshot.status === 'unavailable') {
        return h('div', { className: 'mp-page' }, h('p', { className: 'mp-hint' }, t('unavailable')))
      }
      if (snapshot.status === 'loading') {
        return h('div', { className: 'mp-page' }, h('p', { className: 'mp-hint' }, t('loading')))
      }

      const hits = draft.hosts.filter(host => host.trim().length > 0)
      const invalid = !proxyUsable(draft.proxyUrl)
      const effective = draft.enabled && !invalid && hits.length > 0
      const statusText = effective
        ? t('statusOn').replace('{proxy}', draft.proxyUrl.trim())
        : t('statusOff')

      return h('div', { className: 'mp-page' },
        h('style', null, CSS),
        h('p', { className: 'mp-intro' }, t('intro')),

        h('label', { className: 'mp-switch' },
          h('input', {
            type: 'checkbox',
            checked: draft.enabled,
            onChange: event => patch({ enabled: event.target.checked }),
          }),
          t('enabled')),

        h('div', { className: 'mp-field' },
          h('label', { className: 'mp-label', htmlFor: 'mp-proxy-url' }, t('proxyUrl')),
          h('input', {
            id: 'mp-proxy-url',
            className: 'mp-input',
            type: 'text',
            spellCheck: false,
            value: draft.proxyUrl,
            'aria-invalid': invalid ? 'true' : 'false',
            onChange: event => patch({ proxyUrl: event.target.value }),
          }),
          h('p', { className: 'mp-hint' }, t('proxyUrlHint')),
          invalid ? h('p', { className: 'mp-hint mp-err' }, t('invalidProxy')) : null),

        h('div', { className: 'mp-field' },
          h('span', { className: 'mp-label' }, t('hosts')),
          h('p', { className: 'mp-hint' }, t('hostsHint')),
          h('div', { className: 'mp-hosts' },
            draft.hosts.map((host, index) => h('div', { className: 'mp-row', key: index },
              h('input', {
                className: 'mp-input',
                type: 'text',
                spellCheck: false,
                placeholder: t('placeholder'),
                value: host,
                'aria-label': `${t('hosts')} ${index + 1}`,
                onChange: event => setHostAt(index, event.target.value),
              }),
              h('button', {
                className: 'mp-btn mp-btn-icon',
                type: 'button',
                title: t('remove'),
                onClick: () => removeHost(index),
              }, t('remove'))))),
          h('div', { className: 'mp-row' },
            h('button', {
              className: 'mp-btn',
              type: 'button',
              onClick: addHost,
            }, t('addHost')))),

        h('div', { className: 'mp-row' },
          h('button', {
            className: 'mp-btn mp-btn-primary',
            type: 'button',
            disabled: busy || !snapshot.writable,
            onClick: () => { void save() },
          }, t('save')),
          notice === undefined
            ? null
            : h('p', { className: 'mp-status ' + (notice.kind === 'ok' ? 'mp-ok' : 'mp-err') }, notice.text)),

        h('p', { className: 'mp-status' }, `${t('status')}：${statusText}`),
        effective ? null : h('p', { className: 'mp-hint' }, t('needBoth')))
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)

        ctx.effect(() => {
          const disposeZh = ctx.locale.register(NS, 'zh', DICTS.zh)
          const disposeEn = ctx.locale.register(NS, 'en', DICTS.en)
          return () => { disposeZh(); disposeEn() }
        }, 'model-proxy: dictionaries')

        const form = ctx.configForms.get(ENTRY_ID)

        function Section() {
          return h(ModelProxySection, { form, t })
        }

        ctx.slots.inject(SECTION_SLOT, () => ctx.slots.register({
          name: SECTION_SLOT,
          id: ENTRY_ID,
          order: 40,
          label: () => t('nav'),
        }, Section))
      },
    }
  },
})
