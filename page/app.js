(function () {
  function showError(message) {
    var head = document.querySelector('#detail-head')
    if (head) head.innerHTML = '<h2>页面出错</h2><p></p>'
    var p = head && head.querySelector('p')
    if (p) p.textContent = String(message || '未知错误')
  }

  function run() {
    var snap = window.__XDPOOL_HUB_SNAPSHOT__ || { channels: [], accounts: [], providerChoices: [], summary: {} }
    var search = document.querySelector('#channel-search')
    var channelList = document.querySelector('#channel-list')
    var detailHead = document.querySelector('#detail-head')
    var kpis = document.querySelector('#kpis')
    var accountBody = document.querySelector('#account-table tbody')
    if (!search || !channelList || !detailHead || !kpis || !accountBody) throw new Error('页面结构缺失')

    var selectedId = ''

    function escapeHtml(value) {
      return String(value == null ? '' : value).replace(/[&<>"']/g, function (char) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]
      })
    }

    function choices() {
      if (Array.isArray(snap.providerChoices) && snap.providerChoices.length > 0) return snap.providerChoices
      return (snap.channels || []).map(function (channel) {
        return {
          id: channel.id,
          displayName: channel.displayName,
          source: channel.signedIn ? 'xdpool' : 'none',
          providerId: channel.providerId,
          searchText: channel.displayName + ' ' + channel.providerId,
          loginHint: channel.loginHint,
        }
      })
    }

    function renderChannels() {
      var query = String(search.value || '').trim().toLowerCase()
      var rows = choices().filter(function (choice) {
        return [choice.displayName, choice.providerId, choice.searchText || ''].join(' ').toLowerCase().indexOf(query) !== -1
      })
      channelList.innerHTML = rows.map(function (choice) {
        var active = choice.id === selectedId ? ' active' : ''
        return '<li><button class="channel-item' + active + '" data-id="' + escapeHtml(choice.id) + '">'
          + escapeHtml(choice.displayName)
          + '<small>' + escapeHtml(choice.providerId) + ' · ' + escapeHtml(choice.source) + '</small>'
          + '</button></li>'
      }).join('') || '<li>无匹配渠道</li>'
    }

    function accountsFor(choice) {
      if (!choice) return []
      return (snap.accounts || []).filter(function (account) {
        return account.channelId === choice.id || account.channelId === choice.providerId ||
          account.channelId === choice.displayName
      })
    }

    function renderDetail() {
      var choice = choices().filter(function (item) { return item.id === selectedId })[0]
      if (!choice) {
        detailHead.innerHTML = '<h2>选择渠道</h2><p>点击左侧渠道查看详情。</p>'
        kpis.innerHTML = ''
        accountBody.innerHTML = ''
        return
      }

      var accounts = accountsFor(choice)
      var imported = accounts.filter(function (account) { return account.importedToMagpie }).length
      var modelCount = accounts.reduce(function (sum, account) { return sum + Number(account.modelCount || 0) }, 0)
      detailHead.innerHTML = '<h2>' + escapeHtml(choice.displayName) + '</h2><p>'
        + escapeHtml(choice.loginHint || 'Magpie 管理登录') + '</p>'
      kpis.innerHTML = '<div class="kpi"><strong>' + accounts.length + '</strong><span>账号</span></div>'
        + '<div class="kpi"><strong>' + modelCount + '</strong><span>模型</span></div>'
        + '<div class="kpi"><strong>' + imported + '</strong><span>已导入</span></div>'
        + '<div class="kpi"><strong>' + (accounts.length - imported) + '</strong><span>未导入</span></div>'
      accountBody.innerHTML = accounts.map(function (account) {
        return '<tr>'
          + '<td>' + escapeHtml(account.displayName) + '<br><small>' + escapeHtml(account.maskedAccount) + '</small></td>'
          + '<td class="' + (account.status === 'active' ? 'on' : 'off') + '">' + escapeHtml(account.status) + '</td>'
          + '<td>' + escapeHtml(account.source) + '</td>'
          + '<td>' + Number(account.modelCount || 0) + '</td>'
          + '<td>' + escapeHtml(account.quotaText || '-') + '</td>'
          + '<td>' + (account.importedToMagpie ? '是' : '否') + '</td>'
          + '</tr>'
      }).join('') || '<tr><td colspan="6">无账号详情</td></tr>'
    }

    search.addEventListener('input', renderChannels)
    channelList.addEventListener('click', function (event) {
      var target = event.target
      while (target && target !== channelList) {
        if (target.getAttribute && target.getAttribute('data-id')) {
          selectedId = target.getAttribute('data-id')
          renderChannels()
          renderDetail()
          return
        }
        target = target.parentNode
      }
    })

    var allChoices = choices()
    selectedId = allChoices.length ? allChoices[0].id : ''
    renderChannels()
    renderDetail()
  }

  try {
    run()
  } catch (error) {
    showError(error && error.message ? error.message : error)
  }
})()
