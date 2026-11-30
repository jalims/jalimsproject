import { NextResponse } from 'next/server'
import { authorizeVendorProductRequest, productResponseError } from '../../../../lib/vendor-products'

export async function GET() {
  const authorization = await authorizeVendorProductRequest()
  if ('response' in authorization) return authorization.response

  try {
    const { data, error } = await authorization.supabase
      .from('categories')
      .select('name')
      .order('name')

    if (error) {
      console.error('[Vendor categories] List failed', error.message)
      return productResponseError('Impossible de charger les catégories.', 500)
    }

    return NextResponse.json({ categories: (data ?? []).map((category) => category.name) }, {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    console.error('[Vendor categories] List failed', error instanceof Error ? error.message : 'Unknown error')
    return productResponseError('Impossible de charger les catégories.', 500)
  }
}
