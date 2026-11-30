import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function parseEnv(content) {
  const values = new Map()
  for (const rawLine of content.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const separator = line.indexOf('=')
    if (separator <= 0) continue
    const key = line.slice(0, separator).trim()
    let value = line.slice(separator + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))
    ) value = value.slice(1, -1)
    values.set(key, value)
  }
  return values
}

async function readEnv(fileName) {
  try {
    return parseEnv(await readFile(path.join(projectRoot, fileName), 'utf8'))
  } catch (error) {
    throw new Error(error?.code === 'ENOENT'
      ? `${fileName} absent`
      : `${fileName} illisible`)
  }
}

function required(values, name, fileName) {
  const value = values.get(name)?.trim()
  if (!value) throw new Error(`variable manquante ou vide : ${name} (${fileName})`)
  return value
}

function supabaseCode(error) {
  return typeof error?.code === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(error.code)
    ? error.code
    : 'indisponible'
}

async function main() {
  const appEnv = await readEnv('.env.local')
  const testEnv = await readEnv('.env.test.local')
  const supabaseUrl = required(appEnv, 'NEXT_PUBLIC_SUPABASE_URL', '.env.local')
  const serviceRoleKey = required(appEnv, 'SUPABASE_SERVICE_ROLE_KEY', '.env.local')
  const partnerId = required(testEnv, 'VENDOR_A_PARTNER_ID', '.env.test.local')
  if (!uuidPattern.test(partnerId)) throw new Error('VENDOR_A_PARTNER_ID doit être un UUID')

  const service = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const { data: partner, error: partnerError } = await service
    .from('partners')
    .select('id, name, user_id, active')
    .eq('id', partnerId)
    .maybeSingle()
  if (partnerError) throw new Error(`lecture du partenaire TEST A échouée (code Supabase : ${supabaseCode(partnerError)})`)
  if (!partner) throw new Error('partenaire TEST A introuvable')
  if (typeof partner.name !== 'string' || !partner.name.startsWith('TEST')) {
    throw new Error('refus : le nom du partenaire A ne commence pas par TEST')
  }
  if (partner.active !== true) throw new Error('le partenaire TEST A est inactif')
  if (typeof partner.user_id !== 'string' || !uuidPattern.test(partner.user_id)) {
    throw new Error('le partenaire TEST A n’est pas lié à un compte utilisateur')
  }

  const { count: nonTestOrderCount, error: accountOrdersError } = await service
    .from('orders')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', partner.user_id)
    .not('jalims_code', 'like', 'TEST%')
  if (accountOrdersError) {
    throw new Error(`vérification des commandes du compte TEST A échouée (code Supabase : ${supabaseCode(accountOrdersError)})`)
  }
  if ((nonTestOrderCount ?? 0) > 0) {
    throw new Error('refus : le compte utilisateur de TEST A possède déjà des commandes non TEST')
  }

  const { data: products, error: productsError } = await service
    .from('products')
    .select('id, name, price, moq, status, active')
    .eq('partner_id', partnerId)
    .eq('status', 'published')
    .eq('active', true)
    .order('created_at', { ascending: true })
    .limit(20)
  if (productsError) throw new Error(`recherche du produit TEST publié échouée (code Supabase : ${supabaseCode(productsError)})`)
  const product = (products ?? []).find((candidate) => (
    typeof candidate.name === 'string'
    && Number.isFinite(Number(candidate.price))
    && Number(candidate.price) > 0
    && Number.isInteger(Number(candidate.moq))
    && Number(candidate.moq) >= 1
    && Number(candidate.moq) <= 1000
  ))
  if (!product) {
    throw new Error('aucun produit actif et publié avec un prix et un MOQ valides pour TEST A')
  }

  const quantity = Number(product.moq)
  const totalPrice = Number(product.price) * quantity
  if (!Number.isFinite(totalPrice) || totalPrice <= 0) throw new Error('le prix du produit TEST est invalide')

  const runCode = randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()
  const rows = Array.from({ length: 3 }, (_, index) => ({
    user_id: partner.user_id,
    product_id: product.id,
    quantity,
    total_price: totalPrice,
    status: 'payé',
    jalims_code: `TEST-MANUAL-${runCode}-${index + 1}`,
    delivery_region: 'Dakar',
    delivery_neighborhood: 'TEST',
  }))

  const { data: createdOrders, error: createError } = await service
    .from('orders')
    .insert(rows)
    .select('id, jalims_code, partner_id, partner_notified_at')
  if (createError) throw new Error(`création des commandes TEST échouée (code Supabase : ${supabaseCode(createError)})`)

  const createdIds = (createdOrders ?? []).map((order) => order.id)
  try {
    if (
      createdIds.length !== 3
      || createdOrders.some((order) => order.partner_id !== partnerId || order.partner_notified_at !== null)
    ) {
      throw new Error('réponse inattendue ou notification partenaire détectée')
    }

    const { count: postSeedNonTestOrderCount, error: postSeedOrdersError } = await service
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', partner.user_id)
      .not('jalims_code', 'like', 'TEST%')
    if (postSeedOrdersError) {
      throw new Error(`vérification après semis échouée (code Supabase : ${supabaseCode(postSeedOrdersError)})`)
    }
    if ((postSeedNonTestOrderCount ?? 0) > 0) {
      throw new Error('refus : un compte TEST A associé possède une commande non TEST')
    }

    const { data: messages, error: messagesError } = await service
      .from('order_messages')
      .select('id')
      .in('order_id', createdIds)
    if (messagesError) {
      throw new Error(`vérification des messages échouée (code Supabase : ${supabaseCode(messagesError)})`)
    }
    if ((messages ?? []).length !== 0) throw new Error('des messages client ont été créés')
  } catch (error) {
    if (createdIds.length > 0) {
      const { data: removedOrders, error: cleanupError } = await service
        .from('orders')
        .delete()
        .eq('partner_id', partnerId)
        .in('id', createdIds)
        .like('jalims_code', 'TEST-MANUAL-%')
        .select('id')
      if (cleanupError || removedOrders?.length !== createdIds.length) {
        throw new Error('validation échouée et nettoyage partiel impossible')
      }
    }
    throw error
  }

  console.log('Trois commandes TEST payées créées (aucun nom, téléphone ou e-mail affiché).')
  console.log(`Compte utilisateur de test (TEST A) : ${partner.user_id}`)
  console.log(`Produit utilisé : ${product.id} · ${product.name}`)
  console.log('Identifiants à conserver pour le nettoyage :')
  for (const order of createdOrders) {
    console.log(`${order.id}  ${order.jalims_code}`)
  }
  console.log(`Nettoyage : node scripts\\cleanup-test-orders.mjs ${createdIds.join(' ')}`)
}

main().catch((error) => {
  console.error(`ERREUR : ${error instanceof Error ? error.message : 'échec inattendu'}`)
  process.exitCode = 1
})
