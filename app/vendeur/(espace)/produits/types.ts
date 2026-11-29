export type VendorProduct = {
  id: string
  name: string
  description: string
  category: string | null
  price: number
  moq: number
  local_stock: number
  city: string
  delivery_delay: string
  stock_status: 'available' | 'preorder' | 'out_of_stock'
  status: 'draft' | 'pending' | 'published' | 'rejected'
  rejection_reason: string | null
  active: boolean
  image_url: string | null
  created_at: string
  stock_updated_at: string | null
}

export type VendorProductImage = {
  id: string
  product_id: string
  image_url: string
  storage_path: string | null
  display_order: number
}

export type VendorProductValues = {
  name: string
  description: string
  category: string
  price: string
  moq: string
  local_stock: string
  city: string
  delivery_delay: string
  stock_status: 'available' | 'preorder' | 'out_of_stock'
}

export type PendingVendorPhoto = {
  id: string
  file: File
  previewUrl: string
}
