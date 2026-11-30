import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { createClient } from '@supabase/supabase-js'

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const APP_ENV_FILE = path.join(PROJECT_ROOT, '.env.local')
const TEST_ENV_FILE = path.join(PROJECT_ROOT, '.env.test.local')
const LOCAL_SERVER = 'http://localhost:3000'
const MAX_VENDOR_PHOTO_SIZE = 4 * 1024 * 1024
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const TEST_ENV_KEYS = [
  'VENDOR_A_EMAIL',
  'VENDOR_A_PASSWORD',
  'VENDOR_A_PARTNER_ID',
  'VENDOR_B_EMAIL',
  'VENDOR_B_PASSWORD',
  'VENDOR_B_PARTNER_ID',
]
const failures = []
let partnerRestorePending = null
let partnerCommissionRestorePending = null
let testProductPrefix = ''
let testOrderCodePrefix = ''
let currentStage = 'initialisation'
let currentTestName = 'initialisation'
let currentHttpStatus = 'non applicable'
const directStoragePaths = new Set()
const sensitiveValues = new Set()

class SafeTestError extends Error {}

function safeError(message) {
  return new SafeTestError(message)
}

function safeSupabaseCode(error) {
  const code = error?.code
  return typeof code === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(code)
    ? code
    : 'code indisponible'
}

function supabaseProjectId(supabaseUrl) {
  try {
    const hostname = new URL(supabaseUrl).hostname
    const projectId = hostname.split('.')[0]
    return projectId && projectId !== 'localhost' ? projectId : 'indisponible'
  } catch {
    return 'indisponible'
  }
}

async function readEnvFile(filePath, fileName) {
  try {
    return await readFile(filePath, 'utf8')
  } catch (error) {
    const code = error?.code
    if (code === 'ENOENT') throw safeError(`fichier ${fileName} absent`)
    if (code === 'EACCES' || code === 'EPERM') throw safeError(`fichier ${fileName} illisible (accès refusé)`)
    throw safeError(`fichier ${fileName} illisible`)
  }
}

function parseEnvFile(content) {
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
    ) {
      value = value.slice(1, -1)
    }
    values.set(key, value)
  }
  return values
}

function required(values, key, fileName) {
  const value = values.get(key)?.trim()
  if (!value) throw safeError(`variable manquante ou vide dans ${fileName} : ${key}`)
  return value
}

function validateTestEnv(values) {
  const allowedKeys = new Set(TEST_ENV_KEYS)
  const unexpectedKeys = [...values.keys()].filter((key) => !allowedKeys.has(key))
  if (unexpectedKeys.length > 0) {
    throw safeError('.env.test.local doit contenir uniquement les six variables vendeur documentées')
  }
  for (const key of TEST_ENV_KEYS) required(values, key, '.env.test.local')
}

function report(name, passed, details = '') {
  currentTestName = name
  const status = details.match(/\bHTTP (\d{3})\b/)
  currentHttpStatus = status?.[1] ?? 'non applicable'
  const label = passed ? 'PASS' : 'FAIL'
  console.log(`${label}: ${name}${details ? ` — ${details}` : ''}`)
  if (!passed) failures.push(name)
}

function assertStatus(name, response, allowedStatuses) {
  report(
    name,
    allowedStatuses.includes(response.status),
    `HTTP ${response.status}${allowedStatuses.length === 1 ? ` attendu` : ''}`,
  )
  currentTestName = name
  currentHttpStatus = String(response.status)
}

function getSetCookieHeaders(headers) {
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie()
  const combined = headers.get('set-cookie')
  if (!combined) return []
  return combined.split(/,(?=\s*[^;,=]+=)/)
}

function updateCookieJar(jar, headers) {
  for (const setCookie of getSetCookieHeaders(headers)) {
    const [cookiePair, ...attributes] = setCookie.split(';')
    const separator = cookiePair.indexOf('=')
    if (separator <= 0) continue
    const name = cookiePair.slice(0, separator).trim()
    const value = cookiePair.slice(separator + 1).trim()
    const isExpired = attributes.some((attribute) => /^max-age=0$/i.test(attribute.trim()))
    if (isExpired || !value) jar.delete(name)
    else jar.set(name, value)
  }
}

function cookieHeader(jar) {
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
}

async function vendorRequest(vendor, route, options = {}) {
  const { testName, ...requestOptions } = options
  const headers = new Headers(requestOptions.headers)
  const cookie = cookieHeader(vendor.cookies)
  if (cookie) headers.set('Cookie', cookie)
  currentTestName = typeof testName === 'string'
    ? testName
    : `${requestOptions.method ?? 'GET'} ${route}`
  currentHttpStatus = 'en attente'
  const response = await fetch(`${LOCAL_SERVER}${route}`, {
    ...requestOptions,
    headers,
    redirect: 'manual',
  })
  currentHttpStatus = String(response.status)
  updateCookieJar(vendor.cookies, response.headers)
  return response
}

async function readJson(response) {
  try {
    return await response.json()
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'erreur inconnue'
    throw new Error(`Réponse JSON invalide du serveur local : ${reason}`)
  }
}

function rememberSensitiveEnv(values) {
  for (const [key, value] of values) {
    if (/(KEY|SECRET|PASSWORD|TOKEN|EMAIL)/i.test(key) && value) sensitiveValues.add(value)
  }
}

function cleanedErrorMessage(error) {
  let message = error instanceof Error ? error.message : String(error ?? 'erreur inconnue')
  for (const value of [...sensitiveValues].sort((a, b) => b.length - a.length)) {
    message = message.replaceAll(value, '[valeur masquée]')
  }
  return message
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[e-mail masqué]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[URL masquée]')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[clé ou jeton masqué]')
    .replace(/((?:password|token|secret|key)\s*[:=]\s*)[^\s,;]+/gi, '$1[valeur masquée]')
    .slice(0, 400)
}

function draftPayload(name, overrides = {}) {
  return {
    name,
    description: 'Produit de test isolé, jamais publié.',
    category: null,
    price: 1000,
    moq: 1,
    local_stock: 0,
    city: 'Test',
    delivery_delay: 'Test',
    stock_status: 'available',
    ...overrides,
  }
}

async function signInVendor(vendor, supabaseUrl, anonKey) {
  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  let result
  try {
    result = await authClient.auth.signInWithPassword({
      email: vendor.email,
      password: vendor.password,
    })
  } catch {
    throw safeError(`connexion refusée pour ${vendor.label} (code réseau indisponible)`)
  }
  const { data, error } = result
  if (error) {
    throw safeError(`connexion refusée pour ${vendor.label} (code Supabase : ${safeSupabaseCode(error)})`)
  }
  if (!data.session || !data.user) {
    throw safeError(`connexion refusée pour ${vendor.label} (session non retournée)`)
  }
  vendor.userId = data.user.id
  vendor.accessToken = data.session.access_token
  vendor.refreshToken = data.session.refresh_token
  sensitiveValues.add(vendor.accessToken)
  sensitiveValues.add(vendor.refreshToken)
  vendor.directClient = authClient
  report(`Connexion du vendeur ${vendor.label}`, true)
}

