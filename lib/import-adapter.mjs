/**
 * Optional real `client.auth.set` adapter — OFF by default.
 * Step 0 proved non-scope `auth.set({id: providerId})` overwrites the provider's
 * primary slot ("nothing is merged"). Enabling requires BOTH liveImportEnabled
 * AND an explicit host-scoped slot writer (`scopedSlotWrite` or unsafe opt-in).
 */
export function createAuthSetImportAdapter({
  liveImportEnabled = false,
  scopedSlotWrite,
  unsafeAllowUnscopedProviderOverwrite = false,
  clientAuthSet,
} = {}) {
  return async function importOne(item) {
    if (liveImportEnabled !== true) return { outcome: 'failed', reasonCode: 'LIVE_IMPORT_DISABLED' }
    if (typeof scopedSlotWrite === 'function') {
      try {
        const result = await scopedSlotWrite(item)
        return { outcome: 'imported', ...(result?.magpieAccountId ? { magpieAccountId: String(result.magpieAccountId) } : {}) }
      } catch {
        return { outcome: 'failed', reasonCode: 'SCOPED_WRITE_FAILED' }
      }
    }
    if (unsafeAllowUnscopedProviderOverwrite === true && typeof clientAuthSet === 'function') {
      const provider = String(item?.provider ?? item?.providerId ?? '').trim()
      if (!provider || !item?.credential) return { outcome: 'failed', reasonCode: 'BAD_CREDENTIAL_INPUT' }
      try {
        await clientAuthSet({ path: { id: provider }, body: item.credential })
        return { outcome: 'imported' }
      } catch {
        return { outcome: 'failed', reasonCode: 'AUTH_SET_FAILED' }
      }
    }
    return { outcome: 'failed', reasonCode: 'SLOT_SCOPE_UNAVAILABLE' }
  }
}
