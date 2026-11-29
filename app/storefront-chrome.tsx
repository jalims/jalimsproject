'use client'

import { usePathname } from 'next/navigation'
import BottomNavigation from './ui/bottom-navigation'
import CartHeaderButton from './ui/cart-header-button'

export default function StorefrontChrome() {
  const pathname = usePathname()
  const isAdminRoute = pathname === '/admin' || pathname?.startsWith('/admin/')
  const isVendorRoute = pathname === '/vendeur' || pathname?.startsWith('/vendeur/')

  if (isAdminRoute || isVendorRoute) return null

  return (
    <>
      <CartHeaderButton />
      <BottomNavigation />
    </>
  )
}
