import { NextResponse } from 'next/server'
import { ADMIN_AND_OWNER_ROLES, requireRole, type AdminServiceClient } from '../../../../lib/admin-staff'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const internationalPhonePattern = /^[1-9][0-9]{7,14}$/
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type PartnerInput = {
  name: string
  email: string
  whatsapp_phone: string
  city: string
  commission_rate: number
  auto_publish: boolean
  active: boolean
}

type PartnerRow = PartnerInput & {
  id: string
  user_id: string | null
  created_at: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validatePartner(value: unknown, includeActive: boolean): PartnerInput | null {
  if (!isRecord(value)) return null
  const { name, email, whatsapp_phone, city, commission_rate, auto_publish, active } = value
  if (
    typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 120
    || typeof email !== 'string' || !emailPattern.test(email.trim())
    || email.trim().length > 254
    || typeof whatsapp_phone !== 'string' || !internationalPhonePattern.test(whatsapp_phone)
    || typeof city !== 'string' || city.trim().length === 0 || city.trim().length > 100
    || typeof commission_rate !== 'number' || !Number.isFinite(commission_rate)
    || commission_rate < 0 || commission_rate > 100
    || typeof auto_publish !== 'boolean'
    || (includeActive && typeof active !== 'boolean')
  ) {
    return null
  }
  return {
    name: name.trim(),
    email: email.trim().toLowerCase(),
    whatsapp_phone,
    city: city.trim(),
    commission_rate,
    auto_publish,
    active: includeActive ? active as boolean : true,
  }
}

function validatePartnerPatch(value: Record<string, unknown>): Partial<PartnerInput> | null {
  const allowedFields = new Set([
    'id',
    'name',
    'email',
    'whatsapp_phone',
    'city',
    'commission_rate',
    'auto_publish',
    'active',
  ])
  if (Object.keys(value).some((key) => !allowedFields.has(key))) return null

  const updates: Partial<PartnerInput> = {}
  if ('name' in value) {
    if (typeof value.name !== 'string' || value.name.trim().length === 0 || value.name.trim().length > 120) return null
    updates.name = value.name.trim()
  }
  if ('email' in value) {
    if (typeof value.email !== 'string' || !emailPattern.test(value.email.trim()) || value.email.trim().length > 254) return null
    updates.email = value.email.trim().toLowerCase()
  }
  if ('whatsapp_phone' in value) {
    if (typeof value.whatsapp_phone !== 'string' || !internationalPhonePattern.test(value.whatsapp_phone)) return null
    updates.whatsapp_phone = value.whatsapp_phone
  }
  if ('city' in value) {
    if (typeof value.city !== 'string' || value.city.trim().length === 0 || value.city.trim().length > 100) return null
    updates.city = value.city.trim()
  }
  if ('commission_rate' in value) {
    if (
      typeof value.commission_rate !== 'number'
      || !Number.isFinite(value.commission_rate)
      || value.commission_rate < 0
      || value.commission_rate > 100
    ) return null
    updates.commission_rate = value.commission_rate
  }
  if ('auto_publish' in value) {
    if (typeof value.auto_publish !== 'boolean') return null
    updates.auto_publish = value.auto_publish
  }
  if ('active' in value) {
    if (typeof value.active !== 'boolean') return null
    updates.active = value.active
  }
  return Object.keys(updates).length > 0 ? updates : null
}

function partnerView(supabase: AdminServiceClient, partner: PartnerRow) {
  if (!partner.user_id) return Promise.resolve({ ...partner, email_confirmed: false })
  return supabase.auth.admin.getUserById(partner.user_id).then(({ data, error }) => {
    if (error || !data.user) throw new Error('partner_auth_user_lookup_failed')
    return { ...partner, email_confirmed: Boolean(data.user.email_confirmed_at) }
  })
}

function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 })
}

function rejectBrowserUserId(body: Record<string, unknown>) {
  return Object.prototype.hasOwnProperty.call(body, 'user_id')
}

