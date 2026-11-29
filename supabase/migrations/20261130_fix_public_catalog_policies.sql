-- Corrige la lecture publique du catalogue : un visiteur
-- anonyme ne peut pas lire partners/orders, donc on utilise la fonction
-- partner_is_active et des règles séparées anon/authenticated.
begin;

create or replace function public.partner_is_active(p_partner_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.partners
    where partners.id = p_partner_id
      and partners.active = true
  );
$$;

revoke all on function public.partner_is_active(uuid) from public;
grant execute on function public.partner_is_active(uuid) to anon, authenticated, service_role;

-- Produits
drop policy if exists "Catalog reads published active products" on public.products;
drop policy if exists "Customers can read products in their orders" on public.products;

create policy "Catalog reads published active products"
  on public.products for select
  to anon, authenticated
  using (
    products.active = true
    and products.status = 'published'
    and (products.partner_id is null or public.partner_is_active(products.partner_id))
  );

create policy "Customers can read products in their orders"
  on public.products for select
  to authenticated
  using (
    exists (
      select 1
      from public.orders
      where orders.product_id = products.id
        and orders.user_id = (select auth.uid())
    )
  );

-- Photos
drop policy if exists "Public can read published product galleries" on public.product_images;
create policy "Public can read published product galleries"
  on public.product_images for select
  to anon, authenticated
  using (
    exists (
      select 1
      from public.products
      where products.id = product_images.product_id
        and products.active = true
        and products.status = 'published'
        and (products.partner_id is null or public.partner_is_active(products.partner_id))
    )
  );

-- Attributs
drop policy if exists "Public can read attributes of published products" on public.product_attributes;
create policy "Public can read attributes of published products"
  on public.product_attributes for select
  to anon, authenticated
  using (
    exists (
      select 1
      from public.products
      where products.id = product_attributes.product_id
        and products.active = true
        and products.status = 'published'
        and (products.partner_id is null or public.partner_is_active(products.partner_id))
    )
  );

-- Variantes
drop policy if exists "Public can read variants of published products" on public.product_variants;
create policy "Public can read variants of published products"
  on public.product_variants for select
  to anon, authenticated
  using (
    exists (
      select 1
      from public.products
      where products.id = product_variants.product_id
        and products.active = true
        and products.status = 'published'
        and (products.partner_id is null or public.partner_is_active(products.partner_id))
    )
  );

commit;
