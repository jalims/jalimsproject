import { NextResponse } from 'next/server'
import { requirePartner } from '../../../../lib/vendor-auth'

export async function GET() {
  const authorization = await requirePartner(true)
  if ('response' in authorization) return authorization.response

  return NextResponse.json({
    partner: {
      id: authorization.partner.id,
      name: authorization.partner.name,
    },
  }, { headers: { 'Cache-Control': 'no-store' } })
}
