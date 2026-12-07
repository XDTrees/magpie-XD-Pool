const snap = window.__XDPOOL_HUB_SNAPSHOT__ || { channels: [], accounts: [], providerChoices: [], summary: {} }
const search = document.querySelector('#channel-search')
const channelList = document.querySelector('#channel-list')
const detailHead = document.querySelector('#detail-head')
const kpis = document.querySelector('#kpis')
const accountBody = document.querySelector('#account-table tbody')

let selectedId = ''

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char])
}

function choices() {
  if (Array.isArray(snap.providerChoices) && snap.providerChoices.length > 0) return snap.providerChoices
  return snap.channels.map(channel => ({
    id: channel.id,
    displayName: channel.displayName,
    source: channel.signedIn ? 'xdpool' : 'none',
    providerId: channel.providerId,
    searchText: `${channel.displayName} ${channel.providerId}`,
    loginHint: channel.loginHint,
  }))
}

function renderChannels() {
  const query = (search.value || '').trim().toLowerCase()
  const rows = choices().filter(choice =>
    `${choice.displayName} ${choice.providerId} ${choice.searchText || ''}`.toLowerCase().includes(query))
  channelList.innerHTML = rows.map(choice => `
    <li><button class="channel-item ${choice.id === selectedId ? 'active' : ''}" data-id="${escapeHtml(choice.id)}">
      ${escapeHtml(choice.displayName)}
      <small>${escapeHtml(choice.providerId)} · ${escapeHtml(choice.source)}</small>
    </button></li>`).join('') || '<li>没有匹配的渠道</li>'
}

function accountsFor(choice) {
  if (!choice) return []
  return (snap.accounts || []).filter(account =>
    account.channelId === choice.id || account.channelId === choice.providerId ||
    account.channelId === choice.displayName)
}

function renderDetail() {
  const choice = choices().find(item => item.id === selectedId)
  if (!choice) {
    detailHead.innerHTML = '<h2>选择一个渠道</h2><p>左侧搜索并点击渠道，查看脱敏后的账号池详情。</p>'
    kpis.innerHTML = ''
    accountBody.innerHTML = ''
    return
  }

  const accounts = accountsFor(choice)
  const imported = accounts.filter(account => account.importedToMagpie).length
  detailHead.innerHTML = `
    <h2>${escapeHtml(choice.displayName)}</h2>
    <p>${escapeHtml(choice.loginHint || '登录与账号槽由 Magpie 维护')}</p>`
  kpis.innerHTML = `
    <div class="kpi"><strong>${accounts.length}</strong><span>账号</span></div>
    <div class="kpi"><strong>${accounts.reduce((sum, account) => sum + (account.modelCount || 0), 0)}</strong><span>模型</span></div>
    <div class="kpi"><strong>${imported}</strong><span>已导入</span></div>
    <div class="kpi"><strong>${accounts.length - imported}</strong><span>未导入</span></div>`
  accountBody.innerHTML = accounts.map(account => `
    <tr>
      <td>${escapeHtml(account.displayName)}<br><small>${escapeHtml(account.maskedAccount)}</small></td>
      <td class="${account.status === 'active' ? 'on' : 'off'}">${escapeHtml(account.status)}</td>
      <td>${escapeHtml(account.source)}</td>
      <td>${Number(account.modelCount || 0)}</td>
      <td>${escapeHtml(account.quotaText || '-')}</td>
      <td>${account.importedToMagpie ? '是' : '否'}</td>
    </tr>`).join('') || '<tr><td colspan="6">该渠道暂无账号详情</td></tr>'
}

function select(id) {
  selectedId = id
  renderChannels()
  renderDetail()
}

search.addEventListener('input', renderChannels)
channelList.addEventListener('click', event => {
  const button = event.target.closest('.channel-item')
  if (button) select(button.dataset.id)
})

selectedId = choices()[0]?.id || ''
renderChannels()
renderDetail()
