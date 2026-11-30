import { NextResponse } from 'next/server'
import { ADMIN_AND_OWNER_ROLES, requireRole } from '../../../../../../lib/admin-staff'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const MAX_REJECTION_REASON_LENGTH = 500
type RouteContext = { params: Promise<{ id: string }> }

export async function POST(request: Request, { params }: RouteContext) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin vendor product reject')
  if ('response' in authorization) return authorization.response

  const { id } = await params
  if (!uuidPattern.test(id)) return NextResponse.json({ error: 'Produit introuvable.' }, { status: 404 })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Indiquez le motif du refus.' }, { status: 400 })
  }
  const reason = typeof body === 'object' && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>).reason
    : null
  if (typeof reason !== 'string' || reason.trim().length === 0) {
    return NextResponse.json({ error: 'Le motif du refus est obligatoire.' }, { status: 400 })
  }
  if (reason.trim().length > MAX_REJECTION_REASON_LENGTH) {
    return NextResponse.json({ error: 'Le motif ne doit pas dépasser 500 caractères.' }, { status: 400 })
  }

  try {
    const { data: result, error } = await authorization.supabase
      .rpc('admin_reject_vendor_product', {
        p_product_id: id,
        p_actor_user_id: authorization.user.id,
        p_reason: reason.trim(),
      })

    if (error) {
      console.error('[Admin vendor product review] Reject failed', error.message)
      return NextResponse.json({ error: 'Le refus du produit a échoué.' }, { status: 500 })
    }
    if (result === 'invalid_reason') {
      return NextResponse.json({ error: 'Le motif du refus est obligatoire et limité à 500 caractères.' }, { status: 400 })
    }
    if (result !== 'rejected') {
      return NextResponse.json({ error: 'Ce produit n’est plus en attente de validation.' }, { status: 409 })
    }

    const { data: product, error: productLookupError } = await authorization.supabase
      .from('products')
      .select('id, name, partner_id')
      .eq('id', id)
      .maybeSingle()
    if (productLookupError || !product) {
      console.error('[Admin vendor product review] Rejected product details lookup failed', productLookupError?.message)
      return NextResponse.json({
        success: true,
        productId: id,
        whatsappUrl: null,
        whatsappError: 'Produit refusé, mais le lien WhatsApp n’a pas pu être préparé.',
      }, { headers: { 'Cache-Control': 'private, no-store' } })
    }

    const { data: partner, error: partnerError } = await authorization.supabase
      .from('partners')
      .select('name, whatsapp_phone')
      .eq('id', product.partner_id)
      .maybeSingle()
    if (partnerError) {
      console.error('[Admin vendor product review] Rejection partner lookup failed', partnerError.message)
    }

    const whatsappUrl = !partnerError
      && typeof partner?.whatsapp_phone === 'string'
      && /^[1-9][0-9]{7,14}$/.test(partner.whatsapp_phone)
      ? `https://wa.me/${partner.whatsapp_phone}?text=${encodeURIComponent(`Bonjour${partner.name ? ` ${partner.name}` : ''}, votre produit ${product.name} est refusé : ${reason.trim()}`)}`
      : null

    return NextResponse.json({
      success: true,
      productId: id,
      whatsappUrl,
      whatsappError: whatsappUrl ? null : 'Produit refusé. Le partenaire n’a pas de numéro WhatsApp valide.',
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[Admin vendor product review] Reject failed', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Le refus du produit a échoué.' }, { status: 500 })
  }
}