async function bootstrapVendor(vendor) {
  let response
  try {
    response = await fetch(`${LOCAL_SERVER}/api/auth/vendor-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        access_token: vendor.accessToken,
        refresh_token: vendor.refreshToken,
      }),
      redirect: 'manual',
    })
  } catch {
    throw safeError(`serveur local ${LOCAL_SERVER} injoignable`)
  }
  updateCookieJar(vendor.cookies, response.headers)
  if (!response.ok || vendor.cookies.size === 0) {
    throw safeError(`ouverture de session vendeur ${vendor.label} refusée (HTTP ${response.status})`)
  }

  let responseBody
  try {
    responseBody = await readJson(response)
  } catch {
    throw safeError(`réponse de session vendeur ${vendor.label} invalide`)
  }
  if (responseBody.success !== true) {
    throw safeError(`session vendeur ${vendor.label} non confirmée`)
  }
  report(`Session vendeur ${vendor.label}`, true)
}

async function checkPartnerConfiguration(vendor, serviceClient, projectId) {
  if (!UUID_PATTERN.test(vendor.partnerId)) {
    throw safeError(`identifiant du partenaire ${vendor.label} invalide (UUID attendu)`)
  }

  let result
  try {
    result = await serviceClient
      .from('partners')
      .select('id, user_id, name, active, auto_publish, commission_rate')
      .eq('id', vendor.partnerId)
      .maybeSingle()
  } catch (error) {
    throw safeError(`requête partenaire ${vendor.label} échouée (code Supabase : ${safeSupabaseCode(error)})`)
  }
  const { data: partner, error } = result
  if (error) {
    throw safeError(`requête partenaire ${vendor.label} échouée (code Supabase : ${safeSupabaseCode(error)})`)
  }
  if (!partner) {
    throw safeError(
      `aucune fiche pour le partenaire ${vendor.label} (id: ${vendor.partnerId.slice(0, 8)}, projet: ${projectId})`,
    )
  }
  const invalidConditions = []
  if (!partner.active) invalidConditions.push('actif')
  if (typeof partner.name !== 'string' || !partner.name.startsWith('TEST')) {
    invalidConditions.push('nom commençant par TEST')
  }
  if (partner.auto_publish !== false) invalidConditions.push('auto_publish = false')
  if (invalidConditions.length > 0) {
    throw safeError(
      `partenaire ${vendor.label} invalide : condition(s) non satisfaite(s) : ${invalidConditions.join(', ')}`,
    )
  }
  vendor.partnerUserId = partner.user_id
  vendor.partnerSnapshot = {
    user_id: partner.user_id,
    commission_rate: partner.commission_rate,
    auto_publish: partner.auto_publish,
  }
}

async function checkLocalServer() {
  let response
  try {
    response = await fetch(`${LOCAL_SERVER}/api/vendeur/products`, {
      method: 'GET',
      redirect: 'manual',
    })
  } catch {
    throw safeError(`serveur local ${LOCAL_SERVER} injoignable`)
  }
  if (![401, 403].includes(response.status)) {
    throw safeError(`serveur local joignable, mais réponse inattendue (HTTP ${response.status})`)
  }
}

async function createDraft(vendor, name) {
  const response = await vendorRequest(vendor, '/api/vendeur/products', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(draftPayload(name)),
  })
  assertStatus(`Création brouillon ${vendor.label}`, response, [201])
  if (response.status !== 201) throw new Error(`Création du brouillon ${vendor.label} impossible.`)

  const body = await readJson(response)
  const product = body.product
  if (!product || !UUID_PATTERN.test(product.id)) {
    throw safeError(`serveur local : identifiant produit invalide pour ${vendor.label}`)
  }
  const safeDefaults = product.partner_id === undefined
    && product.status === 'draft'
    && product.active === false
    && product.origin === undefined
  report(
    `Nouveau produit ${vendor.label} forcé en brouillon inactif`,
    safeDefaults,
    safeDefaults ? '' : 'valeurs non conformes',
  )
  return product
}

function hasReturnedRows(data) {
  if (Array.isArray(data)) return data.length > 0
  return data !== null && data !== undefined
}

async function expectDirectWriteDenied(label, operation, verifyNoEffect) {
  let result
  try {
    result = await operation()
  } catch {
    report(label, false, 'requête interrompue')
    return
  }

  const deniedByResponse = Boolean(result?.error) || !hasReturnedRows(result?.data)
  let noEffect = false
  try {
    noEffect = await verifyNoEffect()
  } catch {
    report(label, false, 'vérification du résultat impossible')
    return
  }
  report(label, deniedByResponse && noEffect)
}

async function serviceRowExists(client, table, column, value) {
  const { data, error } = await client
    .from(table)
    .select(column)
    .eq(column, value)
    .maybeSingle()
  if (error) throw safeError(`vérification de la ligne de test dans ${table} impossible`)
  return Boolean(data)
}

async function prepareDirectAccessFixtures(serviceClient, product, runId) {
  const { data: definitions, error: definitionsError } = await serviceClient
    .from('product_attribute_definitions')
    .select('attribute_key')
    .eq('enabled', true)
    .limit(2)
  if (definitionsError || !definitions || definitions.length < 2) {
    throw safeError('deux attributs actifs sont nécessaires pour préparer les tests directs')
  }

  const fixture = {
    productId: product.id,
    image: null,
    attributeKey: definitions[0].attribute_key,
    insertAttributeKey: definitions[1].attribute_key,
    variantValues: { test_fixture: runId },
    storagePath: `${product.id}/${runId}-remove-fixture.png`,
    uploadPath: `${product.id}/${runId}-direct-upload.png`,
  }
  directStoragePaths.add(fixture.storagePath)
  directStoragePaths.add(fixture.uploadPath)

  const { data: image, error: imageError } = await serviceClient
    .from('product_images')
    .insert({
      product_id: product.id,
      image_url: `https://example.invalid/${runId}-fixture.png`,
      storage_path: fixture.storagePath,
      display_order: 8700,
    })
    .select('id, image_url, storage_path, display_order')
    .single()
  if (imageError || !image) throw safeError('préparation de la photo de test impossible')
  fixture.image = image

  const { data: attribute, error: attributeError } = await serviceClient
    .from('product_attributes')
    .insert({
      product_id: product.id,
      attribute_key: fixture.attributeKey,
      attribute_values: ['TEST-FIXTURE'],
      sort_order: 8700,
    })
    .select('product_id, attribute_key, attribute_values, sort_order')
    .single()
  if (attributeError || !attribute) throw safeError('préparation de l’attribut de test impossible')
  fixture.attribute = attribute

  const { data: variant, error: variantError } = await serviceClient
    .from('product_variants')
    .insert({
      product_id: product.id,
      attribute_values: fixture.variantValues,
      stock: 0,
      price_adjustment: 0,
      active: false,
    })
    .select('id, product_id, attribute_values, stock, price_adjustment, active')
    .single()
  if (variantError || !variant) throw safeError('préparation de la variante de test impossible')
  fixture.variant = variant

  const { error: storageError } = await serviceClient.storage
    .from('products')
    .upload(fixture.storagePath, Buffer.from('TEST'), {
      contentType: 'image/png',
      upsert: false,
    })
  if (storageError) throw safeError('préparation du fichier de test dans products impossible')
  return fixture
}

async function testDirectProductImageAccess(client, serviceClient, product, image) {
  const insertPath = `${product.id}/${randomUUID()}-direct-image.png`
  await expectDirectWriteDenied(
    'Accès direct A : INSERT product_images refusé',
    () => client.from('product_images').insert({
      product_id: product.id,
      image_url: `https://example.invalid/${randomUUID()}.png`,
      storage_path: insertPath,
      display_order: 8701,
    }).select('id'),
    async () => !(await serviceRowExists(serviceClient, 'product_images', 'storage_path', insertPath)),
  )

  await expectDirectWriteDenied(
    'Accès direct A : UPDATE product_images refusé',
    () => client.from('product_images').update({
      image_url: 'https://example.invalid/changed.png',
    }).eq('id', image.id).select('id'),
    async () => {
      const { data, error } = await serviceClient
        .from('product_images')
        .select('image_url')
        .eq('id', image.id)
        .maybeSingle()
      if (error) throw safeError('vérification de la photo de test impossible')
      if (data?.image_url === image.image_url) return true
      if (data) {
        const { error: restoreError } = await serviceClient
          .from('product_images')
          .update({ image_url: image.image_url })
          .eq('id', image.id)
        if (restoreError) throw safeError('restauration de la photo de test impossible')
      }
      return false
    },
  )

  await expectDirectWriteDenied(
    'Accès direct A : DELETE product_images refusé',
    () => client.from('product_images').delete().eq('id', image.id).select('id'),
    () => serviceRowExists(serviceClient, 'product_images', 'id', image.id),
  )
}

async function testDirectAttributeAccess(client, serviceClient, product, fixtures) {
  const insertKey = fixtures.insertAttributeKey
  await expectDirectWriteDenied(
    'Accès direct A : INSERT product_attributes refusé',
    () => client.from('product_attributes').insert({
      product_id: product.id,
      attribute_key: insertKey,
      attribute_values: ['DIRECT-INSERT'],
      sort_order: 8701,
    }).select('product_id'),
    async () => {
      const { data, error } = await serviceClient
        .from('product_attributes')
        .select('product_id')
        .eq('product_id', product.id)
        .eq('attribute_key', insertKey)
        .maybeSingle()
      if (error) throw safeError('vérification de l’attribut de test impossible')
      return !data
    },
  )

  const originalValues = fixtures.attribute.attribute_values
  await expectDirectWriteDenied(
    'Accès direct A : UPDATE product_attributes refusé',
    () => client.from('product_attributes').update({
      attribute_values: ['DIRECT-UPDATE'],
    }).eq('product_id', product.id).eq('attribute_key', fixtures.attributeKey).select('product_id'),
    async () => {
      const { data, error } = await serviceClient
        .from('product_attributes')
        .select('attribute_values')
        .eq('product_id', product.id)
        .eq('attribute_key', fixtures.attributeKey)
        .maybeSingle()
      if (error) throw safeError('vérification de l’attribut de test impossible')
      const unchanged = data?.attribute_values?.length === originalValues.length
        && data.attribute_values.every((value, index) => value === originalValues[index])
      if (!unchanged && data) {
        const { error: restoreError } = await serviceClient
          .from('product_attributes')
          .update({ attribute_values: originalValues })
          .eq('product_id', product.id)
          .eq('attribute_key', fixtures.attributeKey)
        if (restoreError) throw safeError('restauration de l’attribut de test impossible')
      }
      return Boolean(unchanged)
    },
  )

  await expectDirectWriteDenied(
    'Accès direct A : DELETE product_attributes refusé',
    () => client.from('product_attributes').delete()
      .eq('product_id', product.id)
      .eq('attribute_key', fixtures.attributeKey)
      .select('product_id'),
    async () => {
      const { data, error } = await serviceClient
        .from('product_attributes')
        .select('product_id')
        .eq('product_id', product.id)
        .eq('attribute_key', fixtures.attributeKey)
        .maybeSingle()
      if (error) throw safeError('vérification de l’attribut de test impossible')
      return Boolean(data)
    },
  )
}

