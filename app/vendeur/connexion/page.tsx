import VendorLoginForm from './vendor-login-form'

export default async function VendorLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ forgot?: string | string[] }>
}) {
  const { forgot } = await searchParams

  return <VendorLoginForm initialForgotPassword={forgot === '1'} />
}
