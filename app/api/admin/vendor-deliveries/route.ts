import { NextResponse } from 'next/server'
import { ADMIN_AND_OWNER_ROLES, requireRole } from '../../../../lib/admin-staff'
import { getPartnerOrderFinancialColumns, type PartnerOrderFinancialRow } from '../../../../lib/vendor-orders'

export async function GET(request: Request) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin vendor deliveries')
  if ('response' in authorization) return authorization.response

  const supabase = authorization.supabase
  const mode = new URL(request.url).searchParams.get('mode')

  try {
    if (mode === 'count') {
      const { count, error } = await supabase
        .from('partner_order_financials')
        .select('order_id', { count: 'exact', head: true })
        .not('partner_marked_delivered_at', 'is', null)
        .is('delivery_confirmed_at', null)
        .is('partner_payout_status', null)
      if (error) {
        console.error('[Admin vendor deliveries] Count failed', error.message)
        return NextResponse.json({ error: 'Impossible de charger le compteur des livraisons.' }, { status: 500 })
      }
      return NextResponse.json({ count: count ?? 0 }, { headers: { 'Cache-Control': 'private, no-store' } })
    }

    const rows: PartnerOrderFinancialRow[] = []
    const pageSize = 500
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await supabase
        .from('partner_order_financials')
        .select(getPartnerOrderFinancialColumns())
        .not('partner_marked_delivered_at', 'is', null)
        .is('delivery_confirmed_at', null)
        .is('partner_payout_status', null)
        .order('partner_marked_delivered_at', { ascending: true })
        .order('order_id', { ascending: true })
        .range(offset, offset + pageSize - 1)
        .returns<PartnerOrderFinancialRow[]>()
      if (error) {
        console.error('[Admin vendor deliveries] List failed', error.message)
        return NextResponse.json({ error: 'Impossible de charger les livraisons à confirmer.' }, { status: 500 })
      }

      rows.push(...(data ?? []))
      if (!data || data.length < pageSize) break
    }

    const partnerIds = [...new Set(rows.map((row) => row.partner_id))]
    const { data: partners, error: partnersError } = partnerIds.length > 0
      ? await supabase.from('partners').select('id, name').in('id', partnerIds)
      : { data: [], error: null }
    if (partnersError) {
      console.error('[Admin vendor deliveries] Partner names failed', partnersError.message)
      return NextResponse.json({ error: 'Impossible de charger les partenaires des commandes.' }, { status: 500 })
    }

    const partnerNames = new Map((partners ?? []).map((partner) => [partner.id, partner.name]))
    return NextResponse.json({
      orders: rows.map((row) => ({ ...row, partner_name: partnerNames.get(row.partner_id) ?? 'Partenaire inconnu' })),
      count: rows.length,
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[Admin vendor deliveries] List failed', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Impossible de charger les livraisons à confirmer.' }, { status: 500 })
  }
}
