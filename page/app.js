(function () {
  function fail(message) {
    var body = document.querySelector('.mbody')
    if (!body) return
    body.innerHTML = '<section class="sec"><div class="sec-head"><span class="sec-title">页面出错</span></div><p class="note"></p></section>'
    var p = body.querySelector('.note')
    if (p) p.textContent = String(message || '未知错误')
  }

  function run() {
    var snap = window.__XDPOOL_HUB_SNAPSHOT__ || { channels: [], accounts: [], providerChoices: [], summary: {} }
    var search = document.querySelector('#channel-search')
    var onList = document.querySelector('#channel-list')
    var offList = document.querySelector('#channel-list-off')
    if (!search || !onList || !offList) throw new Error('页面结构缺失')

    var selected = ''
    var loginCommand = ''

    function esc(value) {
      return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
      })
    }

    function choices() {
      if (Array.isArray(snap.providerChoices) && snap.providerChoices.length) return snap.providerChoices
      return (snap.channels || []).map(function (c) {
        return { id: c.id, displayName: c.displayName, providerId: c.providerId, source: c.source, signedIn: c.signedIn, searchText: c.displayName }
      })
    }

    function accountsFor(choice) {
      if (!choice) return []
      return (snap.accounts || []).filter(function (a) {
        return a.channelId === choice.id || a.channelId === choice.providerId || a.channelId === choice.displayName
      })
    }

    function renderChannels() {
      var q = String(search.value || '').trim().toLowerCase()
      var on = []
      var off = []
      choices().forEach(function (c) {
        var hay = [c.displayName, c.id, c.providerId, c.searchText || ''].join(' ').toLowerCase()
        if (hay.indexOf(q) === -1) return
        var html = '<a class="ch' + (c.id === selected ? ' active' : '') + '" href="#" data-id="' + esc(c.id) + '">'
          + '<span class="ch-mark"></span><span class="ch-name">' + esc(c.displayName) + '</span>'
          + '<span class="ch-n num">' + esc(c.source) + '</span></a>'
        if (c.signedIn) on.push(html)
        else off.push(html)
      })
      onList.innerHTML = on.join('') || '<div class="hint">无匹配渠道</div>'
      offList.innerHTML = off.join('')
    }

    function renderDetail() {
      var choice = choices().filter(function (c) { return c.id === selected })[0] || {}
      var accounts = accountsFor(choice)
      var imported = accounts.filter(function (a) { return a.importedToMagpie }).length
      var models = accounts.reduce(function (n, a) { return n + Number(a.modelCount || 0) }, 0)

      document.querySelector('#detail-name').textContent = choice.displayName || 'XDPool Hub'
      document.querySelector('#detail-org').textContent = choice.providerId || 'Magpie 与 DSH xdpool 账号池总览'
      document.querySelector('#detail-source').textContent = choice.source || 'read-only'
      document.querySelector('#detail-note').textContent = choice.loginHint || '登录由 Magpie 原生管理。'
      document.querySelector('#policy-source').textContent = choice.source || '-'
      document.querySelector('#policy-login').textContent = choice.loginHint || '-'
      document.querySelector('#account-count').textContent = String(accounts.length)

      var kpis = [
        { k: '账号', v: accounts.length, u: '' },
        { k: '模型', v: models, u: '' },
        { k: '已导入', v: imported, u: '' },
        { k: '未导入', v: accounts.length - imported, u: '' },
      ]
      document.querySelector('#kpis').innerHTML = kpis.map(function (x) {
        return '<div class="kpi"><span class="kpi-k">' + esc(x.k) + '</span><span class="kpi-v num">' + esc(x.v) + '<span class="kpi-u">' + esc(x.u) + '</span></span></div>'
      }).join('')

      document.querySelector('#account-list').innerHTML = accounts.map(function (a) {
        return '<article class="acct"><div class="acct-head"><span class="acct-dot"></span>'
          + '<span class="acct-name">' + esc(a.displayName || a.maskedAccount) + '</span></div>'
          + '<div class="acct-row"><span class="acct-k">状态</span><span class="acct-v">' + esc(a.status) + '</span></div>'
          + '<div class="acct-row"><span class="acct-k">来源</span><span class="acct-v">' + esc(a.source) + '</span></div>'
          + '<details class="acct-detail"><summary>账号详情</summary><dl class="facts">'
          + '<div class="fact"><dt>账号</dt><dd>' + esc(a.maskedAccount) + '</dd></div>'
          + '<div class="fact"><dt>模型</dt><dd>' + Number(a.modelCount || 0) + '</dd></div>'
          + '<div class="fact"><dt>额度</dt><dd>' + esc(a.quotaText || '-') + '</dd></div>'
          + '<div class="fact"><dt>导入</dt><dd>' + (a.importedToMagpie ? '已导入 Magpie' : '未导入') + '</dd></div>'
          + '</dl></details></article>'
      }).join('') || '<div class="hint">当前渠道没有已同步的脱敏账号详情。</div>'

      loginCommand = choice.source === 'xdpool'
        ? 'magpie plugin login ' + (choice.providerId || choice.id)
        : '在 Magpie 供应商页登录 ' + (choice.providerId || choice.id)
      var link = document.querySelector('#login-link')
      link.textContent = choice.source === 'xdpool' ? 'Magpie 登录' : '打开 Magpie 供应商页'
      link.href = choice.source === 'xdpool' ? '#' : '#'
      link.title = loginCommand
    }

    search.addEventListener('input', renderChannels)
    function pick(event) {
      var target = event.target
      while (target && target !== document.body) {
        if (target.getAttribute && target.getAttribute('data-id')) {
          selected = target.getAttribute('data-id')
          renderChannels()
          renderDetail()
          return
        }
        target = target.parentNode
      }
    }
    onList.addEventListener('click', pick)
    offList.addEventListener('click', pick)
    document.querySelector('#copy-login').addEventListener('click', function () {
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(loginCommand)
    })

    var summary = snap.summary || {}
    document.querySelector('#stat-channels').textContent = String(summary.channels || choices().length)
    document.querySelector('#stat-magpie').textContent = String(summary.magpieProviders || 0)
    document.querySelector('#stat-accounts').textContent = String(summary.accounts || 0)
    document.querySelector('#stat-online').textContent = String(choices().filter(function (c) { return c.signedIn }).length)
    document.querySelector('#stat-offline').textContent = String(choices().filter(function (c) { return !c.signedIn }).length)

    selected = choices().length ? choices()[0].id : ''
    renderChannels()
    renderDetail()
  }

  try { run() } catch (error) { fail(error && error.message ? error.message : error) }
})()
