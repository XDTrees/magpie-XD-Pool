function show(id, text) {
  const n = document.getElementById(id)
  if (n) n.textContent = text == null ? "" : String(text)
}

function esc(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c])
}

function choiceKey(item) {
  return String(item.id || item.providerId || item.displayName || "").trim().toLowerCase()
}

function choicePriority(item) {
  if (item.source === "magpie" && item.signedIn === undefined) return 0
  return 1
}

function mergeChoices(base, live) {
  const result = []
  const byKey = new Map()
  for (const item of [...base, ...live]) {
    if (!item || !choiceKey(item)) continue
    const key = choiceKey(item)
    const existing = byKey.get(key)
    if (!existing) {
      const copy = { ...item }
      result.push(copy)
      byKey.set(key, copy)
      continue
    }
    if (choicePriority(item) < choicePriority(existing)) {
      Object.assign(existing, item)
      continue
    }
    existing.searchText = [existing.searchText, item.searchText].filter(Boolean).join(" ")
  }
  return result.sort((a, b) => choicePriority(a) - choicePriority(b) || String(a.displayName || a.id).localeCompare(String(b.displayName || b.id)))
}

function choices() {
  const s = window.__XDPOOL_HUB_SNAPSHOT__ || {}
  const base = Array.isArray(s.providerChoices) && s.providerChoices.length
    ? s.providerChoices
    : (s.channels || []).map((c) => ({
        id: c.id, displayName: c.displayName, providerId: c.providerId,
        source: c.source, signedIn: c.signedIn, searchText: c.displayName,
      }))
  return mergeChoices(base, liveChoices)
}

function accountsFor(choice) {
  const rows = (window.__XDPOOL_HUB_SNAPSHOT__ || {}).accounts || []
  if (!choice) return []
  return rows.filter((a) => a.channelId === choice.id || a.channelId === choice.providerId || a.channelId === choice.displayName)
}

function render() {
  const rows = choices()
  const snap = window.__XDPOOL_HUB_SNAPSHOT__ || {}
  const query = String(document.getElementById("channel-search").value || "").trim().toLowerCase()
  const list = document.getElementById("channels")
  const shown = rows.filter((c) => [c.displayName, c.id, c.providerId, c.searchText || ""].join(" ").toLowerCase().includes(query))
  list.innerHTML = shown.map((c) => `<li><button type="button" data-id="${esc(c.id)}" aria-current="${c.id === selected ? "true" : "false"}"><span>${esc(c.displayName || c.id)}</span><span class="source">${esc(c.source || "")}</span></button></li>`).join("") || '<li class="muted">无匹配渠道</li>'

  const choice = rows.find((c) => c.id === selected) || {}
  const accounts = accountsFor(choice)
  const imported = accounts.filter((a) => a.importedToMagpie).length
  const models = accounts.reduce((n, a) => n + Number(a.modelCount || 0), 0)
  show("summary", `${(snap.summary || {}).magpieProviders || 0} 个 Magpie provider · ${rows.length} 个渠道 · ${accounts.length} 个账号`)
  show("detail-name", choice.displayName || "选择渠道")
  show("detail-hint", choice.loginHint || "登录由 Magpie 供应商页管理，插件页只读。")
  document.getElementById("kpis").innerHTML = [
    ["账号", accounts.length], ["模型", models], ["已导入", imported], ["未导入", accounts.length - imported],
  ].map(([k, v]) => `<div class="kpi"><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join("")
  document.getElementById("accounts").innerHTML = accounts.map((a) => `<article class="card"><h4>${esc(a.displayName || a.maskedAccount)}</h4><dl class="facts"><div><dt>账号</dt><dd>${esc(a.maskedAccount)}</dd></div><div><dt>状态</dt><dd class="${a.status === "active" ? "ok" : "bad"}">${esc(a.status)}</dd></div><div><dt>来源</dt><dd>${esc(a.source)}</dd></div><div><dt>模型</dt><dd>${Number(a.modelCount || 0)}</dd></div><div><dt>额度</dt><dd>${esc(a.quotaText || "-")}</dd></div><div><dt>导入</dt><dd>${a.importedToMagpie ? "已导入" : "未导入"}</dd></div></dl></article>`).join("") || '<p class="muted">当前渠道没有已同步的账号详情。</p>'

  loginCommand = choice.source === "xdpool" ? `magpie plugin login ${choice.providerId || choice.id}` : `在 Magpie 供应商页登录 ${choice.providerId || choice.id}`
}

let selected = ""
let loginCommand = ""
let liveChoices = []

async function loadLiveProviders() {
  const bridge = window.magpie
  if (!bridge || typeof bridge.read !== "function") return
  const result = await bridge.read("providers:list")
  const rows = Array.isArray(result) ? result : Array.isArray(result?.providers) ? result.providers : []
  liveChoices = rows
    .filter((p) => p && p.id)
    .map((p) => ({
      id: p.id,
      displayName: p.name || p.id,
      providerId: p.id,
      source: "magpie",
      signedIn: undefined,
      searchText: `${p.id} ${p.name || ""}`,
      loginHint: `在 Magpie 供应商页登录 ${p.id}`,
    }))
}

function main() {
  document.getElementById("channel-search").addEventListener("input", render)
  document.getElementById("channels").addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("button[data-id]")
    if (b) { selected = b.getAttribute("data-id"); render() }
  })
  document.getElementById("copy-login").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(loginCommand) } catch {}
  })
  const rows = choices()
  selected = rows.length ? rows[0].id : ""
  render()
  loadLiveProviders().then(() => render()).catch(() => {})
}

Promise.resolve().then(main).catch((e) => {
  const n = document.getElementById("error")
  if (n) { n.hidden = false; n.textContent = String(e && e.message ? e.message : e) }
})
