begin;

alter table public.orders
  add column if not exists partner_marked_delivered_at timestamptz,
  add column if not exists partner_payout_due_at timestamptz,
  add column if not exists partner_payout_reference text;

create or replace function public.add_senegal_business_days(
  p_from timestamptz,
  p_business_days integer
)
returns timestamptz
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_local_date date;
  v_days_added integer := 0;
begin
  if p_from is null or p_business_days is null or p_business_days < 0 then
    raise exception 'invalid_business_day_input' using errcode = '22023';
  end if;

  v_local_date := (p_from at time zone 'Africa/Dakar')::date;
  while v_days_added < p_business_days loop
    v_local_date := v_local_date + 1;
    if extract(isodow from v_local_date) between 1 and 5 then
      v_days_added := v_days_added + 1;
    end if;
  end loop;

  return (v_local_date + time '23:59:59') at time zone 'Africa/Dakar';
end;
$$;

revoke all on function public.add_senegal_business_days(timestamptz, integer) from public, anon, authenticated;
grant execute on function public.add_senegal_business_days(timestamptz, integer) to service_role;

create or replace function public.is_vendor_paid_order(p_status text)
returns boolean
language sql
immutable
parallel safe
set search_path = ''
as $$
  select coalesce(
    p_status = any (array[
      'payé',
      'commandé_fournisseur',
      'chez_transitaire',
      'en_transit',
      'arrivé',
      'prête_a_retirer',
      'récupéré'
    ]::text[]),
    false
  );
$$;

revoke all on function public.is_vendor_paid_order(text) from public, anon, authenticated;
grant execute on function public.is_vendor_paid_order(text) to service_role;

update public.orders
set partner_marked_delivered_at = delivery_confirmed_at
where delivery_confirmed_at is not null
  and partner_marked_delivered_at is null;

update public.orders
set partner_payout_due_at = public.add_senegal_business_days(delivery_confirmed_at, 3)
where delivery_confirmed_at is not null
  and partner_payout_due_at is null
  and partner_payout_status in ('to_pay', 'paid');

alter table public.orders
  drop constraint if exists orders_partner_paid_at_consistency_check,
  drop constraint if exists orders_partner_payout_due_check,
  drop constraint if exists orders_partner_payout_reference_check;

alter table public.orders
  add constraint orders_partner_paid_at_consistency_check
  check (
    (
      (
        partner_payout_status = 'paid'
        and partner_paid_at is not null
      )
      or (
        partner_payout_status = 'to_pay'
        and delivery_confirmed_at is not null
        and partner_paid_at is null
      )
      or (
        partner_payout_status is null
        and partner_paid_at is null
      )
    ) is true
  ),
  add constraint orders_partner_payout_due_check
  check (
    partner_payout_status <> 'to_pay'
    or partner_payout_due_at is not null
  ),
  add constraint orders_partner_payout_reference_check
  check (
    partner_payout_reference is null
    or char_length(btrim(partner_payout_reference)) between 1 and 120
  );

create index if not exists orders_partner_marked_delivery_idx
  on public.orders (partner_id, partner_marked_delivered_at, created_at desc)
  where partner_marked_delivered_at is not null and delivery_confirmed_at is null;

create index if not exists orders_partner_payout_due_idx
  on public.orders (partner_id, partner_payout_status, partner_payout_due_at)
  where partner_payout_status = 'to_pay';

comment on column public.orders.partner_marked_delivered_at is
  'Date à laquelle le partenaire a déclaré la commande livrée; distincte de la confirmation admin.';
comment on column public.orders.partner_payout_due_at is
  'Échéance de reversement calculée à trois jours ouvrables (lundi-vendredi) après confirmation admin.';
comment on column public.orders.partner_payout_reference is
  'Référence du paiement de reversement enregistrée par l’administration.';

create or replace function public.snapshot_order_product_origin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product_active boolean;
  v_product_status text;
  v_partner_active boolean;
