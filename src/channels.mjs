export const CHANNELS = [
  {
    id: 'workbuddy',
    displayName: 'WorkBuddy',
    providerId: 'xdpool-workbuddy',
    dshChannelKeys: ['workbuddy', 'workbuddy-cn', 'workbuddy-intl'],
    magpieNativeProvider: undefined,
    searchAliases: ['work buddy', '国际版', '国内版'],
    loginHint: 'magpie plugin login xdpool-workbuddy',
  },
  {
    id: 'accio',
    displayName: 'Accio（阿里）',
    providerId: 'xdpool-accio',
    dshChannelKeys: ['accio'],
    magpieNativeProvider: 'accio',
    searchAliases: ['阿里', 'alibaba'],
    loginHint: 'magpie plugin login xdpool-accio',
  },
  {
    id: 'magicrew',
    displayName: '超级麦吉（MagiCrew 国内）',
    providerId: 'xdpool-magicrew',
    dshChannelKeys: ['magicrew', 'magicrew-cn'],
    magpieNativeProvider: 'magicrew',
    searchAliases: ['超级麦吉', 'letsmagic'],
    loginHint: 'magpie plugin login xdpool-magicrew',
  },
  {
    id: 'marvis',
    displayName: '腾讯 Marvis',
    providerId: 'xdpool-marvis',
    dshChannelKeys: ['marvis'],
    magpieNativeProvider: 'marvis',
    searchAliases: ['腾讯', 'qq'],
    loginHint: 'magpie plugin login xdpool-marvis',
  },
  {
    id: 'qiniu',
    displayName: '七牛云',
    providerId: 'xdpool-qiniu',
    dshChannelKeys: ['qiniu'],
    magpieNativeProvider: 'qiniu',
    searchAliases: ['七牛', 'modelink'],
    loginHint: 'magpie plugin login xdpool-qiniu',
  },
]

export const PROVIDER_IDS = CHANNELS.map(channel => channel.providerId)

export function channelByProviderId(providerId) {
  return CHANNELS.find(channel => channel.providerId === providerId)
}