async function testDirectVariantAccess(client, serviceClient, product, fixtures) {
  const insertValues = { test_direct_insert: randomUUID() }
  await expectDirectWriteDenied(
    'Accès direct A : INSERT product_variants refusé',
    () => client.from('product_variants').insert({
      product_id: product.id,
      attribute_values: insertValues,
      stock: 0,
      price_adjustment: 0,
      active: false,
    }).select('id'),
    async () => {
      const { data, error } = await serviceClient
        .from('product_variants')
        .select('id')
        .eq('product_id', product.id)
        .contains('attribute_values', insertValues)
        .maybeSingle()
      if (error) throw safeError('vérification de la variante de test impossible')
      return !data
    },
  )

  await expectDirectWriteDenied(
    'Accès direct A : UPDATE product_variants refusé',
    () => client.from('product_variants').update({ stock: 1 })
      .eq('id', fixtures.variant.id)
      .select('id'),
    async () => {
      const { data, error } = await serviceClient
        .from('product_variants')
        .select('stock')
        .eq('id', fixtures.variant.id)
        .maybeSingle()
      if (error) throw safeError('vérification de la variante de test impossible')
      const unchanged = data?.stock === fixtures.variant.stock
      if (!unchanged && data) {
        const { error: restoreError } = await serviceClient
          .from('product_variants')
          .update({ stock: fixtures.variant.stock })
          .eq('id', fixtures.variant.id)
        if (restoreError) throw safeError('restauration de la variante de test impossible')
      }
      return Boolean(unchanged)
    },
  )

  await expectDirectWriteDenied(
    'Accès direct A : DELETE product_variants refusé',
    () => client.from('product_variants').delete().eq('id', fixtures.variant.id).select('id'),
    () => serviceRowExists(serviceClient, 'product_variants', 'id', fixtures.variant.id),
  )
}

async function testDirectPartnerAccess(client, serviceClient, vendor) {
  const fields = [
    ['commission_rate', Number(vendor.partnerSnapshot.commission_rate) === 0 ? 1 : 0],
    ['user_id', null],
    ['auto_publish', true],
  ]
  for (const [field, attemptedValue] of fields) {
    await expectDirectWriteDenied(
      `Accès direct A : UPDATE partners.${field} refusé`,
      () => client.from('partners').update({ [field]: attemptedValue })
        .eq('id', vendor.partnerId)
        .select('id'),
      async () => {
        const { data, error } = await serviceClient
          .from('partners')
          .select(field)
          .eq('id', vendor.partnerId)
          .maybeSingle()
        if (error) throw safeError('vérification de la fiche partenaire de test impossible')
        const originalValue = vendor.partnerSnapshot[field]
        const unchanged = data && (field === 'commission_rate'
          ? Number(data[field]) === Number(originalValue)
          : data[field] === originalValue)
        if (!unchanged && data) {
          const { error: restoreError } = await serviceClient
            .from('partners')
            .update({ [field]: originalValue })
            .eq('id', vendor.partnerId)
          if (restoreError) throw safeError('restauration de la fiche partenaire de test impossible')
        }
        return Boolean(unchanged)
      },
    )
  }
}

async function testDirectOrderAccess(client, vendor) {
  const attempts = [
    ['partner_payout_status', 'to_pay'],
    ['delivery_confirmed_at', new Date().toISOString()],
    ['partner_commission_rate', 10],
  ]
  for (const [field, value] of attempts) {
    const nonexistentOrderId = randomUUID()
    await expectDirectWriteDenied(
      `Accès direct A : UPDATE orders.${field} refusé (UUID de test inexistant)`,
      () => client.from('orders').update({ [field]: value })
        .eq('id', nonexistentOrderId)
        .eq('partner_id', vendor.partnerId)
        .select('id'),
      async () => true,
    )
  }
}

