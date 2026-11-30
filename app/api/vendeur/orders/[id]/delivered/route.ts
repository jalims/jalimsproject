import { NextResponse } from 'next/server'
import { authorizeVendorOrders } from '../../../../../../lib/vendor-orders'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
type RouteContext = { params: Promise<{ id: string }> }

export async function POST(_request: Request, { params }: RouteContext) {
  const authorization = await authorizeVendorOrders()
  if ('response' in authorization) return authorization.response

  const { id } = await params
  if (!uuidPattern.test(id)) return NextResponse.json({ error: 'Commande introuvable.' }, { status: 404 })

  try {
    const { data: result, error } = await authorization.supabase.rpc('mark_partner_order_delivered', {
      p_order_id: id,
      p_partner_id: authorization.partner.id,
    })
    if (error) {
      console.error('[Vendor orders] Delivery marking failed', error.message)
      return NextResponse.json({ error: 'La livraison n’a pas pu être marquée.' }, { status: 500 })
    }

    if (result === 'not_found') return NextResponse.json({ error: 'Commande introuvable.' }, { status: 404 })
    if (result === 'not_paid') {
      return NextResponse.json({ error: 'Seule une commande payée peut être marquée comme livrée.' }, { status: 409 })
    }
    if (result === 'already_confirmed') {
      return NextResponse.json({ error: 'La livraison a déjà été confirmée par Jalims.' }, { status: 409 })
    }
    if (result !== 'marked' && result !== 'already_marked') {
      console.error('[Vendor orders] Delivery marking returned an unexpected result')
      return NextResponse.json({ error: 'La livraison n’a pas pu être marquée.' }, { status: 500 })
    }

    return NextResponse.json({
      success: true,
      alreadyMarked: result === 'already_marked',
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[Vendor orders] Delivery marking failed', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'La livraison n’a pas pu être marquée.' }, { status: 500 })
  }
}
