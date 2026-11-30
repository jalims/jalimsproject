import { NextResponse } from 'next/server'
import { createSupabaseAdminClient } from './supabase-admin'
import { requirePartner, type PartnerAccount } from './vendor-auth'

export type PartnerOrderFinancialRow = {
  order_id: string
  jalims_code: string
  partner_id: string
  product_id: string
  product_name: string
  quantity: number
  gross_fcfa: number
  partner_commission_rate: number
  commission_fcfa: number
  net_fcfa: number
  status: string
  created_at: string
  partner_marked_delivered_at: string | null
  delivery_confirmed_at: string | null
  partner_payout_status: 'to_pay' | 'paid' | null
  partner_payout_due_at: string | null
  partner_paid_at: string | null
  partner_payout_reference: string | null
}

export type VendorOrder = PartnerOrderFinancialRow & {
  customer_name: string
  customer_phone: string
  delivery_region: string | null
  delivery_neighborhood: string | null
}

type FinancialRowsResult = { rows: PartnerOrderFinancialRow[]; error: Error | null }

type VendorOrdersAuthorization =
  | { partner: PartnerAccount; supabase: ReturnType<typeof createSupabaseAdminClient> }
  | { response: NextResponse }

const financialColumns = [
  'order_id',
  'jalims_code',
  'partner_id',
  'product_id',
  'product_name',
  'quantity',
  'gross_fcfa',
  'partner_commission_rate',
  'commission_fcfa',
  'net_fcfa',
  'status',
  'created_at',
  'partner_marked_delivered_at',
  'delivery_confirmed_at',
  'partner_payout_status',
  'partner_payout_due_at',
  'partner_paid_at',
  'partner_payout_reference',
].join(', ')

export function getPartnerOrderFinancialColumns() {
  return financialColumns
}

export async function authorizeVendorOrders(): Promise<VendorOrdersAuthorization> {
  try {
    const authorization = await requirePartner()
    if ('response' in authorization) return { response: authorization.response }
    return {
      partner: authorization.partner,
      supabase: createSupabaseAdminClient(),
    }
  } catch (error) {
    console.error('[Vendor orders] Authorization failed', error instanceof Error ? error.message : 'Unknown error')
    return {
      response: NextResponse.json({ error: 'Le service vendeur est momentanément indisponible.' }, { status: 500 }),
    }
  }
}

export function getPartnerOrderPeriodStart(period: string, now = new Date()): string | null {
  if (period === 'all') return null

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Dakar',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const dateParts = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  const today = new Date(`${dateParts.year}-${dateParts.month}-${dateParts.day}T00:00:00.000Z`)

  if (period === '7d') today.setUTCDate(today.getUTCDate() - 6)
  if (period === 'month') today.setUTCDate(1)

  return today.toISOString()
}

export async function loadVendorOrderRows(
  supabase: ReturnType<typeof createSupabaseAdminClient>,
  partnerId: string,
  periodStart: string | null,
): Promise<{ orders: VendorOrder[]; payoutRows: PartnerOrderFinancialRow[]; error: Error | null }> {
  const { rows, error: financialError } = await loadFinancialRows(
    supabase,
    partnerId,
    periodStart ? { dateColumn: 'created_at', start: periodStart } : null,
  )
  if (financialError) return { orders: [], payoutRows: [], error: financialError }

  const payoutResult = periodStart
    ? await loadFinancialRows(supabase, partnerId, {
      dateColumn: 'partner_paid_at',
      start: periodStart,
      payoutStatus: 'paid',
    })
    : { rows: rows.filter((row) => row.partner_payout_status === 'paid'), error: null }
  if (payoutResult.error) return { orders: [], payoutRows: [], error: payoutResult.error }

  if (rows.length === 0) return { orders: [], payoutRows: payoutResult.rows, error: null }

  const orderIds = rows.map((row) => row.order_id)
  const detailRows: {
    id: string
    user_id: string
    delivery_region: string | null
    delivery_neighborhood: string | null
  }[] = []
  for (let offset = 0; offset < orderIds.length; offset += 200) {
    const { data, error } = await supabase
      .from('orders')
      .select('id, user_id, delivery_region, delivery_neighborhood')
      .in('id', orderIds.slice(offset, offset + 200))
    if (error) return { orders: [], payoutRows: [], error }
    detailRows.push(...(data ?? []))
  }

  const userIds = [...new Set(detailRows.map((order) => order.user_id).filter(
    (userId): userId is string => typeof userId === 'string',
  ))]
  const profiles: { id: string; full_name: string | null; phone: string | null }[] = []
  for (let offset = 0; offset < userIds.length; offset += 200) {
    const { data, error } = await supabase
      .from('profiles')
      .select('id, full_name, phone')
      .in('id', userIds.slice(offset, offset + 200))
    if (error) return { orders: [], payoutRows: [], error }
    profiles.push(...(data ?? []))
  }

  const orderById = new Map(detailRows.map((order) => [order.id, order]))
  const profileById = new Map(profiles.map((profile) => [profile.id, profile]))

  return {
    orders: rows.map((row) => {
      const details = orderById.get(row.order_id)
      const profile = details ? profileById.get(details.user_id) : null
      return {
        ...row,
        customer_name: profile?.full_name?.trim() ?? '',
        customer_phone: profile?.phone?.trim() ?? '',
        delivery_region: details?.delivery_region ?? null,
        delivery_neighborhood: details?.delivery_neighborhood ?? null,
      }
    }),
    payoutRows: payoutResult.rows,
    error: null,
  }
}

async function loadFinancialRows(
  supabase: ReturnType<typeof createSupabaseAdminClient>,
  partnerId: string,
  filter: { dateColumn: 'created_at' | 'partner_paid_at'; start: string; payoutStatus?: 'paid' } | null,
): Promise<FinancialRowsResult> {
  const rows: PartnerOrderFinancialRow[] = []
  const pageSize = 500

  for (let offset = 0; ; offset += pageSize) {
    let query = supabase
      .from('partner_order_financials')
      .select(financialColumns)
      .eq('partner_id', partnerId)
      .order(filter?.dateColumn ?? 'created_at', { ascending: false })
      .order('order_id', { ascending: true })
      .range(offset, offset + pageSize - 1)

    if (filter) query = query.gte(filter.dateColumn, filter.start)
    if (filter?.payoutStatus) query = query.eq('partner_payout_status', filter.payoutStatus)

    const { data, error } = await query.returns<PartnerOrderFinancialRow[]>()
    if (error) return { rows: [], error }

    rows.push(...(data ?? []))
    if (!data || data.length < pageSize) break
  }

  return { rows, error: null }
}
