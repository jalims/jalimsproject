import { NextResponse } from 'next/server'
import { ADMIN_AND_OWNER_ROLES, requireRole } from '../../../../lib/admin-staff'

const LIST_COLUMNS = 'id, name, price, moq, local_stock, city, image_url, partner_id, submitted_at'

export async function GET(request: Request) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin vendor product review')
  if ('response' in authorization) return authorization.response

  const supabase = authorization.supabase
  const mode = new URL(request.url).searchParams.get('mode')

  try {
    if (mode === 'count') {
      const { count, error } = await supabase
        .from('products')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'pending')
        .not('partner_id', 'is', null)

      if (error) {
        console.error('[Admin vendor product review] Pending count failed', error.message)
        return NextResponse.json({ error: 'Impossible de charger le nombre de produits en attente.' }, { status: 500 })
      }

      return NextResponse.json({ count: count ?? 0 }, {
        headers: { 'Cache-Control': 'private, no-store' },
      })
    }

    const { data: products, error: productsError } = await supabase
      .from('products')
      .select(LIST_COLUMNS)
      .eq('status', 'pending')
      .not('partner_id', 'is', null)
      .order('submitted_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })

    if (productsError) {
      console.error('[Admin vendor product review] Pending list failed', productsError.message)
      return NextResponse.json({ error: 'Impossible de charger les produits en attente.' }, { status: 500 })
    }

    const rows = products ?? []
    if (rows.length === 0) {
      return NextResponse.json({ products: [], count: 0 }, {
        headers: { 'Cache-Control': 'private, no-store' },
      })
    }

    const partnerIds = [...new Set(rows.map((product) => product.partner_id).filter(
      (partnerId): partnerId is string => typeof partnerId === 'string',
    ))]
    const productIds = rows.map((product) => product.id)
    const [{ data: partners, error: partnersError }, { data: images, error: imagesError }] = await Promise.all([
      supabase.from('partners').select('id, name, active').in('id', partnerIds),
      supabase.from('product_images')
        .select('product_id, image_url, display_order')
        .in('product_id', productIds)
        .order('display_order', { ascending: true }),
    ])

    if (partnersError || imagesError) {
      console.error('[Admin vendor product review] List details failed', {
        partners: partnersError?.message,
        images: imagesError?.message,
      })
      return NextResponse.json({ error: 'Impossible de charger les photos ou partenaires des produits.' }, { status: 500 })
    }

    const partnerById = new Map((partners ?? []).map((partner) => [partner.id, partner]))
    const imageByProductId = new Map<string, string>()
    for (const image of images ?? []) {
      if (!imageByProductId.has(image.product_id)) {
        imageByProductId.set(image.product_id, image.image_url)
      }
    }

    return NextResponse.json({
      products: rows.map((product) => ({
        ...product,
        image_url: imageByProductId.get(product.id) ?? product.image_url,
        partner: partnerById.get(product.partner_id) ?? null,
      })),
      count: rows.length,
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[Admin vendor product review] Pending list failed', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Impossible de charger les produits en attente.' }, { status: 500 })
  }
}