begin
  select
    products.origin,
    products.city,
    products.delivery_delay,
    products.partner_id,
    products.active,
    products.status,
    partners.commission_rate,
    partners.active
  into
    new.origin,
    new.city,
    new.delivery_delay,
    new.partner_id,
    v_product_active,
    v_product_status,
    new.partner_commission_rate,
    v_partner_active
  from public.products
  left join public.partners on partners.id = products.partner_id
  where products.id = new.product_id;

  if not found then
    raise exception 'order_product_not_found' using errcode = 'P0002';
  end if;

  if v_product_active is distinct from true
    or v_product_status is distinct from 'published'
    or (new.partner_id is not null and v_partner_active is distinct from true) then
    raise exception 'product_unavailable' using errcode = 'P0002';
  end if;

  if new.partner_id is null then
    new.partner_commission_rate := null;
  end if;

  new.partner_payout_status := null;
  new.partner_paid_at := null;
  new.delivery_confirmed_at := null;
  new.partner_marked_delivered_at := null;
  new.partner_payout_due_at := null;
  new.partner_payout_reference := null;

  return new;
end;
$$;

create or replace function public.prevent_partner_order_fields_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if (
    old.partner_id is distinct from new.partner_id
    or old.partner_commission_rate is distinct from new.partner_commission_rate
    or old.delivery_confirmed_at is distinct from new.delivery_confirmed_at
    or old.partner_payout_status is distinct from new.partner_payout_status
    or old.partner_paid_at is distinct from new.partner_paid_at
    or old.partner_marked_delivered_at is distinct from new.partner_marked_delivered_at
    or old.partner_payout_due_at is distinct from new.partner_payout_due_at
    or old.partner_payout_reference is distinct from new.partner_payout_reference
  )
  and current_user in ('anon', 'authenticated')
  and not public.has_staff_role(array['owner', 'admin']::text[], (select auth.uid()))
  then
    raise exception 'partner_order_fields_update_forbidden' using errcode = '42501';
  end if;

  return new;
end;
$$;

create or replace view public.partner_order_financials as
select
  orders.id as order_id,
  orders.jalims_code,
  orders.partner_id,
  orders.product_id,
  products.name as product_name,
  orders.quantity,
  orders.total_price as gross_fcfa,
  orders.partner_commission_rate,
  pg_catalog.round(orders.total_price * orders.partner_commission_rate / 100, 0) as commission_fcfa,
  orders.total_price
    - pg_catalog.round(orders.total_price * orders.partner_commission_rate / 100, 0) as net_fcfa,
  orders.status,
  orders.created_at,
  orders.partner_marked_delivered_at,
  orders.delivery_confirmed_at,
  orders.partner_payout_status,
  orders.partner_payout_due_at,
  orders.partner_paid_at,
  orders.partner_payout_reference
from public.orders
join public.products on products.id = orders.product_id
where orders.partner_id is not null
  and orders.partner_commission_rate is not null
  and public.is_vendor_paid_order(orders.status);

revoke all on public.partner_order_financials from public, anon, authenticated;
grant select on public.partner_order_financials to service_role;