async function testVendorOrdersAndPayouts(serviceClient, vendorA, vendorB, productA, productB, runId) {
  currentStage = 'préparation des commandes vendeurs de test'
  testOrderCodePrefix = `TEST-ORD-${runId.slice(0, 12)}`
  const originalCommissionRate = Number(vendorA.partnerSnapshot.commission_rate)
  partnerCommissionRestorePending = {
    partnerId: vendorA.partnerId,
    userId: vendorA.partnerUserId,
    commissionRate: originalCommissionRate,
  }

  const { data: updatedPartner, error: commissionError } = await serviceClient
    .from('partners')
    .update({ commission_rate: 10 })
    .eq('id', vendorA.partnerId)
    .eq('user_id', vendorA.partnerUserId)
    .select('id')
    .maybeSingle()
  if (commissionError || !updatedPartner) throw safeError('préparation de la commission de test impossible')

  for (const [vendor, product] of [[vendorA, productA], [vendorB, productB]]) {
    const { data, error } = await serviceClient
      .from('products')
      .update({ status: 'published', active: true })
      .eq('id', product.id)
      .eq('partner_id', vendor.partnerId)
      .select('id')
      .maybeSingle()
    if (error || !data) throw safeError(`préparation du produit TEST du vendeur ${vendor.label} impossible`)
  }

  async function createOrder(vendor, product, suffix, status) {
    const { data, error } = await serviceClient
      .from('orders')
      .insert({
        user_id: vendor.partnerUserId,
        product_id: product.id,
        quantity: 1,
        total_price: 12345,
        status,
        jalims_code: `${testOrderCodePrefix}-${suffix}`,
        delivery_region: 'Dakar',
        delivery_neighborhood: 'TEST Quartier',
        partner_marked_delivered_at: new Date().toISOString(),
        partner_payout_due_at: new Date().toISOString(),
        partner_payout_reference: 'TEST-FORGED',
        partner_payout_status: 'to_pay',
        partner_paid_at: new Date().toISOString(),
        delivery_confirmed_at: new Date().toISOString(),
      })
      .select('id, partner_id, partner_commission_rate, partner_marked_delivered_at, partner_payout_due_at, partner_payout_reference, partner_payout_status, partner_paid_at, delivery_confirmed_at, partner_notified_at')
      .single()
    if (error || !data) throw safeError(`création de la commande TEST ${suffix} impossible`)
    return data
  }

  const orderA = await createOrder(vendorA, productA, 'A-PAID', 'payé')
  const orderB = await createOrder(vendorB, productB, 'B-PAID', 'payé')
  const orderUnpaid = await createOrder(vendorA, productA, 'A-UNPAID', 'pending_payment')

  const insertedFieldsReset = [
    orderA.partner_marked_delivered_at,
    orderA.partner_payout_due_at,
    orderA.partner_payout_reference,
    orderA.partner_payout_status,
    orderA.partner_paid_at,
    orderA.delivery_confirmed_at,
  ].every((value) => value === null)
  report('Le déclencheur annule les champs vendeur fournis à l’insertion', insertedFieldsReset)
  report('Aucune notification partenaire n’est créée à l’insertion', orderA.partner_notified_at === null)

  const { data: messages, error: messagesError } = await serviceClient
    .from('order_messages')
    .select('id')
    .in('order_id', [orderA.id, orderB.id, orderUnpaid.id])
  if (messagesError) throw safeError('vérification des messages des commandes TEST impossible')
  report('Aucun e-mail ou WhatsApp automatique n’est créé pour les commandes TEST', (messages ?? []).length === 0)

  currentStage = 'validation des calculs de reversement'
  const { data: financialRow, error: financialError } = await serviceClient
    .from('partner_order_financials')
    .select('order_id, gross_fcfa, partner_commission_rate, commission_fcfa, net_fcfa')
    .eq('order_id', orderA.id)
    .maybeSingle()
  if (financialError || !financialRow) throw safeError('lecture du calcul financier de test impossible')
  report(
    'Calcul vendeur : 12 345 FCFA à 10 % donne 1 235 FCFA de commission et 11 110 FCFA net',
    Number(financialRow.gross_fcfa) === 12345
      && Number(financialRow.partner_commission_rate) === 10
      && Number(financialRow.commission_fcfa) === 1235
      && Number(financialRow.net_fcfa) === 11110,
  )

  currentStage = 'validation de l’échéance en jours ouvrables'
  const { data: dueDate, error: dueDateError } = await serviceClient.rpc('add_senegal_business_days', {
    p_from: '2026-11-27T14:00:00.000Z',
    p_business_days: 3,
  })
  report(
    'Échéance : vendredi 14 h donne mercredi 23 h 59 à Dakar',
    !dueDateError
      && typeof dueDate === 'string'
      && Date.parse(dueDate) === Date.parse('2026-12-02T23:59:59.000Z'),
  )

  currentStage = 'vérification de la liste des commandes vendeur'
  const listResponse = await vendorRequest(vendorA, '/api/vendeur/orders?period=all', {
    method: 'GET',
    testName: 'Le vendeur A charge ses commandes payées',
  })
  assertStatus('Le vendeur A charge ses commandes payées', listResponse, [200])
  if (listResponse.status !== 200) throw safeError('la liste des commandes vendeur est indisponible')
  const listBody = await readJson(listResponse)
  const visibleOrders = Array.isArray(listBody.orders) ? listBody.orders : []
  const visibleOrderA = visibleOrders.find((order) => order.order_id === orderA.id)
  report('A voit sa commande payée avec les coordonnées utiles', Boolean(
    visibleOrderA
      && typeof visibleOrderA.customer_name === 'string'
      && typeof visibleOrderA.customer_phone === 'string'
      && visibleOrderA.delivery_region === 'Dakar'
      && visibleOrderA.delivery_neighborhood === 'TEST Quartier',
  ))
  report('A ne voit ni la commande payée de B ni sa commande non payée', !visibleOrders.some(
    (order) => order.order_id === orderB.id || order.order_id === orderUnpaid.id,
  ))
  report('Le détail vendeur ne révèle pas l’identifiant du compte client', Boolean(
    visibleOrderA && !Object.hasOwn(visibleOrderA, 'user_id'),
  ))

  currentStage = 'marquage de livraison vendeur et double clic'
  const markAResponse = await vendorRequest(vendorA, `/api/vendeur/orders/${orderA.id}/delivered`, {
    method: 'POST',
    testName: 'A marque sa commande payée comme livrée',
  })
  assertStatus('A marque sa commande payée comme livrée', markAResponse, [200])

  const { data: markedOrder, error: markedError } = await serviceClient
    .from('orders')
    .select('partner_marked_delivered_at, delivery_confirmed_at, partner_payout_status')
    .eq('id', orderA.id)
    .maybeSingle()
  if (markedError || !markedOrder) throw safeError('vérification du marquage de livraison impossible')
  report(
    'Le vendeur ne confirme pas lui-même la livraison ni le reversement',
    Boolean(markedOrder.partner_marked_delivered_at)
      && markedOrder.delivery_confirmed_at === null
      && markedOrder.partner_payout_status === null,
  )

  const duplicateMarkResponse = await vendorRequest(vendorA, `/api/vendeur/orders/${orderA.id}/delivered`, {
    method: 'POST',
    testName: 'Double clic sur le marquage de livraison',
  })
  assertStatus('Double clic sur le marquage de livraison sans effet', duplicateMarkResponse, [200])
  const { data: afterDuplicate, error: afterDuplicateError } = await serviceClient
    .from('orders')
    .select('partner_marked_delivered_at, delivery_confirmed_at, partner_payout_status')
    .eq('id', orderA.id)
    .maybeSingle()
  if (afterDuplicateError || !afterDuplicate) throw safeError('vérification du double clic impossible')
  report(
    'Le double clic conserve la date et ne touche pas aux champs admin',
    afterDuplicate.partner_marked_delivered_at === markedOrder.partner_marked_delivered_at
      && afterDuplicate.delivery_confirmed_at === null
      && afterDuplicate.partner_payout_status === null,
  )

  const markBResponse = await vendorRequest(vendorA, `/api/vendeur/orders/${orderB.id}/delivered`, {
    method: 'POST',
    testName: 'A ne marque pas la commande de B',
  })
  assertStatus('A ne marque pas la commande de B', markBResponse, [404])
  const markUnpaidResponse = await vendorRequest(vendorA, `/api/vendeur/orders/${orderUnpaid.id}/delivered`, {
    method: 'POST',
    testName: 'A ne marque pas une commande non payée',
  })
  assertStatus('A ne marque pas une commande non payée', markUnpaidResponse, [409])

  currentStage = 'vérification des protections des RPC et routes admin'
  const rpcAttempts = [
    ['RPC mark_partner_order_delivered interdit au vendeur', () => vendorA.directClient.rpc('mark_partner_order_delivered', {
      p_order_id: orderA.id,
      p_partner_id: vendorA.partnerId,
    })],
    ['RPC admin_confirm_partner_delivery interdit au vendeur', () => vendorA.directClient.rpc('admin_confirm_partner_delivery', {
      p_order_id: orderA.id,
      p_actor_user_id: vendorA.userId,
    })],
    ['RPC admin_mark_partner_orders_paid interdit au vendeur', () => vendorA.directClient.rpc('admin_mark_partner_orders_paid', {
      p_partner_id: vendorA.partnerId,
      p_order_ids: [orderA.id],
      p_actor_user_id: vendorA.userId,
      p_payment_reference: 'TEST',
    })],
    ['RPC admin_correct_partner_paid_order interdit au vendeur', () => vendorA.directClient.rpc('admin_correct_partner_paid_order', {
      p_order_id: orderA.id,
      p_actor_user_id: vendorA.userId,
      p_reason: 'TEST',
    })],
    ['RPC add_senegal_business_days interdit au vendeur', () => vendorA.directClient.rpc('add_senegal_business_days', {
      p_from: '2026-11-27T14:00:00.000Z',
      p_business_days: 3,
    })],
  ]
  for (const [label, attempt] of rpcAttempts) {
    try {
      const { error } = await attempt()
      report(label, Boolean(error) && error.code === '42501', error ? `code ${safeSupabaseCode(error)}` : 'appel autorisé')
    } catch {
      report(label, false, 'requête interrompue')
    }
  }

  try {
    const { data, error } = await vendorA.directClient
      .from('partner_order_financials')
      .select('order_id')
      .eq('order_id', orderA.id)
    report(
      'Accès direct A : vue financière réservée au service_role',
      Boolean(error) || !data?.length,
      error ? `code ${safeSupabaseCode(error)}` : '',
    )
  } catch {
    report('Accès direct A : vue financière réservée au service_role', false, 'requête interrompue')
  }

  const adminHeaders = { Authorization: `Bearer ${vendorA.accessToken}` }
  const adminRouteChecks = [
    ['A ne consulte pas les livraisons admin', '/api/admin/vendor-deliveries', { method: 'GET' }, [403]],
    ['A ne consulte pas les reversements admin', '/api/admin/vendor-payouts', { method: 'GET' }, [403]],
    ['A ne confirme pas une livraison via la route admin', `/api/admin/vendor-deliveries/${orderA.id}/confirm`, { method: 'POST' }, [403]],
    ['A ne corrige pas un marquage payé via la route admin', '/api/admin/vendor-payouts/correct', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: orderA.id, reason: 'TEST' }),
    }, [403]],
    ['A ne marque pas un reversement payé via la route admin', '/api/admin/vendor-payouts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ partnerId: vendorA.partnerId, orderIds: [orderA.id], paymentReference: 'TEST' }),
    }, [403]],
  ]
  for (const [label, route, options, allowedStatuses] of adminRouteChecks) {
    const response = await vendorRequest(vendorA, route, {
      ...options,
      headers: { ...adminHeaders, ...options.headers },
      testName: label,
    })
    assertStatus(label, response, allowedStatuses)
  }

  currentStage = 'restauration de la commission TEST'
  await restorePartnerCommission(serviceClient, partnerCommissionRestorePending)
  partnerCommissionRestorePending = null
}

async function testDirectStorageAccess(client, serviceClient, product, fixtures) {
  const uploadFileName = fixtures.uploadPath.split('/').pop()
  await expectDirectWriteDenied(
    'Accès direct A : upload dans le bucket products refusé',
    () => client.storage.from('products').upload(
      fixtures.uploadPath,
      Buffer.from('TEST'),
      { contentType: 'image/png', upsert: false },
    ),
    async () => {
      const { data, error } = await serviceClient.storage
        .from('products')
        .list(product.id, { search: uploadFileName })
      if (error) throw safeError('vérification de l’upload de test impossible')
      const exists = data?.some((file) => file.name === uploadFileName) ?? false
      if (exists) {
        await serviceClient.storage.from('products').remove([fixtures.uploadPath])
      }
      return !exists
    },
  )

  const removeFileName = fixtures.storagePath.split('/').pop()
  await expectDirectWriteDenied(
    'Accès direct A : remove dans le bucket products refusé',
    () => client.storage.from('products').remove([fixtures.storagePath]),
    async () => {
      const { data, error } = await serviceClient.storage
        .from('products')
        .list(product.id, { search: removeFileName })
      if (error) throw safeError('vérification du fichier de test impossible')
      return data?.some((file) => file.name === removeFileName) ?? false
    },
  )
}

