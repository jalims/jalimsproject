import { NextResponse } from 'next/server'
import {
  authorizeVendorOrders,
  getPartnerOrderPeriodStart,
  loadVendorOrderRows,
} from '../../../../lib/vendor-orders'
import type { VendorOrder } from '../../../../lib/vendor-orders'

const periods = new Set(['today', '7d', 'month', 'all'])

function sum(rows: VendorOrder[], field: 'gross_fcfa' | 'commission_fcfa' | 'net_fcfa') {
  return rows.reduce((total, row) => total + Number(row[field] ?? 0), 0)
}

export async function GET(request: Request) {
  const authorization = await authorizeVendorOrders()
  if ('response' in authorization) return authorization.response

  const period = new URL(request.url).searchParams.get('period') ?? 'all'
  if (!periods.has(period)) {
    return NextResponse.json({ error: 'La période demandée est invalide.' }, { status: 400 })
  }

  try {
    const result = await loadVendorOrderRows(
      authorization.supabase,
      authorization.partner.id,
      getPartnerOrderPeriodStart(period),
    )
    if (result.error) {
      console.error('[Vendor orders] Order list failed', result.error.message)
      return NextResponse.json({ error: 'Impossible de charger vos commandes.' }, { status: 500 })
    }

    const { orders } = result
    const payoutRows = result.payoutRows
    const waitingDelivery = orders.filter((order) => order.partner_payout_status === null)
    const waitingPayout = orders.filter((order) => order.partner_payout_status === 'to_pay')
    const summary = {
      sales: orders.length,
      grossFcfa: sum(orders, 'gross_fcfa'),
      commissionFcfa: sum(orders, 'commission_fcfa'),
      waitingDeliveryFcfa: sum(waitingDelivery, 'net_fcfa'),
      waitingPayoutFcfa: sum(waitingPayout, 'net_fcfa'),
      paidFcfa: sum(orders.filter((order) => order.partner_payout_status === 'paid'), 'net_fcfa'),
      netToReceiveFcfa: sum(waitingDelivery, 'net_fcfa') + sum(waitingPayout, 'net_fcfa'),
    }

    const payoutGroups = new Map<string, {
      paidAt: string
      reference: string
      amountFcfa: number
    }>()
    for (const order of payoutRows) {
      const paidAt = order.partner_paid_at ?? ''
      const reference = order.partner_payout_reference ?? ''
      const key = `${paidAt}\u0000${reference}`
      const group = payoutGroups.get(key)
      if (group) group.amountFcfa += Number(order.net_fcfa)
      else payoutGroups.set(key, { paidAt, reference, amountFcfa: Number(order.net_fcfa) })
    }

    return NextResponse.json({
      orders,
      summary,
      payoutHistory: [...payoutGroups.values()].sort((left, right) => right.paidAt.localeCompare(left.paidAt)),
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('[Vendor orders] Order list failed', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Impossible de charger vos commandes.' }, { status: 500 })
  }
}
