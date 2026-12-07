import { CHANNELS } from './src/channels.mjs'
import { makeXdpoolPlugin } from './src/plugin-factory.mjs'

export const XdpoolWorkBuddyPlugin = makeXdpoolPlugin(CHANNELS.find(c => c.id === 'workbuddy'))
export const XdpoolAccioPlugin = makeXdpoolPlugin(CHANNELS.find(c => c.id === 'accio'))
export const XdpoolMagicrewPlugin = makeXdpoolPlugin(CHANNELS.find(c => c.id === 'magicrew'))
export const XdpoolMarvisPlugin = makeXdpoolPlugin(CHANNELS.find(c => c.id === 'marvis'))
export const XdpoolQiniuPlugin = makeXdpoolPlugin(CHANNELS.find(c => c.id === 'qiniu'))
