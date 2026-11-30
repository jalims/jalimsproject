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
  const orderIds = process.argv.slice(2)
  if (
    orderIds.length !== 3
    || !orderIds.every((id) => uuidPattern.test(id))
    || new Set(orderIds).size !== orderIds.length
  ) {
    throw new Error('usage : node scripts\\cleanup-test-orders.mjs <order-id-1> <order-id-2> <order-id-3>')
  }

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
    .select('id, name')
    .eq('id', partnerId)
    .maybeSingle()
  if (partnerError) throw new Error(`lecture du partenaire TEST A échouée (code Supabase : ${supabaseCode(partnerError)})`)
  if (!partner) throw new Error('partenaire TEST A introuvable')
  if (typeof partner.name !== 'string' || !partner.name.startsWith('TEST')) {
    throw new Error('refus : le nom du partenaire A ne commence pas par TEST')
  }

  const { data: orders, error: lookupError } = await service
    .from('orders')
    .select('id, partner_id, jalims_code')
    .eq('partner_id', partnerId)
    .in('id', orderIds)
  if (lookupError) throw new Error(`vérification des commandes échouée (code Supabase : ${supabaseCode(lookupError)})`)
  if (
    !orders
    || orders.length !== orderIds.length
    || orders.some((order) => (
      order.partner_id !== partnerId
      || typeof order.jalims_code !== 'string'
      || !order.jalims_code.startsWith('TEST-MANUAL-')
    ))
  ) {
    throw new Error('refus : les trois identifiants ne correspondent pas aux commandes TEST de TEST A')
  }

  const { data: deleted, error: deleteError } = await service
    .from('orders')
    .delete()
    .eq('partner_id', partnerId)
    .in('id', orderIds)
    .like('jalims_code', 'TEST-MANUAL-%')
    .select('id')
  if (deleteError) throw new Error(`suppression des commandes TEST échouée (code Supabase : ${supabaseCode(deleteError)})`)
  if (!deleted || deleted.length !== orderIds.length) {
    throw new Error('résultat inattendu : certaines commandes TEST n’ont pas été supprimées')
  }

  const { data: remaining, error: verifyError } = await service
    .from('orders')
    .select('id')
    .in('id', orderIds)
  if (verifyError) throw new Error(`vérification après suppression échouée (code Supabase : ${supabaseCode(verifyError)})`)
  if ((remaining ?? []).length !== 0) throw new Error('vérification échouée : une commande TEST subsiste')

  for (const table of ['order_variant_lines', 'order_messages']) {
    const { data: linkedRows, error: linkedRowsError } = await service
      .from(table)
      .select('id')
      .in('order_id', orderIds)
    if (linkedRowsError) {
      throw new Error(`vérification des lignes liées échouée (code Supabase : ${supabaseCode(linkedRowsError)})`)
    }
    if ((linkedRows ?? []).length > 0) {
      throw new Error('vérification échouée : des lignes liées aux commandes TEST subsistent')
    }
  }

  console.log(`Nettoyage confirmé : ${deleted.length} commandes TEST de TEST A supprimées, avec leurs lignes liées.`)
}

main().catch((error) => {
  console.error(`ERREUR : ${error instanceof Error ? error.message : 'échec inattendu'}`)
  process.exitCode = 1
})
