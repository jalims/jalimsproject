begin;

revoke insert, update on public.partners from anon, authenticated;

commit;
