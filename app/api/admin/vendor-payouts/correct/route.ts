import { NextResponse } from 'next/server'
import { ADMIN_AND_OWNER_ROLES, requireRole } from '../../../../../lib/admin-staff'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function POST(request: Request) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin payout correction')
  if ('response' in authorization) return authorization.response

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'La demande reçue est invalide.' }, { status: 400 })
  }
  if (!isRecord(body)) return NextResponse.json({ error: 'La demande reçue est invalide.' }, { status: 400 })

  const orderId = body.orderId
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (typeof orderId !== 'string' || !uuidPattern.test(orderId)) {
    return NextResponse.json({ error: 'La commande sélectionnée est invalide.' }, { status: 400 })
  }
  if (reason.length < 1 || reason.length > 300) {
    return NextResponse.json({ error: 'Saisissez un motif obligatoire de 300 caractères maximum.' }, { status: 400 })
  }

  try {
    const { data: result, error } = await authorization.supabase.rpc('admin_correct_partner_paid_order', {
      p_order_id: orderId,
      p_actor_user_id: authorization.user.id,
      p_reason: reason,
    })
    if (error) {
      console.error('[Admin payout correction] Request failed', error.message)
      return NextResponse.json({ error: 'Le marquage payé n’a pas pu être corrigé.' }, { status: 500 })
    }

    if (result === 'invalid_reason') {
      return NextResponse.json({ error: 'Le motif est obligatoire et limité à 300 caractères.' }, { status: 400 })
    }
    if (result === 'not_found') return NextResponse.json({ error: 'Commande partenaire introuvable.' }, { status: 404 })
    if (result === 'not_paid') {
      return NextResponse.json({ error: 'Cette commande n’est plus dans un statut payé.' }, { status: 409 })
    }
    if (result === 'not_correctable') {
      return NextResponse.json({ error: 'Le marquage de cette commande ne peut plus être corrigé.' }, { status: 409 })
    }
    if (result !== 'corrected') {
      console.error('[Admin payout correction] Unexpected RPC result')
      return NextResponse.json({ error: 'Le marquage payé n’a pas pu être corrigé.' }, { status: 500 })
    }

    return NextResponse.json({ success: true }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[Admin payout correction] Request failed', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Le marquage payé n’a pas pu être corrigé.' }, { status: 500 })
  }
}
