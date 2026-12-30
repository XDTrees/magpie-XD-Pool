/* XDPool Bridge v0.3 loopback-only admin page. No polling, no secrets in page state. */
(() => {
  const $ = (id) => document.getElementById(id)
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  let csrfToken = document.querySelector('meta[name="xdpool-csrf"]')?.getAttribute('content') || ''

  async function refreshCsrf() {
    const res = await fetch('/xdpool/v1/csrf', { cache: 'no-store', credentials: 'same-origin' })
    const body = await res.json()
    if (body?.csrfToken) csrfToken = body.csrfToken
    return csrfToken
  }

  async function post(path, payload, retry = true) {
    const res = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'content-type': 'application/json',
        'x-xdpool-bridge': '1',
        'x-csrf-token': csrfToken,
      },
      body: JSON.stringify(payload ?? {}),
    })
    const body = await res.json().catch(() => ({}))
    if (body.csrfToken) csrfToken = body.csrfToken
    if (!res.ok && retry && (body.code === 'CSRF_TOKEN_INVALID' || body.code === 'CSRF_REQUIRED')) {
      await refreshCsrf()
      return post(path, payload, false)
    }
    return { ok: res.ok && body.ok !== false, body }
  }

  async function refreshState() {
    try {
      const res = await fetch('/xdpool/v1/page/state', { cache: 'no-store', credentials: 'same-origin' })
      const body = await res.json()
      if (!res.ok || !body.ok) throw new Error(body.error?.message || `HTTP ${res.status}`)
      if (body.csrfToken) csrfToken = body.csrfToken
      $('status').innerHTML = `<div><strong>${esc(body.service?.name)} ${esc(body.service?.version)}</strong> <span class="chip">模式 ${esc(body.mode)}</span></div><p class="muted">${esc(body.warning)}</p>`
      renderPending(body.pending)
      renderClients(body.clients)
    } catch (error) {
      $('status').textContent = `无法读取状态：${error?.message || error}`
    }
  }

  function renderPending(pending) {
    const box = $('pending')
    if (!Array.isArray(pending) || pending.length === 0) {
      box.innerHTML = '<div class="item muted">没有待批准请求。请在 DSH 中发起配对，然后把 DSH 显示的配对码输入这里。</div>'
      return
    }
    box.innerHTML = pending.map((item) => `<div class="item" data-request-id="${esc(item.requestId || item.id)}">
      <div class="row"><strong class="grow">${esc(item.clientName)}</strong><span class="muted">过期 ${esc(item.expiresAt)}</span></div>
      <div class="row" style="margin-top:8px">
        <input class="code" maxlength="6" placeholder="配对码" aria-label="配对码">
        <button type="button" class="approve">批准</button>
        <button type="button" class="secondary deny">拒绝</button>
        <span class="result muted"></span>
      </div>
    </div>`).join('')
    for (const item of box.querySelectorAll('.item')) {
      const requestId = item.dataset.requestId
      const result = item.querySelector('.result')
      item.querySelector('.approve').addEventListener('click', async () => {
        const code = item.querySelector('.code').value.trim()
        const r = await post('/xdpool/v1/pair/approve', { requestId, code })
        result.textContent = r.ok ? '已批准' : (r.body.error?.message || '批准失败')
        if (r.ok) setTimeout(refreshState, 200)
      })
      item.querySelector('.deny').addEventListener('click', async () => {
        const r = await post('/xdpool/v1/pair/deny', { requestId })
        result.textContent = r.ok ? '已拒绝' : (r.body.error?.message || '拒绝失败')
        if (r.ok) setTimeout(refreshState, 200)
      })
    }
  }

  function renderClients(clients) {
    const box = $('clients')
    if (!Array.isArray(clients) || clients.length === 0) {
      box.innerHTML = '<div class="item muted">暂无已配对客户端。</div>'
      return
    }
    box.innerHTML = clients.map((client) => `<div class="item row" data-client-id="${esc(client.id)}">
      <span class="grow"><strong>${esc(client.name)}</strong> <span class="muted">${esc(client.version || '')} · 最近 ${esc(client.lastSeenAt || '')}</span></span>
      <button type="button" class="secondary revoke">撤销</button>
    </div>`).join('')
    for (const row of box.querySelectorAll('.item')) {
      row.querySelector('.revoke').addEventListener('click', async () => {
        await post('/xdpool/v1/pair/revoke', { clientId: row.dataset.clientId })
        refreshState()
      })
    }
  }

  $('refresh').addEventListener('click', refreshState)
  $('reset-handshake').addEventListener('click', async () => {
    if (!window.confirm('确定重置握手并撤销全部已配对客户端吗？')) return
    await post('/xdpool/v1/pair/reset', { scope: 'all' })
    refreshState()
  })

  refreshState()
})()
