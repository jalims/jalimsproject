begin;

alter table public.partners
  add column if not exists email text,
  add column if not exists user_id uuid,
  add column if not exists commission_rate numeric(5, 2) not null default 10,
  add column if not exists auto_publish boolean not null default false;

alter table public.partners
  alter column active set default true,
  alter column active set not null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.partners'::regclass
      and conname = 'partners_user_id_fkey'
  ) then
    alter table public.partners
      add constraint partners_user_id_fkey
      foreign key (user_id) references auth.users(id) on delete set null;
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.partners'::regclass
      and conname = 'partners_commission_rate_range_check'
  ) then
    alter table public.partners
      add constraint partners_commission_rate_range_check
      check (commission_rate >= 0 and commission_rate <= 100);
  end if;
end;
$$;

create unique index if not exists partners_email_unique_idx
  on public.partners (lower(email))
  where email is not null;

create unique index if not exists partners_user_id_unique_idx
  on public.partners (user_id)
  where user_id is not null;

alter table public.products
  add column if not exists status text not null default 'published',
  add column if not exists rejection_reason text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.products'::regclass
      and conname = 'products_status_valid_check'
  ) then
    alter table public.products
      add constraint products_status_valid_check
      check (status in ('draft', 'pending', 'published', 'rejected'));
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.products'::regclass
      and conname = 'products_rejection_reason_required_check'
  ) then
    alter table public.products
      add constraint products_rejection_reason_required_check
      check (status <> 'rejected' or nullif(btrim(rejection_reason), '') is not null);
  end if;
end;
$$;

create index if not exists products_partner_status_idx
  on public.products (partner_id, status);

alter table public.orders
  add column if not exists partner_commission_rate numeric(5, 2),
  add column if not exists delivery_confirmed_at timestamptz,
  add column if not exists partner_payout_status text,
  add column if not exists partner_paid_at timestamptz;

drop trigger if exists orders_protect_partner_fields_before_update on public.orders;
alter table public.orders
  drop constraint if exists orders_partner_payout_status_check,
  drop constraint if exists orders_partner_paid_at_consistency_check;

update public.orders
set partner_payout_status = case
  when partner_payout_status in ('à reverser', 'to_pay')
    then case when delivery_confirmed_at is not null then 'to_pay' else null end
  when partner_payout_status in ('payé', 'paid') then 'paid'
  else partner_payout_status
end
where partner_payout_status in ('à reverser', 'to_pay', 'payé', 'paid');

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.orders'::regclass
      and conname = 'orders_partner_commission_rate_range_check'
  ) then
    alter table public.orders
      add constraint orders_partner_commission_rate_range_check
      check (
        partner_commission_rate is null
        or (partner_commission_rate >= 0 and partner_commission_rate <= 100)
      );
  end if;

end;
$$;

alter table public.orders
  add constraint orders_partner_payout_status_check
  check (partner_payout_status is null or partner_payout_status in ('to_pay', 'paid')),
  add constraint orders_partner_paid_at_consistency_check
  check (
    (
      (partner_payout_status = 'paid'
        and partner_paid_at is not null)
      or (partner_payout_status = 'to_pay'
        and delivery_confirmed_at is not null
        and partner_paid_at is null)
      or (partner_payout_status is null and partner_paid_at is null)
    ) is true
  );

comment on column public.orders.partner_commission_rate is
  'Commission partenaire copiée à la création de la commande; NULL pour les commandes historiques non enregistrées.';

create index if not exists orders_partner_payout_status_idx
  on public.orders (partner_id, partner_payout_status, created_at desc);

alter table public.staff_roles
  drop constraint if exists staff_roles_role_check;

alter table public.staff_roles
  add constraint staff_roles_role_check
  check (role in ('owner', 'admin', 'order_manager'));

do $$
declare
  existing_policy record;
begin
  for existing_policy in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('products', 'product_images', 'product_attributes', 'product_variants')
      and cmd in ('SELECT', 'ALL')
  loop
    execute format(
      'drop policy %I on %I.%I',
      existing_policy.policyname,
      existing_policy.schemaname,
      existing_policy.tablename
    );
  end loop;
end;
$$;

