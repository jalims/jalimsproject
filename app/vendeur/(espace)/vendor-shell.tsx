'use client'

import { createContext, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { createVendorBrowserClient } from '../../../lib/vendor-supabase-browser'
import { supabase } from '../../../lib/supabase'

export const VendorPartnerContext = createContext({
  name: '',
  commissionRate: 0,
  autoPublish: false,
})

export default function VendorShell({
  partnerName,
  commissionRate,
  autoPublish,
  children,
}: {
  partnerName: string
  commissionRate: number
  autoPublish: boolean
  children: ReactNode
}) {
  const router = useRouter()
  const pathname = usePathname()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  async function signOut() {
    setLoading(true)
    setError('')
    try {
      const { error: browserError } = await supabase.auth.signOut({ scope: 'local' })
      if (browserError) {
        setError('La déconnexion n’a pas abouti. Réessayez.')
        return
      }

      const { error: cookieError } = await createVendorBrowserClient().auth.signOut()
      if (cookieError) {
        setError('La déconnexion n’a pas abouti. Réessayez.')
        return
      }

      router.replace('/vendeur/connexion')
      router.refresh()
    } catch {
      setError('La déconnexion n’a pas abouti. Réessayez.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <VendorPartnerContext.Provider value={{ name: partnerName, commissionRate, autoPublish }}>
      <div className="vendor-layout">
        <header className="vendor-header">
          <div>
            <span className="vendor-brand">JALIMS</span>
            <p className="vendor-partner-name">{partnerName}</p>
          </div>
          <button className="vendor-signout" type="button" onClick={() => void signOut()} disabled={loading}>
            {loading ? 'Déconnexion…' : 'Déconnexion'}
          </button>
        </header>
        <nav className="vendor-nav" aria-label="Espace vendeur">
          {[
            { href: '/vendeur', label: 'Tableau de bord' },
            { href: '/vendeur/commandes', label: 'Mes commandes' },
            { href: '/vendeur/produits', label: 'Mes produits' },
          ].map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-current={pathname === item.href ? 'page' : undefined}
              className={pathname === item.href ? 'is-active' : undefined}
            >
              {item.label}
            </Link>
          ))}
        </nav>
        {error && <p className="vendor-error" role="alert">{error}</p>}
        {children}
      </div>
    </VendorPartnerContext.Provider>
  )
}
