-- =====================================================================
-- VIP BARBER — Assinatura da plataforma via Google Play Billing (app
-- Android/TWA). Migração aditiva. Cole no SQL Editor do Supabase e
-- clique Run.
--
-- Sem rodar isso, os endpoints novos (platform-subscription-google-confirm
-- e o webhook do Google) vão falhar ao tentar gravar — mas como os IDs de
-- produto do Google (.env) ainda estão vazios, isso não afeta nada hoje.
-- =====================================================================

alter table public.barbershops
  add column if not exists billing_provider text not null default 'mercadopago',
  add column if not exists google_play_purchase_token text;

alter table public.barbershops
  drop constraint if exists barbershops_billing_provider_check;
alter table public.barbershops
  add constraint barbershops_billing_provider_check
  check (billing_provider in ('mercadopago', 'google_play'))
  not valid;

-- Lacuna encontrada nesta migração: o plano "semiannual" (Semestral) foi
-- adicionado no código antes desta migração, mas as checagens abaixo só
-- aceitavam 'monthly'/'yearly' (subscription_plan) e só 'yearly'
-- (pending_plan_change). Corrige para aceitar 'semiannual' também —
-- necessário tanto pelo Mercado Pago (site) quanto pelo Google Play (app).
alter table public.barbershops
  drop constraint if exists barbershops_subscription_plan_check;
alter table public.barbershops
  add constraint barbershops_subscription_plan_check
  check (subscription_plan is null or subscription_plan in ('monthly', 'semiannual', 'yearly'))
  not valid;

alter table public.barbershops
  drop constraint if exists barbershops_pending_plan_change_check;
alter table public.barbershops
  add constraint barbershops_pending_plan_change_check
  check (pending_plan_change is null or pending_plan_change in ('semiannual', 'yearly'))
  not valid;

-- Valores usados em barbershops.billing_provider: mercadopago | google_play
-- Valores usados em barbershops.google_play_purchase_token: o purchaseToken
-- mais recente confirmado pelo Google, usado pra achar a barbearia certa
-- quando o aviso automático (webhook) do Google chega.
