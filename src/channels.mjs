export const CHANNELS = [
  {
    id: 'workbuddy',
    displayName: 'WorkBuddy',
    providerId: 'xdpool-workbuddy',
    dshChannelKeys: ['workbuddy', 'workbuddy-cn', 'workbuddy-intl'],
    magpieNativeProvider: undefined,
    loginHint: 'magpie plugin login xdpool-workbuddy',
  },
  {
    id: 'accio',
    displayName: 'Accio（阿里）',
    providerId: 'xdpool-accio',
    dshChannelKeys: ['accio'],
    magpieNativeProvider: 'accio',
    loginHint: 'magpie plugin login xdpool-accio',
  },
  {
    id: 'magicrew',
    displayName: '超级麦吉（MagiCrew 国内）',
    providerId: 'xdpool-magicrew',
    dshChannelKeys: ['magicrew', 'magicrew-cn'],
    magpieNativeProvider: 'magicrew',
    loginHint: 'magpie plugin login xdpool-magicrew',
  },
  {
    id: 'marvis',
    displayName: '腾讯 Marvis',
    providerId: 'xdpool-marvis',
    dshChannelKeys: ['marvis'],
    magpieNativeProvider: 'marvis',
    loginHint: 'magpie plugin login xdpool-marvis',
  },
  {
    id: 'qiniu',
    displayName: '七牛云',
    providerId: 'xdpool-qiniu',
    dshChannelKeys: ['qiniu'],
    magpieNativeProvider: 'qiniu',
    loginHint: 'magpie plugin login xdpool-qiniu',
  },
]

export const PROVIDER_IDS = CHANNELS.map(channel => channel.providerId)

export function channelByProviderId(providerId) {
  return CHANNELS.find(channel => channel.providerId === providerId)
}
