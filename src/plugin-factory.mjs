export function makeXdpoolPlugin(channel) {
  return async function xdpoolPlugin() {
    if (channel.id === 'workbuddy') {
      return {
        async config(cfg) {
          cfg.provider ??= {}
          cfg.provider[channel.magpieNativeProvider] ??= {
            name: channel.displayName,
            npm: '@ai-sdk/openai-compatible',
            api: '',
            models: {},
          }
        },
        async models() {
          return []
        },
      }
    }

    return {
      async config(cfg) {
        cfg.provider ??= {}
        cfg.provider[channel.providerId] ??= {
          name: channel.displayName,
          npm: '@ai-sdk/openai-compatible',
          api: '',
          models: {},
        }
      },
      auth: {
        provider: channel.providerId,
        methods: [{
          type: 'api',
          label: `连接 ${channel.displayName}`,
          placeholder: `${channel.displayName} 凭据`,
        }],
        async loader(getAuth) {
          const auth = await getAuth()
          return {
            baseURL: `https://${channel.providerId}.invalid`,
            apiKey: auth?.key || '',
          }
        },
      },
      provider: {
        id: channel.providerId,
        async models(provider, { auth } = {}) {
          if (!auth) return provider.models || []
          return provider.models || []
        },
      },
    }
  }
}
