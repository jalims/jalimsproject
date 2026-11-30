import VendorProductEditor from '../product-editor'

type PageProps = { params: Promise<{ id: string }> }

export default async function EditVendorProductPage({ params }: PageProps) {
  const { id } = await params
  return <VendorProductEditor initialProductId={id} />
}
