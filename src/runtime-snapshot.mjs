export function renderSnapshotScript(snapshot) {
  return `window.__XDPOOL_HUB_SNAPSHOT__ = ${JSON.stringify(snapshot)};\n`
}
