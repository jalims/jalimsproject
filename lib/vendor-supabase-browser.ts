import { createBrowserClient } from '@supabase/ssr'

function getSupabaseConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !anonKey) throw new Error('Supabase public environment is not configured')
  return { url, anonKey }
}

export function createVendorBrowserClient() {
  const { url, anonKey } = getSupabaseConfig()
  return createBrowserClient(url, anonKey, {
    auth: { detectSessionInUrl: false },
  })
}