async function runDirectSupabaseAccessTests(serviceClient, vendorA, productA, productB, fixtures) {
  const client = vendorA.directClient
  const productPrefix = testProductPrefix

  const publishRpc = await client.rpc('admin_publish_vendor_product', {
    p_product_id: productA.id,
    p_actor_user_id: vendorA.userId,
  })
  report(
    'Accès direct A : RPC de publication réservé au serveur',
    Boolean(publishRpc.error) && publishRpc.error.code === '42501',
    publishRpc.error ? `code ${safeSupabaseCode(publishRpc.error)}` : 'appel autorisé',
  )

  const rejectRpc = await client.rpc('admin_reject_vendor_product', {
    p_product_id: productA.id,
    p_actor_user_id: vendorA.userId,
    p_reason: 'Tentative de test vendeur',
  })
  report(
    'Accès direct A : RPC de refus réservé au serveur',
    Boolean(rejectRpc.error) && rejectRpc.error.code === '42501',
    rejectRpc.error ? `code ${safeSupabaseCode(rejectRpc.error)}` : 'appel autorisé',
  )

  let partnerRead
  try {
    partnerRead = await client.from('partners').select('id').eq('id', vendorA.partnerId).maybeSingle()
    report('Accès direct A : lecture de partners refusée ou vide', Boolean(partnerRead.error) || !partnerRead.data)
  } catch {
    report('Accès direct A : lecture de partners refusée ou vide', false, 'requête interrompue')
  }

  let productBRead
  try {
    productBRead = await client.from('products').select('id').eq('id', productB.id).maybeSingle()
    report('Accès direct A : brouillon de B illisible', Boolean(productBRead.error) || !productBRead.data)
  } catch {
    report('Accès direct A : brouillon de B illisible', false, 'requête interrompue')
  }

  const productInsertName = `${productPrefix}-direct-insert-A`
  await expectDirectWriteDenied(
    'Accès direct A : INSERT products refusé',
    () => client.from('products').insert({
      name: productInsertName,
      description: 'Produit de test direct, nettoyage automatique.',
      price: 1000,
      category: null,
      moq: 1,
      stock_status: 'available',
      active: true,
      featured: false,
      origin: 'local',
      partner_id: vendorA.partnerId,
      status: 'published',
    }).select('id'),
    async () => {
      const { data, error } = await serviceClient
        .from('products')
        .select('id')
        .eq('name', productInsertName)
        .eq('partner_id', vendorA.partnerId)
        .maybeSingle()
      if (error) throw safeError('vérification du produit inséré directement impossible')
      if (!data) return true
      const { error: deleteError } = await serviceClient
        .from('products')
        .delete()
        .eq('id', data.id)
        .eq('partner_id', vendorA.partnerId)
      if (deleteError) throw safeError('suppression immédiate du produit inséré directement impossible')
      return false
    },
  )

  const { data: productBeforeUpdate, error: productReadError } = await serviceClient
    .from('products')
    .select('id, name, status, active')
    .eq('id', productA.id)
    .eq('partner_id', vendorA.partnerId)
    .single()
  if (productReadError || !productBeforeUpdate) throw safeError('état du produit A de test illisible')
  await expectDirectWriteDenied(
    'Accès direct A : UPDATE products vers published/active refusé',
    () => client.from('products').update({
      name: `${productPrefix}-direct-update-A`,
      status: 'published',
      active: true,
    }).eq('id', productA.id).select('id'),
    async () => {
      const { data, error } = await serviceClient
        .from('products')
        .select('id, name, status, active')
        .eq('id', productA.id)
        .eq('partner_id', vendorA.partnerId)
        .maybeSingle()
      if (error) throw safeError('vérification du produit A après UPDATE impossible')
      const unchanged = data
        && data.name === productBeforeUpdate.name
        && data.status === productBeforeUpdate.status
        && data.active === productBeforeUpdate.active
      if (!unchanged && data) {
        const { error: restoreError } = await serviceClient
          .from('products')
          .update({
            name: productBeforeUpdate.name,
            status: productBeforeUpdate.status,
            active: productBeforeUpdate.active,
          })
          .eq('id', productA.id)
          .eq('partner_id', vendorA.partnerId)
        if (restoreError) throw safeError('restauration du produit A de test impossible')
      }
      return Boolean(unchanged)
    },
  )

  await testDirectProductImageAccess(client, serviceClient, productA, fixtures.image)
  await testDirectAttributeAccess(client, serviceClient, productA, fixtures)
  await testDirectVariantAccess(client, serviceClient, productA, fixtures)
  await testDirectPartnerAccess(client, serviceClient, vendorA)
  await testDirectOrderAccess(client, vendorA)
  await testDirectStorageAccess(client, serviceClient, productA, fixtures)
}

async function testVendorStockConfirmation(serviceClient, vendorA, productA, productB) {
  currentStage = 'confirmation du stock vendeur'
  const staleTimestamp = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString()
  const { data: agedProduct, error: agingError } = await serviceClient
    .from('products')
    .update({ stock_updated_at: staleTimestamp })
    .eq('id', productA.id)
    .eq('partner_id', vendorA.partnerId)
    .select('id, status')
    .maybeSingle()
  if (agingError || !agedProduct) throw safeError('préparation de la date de stock vendeur impossible')

  const ownResponse = await vendorRequest(
    vendorA,
    `/api/vendeur/products/${productA.id}/confirm-stock`,
    { method: 'POST', testName: 'Le vendeur A confirme le stock de son produit' },
  )
  assertStatus('Le vendeur A confirme le stock de son produit', ownResponse, [200])

  const { data: confirmedProduct, error: confirmationReadError } = await serviceClient
    .from('products')
    .select('status, stock_updated_at')
    .eq('id', productA.id)
    .eq('partner_id', vendorA.partnerId)
    .maybeSingle()
  if (confirmationReadError || !confirmedProduct) {
    throw safeError('vérification de la confirmation du stock impossible')
  }
  report(
    'La confirmation actualise la date sans changer le statut',
    confirmedProduct.status === agedProduct.status
      && Date.parse(confirmedProduct.stock_updated_at) > Date.parse(staleTimestamp),
  )

  const foreignResponse = await vendorRequest(
    vendorA,
    `/api/vendeur/products/${productB.id}/confirm-stock`,
    { method: 'POST', testName: 'Le vendeur A ne confirme pas le stock du produit B' },
  )
  assertStatus('Le vendeur A ne confirme pas le stock du produit B', foreignResponse, [404])
}

async function requestPhotoUploadTicket(vendor, productId, options) {
  const response = await vendorRequest(vendor, `/api/vendeur/products/${productId}/images/upload-ticket`, {
    method: 'POST',
    testName: 'Création du ticket photo',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  })
  const body = response.headers.get('content-type')?.includes('application/json')
    ? await readJson(response)
    : null
  if (response.ok && typeof body?.storagePath === 'string') directStoragePaths.add(body.storagePath)
  return { response, body }
}

async function uploadTestPhoto(vendor, productId, uploadTicket, storagePath, bytes, contentType = 'image/png') {
  return vendorRequest(vendor, `/api/vendeur/products/${productId}/images`, {
    method: 'POST',
    testName: 'Envoi et enregistrement de la photo',
    headers: {
      'Content-Type': contentType,
      'X-Vendor-Upload-Ticket': uploadTicket,
      'X-Vendor-Storage-Path': storagePath,
    },
    body: bytes,
  })
}

async function uploadValidTestPhoto(vendor, productId, index) {
  const bytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0yQAAAAASUVORK5CYII=',
    'base64',
  )
  const { response: ticketResponse, body: ticketBody } = await requestPhotoUploadTicket(vendor, productId, {
    fileName: `TEST-photo-${index}.png`,
    contentType: 'image/png',
    size: bytes.length,
  })
  assertStatus(`Préparation photo ${index}`, ticketResponse, [200])
  if (ticketResponse.status !== 200 || typeof ticketBody?.uploadTicket !== 'string') {
    throw safeError(`préparation de la photo ${index} impossible`)
  }

  const uploadResponse = await uploadTestPhoto(
    vendor,
    productId,
    ticketBody.uploadTicket,
    ticketBody.storagePath,
    bytes,
  )
  assertStatus(`Envoi et enregistrement photo ${index}`, uploadResponse, [200])
  const uploadBody = uploadResponse.ok ? await readJson(uploadResponse) : null
  return {
    response: uploadResponse,
    body: uploadBody,
    uploadTicket: ticketBody.uploadTicket,
    storagePath: ticketBody.storagePath,
    bytes,
  }
}

