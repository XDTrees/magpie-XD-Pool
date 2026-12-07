/* XDPool Bridge 3-section control page (Loopback only, default privacy masked). */
(() => {
  const base = (() => {
    const injected = window.__XD_SERVICE__ || window.magpie?.service
    if (typeof injected === 'string' && injected.trim() !== '') {
      return injected.replace(/\/+$/, '')
    }
    return window.location.origin || 'http://127.0.0.1:3477'
  })()

  const $ = (id) => document.getElementById(id)
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))

  let privacyRevealed = false
  let lastResources = null

  function maskText(value) {
    const s = String(value ?? '').trim()
    if (!s) return ''
    if (privacyRevealed) return s
    if (s.length <= 2) return s[0] + '*'
    if (s.length <= 5) return s[0] + '**' + s[s.length - 1]
    return s.slice(0, 2) + '***' + s.slice(-2)
  }

  function renderStatus(state) {
    const gw = state.gateway || {}
    const online = gw.online === true
    $('status').innerHTML = `<div class="row">
      <span class="grow"><strong>Magpie 网关</strong> <code class="muted">${esc(gw.baseUrl || '')}</code></span>
      <span class="chip ${online ? 'ok' : 'bad'}"><span class="dot"></span>${online ? '在线' : '离线'}</span>
      ${gw.version ? `<span class="chip">v${esc(gw.version)}</span>` : ''}
      ${typeof gw.latencyMs === 'number' ? `<span class="chip">${gw.latencyMs}ms</span>` : ''}
    </div>
    <div class="muted" style="margin-top:6px">服务 ${esc(state.service?.name || '')} ${esc(state.service?.version || '')} · 协议 ${esc(state.service?.protocol || '')} · 仅本机回环</div>`
  }

  function renderPending(pending) {
    const box = $('pending')
    if (!Array.isArray(pending) || pending.length === 0) {
      box.innerHTML = '<div class="list-empty">没有待批准请求。请在 DSH 中发起配对，然后把 DSH 显示的 6 位配对码输入这里。</div>'
      return
    }
    box.innerHTML = pending.map((item) => `<div class="item" data-id="${esc(item.id)}">
      <div class="row"><span class="grow"><strong>${esc(item.clientName)}</strong> <span class="muted">${esc(item.clientVersion || '')}</span></span>
      <span class="chip">${esc(item.expiresAt)} 过期</span></div>
      <div class="row" style="margin-top:10px">
        <input class="code" maxlength="6" placeholder="6 位配对码" aria-label="配对码">
        <button class="approve">批准</button>
        <button class="secondary deny">拒绝</button>
        <span class="result muted"></span>
      </div>
    </div>`).join('')
    for (const item of box.querySelectorAll('.item')) {
      const id = item.dataset.id
      const code = item.querySelector('.code')
      const result = item.querySelector('.result')
      item.querySelector('.approve').addEventListener('click', async () => {
        result.textContent = ''
        const response = await fetch(`${base}/xdpool/page/approve`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ requestId: id, code: code.value.trim() }),
        }).catch(() => null)
        const body = response ? await response.json().catch(() => null) : null
        if (body?.ok) { result.textContent = '已批准'; setTimeout(refreshState, 400) }
        else result.textContent = body?.error?.message || '批准失败'
      })
      item.querySelector('.deny').addEventListener('click', async () => {
        await fetch(`${base}/xdpool/pair/deny`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: id }) }).catch(() => null)
        refreshState()
      })
    }
  }

  function renderClients(clients) {
    const box = $('clients')
    if (!Array.isArray(clients) || clients.length === 0) { box.innerHTML = '<div class="list-empty">暂无已配对客户端。</div>'; return }
    box.innerHTML = clients.map((client) => `<div class="item row">
      <span class="grow"><strong>${esc(client.name)}</strong> <span class="muted">${esc(client.version || '')} · ${esc(client.protocol || '')}</span></span>
      <span class="chip">最近 ${esc(client.lastSeenAt || '')}</span>
    </div>`).join('')
  }

  function renderResources(res) {
    if (!res) return
    const keysBox = $('keys')
    if (res.keysError) {
      keysBox.innerHTML = `<div class="err">${esc(res.keysError)}</div>`
    } else if (!Array.isArray(res.gatewayKeys) || res.gatewayKeys.length === 0) {
      keysBox.innerHTML = '<div class="list-empty">暂无 Gateway Key。</div>'
    } else {
      keysBox.innerHTML = res.gatewayKeys.map((k) => `<div class="item row">
        <span class="grow"><strong>${esc(maskText(k.name))}</strong> <code class="muted">${esc(k.maskedKey)}</code></span>
        <span class="chip ${k.state === 'enabled' ? 'ok' : 'bad'}"><span class="dot"></span>${esc(k.state)}</span>
        <span class="chip">限额 ${esc(k.limit)}</span>
        <span class="chip">模型 ${esc(k.models)}</span>
        <span class="chip">权限 ${esc(k.access)}</span>
      </div>`).join('')
    }

    const pluginsBox = $('plugins')
    if (res.pluginsError) {
      pluginsBox.innerHTML = `<div class="err">${esc(res.pluginsError)}</div>`
    } else if (!Array.isArray(res.plugins) || res.plugins.length === 0) {
      pluginsBox.innerHTML = '<div class="list-empty">暂无插件。</div>'
    } else {
      pluginsBox.innerHTML = res.plugins.map((pl) => `<div class="item">
        <div class="row">
          <strong class="grow mono">${esc(pl.name)}</strong>
          <span class="chip ${pl.enabled ? 'ok' : 'bad'}"><span class="dot"></span>${pl.enabled ? '启用' : '停用'}</span>
        </div>
        ${Array.isArray(pl.details) && pl.details.length > 0 ? `<div class="muted" style="margin-top:4px;font-size:12px">${esc(privacyRevealed ? pl.details.slice(0, 2).join(' · ') : pl.details.slice(0, 2).map((d) => d.replace(/([a-zA-Z0-9._%+-]+)@([a-zA-Z0-9.-]+)/g, '***@$2')).join(' · '))}</div>` : ''}
      </div>`).join('')
    }
  }

  async function refreshState() {
    try {
      const response = await fetch(`${base}/xdpool/page/state`, { cache: 'no-store' })
      const body = await response.json()
      if (!body?.ok) throw new Error(body?.error?.message || `HTTP ${response.status}`)
      renderStatus(body)
      renderPending(body.pending)
      renderClients(body.clients)
    } catch (error) {
      $('status').innerHTML = `<span class="err">无法连接 XDPool Bridge：${esc(error?.message || error)}</span>`
    }
  }

  async function refreshResources() {
    try {
      const response = await fetch(`${base}/xdpool/page/resources`, { cache: 'no-store' })
      const body = await response.json()
      if (!body?.ok) throw new Error(body?.error?.message || `HTTP ${response.status}`)
      lastResources = body
      renderResources(body)
    } catch (error) {
      $('keys').innerHTML = `<div class="err">${esc(error?.message || error)}</div>`
    }
  }

  // Tab switching
  for (const btn of document.querySelectorAll('.tab')) {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab
      for (const b of document.querySelectorAll('.tab')) b.classList.toggle('active', b === btn)
      for (const p of document.querySelectorAll('.pane')) p.classList.toggle('active', p.id === `pane-${target}`)
      if (target === 'gateway' && !lastResources) refreshResources()
    })
  }

  $('privacy-toggle').addEventListener('click', () => {
    privacyRevealed = !privacyRevealed
    const btn = $('privacy-toggle')
    btn.dataset.revealed = String(privacyRevealed)
    btn.textContent = privacyRevealed ? '隐私：临时显示' : '隐私：已打码'
    renderResources(lastResources)
  })

  $('refresh-all').addEventListener('click', () => {
    refreshState()
    refreshResources()
  })

  refreshState()
  setInterval(refreshState, 5000)
})()
