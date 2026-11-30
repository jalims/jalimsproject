'use client'

import { createContext, useContext, type ReactNode } from 'react'

type AdminDashboardContextValue = {
  newRequestCount: number | null
  newRequestError: string | null
  updateNewRequestCount: (count: number) => void
  pendingVendorProductCount: number | null
  pendingVendorProductError: string | null
  updatePendingVendorProductCount: (count: number) => void
  pendingVendorDeliveryCount: number | null
  pendingVendorPayoutCount: number | null
  vendorOperationsCountError: string | null
}

const AdminDashboardContext = createContext<AdminDashboardContextValue | null>(null)

export function AdminDashboardProvider({
  children,
  newRequestCount,
  newRequestError,
  updateNewRequestCount,
  pendingVendorProductCount,
  pendingVendorProductError,
  updatePendingVendorProductCount,
  pendingVendorDeliveryCount,
  pendingVendorPayoutCount,
  vendorOperationsCountError,
}: AdminDashboardContextValue & { children: ReactNode }) {
  return (
    <AdminDashboardContext.Provider value={{
      newRequestCount,
      newRequestError,
      updateNewRequestCount,
      pendingVendorProductCount,
      pendingVendorProductError,
      updatePendingVendorProductCount,
      pendingVendorDeliveryCount,
      pendingVendorPayoutCount,
      vendorOperationsCountError,
    }}>
      {children}
    </AdminDashboardContext.Provider>
  )
}

export function useAdminDashboard() {
  const context = useContext(AdminDashboardContext)
  if (!context) throw new Error('useAdminDashboard doit être utilisé dans AdminShell.')
  return context
}