async function testVendorProductPhotos(serviceClient, vendorA, vendorB, productA, productB, fixtures) {
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0yQAAAAASUVORK5CYII=',
    'base64',
  )
  const { data: category, error: categoryError } = await serviceClient
    .from('categories')
    .select('name')
    .limit(1)
    .maybeSingle()
  if (categoryError || !category) throw safeError('catégorie de test introuvable pour la validation photo')

  const categoryResponse = await vendorRequest(vendorA, `/api/vendeur/products/${productA.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ category: category.name }),
  })
  assertStatus('Préparation des champs obligatoires du produit A', categoryResponse, [200])

  const deleteFixtureResponse = await vendorRequest(
    vendorA,
    `/api/vendeur/products/${productA.id}/images/${fixtures.image.id}`,
    { method: 'DELETE' },
  )
  assertStatus('Suppression photo du brouillon et du fichier', deleteFixtureResponse, [200])
  if (deleteFixtureResponse.ok) {
    const deletedBody = await readJson(deleteFixtureResponse)
    report(
      'La suppression synchronise la photo principale',
      deletedBody.product?.image_url === null && deletedBody.images?.length === 0,
    )
    const storageFolder = fixtures.image.storage_path.split('/')[0]
    const storageFileName = fixtures.image.storage_path.split('/').pop()
    const { data: files, error: fileCheckError } = await serviceClient.storage
      .from('products')
      .list(storageFolder, { search: storageFileName, limit: 100 })
    const fileStillExists = files?.some((file) => (
      file.name === fixtures.image.storage_path
      || `${storageFolder}/${file.name}` === fixtures.image.storage_path
    )) ?? false
    report('Le fichier Storage de la photo supprimée est absent', !fileCheckError && !fileStillExists)
  }

  const submitBeforePhotos = await vendorRequest(vendorA, `/api/vendeur/products/${productA.id}/submit`, {
    method: 'POST',
  })
  assertStatus('Envoi en validation avec moins de 3 photos refusé', submitBeforePhotos, [400])

  const crossPartnerTicket = await requestPhotoUploadTicket(vendorA, productB.id, {
    fileName: 'TEST-cross-partner.png',
    contentType: 'image/png',
    size: pngBytes.length,
  })
  assertStatus('A ne peut pas obtenir de lien photo pour le produit de B', crossPartnerTicket.response, [404])
  const bOwnedTicket = await requestPhotoUploadTicket(vendorB, productB.id, {
    fileName: 'TEST-partner-bound.png',
    contentType: 'image/png',
    size: pngBytes.length,
  })
  assertStatus('B obtient un ticket pour son produit', bOwnedTicket.response, [200])
  if (bOwnedTicket.response.status === 200) {
    const stolenTicketAttempt = await uploadTestPhoto(
      vendorA,
      productB.id,
      bOwnedTicket.body.uploadTicket,
      bOwnedTicket.body.storagePath,
      pngBytes,
    )
    assertStatus('Le ticket de B est inutilisable avec la session de A', stolenTicketAttempt, [400])
  }

  const productLimit = await createDraft(vendorA, `${testProductPrefix}-photos-limit-A`)
  const limitTicket = await requestPhotoUploadTicket(vendorA, productLimit.id, {
    fileName: 'TEST-other-product.png',
    contentType: 'image/png',
    size: pngBytes.length,
  })
  assertStatus('Lien de préparation pour un second produit A', limitTicket.response, [200])
  if (limitTicket.response.status !== 200 || typeof limitTicket.body?.uploadTicket !== 'string') {
    throw safeError('préparation de la vérification de chemin photo impossible')
  }
  const foreignPathResponse = await uploadTestPhoto(
    vendorA,
    productA.id,
    limitTicket.body.uploadTicket,
    limitTicket.body.storagePath,
    pngBytes,
  )
  assertStatus('Chemin photo d’un autre produit refusé', foreignPathResponse, [400])

  const rejectedTypeTicket = await requestPhotoUploadTicket(vendorA, productLimit.id, {
    fileName: 'TEST-disallowed.svg',
    contentType: 'image/svg+xml',
    size: 32,
  })
  assertStatus('Type de photo interdit refusé', rejectedTypeTicket.response, [400])

  const oversizedMetadataTicket = await requestPhotoUploadTicket(vendorA, productLimit.id, {
    fileName: 'TEST-oversized.png',
    contentType: 'image/png',
    size: MAX_VENDOR_PHOTO_SIZE + 1,
  })
  assertStatus('Ticket pour un fichier de plus de 4 Mo refusé', oversizedMetadataTicket.response, [400])

  const maxSizeTicket = await requestPhotoUploadTicket(vendorA, productLimit.id, {
    fileName: 'TEST-over-4-Mo.png',
    contentType: 'image/png',
    size: MAX_VENDOR_PHOTO_SIZE,
  })
  assertStatus('Ticket de taille maximale accepté avant contrôle du contenu', maxSizeTicket.response, [200])
  if (maxSizeTicket.response.status === 200) {
    const oversizedUpload = await uploadTestPhoto(
      vendorA,
      productLimit.id,
      maxSizeTicket.body.uploadTicket,
      maxSizeTicket.body.storagePath,
      Buffer.alloc(MAX_VENDOR_PHOTO_SIZE + 1),
    )
    assertStatus('Fichier de plus de 4 Mo refusé par la route d’upload', oversizedUpload, [413])
  }

  const badContentTicket = await requestPhotoUploadTicket(vendorA, productLimit.id, {
    fileName: 'TEST-invalid-content.png',
    contentType: 'image/png',
    size: 12,
  })
  assertStatus('Préparation du test de signature MIME', badContentTicket.response, [200])
  if (badContentTicket.response.status === 200) {
    const mismatchedTypeResponse = await uploadTestPhoto(
      vendorA,
      productLimit.id,
      badContentTicket.body.uploadTicket,
      badContentTicket.body.storagePath,
      Buffer.from('image/webp'),
      'image/webp',
    )
    assertStatus('Type MIME différent du ticket refusé', mismatchedTypeResponse, [400])

    const badContentResponse = await uploadTestPhoto(
      vendorA,
      productLimit.id,
      badContentTicket.body.uploadTicket,
      badContentTicket.body.storagePath,
      Buffer.from('<svg></svg>'),
    )
    assertStatus('Contenu ne correspondant pas au type déclaré refusé', badContentResponse, [400])
  }

  let firstProductPhoto = null
  for (let index = 1; index <= 3; index += 1) {
    const uploadedPhoto = await uploadValidTestPhoto(vendorA, productA.id, index)
    if (index === 1) firstProductPhoto = uploadedPhoto.body?.image ?? null
  }
  report(
    'Le chemin de la photo enregistrée est propre au produit',
    typeof firstProductPhoto?.storage_path === 'string'
      && firstProductPhoto.storage_path.startsWith(`${productA.id}/`),
  )

  const productDetailResponse = await vendorRequest(vendorA, `/api/vendeur/products/${productA.id}`, {
    method: 'GET',
  })
  assertStatus('Lecture du produit avec sa photo principale synchronisée', productDetailResponse, [200])
  if (productDetailResponse.ok) {
    const detail = await readJson(productDetailResponse)
    report('La première photo est synchronisée dans image_url', Boolean(detail.product?.image_url))
  }

  const submitWithPhotos = await vendorRequest(vendorA, `/api/vendeur/products/${productA.id}/submit`, {
    method: 'POST',
  })
  assertStatus('Envoi en validation avec 3 photos', submitWithPhotos, [200])
  if (submitWithPhotos.ok) {
    const submitted = await readJson(submitWithPhotos)
    report(
      'Produit envoyé avec 3 photos en attente de validation',
      submitted.product?.status === 'pending' && submitted.product?.active === false,
    )
  }
  const pauseNonPublished = await vendorRequest(vendorA, `/api/vendeur/products/${productA.id}/active`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ active: false }),
  })
  assertStatus('Pause refusée hors produit publié', pauseNonPublished, [409])

  for (let index = 1; index <= 8; index += 1) {
    const uploadedPhoto = await uploadValidTestPhoto(vendorA, productLimit.id, index)
    if (index === 1) {
      const replayResponse = await uploadTestPhoto(
        vendorA,
        productLimit.id,
        uploadedPhoto.uploadTicket,
        uploadedPhoto.storagePath,
        uploadedPhoto.bytes,
      )
      assertStatus('Réutilisation du ticket refusée sans écraser le fichier', replayResponse, [409])
    }
  }
  const ninthPhotoTicket = await requestPhotoUploadTicket(vendorA, productLimit.id, {
    fileName: 'TEST-ninth.png',
    contentType: 'image/png',
    size: pngBytes.length,
  })
  assertStatus('Neuvième photo refusée', ninthPhotoTicket.response, [409])

  const productPublished = await createDraft(vendorA, `${testProductPrefix}-published-photo-A`)
  const { data: publishedFixture, error: publishError } = await serviceClient
    .from('products')
    .update({ status: 'published', active: false })
    .eq('id', productPublished.id)
    .eq('partner_id', vendorA.partnerId)
    .select('id')
    .maybeSingle()
  if (publishError || !publishedFixture) {
    throw safeError('préparation du produit publié inactif pour le test photo impossible')
  }
  const publishedPhoto = await uploadValidTestPhoto(vendorA, productPublished.id, 1)
  if (publishedPhoto.response.ok) {
    report(
      'Modification photo d’un produit publié le masque pour validation',
      publishedPhoto.body.product?.status === 'pending' && publishedPhoto.body.product?.active === false,
    )
  }
}

async function restorePartnerActive(serviceClient, partner) {
  const { data, error } = await serviceClient
    .from('partners')
    .update({ active: true })
    .eq('id', partner.partnerId)
    .eq('user_id', partner.userId)
    .select('id')
    .maybeSingle()
  if (error || !data) {
    throw safeError('impossible de réactiver le partenaire B après le test')
  }
  report('Partenaire B réactivé', true)
}

async function restorePartnerCommission(serviceClient, partner) {
  const { data, error } = await serviceClient
    .from('partners')
    .update({ commission_rate: partner.commissionRate })
    .eq('id', partner.partnerId)
    .eq('user_id', partner.userId)
    .select('id')
    .maybeSingle()
  if (error || !data) throw safeError('impossible de restaurer la commission du partenaire TEST')
  report('Commission du partenaire TEST restaurée', true)
}

async function expectRejectedCreate(vendor, name, overrides, expectedStatus, label) {
  const response = await vendorRequest(vendor, '/api/vendeur/products', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(draftPayload(name, overrides)),
  })
  assertStatus(label, response, [expectedStatus])
  if (response.status === 201) {
    report(`${label} n’a rien créé`, false)
  }
}

async function runTests(appValues, testValues) {
  currentStage = 'lecture de la configuration Supabase'
  const supabaseUrl = required(appValues, 'NEXT_PUBLIC_SUPABASE_URL', '.env.local')
  const anonKey = required(appValues, 'NEXT_PUBLIC_SUPABASE_ANON_KEY', '.env.local')
  const serviceRoleKey = required(appValues, 'SUPABASE_SERVICE_ROLE_KEY', '.env.local')
  currentStage = 'lecture des comptes vendeurs'
  const vendors = [
    {
      label: 'A',
      partnerId: required(testValues, 'VENDOR_A_PARTNER_ID', '.env.test.local'),
      email: required(testValues, 'VENDOR_A_EMAIL', '.env.test.local'),
      password: required(testValues, 'VENDOR_A_PASSWORD', '.env.test.local'),
      cookies: new Map(),
    },
    {
      label: 'B',
      partnerId: required(testValues, 'VENDOR_B_PARTNER_ID', '.env.test.local'),
      email: required(testValues, 'VENDOR_B_EMAIL', '.env.test.local'),
      password: required(testValues, 'VENDOR_B_PASSWORD', '.env.test.local'),
      cookies: new Map(),
    },
  ]
  if (vendors[0].partnerId === vendors[1].partnerId) {
    throw safeError('les identifiants partenaire de A et B doivent être différents')
  }

  let serviceClient
  let publicClient
  try {
    serviceClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })
    publicClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })
  } catch {
    throw safeError('client Supabase non initialisable : vérifiez URL et clés dans .env.local')
  }

  const projectId = supabaseProjectId(supabaseUrl)
  currentStage = 'vérification des partenaires (garde-fous avant écriture)'
  await Promise.all(vendors.map((vendor) => checkPartnerConfiguration(vendor, serviceClient, projectId)))
  currentStage = 'vérification du serveur local'
  await checkLocalServer()
  currentStage = 'connexion des comptes vendeurs'
  await Promise.all(vendors.map((vendor) => signInVendor(vendor, supabaseUrl, anonKey)))
  if (vendors.some((vendor) => vendor.userId !== vendor.partnerUserId)) {
    const mismatchedVendor = vendors.find((vendor) => vendor.userId !== vendor.partnerUserId)
    throw safeError(`compte connecté ${mismatchedVendor.label} non lié au partenaire indiqué`)
  }
  console.log('PASS: A et B sont des partenaires TEST actifs, sans publication automatique.')

  const runId = randomUUID()
  testProductPrefix = `[TEST] vendor-isolation-${runId}`
  const vendorA = vendors[0]
  const vendorB = vendors[1]

  currentStage = 'ouverture des sessions sur le serveur local'
  await bootstrapVendor(vendorA)
  await bootstrapVendor(vendorB)

  currentStage = 'vérification de l’accès sans session'
  const noSessionResponse = await fetch(`${LOCAL_SERVER}/api/vendeur/products`, {
    method: 'GET',
    redirect: 'manual',
  })
  assertStatus('Accès sans session', noSessionResponse, [401, 403])

  currentStage = 'création des brouillons de test'
  const productA = await createDraft(vendorA, `${testProductPrefix}-A`)
  const productB = await createDraft(vendorB, `${testProductPrefix}-B`)
  await testVendorStockConfirmation(serviceClient, vendorA, productA, productB)

  currentStage = 'vérification du refus des routes de validation admin'
  const adminReviewHeaders = { Authorization: `Bearer ${vendorA.accessToken}` }
  const adminReviewList = await vendorRequest(vendorA, '/api/admin/vendor-products', {
    method: 'GET',
    headers: adminReviewHeaders,
    testName: 'Le vendeur A ne peut pas lister les produits en attente admin',
  })
  assertStatus('Le vendeur A ne peut pas lister les produits en attente admin', adminReviewList, [403])

  const adminReviewDetail = await vendorRequest(vendorA, `/api/admin/vendor-products/${productA.id}`, {
    method: 'GET',
    headers: adminReviewHeaders,
    testName: 'Le vendeur A ne peut pas consulter le détail admin',
  })
  assertStatus('Le vendeur A ne peut pas consulter le détail admin', adminReviewDetail, [403])

  const adminReviewPublish = await vendorRequest(vendorA, `/api/admin/vendor-products/${productA.id}/publish`, {
    method: 'POST',
    headers: adminReviewHeaders,
    testName: 'Le vendeur A ne peut pas publier via la route admin',
  })
  assertStatus('Le vendeur A ne peut pas publier via la route admin', adminReviewPublish, [403])

  const adminReviewReject = await vendorRequest(vendorA, `/api/admin/vendor-products/${productA.id}/reject`, {
    method: 'POST',
    headers: { ...adminReviewHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason: 'Tentative de test vendeur' }),
    testName: 'Le vendeur A ne peut pas refuser via la route admin',
  })
  assertStatus('Le vendeur A ne peut pas refuser via la route admin', adminReviewReject, [403])

  const { data: createdRows, error: createdRowsError } = await serviceClient
    .from('products')
    .select('id, partner_id, origin, status, active')
    .in('partner_id', vendors.map((vendor) => vendor.partnerId))
    .in('id', [productA.id, productB.id])
  if (createdRowsError) throw new Error('Les produits brouillons de test n’ont pas pu être vérifiés.')
  const safeCreatedRows = Array.isArray(createdRows)
    && createdRows.length === 2
    && createdRows.every((product) => (
      product.status === 'draft'
      && product.active === false
      && product.origin === 'local'
      && (
        (product.id === productA.id && product.partner_id === vendorA.partnerId)
        || (product.id === productB.id && product.partner_id === vendorB.partnerId)
      )
    ))
  report('Propriétaire, origine locale et état draft/inactif forcés en base', safeCreatedRows)

  currentStage = 'vérification de l’isolation entre vendeurs'
  const categoriesResponse = await vendorRequest(vendorA, '/api/vendeur/categories', { method: 'GET' })
  assertStatus('A charge les catégories vendeur', categoriesResponse, [200])
  if (categoriesResponse.status === 200) {
    const categoriesBody = await readJson(categoriesResponse)
    report('La route catégories renvoie une liste', Array.isArray(categoriesBody.categories))
  }

  const listAResponse = await vendorRequest(vendorA, '/api/vendeur/products', { method: 'GET' })
  assertStatus('A liste uniquement ses produits', listAResponse, [200])
  if (listAResponse.status === 200) {
    const listA = await readJson(listAResponse)
    const listContainsOwn = Array.isArray(listA.products)
      && listA.products.some((product) => product.id === productA.id)
    const listContainsB = Array.isArray(listA.products)
      && listA.products.some((product) => product.id === productB.id)
    report('A voit son propre produit', listContainsOwn)
    report('A ne voit pas le produit de B dans la liste', !listContainsB)
  }

  const ownGallery = await vendorRequest(vendorA, `/api/vendeur/products/${productA.id}/images`, { method: 'GET' })
  assertStatus('A charge sa propre galerie', ownGallery, [200])
  if (ownGallery.status === 200) {
    const galleryBody = await readJson(ownGallery)
    report('La galerie de A renvoie une liste de photos', Array.isArray(galleryBody.images))
  }

  const crossGallery = await vendorRequest(vendorA, `/api/vendeur/products/${productB.id}/images`, { method: 'GET' })
  assertStatus('A ne peut pas lire la galerie de B', crossGallery, [404])

  const crossRead = await vendorRequest(vendorA, `/api/vendeur/products/${productB.id}`, { method: 'GET' })
  assertStatus('A lit le produit de B', crossRead, [404])

  const crossUpdate = await vendorRequest(vendorA, `/api/vendeur/products/${productB.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: `${testProductPrefix}-tampered` }),
  })
  assertStatus('A modifie le produit de B', crossUpdate, [404])

  const crossDelete = await vendorRequest(vendorA, `/api/vendeur/products/${productB.id}`, {
    method: 'DELETE',
  })
  assertStatus('A supprime le produit de B', crossDelete, [404, 405])

  const bProductAfterAttack = await vendorRequest(vendorB, `/api/vendeur/products/${productB.id}`, { method: 'GET' })
  const bProductAfterAttackBody = bProductAfterAttack.ok ? await readJson(bProductAfterAttack) : null
  report(
    'Le produit de B est intact après les tentatives de A',
    bProductAfterAttackBody?.product?.name === productB.name,
  )

  const anonymousProduct = await publicClient
    .from('products')
    .select('id')
    .eq('id', productA.id)
    .maybeSingle()
  report(
    'Un brouillon vendeur n’apparaît pas dans le catalogue public',
    !anonymousProduct.error && !anonymousProduct.data,
  )

  currentStage = 'préparation des fixtures des tests Supabase directs'
  const directFixtures = await prepareDirectAccessFixtures(serviceClient, productA, randomUUID())
  currentStage = 'vérification des accès directs Supabase avec la session de A'
  await runDirectSupabaseAccessTests(serviceClient, vendorA, productA, productB, directFixtures)

  currentStage = 'vérification des photos vendeur'
  await testVendorProductPhotos(serviceClient, vendorA, vendorB, productA, productB, directFixtures)

  currentStage = 'vérification des champs interdits et des validations'
  const forbiddenPayloads = [
    ['status', { status: 'published' }],
    ['active', { active: true }],
    ['partner_id', { partner_id: vendorB.partnerId }],
    ['origin', { origin: 'import' }],
  ]
  for (const [field, override] of forbiddenPayloads) {
    await expectRejectedCreate(
      vendorA,
      `${testProductPrefix}-forbidden-${field}`,
      override,
      400,
      `Champ interdit ${field}`,
    )
  }

  const invalidCases = [
    ['prix nul', { price: 0 }],
    ['prix négatif', { price: -1 }],
    ['prix non entier', { price: 10.5 }],
    ['prix au-dessus du plafond', { price: 100_000_001 }],
    ['MOQ nul', { moq: 0 }],
    ['stock négatif', { local_stock: -1 }],
    ['nom trop long', { name: `${testProductPrefix}-${'x'.repeat(121)}` }],
    ['description trop longue', { description: 'x'.repeat(3001) }],
    ['catégorie inconnue', { category: `${testProductPrefix}-catégorie-inexistante` }],
  ]
  for (const [label, overrides] of invalidCases) {
    await expectRejectedCreate(
      vendorA,
      `${testProductPrefix}-invalid-${label.replaceAll(' ', '-')}`,
      overrides,
      400,
      `Validation ${label}`,
    )
  }

  const partnerToSuspend = vendorB
  currentStage = 'suspension temporaire et restauration du partenaire B'
  partnerRestorePending = {
    partnerId: partnerToSuspend.partnerId,
    userId: partnerToSuspend.partnerUserId,
  }
  try {
    const { data: suspendedPartner, error: suspendError } = await serviceClient
      .from('partners')
      .update({ active: false })
      .eq('id', partnerToSuspend.partnerId)
      .eq('user_id', partnerToSuspend.partnerUserId)
      .select('id')
      .maybeSingle()
    if (suspendError || !suspendedPartner) {
      throw new Error('Le partenaire B de test n’a pas pu être suspendu temporairement.')
    }

    const suspendedResponse = await vendorRequest(partnerToSuspend, '/api/vendeur/products', { method: 'GET' })
    assertStatus('Partenaire suspendu', suspendedResponse, [403])
    const suspendedCategories = await vendorRequest(partnerToSuspend, '/api/vendeur/categories', { method: 'GET' })
    assertStatus('Partenaire suspendu ne charge pas les catégories', suspendedCategories, [403])
    const suspendedGallery = await vendorRequest(
      partnerToSuspend,
      `/api/vendeur/products/${productB.id}/images`,
      { method: 'GET' },
    )
    assertStatus('Partenaire suspendu ne charge pas les photos', suspendedGallery, [403])
  } finally {
    if (partnerRestorePending) {
      await restorePartnerActive(serviceClient, partnerRestorePending)
      partnerRestorePending = null
    }
  }

  await testVendorOrdersAndPayouts(serviceClient, vendorA, vendorB, productA, productB, runId)
}

