import PendingVendorProductDetail from '../pending-product-detail'

type PageProps = { params: Promise<{ id: string }> }

export default async function PendingVendorProductDetailPage({ params }: PageProps) {
  const { id } = await params
  return <PendingVendorProductDetail productId={id} />
}