create policy "Catalog reads published active products"
  on public.products for select
  using (
    (
      products.active = true
      and products.status = 'published'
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
    or public.has_staff_role(array['owner', 'admin']::text[], (select auth.uid()))
    or (
      (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
      and lower((select auth.jwt() ->> 'email')) = 'jalimsofficiel@gmail.com'
    )
    or exists (
      select 1
      from public.orders
      where orders.product_id = products.id
        and orders.user_id = (select auth.uid())
    )
  );

create policy "Staff can manage products"
  on public.products for all to authenticated
  using (
    public.has_staff_role(array['owner', 'admin']::text[], (select auth.uid()))
    or (
      (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
      and lower((select auth.jwt() ->> 'email')) = 'jalimsofficiel@gmail.com'
    )
  )
  with check (
    public.has_staff_role(array['owner', 'admin']::text[], (select auth.uid()))
    or (
      (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
      and lower((select auth.jwt() ->> 'email')) = 'jalimsofficiel@gmail.com'
    )
  );

create policy "Public can read published product galleries"
  on public.product_images for select
  using (
    public.has_staff_role(array['owner', 'admin']::text[], (select auth.uid()))
    or (
      (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
      and lower((select auth.jwt() ->> 'email')) = 'jalimsofficiel@gmail.com'
    )
    or exists (
      select 1
      from public.products
      where products.id = product_images.product_id
        and products.active = true
        and products.status = 'published'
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
  );

create policy "Staff can manage product images"
  on public.product_images for all to authenticated
  using (
    public.has_staff_role(array['owner', 'admin']::text[], (select auth.uid()))
    or (
        (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
        and lower((select auth.jwt() ->> 'email')) = 'jalimsofficiel@gmail.com'
    )
  )
  with check (
    public.has_staff_role(array['owner', 'admin']::text[], (select auth.uid()))
    or (
        (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
        and lower((select auth.jwt() ->> 'email')) = 'jalimsofficiel@gmail.com'
    )
  );

create policy "Public can read attributes of published products"
  on public.product_attributes for select
  using (
    public.has_staff_role(array['owner', 'admin']::text[], (select auth.uid()))
    or (
      (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
      and lower((select auth.jwt() ->> 'email')) = 'jalimsofficiel@gmail.com'
    )
    or exists (
      select 1
      from public.products
      where products.id = product_attributes.product_id
        and products.active = true
        and products.status = 'published'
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
  );

create policy "Staff can manage product attributes"
  on public.product_attributes for all to authenticated
  using (
    public.has_staff_role(array['owner', 'admin']::text[], (select auth.uid()))
    or (
        (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
        and lower((select auth.jwt() ->> 'email')) = 'jalimsofficiel@gmail.com'
    )
  )
  with check (
    public.has_staff_role(array['owner', 'admin']::text[], (select auth.uid()))
    or (
        (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
        and lower((select auth.jwt() ->> 'email')) = 'jalimsofficiel@gmail.com'
    )
  );

create policy "Public can read variants of published products"
  on public.product_variants for select
  using (
    public.has_staff_role(array['owner', 'admin']::text[], (select auth.uid()))
    or (
      (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
      and lower((select auth.jwt() ->> 'email')) = 'jalimsofficiel@gmail.com'
    )
    or exists (
      select 1
      from public.products
      where products.id = product_variants.product_id
        and products.active = true
        and products.status = 'published'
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
  );

create policy "Staff can manage product variants"
  on public.product_variants for all to authenticated
  using (
    public.has_staff_role(array['owner', 'admin']::text[], (select auth.uid()))
    or (
        (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
        and lower((select auth.jwt() ->> 'email')) = 'jalimsofficiel@gmail.com'
    )
  )
  with check (
    public.has_staff_role(array['owner', 'admin']::text[], (select auth.uid()))
    or (
        (select auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
        and lower((select auth.jwt() ->> 'email')) = 'jalimsofficiel@gmail.com'
    )
  );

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

  return new;
end;
$$;

drop trigger if exists orders_snapshot_product_origin_before_insert on public.orders;
create trigger orders_snapshot_product_origin_before_insert
  before insert on public.orders
  for each row execute function public.snapshot_order_product_origin();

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
  )
  and current_user in ('anon', 'authenticated')
  and not public.has_staff_role(array['owner', 'admin']::text[], (select auth.uid()))
  then
    raise exception 'partner_order_fields_update_forbidden' using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists orders_protect_partner_fields_before_update on public.orders;
create trigger orders_protect_partner_fields_before_update
  before update on public.orders
  for each row execute function public.prevent_partner_order_fields_update();

commit;