async function cleanup(appValues, testValues) {
  const serviceRoleKey = appValues.get('SUPABASE_SERVICE_ROLE_KEY')
  const supabaseUrl = appValues.get('NEXT_PUBLIC_SUPABASE_URL')
  const partnerIds = [
    testValues.get('VENDOR_A_PARTNER_ID'),
    testValues.get('VENDOR_B_PARTNER_ID'),
  ].filter((value) => typeof value === 'string' && UUID_PATTERN.test(value))

  if (!serviceRoleKey || !supabaseUrl || partnerIds.length !== 2 || partnerIds[0] === partnerIds[1]) return

  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  if (partnerRestorePending) {
    try {
      await restorePartnerActive(serviceClient, partnerRestorePending)
      partnerRestorePending = null
    } catch {
      console.error('CLEANUP FAIL: le partenaire B doit être réactivé manuellement.')
      failures.push('Restauration du partenaire suspendu')
    }
  }

  if (partnerCommissionRestorePending) {
    try {
      await restorePartnerCommission(serviceClient, partnerCommissionRestorePending)
      partnerCommissionRestorePending = null
    } catch {
      console.error('CLEANUP FAIL: la commission du partenaire A doit être restaurée manuellement.')
      failures.push('Restauration de la commission partenaire')
    }
  }

  const { data: matchingOrders, error: matchingOrdersError } = testOrderCodePrefix
    ? await serviceClient
      .from('orders')
      .select('id')
      .in('partner_id', partnerIds)
      .like('jalims_code', `${testOrderCodePrefix}%`)
    : { data: [], error: null }
  if (matchingOrdersError) {
    console.error('CLEANUP FAIL: les commandes TEST ne peuvent pas être localisées.')
    failures.push('Recherche des commandes de test')
  }
  const orderIdsToDelete = (matchingOrders ?? []).map((order) => order.id)
  if (orderIdsToDelete.length > 0) {
    const { error } = await serviceClient
      .from('orders')
      .delete()
      .in('partner_id', partnerIds)
      .in('id', orderIdsToDelete)
    if (error) {
      console.error(`CLEANUP FAIL: ${orderIdsToDelete.length} commande(s) TEST n’ont pas pu être supprimées.`)
      failures.push('Nettoyage des commandes de test')
    } else {
      console.log(`CLEANUP PASS: ${orderIdsToDelete.length} commande(s) TEST supprimée(s).`)
    }
  }

  const storagePathsToRemove = [...directStoragePaths]
  if (storagePathsToRemove.length > 0) {
    const { error } = await serviceClient.storage.from('products').remove(storagePathsToRemove)
    if (error) {
      console.error('CLEANUP FAIL: les fichiers de test du bucket products doivent être supprimés manuellement.')
      failures.push('Nettoyage des fichiers de test')
    } else {
      console.log(`CLEANUP PASS: ${storagePathsToRemove.length} fichier(s) de test nettoyé(s).`)
    }
  }

  const { data: matchingProducts, error: matchingProductsError } = testProductPrefix
    ? await serviceClient
      .from('products')
      .select('id')
      .in('partner_id', partnerIds)
      .like('name', `${testProductPrefix}%`)
    : { data: [], error: null }
  if (matchingProductsError) {
    console.error('CLEANUP FAIL: test products could not be located for cleanup.')
    failures.push('Recherche des brouillons de test')
  }

  const productIdsToDelete = (matchingProducts ?? []).map((product) => product.id)
  if (productIdsToDelete.length > 0) {
    const { error } = await serviceClient
      .from('products')
      .delete()
      .in('partner_id', partnerIds)
      .in('id', productIdsToDelete)
    if (error) {
      console.error(`CLEANUP FAIL: ${productIdsToDelete.length} test product(s) could not be removed.`)
      failures.push('Nettoyage des brouillons de test')
    } else {
      console.log(`CLEANUP PASS: ${productIdsToDelete.length} brouillon(s) de test supprimé(s).`)
    }
  }
}

