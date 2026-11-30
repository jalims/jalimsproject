export type VendorOrder = {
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
  customer_name: string
  customer_phone: string
  delivery_region: string | null
  delivery_neighborhood: string | null
}

export type VendorOrdersResponse = {
  orders: VendorOrder[]
  summary: {
    sales: number
    grossFcfa: number
    commissionFcfa: number
    waitingDeliveryFcfa: number
    waitingPayoutFcfa: number
    paidFcfa: number
    netToReceiveFcfa: number
  }
  payoutHistory: { paidAt: string; reference: string; amountFcfa: number }[]
}

export type VendorPeriod = 'today' | '7d' | 'month'