export async function GET(request: Request) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin partners')
  if ('response' in authorization) return authorization.response

  try {
    const { data, error } = await authorization.supabase
      .from('partners')
      .select('id, name, email, whatsapp_phone, city, commission_rate, auto_publish, active, user_id, created_at')
      .order('name')
    if (error) {
      console.error('[Admin partners] List failed', error.message)
      return NextResponse.json({ error: 'Impossible de charger les partenaires.' }, { status: 500 })
    }

    const partners = await Promise.all(((data ?? []) as PartnerRow[]).map((partner) => partnerView(authorization.supabase, partner)))
    return NextResponse.json({ partners }, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    console.error('[Admin partners] List failed')
    return NextResponse.json({ error: 'Impossible de charger les partenaires.' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin partners')
  if ('response' in authorization) return authorization.response

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return badRequest('Les informations du partenaire sont illisibles.')
  }
  if (!isRecord(body) || rejectBrowserUserId(body)) {
    return badRequest('Les informations du partenaire sont invalides.')
  }

  const partner = validatePartner({
    ...body,
    commission_rate: body.commission_rate === undefined ? 10 : body.commission_rate,
    auto_publish: body.auto_publish === undefined ? false : body.auto_publish,
  }, false)
  if (!partner) {
    return badRequest('Vérifiez le nom, l’adresse e-mail, la ville, le WhatsApp et le taux de commission (0 à 100).')
  }

  try {
    const { data, error } = await authorization.supabase
      .from('partners')
      .insert(partner)
      .select('id, name, email, whatsapp_phone, city, commission_rate, auto_publish, active, user_id, created_at')
      .single<PartnerRow>()
    if (error) {
      if (error.code === '23505') {
        return NextResponse.json({ error: 'Cette adresse e-mail est déjà associée à un partenaire.' }, { status: 409 })
      }
      console.error('[Admin partners] Create failed', error.message)
      return NextResponse.json({ error: 'Le partenaire n’a pas pu être ajouté.' }, { status: 500 })
    }
    return NextResponse.json({ partner: await partnerView(authorization.supabase, data) }, { status: 201 })
  } catch {
    console.error('[Admin partners] Create failed')
    return NextResponse.json({ error: 'Le partenaire n’a pas pu être ajouté.' }, { status: 500 })
  }
}

export async function PATCH(request: Request) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin partners')
  if ('response' in authorization) return authorization.response

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return badRequest('La modification du partenaire est illisible.')
  }
  if (
    !isRecord(body)
    || rejectBrowserUserId(body)
    || typeof body.id !== 'string'
    || !uuidPattern.test(body.id)
  ) {
    return badRequest('Le partenaire demandé est invalide.')
  }

  const partner = validatePartnerPatch(body)
  if (!partner) {
    return badRequest('Aucune modification valide n’a été fournie.')
  }

  try {
    const { data, error } = await authorization.supabase
      .from('partners')
      .update(partner)
      .eq('id', body.id)
      .select('id, name, email, whatsapp_phone, city, commission_rate, auto_publish, active, user_id, created_at')
      .maybeSingle<PartnerRow>()
    if (error) {
      if (error.code === '23505') {
        return NextResponse.json({ error: 'Cette adresse e-mail est déjà associée à un partenaire.' }, { status: 409 })
      }
      console.error('[Admin partners] Update failed', error.message)
      return NextResponse.json({ error: 'Le partenaire n’a pas pu être modifié.' }, { status: 500 })
    }
    if (!data) return NextResponse.json({ error: 'Ce partenaire n’existe plus.' }, { status: 404 })
    return NextResponse.json({ partner: await partnerView(authorization.supabase, data) })
  } catch {
    console.error('[Admin partners] Update failed')
    return NextResponse.json({ error: 'Le partenaire n’a pas pu être modifié.' }, { status: 500 })
  }
}
