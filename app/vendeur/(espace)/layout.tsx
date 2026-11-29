import { redirect } from 'next/navigation'
import type { ReactNode } from 'react'
import { requirePartner } from '../../../lib/vendor-auth'
import VendorShell from './vendor-shell'

export default async function VendorLayout({ children }: { children: ReactNode }) {
  const authorization = await requirePartner()
  if ('response' in authorization) {
    if (authorization.response.status === 403) redirect('/login?next=%2Fvendeur')
    return (
      <main className="vendor-unavailable">
        <p>Impossible de vérifier l’accès pour le moment. Réessayez plus tard.</p>
      </main>
    )
  }

  return (
    <VendorShell
      partnerName={authorization.partner.name}
      commissionRate={authorization.partner.commission_rate}
      autoPublish={authorization.partner.auto_publish}
    >
      {children}
    </VendorShell>
  )
}
