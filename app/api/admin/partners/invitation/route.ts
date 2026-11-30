import { NextResponse } from 'next/server'
import type { User } from '@supabase/supabase-js'
import { actorEmailFromUser, writeAdminAuditLog } from '../../../../../lib/admin-audit'
import { ADMIN_AND_OWNER_ROLES, requireRole, type AdminServiceClient } from '../../../../../lib/admin-staff'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type InvitationAction = 'send' | 'copy'

function respond(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

async function findUserByEmail(supabase: AdminServiceClient, email: string) {
  const normalizedEmail = email.trim().toLowerCase()
  for (let page = 1; ; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 })
    if (error) throw new Error('user_lookup_failed')
    const found = data.users.find((user) => (user.email ?? '').toLowerCase() === normalizedEmail)
    if (found) return found
    if (data.users.length < 200) return null
  }
}

export async function POST(request: Request) {
  const authorization = await requireRole(request, ADMIN_AND_OWNER_ROLES, 'Admin partner invitation')
  if ('response' in authorization) return authorization.response

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return respond({ error: 'La demande reçue est invalide.' }, 400)
  }
  if (
    typeof body !== 'object'
    || body === null
    || Array.isArray(body)
    || typeof (body as Record<string, unknown>).partnerId !== 'string'
    || !uuidPattern.test((body as Record<string, unknown>).partnerId as string)
    || ((body as Record<string, unknown>).action !== 'send' && (body as Record<string, unknown>).action !== 'copy')
  ) {
    return respond({ error: 'La demande reçue est invalide.' }, 400)
  }

  const { partnerId, action } = body as { partnerId: string; action: InvitationAction }
  const supabase = authorization.supabase

  try {
    const { data: partner, error: partnerError } = await supabase
      .from('partners')
      .select('id, name, email, user_id, active')
      .eq('id', partnerId)
      .maybeSingle()
    if (partnerError) {
      console.error('[Admin partner invitation] Partner lookup failed', partnerError.message)
      return respond({ error: 'Impossible de vérifier le partenaire.' }, 500)
    }
    if (!partner) return respond({ error: 'Ce partenaire n’existe plus.' }, 404)
    if (!partner.active) return respond({ error: 'Réactivez le partenaire avant de lui envoyer une invitation.' }, 409)

    const email = typeof partner.email === 'string' ? partner.email.trim().toLowerCase() : ''
    if (!emailPattern.test(email)) {
      return respond({ error: 'Ajoutez une adresse e-mail valide au partenaire avant de l’inviter.' }, 400)
    }

    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, '')
    if (!siteUrl) {
      return respond({ error: 'L’URL du site doit être configurée côté serveur.' }, 500)
    }
    const redirectTo = `${siteUrl}/vendeur/bienvenue`

    let user: User | null = null
    if (partner.user_id) {
      const { data, error } = await supabase.auth.admin.getUserById(partner.user_id)
      if (error || !data.user) {
        console.error('[Admin partner invitation] Linked user lookup failed')
        return respond({ error: 'Le compte lié au partenaire n’a pas pu être vérifié.' }, 500)
      }
      user = data.user
    } else {
      try {
        user = await findUserByEmail(supabase, email)
      } catch {
        console.error('[Admin partner invitation] User lookup failed')
        return respond({ error: 'Impossible de vérifier si cette adresse possède déjà un compte.' }, 500)
      }
    }

    if (user && !partner.user_id) {
      if (!user.email_confirmed_at) {
        return respond({
          error: 'Un compte existe déjà avec cette adresse, mais son e-mail n’est pas confirmé. Le partenaire n’a pas été lié.',
        }, 409)
      }

      const { data: otherPartner, error: linkError } = await supabase
        .from('partners')
        .select('id')
        .eq('user_id', user.id)
        .neq('id', partnerId)
        .maybeSingle()
      if (linkError) {
        console.error('[Admin partner invitation] Existing link lookup failed', linkError.message)
        return respond({ error: 'Impossible de vérifier le compte partenaire.' }, 500)
      }
      if (otherPartner) return respond({ error: 'Ce compte est déjà lié à un autre partenaire.' }, 409)

      const { error: linkUpdateError } = await supabase
        .from('partners')
        .update({ user_id: user.id })
        .eq('id', partnerId)
      if (linkUpdateError) {
        console.error('[Admin partner invitation] Confirmed account link failed', linkUpdateError.message)
        return respond({ error: 'Le compte confirmé n’a pas pu être lié au partenaire.' }, 500)
      }

      await writeAdminAuditLog(supabase, {
        actorUserId: authorization.user.id,
        actorEmail: actorEmailFromUser(authorization.user),
        action: 'partner_account_linked',
        targetType: 'partner',
        targetId: partnerId,
        details: { source: 'confirmed_existing_account' },
      })
      if (action === 'send') {
        return respond({
          success: true,
          message: 'Le compte Jalims confirmé a été lié. Aucun e-mail d’invitation n’a été envoyé.',
        })
      }
    }

    if (user?.email_confirmed_at && action === 'send') {
      return respond({ error: 'Ce compte est déjà confirmé. Le vendeur peut se connecter directement.' }, 409)
    }

    const targetEmail = user?.email?.trim().toLowerCase() ?? email
    if (action === 'copy') {
      const linkType = user?.email_confirmed_at ? 'recovery' : 'invite'
      const { data, error } = await supabase.auth.admin.generateLink({
        type: linkType,
        email: targetEmail,
        options: { redirectTo },
      })
      if (error || !data.user || !data.properties.action_link) {
        console.error('[Admin partner invitation] Link generation failed')
        return respond({ error: 'Le lien sécurisé n’a pas pu être généré.' }, 500)
      }
      user = data.user
      const { error: linkUpdateError } = await supabase
        .from('partners')
        .update({ user_id: user.id })
        .eq('id', partnerId)
      if (linkUpdateError) {
        console.error('[Admin partner invitation] Generated-link account link failed', linkUpdateError.message)
        return respond({ error: 'Le compte créé n’a pas pu être lié au partenaire.' }, 500)
      }

      await writeAdminAuditLog(supabase, {
        actorUserId: authorization.user.id,
        actorEmail: actorEmailFromUser(authorization.user),
        action: linkType === 'recovery' ? 'partner_recovery_link_generated' : 'partner_invitation_link_generated',
        targetType: 'partner',
        targetId: partnerId,
        details: { method: 'copy', linkType },
      })
      return respond({ success: true, actionLink: data.properties.action_link })
    }

    const { data, error } = await supabase.auth.admin.inviteUserByEmail(targetEmail, { redirectTo })
    if (error || !data.user) {
      console.error('[Admin partner invitation] Email invitation failed')
      return respond({
        error: partner.user_id
          ? 'L’invitation n’a pas pu être renvoyée. Utilisez la copie du lien ou réessayez plus tard.'
          : 'L’invitation n’a pas pu être envoyée. Vérifiez l’adresse e-mail puis réessayez.',
      }, 500)
    }

    const { error: linkUpdateError } = await supabase
      .from('partners')
      .update({ user_id: data.user.id })
      .eq('id', partnerId)
    if (linkUpdateError) {
      console.error('[Admin partner invitation] Invited account link failed', linkUpdateError.message)
      return respond({ error: 'L’invitation est partie, mais le compte n’a pas pu être lié. Contactez un administrateur.' }, 500)
    }

    await writeAdminAuditLog(supabase, {
      actorUserId: authorization.user.id,
      actorEmail: actorEmailFromUser(authorization.user),
      action: partner.user_id ? 'partner_invitation_resent' : 'partner_invitation_sent',
      targetType: 'partner',
      targetId: partnerId,
      details: { method: 'email' },
    })
    return respond({ success: true, message: 'Invitation envoyée par e-mail.' })
  } catch {
    console.error('[Admin partner invitation] Request failed')
    return respond({ error: 'L’invitation n’a pas pu être traitée.' }, 500)
  }
}
