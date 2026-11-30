begin;

alter table public.products
  add column if not exists submitted_at timestamptz;

update public.products
set submitted_at = created_at
where status = 'pending'
  and partner_id is not null
  and submitted_at is null;

create index if not exists products_vendor_pending_submitted_idx
  on public.products (submitted_at desc)
  where status = 'pending' and partner_id is not null;

drop function if exists public.admin_publish_vendor_product(uuid);

create or replace function public.admin_publish_vendor_product(
  p_product_id uuid,
  p_actor_user_id uuid
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_partner_id uuid;
  v_status text;
  v_partner_active boolean;
  v_required_fields_present boolean;
  v_image_count integer;
begin
  if p_actor_user_id is null then
    raise exception 'admin_actor_required' using errcode = '22023';
  end if;

  select products.partner_id, products.status
  into v_partner_id, v_status
  from public.products
  where products.id = p_product_id
  for update;

  if not found or v_status <> 'pending' then
    return 'not_pending';
  end if;

  if v_partner_id is null then
    return 'partner_unavailable';
  end if;

  select partners.active
  into v_partner_active
  from public.partners
  where partners.id = v_partner_id
  for update;

  if not found or v_partner_active is distinct from true then
    return 'partner_unavailable';
  end if;

  select
    nullif(pg_catalog.btrim(products.name), '') is not null
    and nullif(pg_catalog.btrim(products.description), '') is not null
    and nullif(pg_catalog.btrim(products.category), '') is not null
    and products.price > 0
    and products.moq > 0
    and products.local_stock >= 0
    and nullif(pg_catalog.btrim(products.city), '') is not null
    and nullif(pg_catalog.btrim(products.delivery_delay), '') is not null
  into v_required_fields_present
  from public.products
  where products.id = p_product_id;

  if v_required_fields_present is distinct from true then
    return 'missing_fields';
  end if;

  select pg_catalog.count(*)::integer
  into v_image_count
  from public.product_images
  where product_images.product_id = p_product_id;

  if v_image_count < 3 then
    return 'insufficient_images';
  end if;

  update public.products
  set status = 'published',
      active = true,
      rejection_reason = null
  where products.id = p_product_id
    and products.partner_id = v_partner_id
    and products.status = 'pending';

  if not found then
    return 'not_pending';
  end if;

  insert into public.admin_audit_log (
    actor_user_id,
    actor_email,
    action,
    target_type,
    target_id,
    details
  )
  values (
    p_actor_user_id,
    null,
    'vendor_product_published',
    'product',
    p_product_id::text,
    '{"decision":"published"}'::jsonb
  );

  return 'published';
end;
$$;

revoke all on function public.admin_publish_vendor_product(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_publish_vendor_product(uuid, uuid) to service_role;

create or replace function public.admin_reject_vendor_product(
  p_product_id uuid,
  p_actor_user_id uuid,
  p_reason text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_partner_id uuid;
begin
  if p_actor_user_id is null then
    raise exception 'admin_actor_required' using errcode = '22023';
  end if;

  if p_reason is null
    or pg_catalog.char_length(pg_catalog.btrim(p_reason)) = 0
    or pg_catalog.char_length(pg_catalog.btrim(p_reason)) > 500
  then
    return 'invalid_reason';
  end if;

  select products.status, products.partner_id
  into v_status, v_partner_id
  from public.products
  where products.id = p_product_id
  for update;

  if not found or v_status <> 'pending' or v_partner_id is null then
    return 'not_pending';
  end if;

  update public.products
  set status = 'rejected',
      active = false,
      rejection_reason = pg_catalog.btrim(p_reason)
  where products.id = p_product_id
    and products.status = 'pending'
    and products.partner_id = v_partner_id;

  if not found then
    return 'not_pending';
  end if;

  insert into public.admin_audit_log (
    actor_user_id,
    actor_email,
    action,
    target_type,
    target_id,
    details
  )
  values (
    p_actor_user_id,
    null,
    'vendor_product_rejected',
    'product',
    p_product_id::text,
    '{"decision":"rejected"}'::jsonb
  );

  return 'rejected';
end;
$$;

revoke all on function public.admin_reject_vendor_product(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_reject_vendor_product(uuid, uuid, text) to service_role;

create or replace function public.record_analytics_event(
  p_event_type text,
  p_visitor_id uuid,
  p_product_id uuid default null,
  p_search_term text default null,
  p_result_count integer default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_bucket timestamptz := pg_catalog.date_trunc('minute', pg_catalog.now());
  current_count integer;
  normalized_term text;
begin
  if p_visitor_id is null then
    raise exception 'visitor_id is required' using errcode = '22023';
  end if;

  if p_event_type = 'search' then
    if p_product_id is not null
      or p_search_term is null
      or p_result_count is null
      or p_result_count < 0
      or char_length(p_search_term) > 80
      or p_search_term like '%@%'
      or exists (
        select 1
        from pg_catalog.regexp_matches(
          p_search_term,
          '(^|[^[:alnum:]])([+]?[0-9][0-9[:space:]()./-]*[0-9])',
          'g'
        ) as phone_matches(phone_parts)
        where pg_catalog.char_length(
          pg_catalog.regexp_replace(phone_parts[2], '[^0-9]', '', 'g')
        ) >= 7
      )
    then
      raise exception 'invalid search event' using errcode = '22023';
    end if;

    normalized_term := lower(regexp_replace(pg_catalog.btrim(p_search_term), '\s+', ' ', 'g'));
    if normalized_term = '' then
      raise exception 'empty search event' using errcode = '22023';
    end if;
  elsif p_event_type in ('view', 'add_to_cart', 'favorite') then
    if p_product_id is null or p_search_term is not null or p_result_count is not null then
      raise exception 'invalid product event' using errcode = '22023';
    end if;
  else
    raise exception 'unsupported analytics event' using errcode = '22023';
  end if;

  insert into public.analytics_rate_limits (bucket_start, rate_key, event_count)
  values (current_bucket, 'global', 1)
  on conflict (bucket_start, rate_key) do update
    set event_count = least(analytics_rate_limits.event_count + 1, 3001)
  returning event_count into current_count;
  if current_count > 3000 then
    return 'rate_limited';
  end if;

  insert into public.analytics_rate_limits (bucket_start, rate_key, event_count)
  values (current_bucket, 'visitor:' || p_visitor_id::text, 1)
  on conflict (bucket_start, rate_key) do update
    set event_count = least(analytics_rate_limits.event_count + 1, 61)
  returning event_count into current_count;
  if current_count > 60 then
    return 'rate_limited';
  end if;

  if p_event_type <> 'search'
    and not exists (
      select 1
      from public.products
      where products.id = p_product_id
        and products.status = 'published'
        and products.active = true
        and (
          products.partner_id is null
          or exists (
            select 1
            from public.partners
            where partners.id = products.partner_id
              and partners.active = true
          )
        )
    )
  then
    return 'invalid_product';
  end if;

  if p_event_type = 'search' then
    insert into public.analytics_search_events (search_term, result_count, visitor_id)
    values (normalized_term, p_result_count, p_visitor_id);
  else
    insert into public.analytics_product_events (event_type, product_id, visitor_id)
    values (p_event_type, p_product_id, p_visitor_id);
  end if;

  return 'recorded';
end;
$$;

commit;
