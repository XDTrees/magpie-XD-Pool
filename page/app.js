const snap = window.__XDPOOL_HUB_SNAPSHOT__ || { channels: [], summary: {} }
const input = document.querySelector('#search')
const tbody = document.querySelector('#channel-table tbody')
const summary = document.querySelector('#summary')

function render() {
  const query = (input.value || '').trim().toLowerCase()
  const rows = snap.channels.filter(channel =>
    `${channel.displayName} ${channel.providerId}`.toLowerCase().includes(query))
  summary.textContent = `共 ${snap.summary.total || rows.length} 个渠道`
  tbody.innerHTML = rows.map(channel => `
    <tr>
      <td>${channel.displayName}<br><small>${channel.providerId}</small></td>
      <td class="${channel.signedIn ? 'on' : 'off'}">${channel.signedIn ? '已登录' : '未登录'}</td>
      <td>${channel.modelCount || 0}</td>
      <td>${channel.loginHint || ''}</td>
    </tr>`).join('')
}

input.addEventListener('input', render)
render()
