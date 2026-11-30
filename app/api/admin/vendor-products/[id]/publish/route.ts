import { NextResponse } from 'next/server'
import { ADMIN_AND_OWNER_ROLES, requireRole } from '../../../../../../lib/admin-staff'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
type RouteContext = { params: Promise<{ id: string }> }

export async function POST(request: Request, { params }: RouteContext) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin vendor product publish')
  if ('response' in authorization) return authorization.response

  const { id } = await params
  if (!uuidPattern.test(id)) return NextResponse.json({ error: 'Produit introuvable.' }, { status: 404 })

  try {
    const { data: result, error: publishError } = await authorization.supabase
      .rpc('admin_publish_vendor_product', {
        p_product_id: id,
        p_actor_user_id: authorization.user.id,
      })

    if (publishError) {
      console.error('[Admin vendor product review] Publish failed', publishError.message)
      return NextResponse.json({ error: 'La publication du produit a échoué.' }, { status: 500 })
    }

    if (result === 'not_pending') {
      return NextResponse.json({ error: 'Ce produit n’est plus en attente de validation.' }, { status: 409 })
    }
    if (result === 'partner_unavailable') {
      return NextResponse.json({ error: 'Le partenaire est absent ou suspendu. Le produit ne peut pas être publié.' }, { status: 409 })
    }
    if (result === 'missing_fields') {
      return NextResponse.json({ error: 'Le produit ne contient pas tous les champs obligatoires.' }, { status: 400 })
    }
    if (result === 'insufficient_images') {
      return NextResponse.json({ error: 'Ajoutez au moins 3 photos avant de publier ce produit.' }, { status: 400 })
    }
    if (result !== 'published') {
      console.error('[Admin vendor product review] Publish returned an unexpected result')
      return NextResponse.json({ error: 'La publication du produit a échoué.' }, { status: 500 })
    }

    const { data: product, error: productError } = await authorization.supabase
      .from('products')
      .select('id, name, partner_id')
      .eq('id', id)
      .maybeSingle()
    if (productError || !product) {
      console.error('[Admin vendor product review] Published product details lookup failed', {
        product: productError?.message,
      })
      return NextResponse.json({
        success: true,
        productId: id,
        whatsappUrl: null,
        whatsappError: 'Produit publié, mais le lien WhatsApp n’a pas pu être préparé.',
      }, { headers: { 'Cache-Control': 'private, no-store' } })
    }

    const { data: partner, error: partnerError } = await authorization.supabase
      .from('partners')
      .select('name, whatsapp_phone')
      .eq('id', product.partner_id)
      .maybeSingle()
    if (partnerError) {
      console.error('[Admin vendor product review] Published partner lookup failed', partnerError.message)
    }

    const whatsappUrl = !partnerError
      && typeof partner?.whatsapp_phone === 'string'
      && /^[1-9][0-9]{7,14}$/.test(partner.whatsapp_phone)
      ? `https://wa.me/${partner.whatsapp_phone}?text=${encodeURIComponent(`Bonjour${partner.name ? ` ${partner.name}` : ''}, votre produit ${product.name} est publié sur Jalims.`)}`
      : null

    return NextResponse.json({
      success: true,
      productId: id,
      whatsappUrl,
      whatsappError: whatsappUrl ? null : 'Produit publié. Le partenaire n’a pas de numéro WhatsApp valide.',
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[Admin vendor product review] Publish failed', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'La publication du produit a échoué.' }, { status: 500 })
  }
}
