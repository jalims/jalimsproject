begin;

create or replace function public.admin_correct_partner_paid_order(
  p_order_id uuid,
  p_actor_user_id uuid,
  p_reason text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_reason text := pg_catalog.btrim(coalesce(p_reason, ''));
begin
  if p_actor_user_id is null then
    raise exception 'payout_correction_actor_required' using errcode = '22023';
  end if;
  if pg_catalog.char_length(v_reason) not between 1 and 300 then
    return 'invalid_reason';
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
  if v_order.partner_payout_status is distinct from 'paid'
    or v_order.partner_paid_at is null
    or v_order.delivery_confirmed_at is null
    or v_order.partner_payout_due_at is null then
    return 'not_correctable';
  end if;

  update public.orders
  set partner_payout_status = 'to_pay',
      partner_paid_at = null,
      partner_payout_reference = null
  where id = p_order_id
    and partner_payout_status = 'paid'
    and partner_paid_at is not null
    and delivery_confirmed_at is not null
    and partner_payout_due_at is not null;

  if not found then
    return 'not_correctable';
  end if;

  insert into public.admin_audit_log (
    actor_user_id, actor_email, action, target_type, target_id, details
  )
  values (
    p_actor_user_id,
    null,
    'partner_payout_marking_corrected',
    'order',
    p_order_id::text,
    pg_catalog.jsonb_build_object(
      'decision', 'returned_to_to_pay',
      'reason', v_reason,
      'previous_paid_at', v_order.partner_paid_at,
      'previous_reference', v_order.partner_payout_reference
    )
  );

  return 'corrected';
end;
$$;

revoke all on function public.admin_correct_partner_paid_order(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_correct_partner_paid_order(uuid, uuid, text) to service_role;

commit;
