import { NextResponse } from 'next/server'
import { ADMIN_AND_OWNER_ROLES, requireRole } from '../../../../lib/admin-staff'
import { getPartnerOrderFinancialColumns, type PartnerOrderFinancialRow } from '../../../../lib/vendor-orders'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function GET(request: Request) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin vendor payouts')
  if ('response' in authorization) return authorization.response

  const mode = new URL(request.url).searchParams.get('mode')
  try {
    if (mode === 'count') {
      const { count, error } = await authorization.supabase
        .from('partner_order_financials')
        .select('order_id', { count: 'exact', head: true })
        .eq('partner_payout_status', 'to_pay')
      if (error) {
        console.error('[Admin vendor payouts] Count failed', error.message)
        return NextResponse.json({ error: 'Impossible de charger le compteur des reversements.' }, { status: 500 })
      }
      return NextResponse.json({ count: count ?? 0 }, { headers: { 'Cache-Control': 'private, no-store' } })
    }

    const rows: PartnerOrderFinancialRow[] = []
    const pageSize = 500
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await authorization.supabase
        .from('partner_order_financials')
        .select(getPartnerOrderFinancialColumns())
        .eq('partner_payout_status', 'to_pay')
        .order('partner_payout_due_at', { ascending: true })
        .order('order_id', { ascending: true })
        .range(offset, offset + pageSize - 1)
        .returns<PartnerOrderFinancialRow[]>()
      if (error) {
        console.error('[Admin vendor payouts] List failed', error.message)
        return NextResponse.json({ error: 'Impossible de charger les reversements à effectuer.' }, { status: 500 })
      }

      rows.push(...(data ?? []))
      if (!data || data.length < pageSize) break
    }

    const { data: paidOrders, error: paidOrdersError } = await authorization.supabase
      .from('partner_order_financials')
      .select(getPartnerOrderFinancialColumns())
      .eq('partner_payout_status', 'paid')
      .order('partner_paid_at', { ascending: false })
      .limit(100)
      .returns<PartnerOrderFinancialRow[]>()
    if (paidOrdersError) {
      console.error('[Admin vendor payouts] Recent paid order list failed', paidOrdersError.message)
      return NextResponse.json({ error: 'Impossible de charger les marquages payés récents.' }, { status: 500 })
    }

    const recentPaidOrders = paidOrders ?? []
    const partnerIds = [...new Set([...rows, ...recentPaidOrders].map((row) => row.partner_id))]
    const { data: partners, error: partnersError } = partnerIds.length > 0
      ? await authorization.supabase.from('partners').select('id, name').in('id', partnerIds)
      : { data: [], error: null }
    if (partnersError) {
      console.error('[Admin vendor payouts] Partner names failed', partnersError.message)
      return NextResponse.json({ error: 'Impossible de charger les partenaires des reversements.' }, { status: 500 })
    }

    const partnerNames = new Map((partners ?? []).map((partner) => [partner.id, partner.name]))
    const groups = new Map<string, {
      partnerId: string
      partnerName: string
      totalNetFcfa: number
      overdueCount: number
      orders: PartnerOrderFinancialRow[]
    }>()
    const now = Date.now()
    for (const row of rows) {
      let group = groups.get(row.partner_id)
      if (!group) {
        group = {
          partnerId: row.partner_id,
          partnerName: partnerNames.get(row.partner_id) ?? 'Partenaire inconnu',
          totalNetFcfa: 0,
          overdueCount: 0,
          orders: [],
        }
        groups.set(row.partner_id, group)
      }
      group.orders.push(row)
      group.totalNetFcfa += Number(row.net_fcfa)
      if (row.partner_payout_due_at && Date.parse(row.partner_payout_due_at) < now) group.overdueCount += 1
    }

    return NextResponse.json({
      partners: [...groups.values()].sort((left, right) => left.partnerName.localeCompare(right.partnerName, 'fr')),
      paidOrders: recentPaidOrders.map((row) => ({
        ...row,
        partner_name: partnerNames.get(row.partner_id) ?? 'Partenaire inconnu',
      })),
      count: rows.length,
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[Admin vendor payouts] List failed', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Impossible de charger les reversements à effectuer.' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin vendor payout')
  if ('response' in authorization) return authorization.response

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'La demande reçue est invalide.' }, { status: 400 })
  }
  if (!isRecord(body)) return NextResponse.json({ error: 'La demande reçue est invalide.' }, { status: 400 })

  const partnerId = body.partnerId
  const orderIds = body.orderIds
  const paymentReference = body.paymentReference
  if (
    typeof partnerId !== 'string'
    || !uuidPattern.test(partnerId)
    || !Array.isArray(orderIds)
    || orderIds.length < 1
    || orderIds.length > 100
    || !orderIds.every((id) => typeof id === 'string' && uuidPattern.test(id))
    || new Set(orderIds).size !== orderIds.length
    || typeof paymentReference !== 'string'
    || paymentReference.trim().length < 1
    || paymentReference.trim().length > 120
  ) {
    return NextResponse.json({ error: 'Choisissez des commandes valides et saisissez une référence courte.' }, { status: 400 })
  }

  try {
    const { data: result, error } = await authorization.supabase.rpc('admin_mark_partner_orders_paid', {
      p_partner_id: partnerId,
      p_order_ids: orderIds,
      p_actor_user_id: authorization.user.id,
      p_payment_reference: paymentReference.trim(),
    })
    if (error) {
      console.error('[Admin vendor payout] Payment failed', error.message)
      return NextResponse.json({ error: 'Le reversement n’a pas pu être enregistré.' }, { status: 500 })
    }
    if (result === 'invalid_orders' || result === 'invalid_reference') {
      return NextResponse.json({ error: 'La sélection ou la référence du paiement est invalide.' }, { status: 400 })
    }
    if (result === 'orders_not_eligible') {
      return NextResponse.json({ error: 'Une commande a changé ou n’est plus payable. Rechargez la liste.' }, { status: 409 })
    }
    if (result !== 'paid') {
      console.error('[Admin vendor payout] Payment returned an unexpected result')
      return NextResponse.json({ error: 'Le reversement n’a pas pu être enregistré.' }, { status: 500 })
    }

    return NextResponse.json({ success: true }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[Admin vendor payout] Payment failed', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Le reversement n’a pas pu être enregistré.' }, { status: 500 })
  }
}
