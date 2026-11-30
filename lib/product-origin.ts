const LOCAL_STOCK_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const LOCAL_STOCK_WARNING_AGE_MS = 5 * 24 * 60 * 60 * 1000

type LocalStockProduct = {
  origin: string
  local_stock: number | null
  stock_updated_at: string | null
}

export function hasFreshLocalStock(product: LocalStockProduct): boolean {
  if (product.origin !== 'local' || product.local_stock === null || product.local_stock <= 0 || !product.stock_updated_at) return false

  const updatedAt = Date.parse(product.stock_updated_at)
  const age = Date.now() - updatedAt
  return Number.isFinite(updatedAt) && age >= 0 && age <= LOCAL_STOCK_MAX_AGE_MS
}

export function isLocalStockWarning(product: LocalStockProduct): boolean {
  if (product.origin !== 'local' || product.local_stock === null || product.local_stock <= 0 || !product.stock_updated_at) return true

  const updatedAt = Date.parse(product.stock_updated_at)
  const age = Date.now() - updatedAt
  return !Number.isFinite(updatedAt) || age < 0 || age >= LOCAL_STOCK_WARNING_AGE_MS
}