let appValues = new Map()
let testValues = new Map()
let resultCode = 0

try {
  currentStage = 'lecture de .env.local'
  const appEnvContent = await readEnvFile(APP_ENV_FILE, '.env.local')
  appValues = parseEnvFile(appEnvContent)
  rememberSensitiveEnv(appValues)
  currentStage = 'lecture de .env.test.local'
  const testEnvContent = await readEnvFile(TEST_ENV_FILE, '.env.test.local')
  testValues = parseEnvFile(testEnvContent)
  rememberSensitiveEnv(testValues)
  currentStage = 'validation de .env.test.local'
  validateTestEnv(testValues)
  await runTests(appValues, testValues)
} catch (error) {
  const reason = cleanedErrorMessage(error) || 'erreur inconnue'
  console.error(
    `ERREUR — étape « ${currentStage} », test « ${currentTestName} » (HTTP ${currentHttpStatus}) : ${reason}.`,
  )
  resultCode = 1
} finally {
  try {
    currentStage = 'nettoyage et restauration'
    await cleanup(appValues, testValues)
  } catch {
    console.error('CLEANUP FAIL: test data cleanup was interrupted.')
    failures.push('Nettoyage')
  }
}

if (failures.length > 0) resultCode = 1
if (resultCode === 0) console.log('Résultat : tous les cas de sécurité ont réussi.')
else console.error(`Résultat : échec (${failures.length} cas de sécurité ou de nettoyage).`)
process.exitCode = resultCode
