import { NextResponse } from 'next/server'
import { ADMIN_AND_OWNER_ROLES, requireRole } from '../../../../../../lib/admin-staff'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
type RouteContext = { params: Promise<{ id: string }> }

export async function POST(request: Request, { params }: RouteContext) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin vendor delivery confirmation')
  if ('response' in authorization) return authorization.response

  const { id } = await params
  if (!uuidPattern.test(id)) return NextResponse.json({ error: 'Commande introuvable.' }, { status: 404 })

  try {
    const { data: result, error } = await authorization.supabase.rpc('admin_confirm_partner_delivery', {
      p_order_id: id,
      p_actor_user_id: authorization.user.id,
    })
    if (error) {
      console.error('[Admin vendor deliveries] Confirmation failed', error.message)
      return NextResponse.json({ error: 'La livraison n’a pas pu être confirmée.' }, { status: 500 })
    }

    if (result === 'not_found') return NextResponse.json({ error: 'Commande partenaire introuvable.' }, { status: 404 })
    if (result === 'not_paid') return NextResponse.json({ error: 'Cette commande n’est pas payée.' }, { status: 409 })
    if (result === 'not_marked_delivered') {
      return NextResponse.json({ error: 'Le vendeur n’a pas encore marqué cette commande comme livrée.' }, { status: 409 })
    }
    if (result === 'already_confirmed') {
      return NextResponse.json({ error: 'Cette livraison a déjà été traitée.' }, { status: 409 })
    }
    if (result !== 'confirmed') {
      console.error('[Admin vendor deliveries] Confirmation returned an unexpected result')
      return NextResponse.json({ error: 'La livraison n’a pas pu être confirmée.' }, { status: 500 })
    }

    return NextResponse.json({ success: true }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[Admin vendor deliveries] Confirmation failed', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'La livraison n’a pas pu être confirmée.' }, { status: 500 })
  }
}
