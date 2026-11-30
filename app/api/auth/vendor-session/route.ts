import { createClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'
import { createSupabaseAdminClient } from '../../../../lib/supabase-admin'
import { createVendorServerClient } from '../../../../lib/vendor-supabase-server'

function errorResponse(message: string, status: number) {
  return NextResponse.json({ error: message }, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}

export async function POST(request: Request) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return errorResponse('La connexion n’a pas pu être vérifiée.', 400)
  }

  if (
    typeof body !== 'object'
    || body === null
    || Array.isArray(body)
    || typeof (body as Record<string, unknown>).access_token !== 'string'
    || typeof (body as Record<string, unknown>).refresh_token !== 'string'
  ) {
    return errorResponse('La connexion n’a pas pu être vérifiée.', 400)
  }

  const { access_token: accessToken, refresh_token: refreshToken } = body as {
    access_token: string
    refresh_token: string
  }
  if (accessToken.length > 8192 || refreshToken.length > 8192) {
    return errorResponse('La connexion n’a pas pu être vérifiée.', 400)
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!supabaseUrl || !anonKey) {
    return errorResponse('Le service est momentanément indisponible.', 500)
  }

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const { data: userData, error: authError } = await authClient.auth.getUser(accessToken)
  if (authError || !userData.user) {
    return errorResponse('Accès refusé.', 403)
  }

  const adminClient = createSupabaseAdminClient()
  const { data: partner, error: partnerError } = await adminClient
    .from('partners')
    .select('id')
    .eq('user_id', userData.user.id)
    .eq('active', true)
    .maybeSingle()

  if (partnerError) {
    console.error('[Vendor session] Partner lookup failed', partnerError.message)
    return errorResponse('Le service est momentanément indisponible.', 500)
  }
  if (!partner) return errorResponse('Accès refusé.', 403)

  const sessionClient = await createVendorServerClient(true)
  const { data: sessionData, error: sessionError } = await sessionClient.auth.setSession({
    access_token: accessToken,
    refresh_token: refreshToken,
  })
  if (sessionError || sessionData.user?.id !== userData.user.id) {
    return errorResponse('La connexion n’a pas pu être vérifiée.', 401)
  }

  return NextResponse.json({ success: true }, { headers: { 'Cache-Control': 'no-store' } })
}
