import { NextResponse } from 'next/server'
import type { User } from '@supabase/supabase-js'
import { createSupabaseAdminClient } from './supabase-admin'
import { createVendorServerClient } from './vendor-supabase-server'

export type PartnerAccount = {
  id: string
  name: string
  email: string | null
  active: boolean
  commission_rate: number
  auto_publish: boolean
}

type RequirePartnerResult =
  | { user: User; partner: PartnerAccount }
  | { response: NextResponse }

function accessDenied() {
  return {
    response: NextResponse.json({ error: 'Accès refusé.' }, { status: 403 }),
  }
}

export async function requirePartner(canWriteCookies = false): Promise<RequirePartnerResult> {
  const sessionClient = await createVendorServerClient(canWriteCookies)
  const { data: userData, error: userError } = await sessionClient.auth.getUser()
  if (userError || !userData.user) return accessDenied()

  const adminClient = createSupabaseAdminClient()
  const { data: partner, error } = await adminClient
    .from('partners')
    .select('id, name, email, active, commission_rate, auto_publish')
    .eq('user_id', userData.user.id)
    .maybeSingle<PartnerAccount>()

  if (error) {
    console.error('[Vendor auth] Partner lookup failed', error.message)
    return {
      response: NextResponse.json({ error: 'Le service est momentanément indisponible.' }, { status: 500 }),
    }
  }
  if (!partner || !partner.active) return accessDenied()

  return { user: userData.user, partner }
}