create or replace function public.mark_partner_order_delivered(
  p_order_id uuid,
  p_partner_id uuid
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
begin
  select *
  into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found or v_order.partner_id is distinct from p_partner_id then
    return 'not_found';
  end if;
  if not public.is_vendor_paid_order(v_order.status) then
    return 'not_paid';
  end if;
  if v_order.delivery_confirmed_at is not null or v_order.partner_payout_status is not null then
    return 'already_confirmed';
  end if;
  if v_order.partner_marked_delivered_at is not null then
    return 'already_marked';
  end if;

  update public.orders
  set partner_marked_delivered_at = pg_catalog.now()
  where id = p_order_id
    and partner_id = p_partner_id
    and partner_marked_delivered_at is null
    and delivery_confirmed_at is null
    and partner_payout_status is null;

  if not found then
    return 'already_marked';
  end if;

  return 'marked';
end;
$$;

revoke all on function public.mark_partner_order_delivered(uuid, uuid) from public, anon, authenticated;
grant execute on function public.mark_partner_order_delivered(uuid, uuid) to service_role;

create or replace function public.admin_confirm_partner_delivery(
  p_order_id uuid,
  p_actor_user_id uuid
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_confirmed_at timestamptz := pg_catalog.now();
begin
  if p_actor_user_id is null then
    raise exception 'admin_actor_required' using errcode = '22023';
  end if;

  select *
  into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found or v_order.partner_id is null then
    return 'not_found';
  end if;
  if not public.is_vendor_paid_order(v_order.status) then
    return 'not_paid';
  end if;
  if v_order.partner_marked_delivered_at is null then
    return 'not_marked_delivered';
  end if;
  if v_order.delivery_confirmed_at is not null or v_order.partner_payout_status is not null then
    return 'already_confirmed';
  end if;

  update public.orders
  set delivery_confirmed_at = v_confirmed_at,
      partner_payout_status = 'to_pay',
      partner_payout_due_at = public.add_senegal_business_days(v_confirmed_at, 3),
      partner_paid_at = null,
      partner_payout_reference = null
  where id = p_order_id
    and partner_id = v_order.partner_id
    and partner_marked_delivered_at is not null
    and delivery_confirmed_at is null
    and partner_payout_status is null;

  if not found then
    return 'already_confirmed';
  end if;

  insert into public.admin_audit_log (
    actor_user_id, actor_email, action, target_type, target_id, details
  )
  values (
    p_actor_user_id,
    null,
    'partner_delivery_confirmed',
    'order',
    p_order_id::text,
    '{"decision":"delivery_confirmed","payout_status":"to_pay"}'::jsonb
  );

  return 'confirmed';
end;
$$;

revoke all on function public.admin_confirm_partner_delivery(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_confirm_partner_delivery(uuid, uuid) to service_role;

create or replace function public.admin_mark_partner_orders_paid(
  p_partner_id uuid,
  p_order_ids uuid[],
  p_actor_user_id uuid,
  p_payment_reference text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reference text := pg_catalog.btrim(coalesce(p_payment_reference, ''));
  v_eligible_count integer;
  v_updated_count integer;
  v_paid_at timestamptz := pg_catalog.now();
begin
  if p_actor_user_id is null or p_partner_id is null then
    raise exception 'payout_actor_or_partner_required' using errcode = '22023';
  end if;
  if p_order_ids is null
    or pg_catalog.cardinality(p_order_ids) < 1
    or pg_catalog.cardinality(p_order_ids) > 100
    or (
      select pg_catalog.count(distinct selected.id)
      from pg_catalog.unnest(p_order_ids) as selected(id)
    ) <> pg_catalog.cardinality(p_order_ids)
  then
    return 'invalid_orders';
  end if;
  if pg_catalog.char_length(v_reference) not between 1 and 120 then
    return 'invalid_reference';
  end if;

  perform 1
  from public.orders
  where id = any(p_order_ids)
  order by id
  for update;

  select pg_catalog.count(*)::integer
  into v_eligible_count
  from public.orders
  where id = any(p_order_ids)
    and partner_id = p_partner_id
    and public.is_vendor_paid_order(status)
    and delivery_confirmed_at is not null
    and partner_payout_status = 'to_pay'
    and partner_payout_due_at is not null
    and partner_paid_at is null;

  if v_eligible_count <> pg_catalog.cardinality(p_order_ids) then
    return 'orders_not_eligible';
  end if;

  update public.orders
  set partner_payout_status = 'paid',
      partner_paid_at = v_paid_at,
      partner_payout_reference = v_reference
  where id = any(p_order_ids)
    and partner_id = p_partner_id
    and partner_payout_status = 'to_pay'
    and delivery_confirmed_at is not null
    and partner_payout_due_at is not null
    and partner_paid_at is null
    and public.is_vendor_paid_order(status);

  get diagnostics v_updated_count = row_count;
  if v_updated_count <> pg_catalog.cardinality(p_order_ids) then
    raise exception 'partner_payout_update_conflict' using errcode = '40001';
  end if;

  insert into public.admin_audit_log (
    actor_user_id, actor_email, action, target_type, target_id, details
  )
  select
    p_actor_user_id,
    null,
    'partner_payout_paid',
    'order',
    orders.id::text,
    pg_catalog.jsonb_build_object('decision', 'paid', 'partner_id', p_partner_id)
  from public.orders
  where orders.id = any(p_order_ids)
    and orders.partner_id = p_partner_id;

  return 'paid';
end;
$$;

revoke all on function public.admin_mark_partner_orders_paid(uuid, uuid[], uuid, text) from public, anon, authenticated;
grant execute on function public.admin_mark_partner_orders_paid(uuid, uuid[], uuid, text) to service_role;

commit;
