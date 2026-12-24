-- Versão 0.9.18: a inscrição do celular passa a ser do usuário que ativou os avisos.
-- Antes, se o mesmo celular entrava com outra conta, a inscrição (mesmo endereço) continuava com o usuário antigo
-- e o dono aparecia como "Avisos desligados". NÃO aplicar no banco de produção antes da aprovação do dono.
-- Rodar no SQL Editor do Supabase. Pode rodar mais de uma vez.

create or replace function public.kf_push_inscrever(p_endpoint text, p_p256dh text, p_auth text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.kf_e_membro() then raise exception 'Entre na conta primeiro.'; end if;
  -- o endereço do celular é único: reatribui a inscrição ao usuário que está ativando agora
  insert into public.kf_push_inscricoes (endpoint, p256dh, auth, user_id)
  values (p_endpoint, p_p256dh, p_auth, auth.uid())
  on conflict (endpoint) do update
    set p256dh = excluded.p256dh, auth = excluded.auth, user_id = excluded.user_id;
end $$;
revoke all on function public.kf_push_inscrever(text, text, text) from public, anon;
grant execute on function public.kf_push_inscrever(text, text, text) to authenticated;

select 'Versão 0.9.18 instalada: inscrição de celular reatribuída ao usuário atual.' as resultado;
