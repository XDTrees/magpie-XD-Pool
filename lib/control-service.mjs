/**
 * Thin socket listener shell for createBridgeHandler. Only binds 127.0.0.1 or ::1.
 */
import http from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createBridgeHandler } from './bridge-handler.mjs'
import { resolveMagpieBin } from './magpie-cli.mjs'

export { createBridgeHandler } from './bridge-handler.mjs'

const execFileAsync = promisify(execFile)

function assertLoopbackBindHost(host) {
  if (host !== '127.0.0.1' && host !== '::1') {
    throw new Error(`Bridge 只允许监听 127.0.0.1 或 ::1（拒绝 ${String(host)}）`)
  }
}

/** Production global checkin uses exact `accounts checkin` (no unsupported --provider arg). */
export function createGlobalCheckinRunner({ env = process.env, timeoutMs = 120_000 } = {}) {
  return async function runCheckin() {
    const bin = resolveMagpieBin({ env })
    try {
      const { stdout } = await execFileAsync(bin, ['accounts', 'checkin'], {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
        env,
      })
      return { ok: true, output: String(stdout ?? '').trim() }
    } catch (error) {
      return { ok: false, message: 'accounts checkin 执行失败或超时' }
    }
  }
}

export async function startLoopbackServer(options = {}) {
  const host = options.host ?? '127.0.0.1'
  assertLoopbackBindHost(host)
  const handler = options.handler ?? createBridgeHandler(options.deps ?? options)
  const server = http.createServer(handler)
  const port = options.port ?? 0
  await new Promise((resolve, reject) => {
    const onError = (err) => { server.off('listening', onListening); reject(err) }
    const onListening = () => { server.off('error', onError); resolve() }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })
  const address = server.address()
  const actualPort = typeof address === 'object' && address !== null ? address.port : port
  return {
    server,
    handler,
    host,
    port: actualPort,
    url: host === '::1' ? `http://[::1]:${actualPort}` : `http://${host}:${actualPort}`,
    async close() {
      if (!server.listening) return
      const closing = new Promise((resolve) => server.close(() => resolve()))
      server.closeAllConnections?.()
      await closing
    },
  }
}

export function createControlService({ dataDir, options = {}, env = process.env, fetchImpl, cliRunner, now, inputDirectory, legacyDataDir, legacyDataDirs } = {}) {
  const deps = { dataDir, options, env, now }
  if (fetchImpl !== undefined) deps.fetchImpl = fetchImpl
  if (inputDirectory !== undefined) deps.inputDirectory = inputDirectory
  if (legacyDataDir !== undefined) deps.legacyDataDir = legacyDataDir
  if (legacyDataDirs !== undefined) deps.legacyDataDirs = legacyDataDirs
  if (cliRunner !== undefined) deps.runCheckin = async () => cliRunner(['accounts', 'checkin'])
  else deps.runCheckin = createGlobalCheckinRunner({ env })
  const handler = createBridgeHandler(deps)
  return {
    handler,
    async start({ port = options.port ?? 3477, host = '127.0.0.1' } = {}) {
      return await startLoopbackServer({ handler, port, host })
    },
  }
}

const instances = new Map()

export async function startControlService({ dataDir, options = {}, env = process.env, port, host = '127.0.0.1', inputDirectory, legacyDataDir, legacyDataDirs } = {}) {
  const key = `${host}:${port ?? options.port ?? 3477}:${dataDir}`
  if (instances.has(key)) return await instances.get(key)
  const task = (async () => {
    const service = createControlService({ dataDir, options, env, inputDirectory, legacyDataDir, legacyDataDirs })
    const running = await service.start({ port: port ?? options.port ?? 3477, host })
    const result = { ...running, pluginDataDir: dataDir, close: async () => { instances.delete(key); await running.close() } }
    return result
  })()
  instances.set(key, task)
  try {
    return await task
  } catch (error) {
    instances.delete(key)
    throw error
  }
}
