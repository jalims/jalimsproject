import { NextResponse } from 'next/server'
import { listProductImages } from '../../../../../lib/admin-product-images'
import { ADMIN_AND_OWNER_ROLES, requireRole } from '../../../../../lib/admin-staff'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PRODUCT_COLUMNS = 'id, name, description, price, moq, local_stock, city, delivery_delay, stock_status, category, image_url, origin, stock_updated_at, status, active, rejection_reason, partner_id, submitted_at'
type RouteContext = { params: Promise<{ id: string }> }

export async function GET(request: Request, { params }: RouteContext) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin vendor product review')
  if ('response' in authorization) return authorization.response

  const { id } = await params
  if (!uuidPattern.test(id)) return NextResponse.json({ error: 'Produit introuvable.' }, { status: 404 })

  try {
    const { data: product, error: productError } = await authorization.supabase
      .from('products')
      .select(PRODUCT_COLUMNS)
      .eq('id', id)
      .eq('status', 'pending')
      .not('partner_id', 'is', null)
      .maybeSingle()

    if (productError) {
      console.error('[Admin vendor product review] Detail lookup failed', productError.message)
      return NextResponse.json({ error: 'Impossible de charger ce produit.' }, { status: 500 })
    }
    if (!product) return NextResponse.json({ error: 'Produit en attente introuvable.' }, { status: 404 })

    const [{ data: partner, error: partnerError }, images] = await Promise.all([
      authorization.supabase
        .from('partners')
        .select('id, name, active')
        .eq('id', product.partner_id)
        .maybeSingle(),
      listProductImages(authorization.supabase, id),
    ])

    if (partnerError) {
      console.error('[Admin vendor product review] Partner lookup failed', partnerError.message)
      return NextResponse.json({ error: 'Impossible de charger le partenaire de ce produit.' }, { status: 500 })
    }

    return NextResponse.json({ product, partner: partner ?? null, images }, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch (error) {
    console.error('[Admin vendor product review] Detail lookup failed', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Impossible de charger ce produit.' }, { status: 500 })
  }
}
