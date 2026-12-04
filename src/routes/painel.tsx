import { useEffect, useRef, useState } from "react";
import { createFileRoute, useNavigate, Link, useLocation } from "@tanstack/react-router";
import { useMutation } from "@tanstack/react-query";
import {
  LayoutDashboard,
  CalendarDays,
  Scissors,
  Clock4,
  Users,
  History,
  LogOut,
  Loader2,
  Copy,
  RefreshCw,
  UserRound,
  CreditCard,
  Trophy,
  Repeat,
  Lock,
  AlertTriangle,
  Sparkles,
  Banknote,
  Home,
  Gift,
  Package,
  TrendingUp,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useMeBarber } from "@/hooks/use-auth";
import { useIsMobile } from "@/hooks/use-mobile";
import { useShopConfig } from "@/hooks/use-shop";
import { usePayoutMode } from "@/hooks/use-payout-mode";
import { usePaymentSync } from "@/hooks/use-payment-sync";
import {
  useSubscriptionGate,
  type SubscriptionGateReason,
  type SubscriptionStatusResponse,
} from "@/hooks/use-subscription-gate";

import { useApplyPrimaryColor } from "@/lib/theme";
import { BrandMark, BrandLoadingScreen } from "@/components/Brand";
import { AppBackground } from "@/components/AppBackground";
import { backgroundUrl, BG_PLAIN, DEFAULT_HOME_BG } from "@/lib/backgrounds";
import { Button } from "@/components/ui/button";
import { GooglePlayPlanPicker } from "@/components/GooglePlayPlanPicker";
import { useShouldUsePlayBilling } from "@/lib/android-app";
import { cn } from "@/lib/utils";
import { brl } from "@/lib/format";
import { postPublicApi } from "@/lib/api-fetch";

import { CaixaTab } from "@/painel/Caixa";
import { DashboardTab } from "@/painel/Dashboard";
import { AgendaTab } from "@/painel/Agenda";
import { ServicosTab } from "@/painel/Servicos";
import { HorariosTab } from "@/painel/Horarios";
import { BarbeirosTab } from "@/painel/Barbeiros";
import { HistoricoTab } from "@/painel/Historico";
import { ClientesTab } from "@/painel/Clientes";
import { PerfilTab } from "@/painel/Perfil";
import { PagamentosTab } from "@/painel/Pagamentos";
import { FaturamentoTab } from "@/painel/Faturamento";
import { PlanosTab } from "@/painel/Planos";
import { ProducaoBarbeiroTab } from "@/painel/ProducaoBarbeiro";
import { FidelidadeTab } from "@/painel/Fidelidade";
import { ProdutosTab } from "@/painel/Produtos";

type Tab =
  | "inicio"
  | "caixa"
  | "dashboard"
  | "agenda"
  | "servicos"
  | "horarios"
  | "barbeiros"
  | "clientes"
  | "perfil"
  | "pagamentos"
  | "faturamentos"
  | "historico"
  | "planos"
  | "producao"
  | "fidelidade"
  | "produtos";

const NAV: {
  id: Tab;
  label: string;
  icon: React.ElementType;
  adminOnly?: boolean;
  /** Só aparece pro barbeiro comum (o admin vê isso dentro da aba Planos). */
  barberOnly?: boolean;
}[] = [
  { id: "caixa", label: "Caixa", icon: Banknote, adminOnly: true },
  { id: "dashboard", label: "Painel", icon: LayoutDashboard },
  { id: "agenda", label: "Agenda", icon: CalendarDays },
  { id: "clientes", label: "Clientes", icon: UserRound },
  { id: "servicos", label: "Serviços", icon: Scissors },
  { id: "planos", label: "Planos", icon: Repeat, adminOnly: true },
  { id: "fidelidade", label: "Fidelidade", icon: Gift, adminOnly: true },
  { id: "produtos", label: "Produtos", icon: Package },
  { id: "producao", label: "Produção", icon: TrendingUp, barberOnly: true },
  { id: "horarios", label: "Horários", icon: Clock4 },
  { id: "historico", label: "Histórico", icon: History },
  { id: "barbeiros", label: "Barbeiros", icon: Users, adminOnly: true },
  { id: "pagamentos", label: "Pagamentos", icon: CreditCard },
  { id: "faturamentos", label: "Ranking", icon: Trophy, adminOnly: true },
  { id: "perfil", label: "Perfil", icon: UserRound },
];

// Abas com cards de agendamento em grade (Caixa, Painel, Agenda) usam a
// largura toda da tela no desktop — as outras mantêm a largura de leitura.
const FULL_WIDTH_TABS: Tab[] = ["caixa", "dashboard", "agenda"];


export const Route = createFileRoute("/painel")({
  head: () => ({ meta: [{ title: "Painel — APP BARBEARIAS" }] }),
  validateSearch: (
    s: Record<string, unknown>,
  ): { tab?: Tab; mp?: string; mp_msg?: string; assinar?: string; new?: string } => ({
    // Sem valor-padrão aqui de propósito: `tab` ausente na URL (vs. um
    // `tab` explícito) é o sinal usado no componente pra decidir se o admin
    // deve ser redirecionado pro Caixa no primeiro acesso.
    tab: typeof s.tab === "string" ? (s.tab as Tab) : undefined,
    mp: typeof s.mp === "string" ? s.mp : undefined,
    mp_msg: typeof s.mp_msg === "string" ? s.mp_msg : undefined,
    assinar: typeof s.assinar === "string" ? s.assinar : undefined,
    // Sinaliza que a barbearia acabou de ser criada agora, pra mostrar o
    // aviso "acesse pelo computador ou tablet" uma única vez.
    new: typeof s.new === "string" ? s.new : undefined,
  }),
  component: PainelPage,
});

/** Campos onde o teclado do celular abre — usados para detectar foco. */
function isTypingElement(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
}

function PainelPage() {
  const navigate = useNavigate();
  const loc = useLocation();
  const { tab: tabParam, mp, mp_msg, assinar, new: newShopParam } = Route.useSearch();
  const tab: Tab = tabParam ?? "dashboard";
  const isMobile = useIsMobile();
  const { session, barber, loading, error, refetchBarber } = useMeBarber();
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [showNewShopNotice, setShowNewShopNotice] = useState(newShopParam === "1");
  const [showManualNotice, setShowManualNotice] = useState(newShopParam === "1");

  // No Android, o teclado virtual pode "empurrar" a barra de navegação fixa
  // pro meio da tela em formulários longos (bug de viewport do Chrome/WebView
  // com position: fixed). Como a navegação não serve pra nada com o teclado
  // aberto mesmo, ela some enquanto um campo de texto estiver em foco.
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      if (isTypingElement(e.target)) setKeyboardOpen(true);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (isTypingElement(e.target)) setKeyboardOpen(false);
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);
  const [signingOut, setSigningOut] = useState(false);
  const { data: shop } = useShopConfig(barber?.barbershop_id ?? null);
  const shopLogo = barber?.logo_url ?? shop?.logo_url ?? null;
  const shopName = shop?.business_name ?? barber?.business_name ?? null;
  useApplyPrimaryColor(barber?.primary_color ?? shop?.primary_color ?? null);
  const { data: payoutMode } = usePayoutMode(barber?.barbershop_id ?? null);
  const splitOn = payoutMode === "split";
  // Não roda parado na tela de Início — lá não tem nada de pagamento pra
  // mostrar, e essa checagem repete a cada 3s enquanto estiver ligada.
  usePaymentSync(!!barber && tab !== "inicio");
  const subscriptionGate = useSubscriptionGate(barber?.barbershop_id ?? null);

  // Aviso avulso nos últimos 2 dias do teste grátis (diferente do bloqueio
  // total, que só acontece quando o teste já acabou de verdade). Fechar o
  // aviso de "faltam 2 dias" não esconde o de "falta 1 dia" no dia seguinte
  // — cada contagem tem a própria chave de "já fechei esse".
  const trialDaysLeft = (() => {
    if (subscriptionGate.data?.subscription_status !== "trial") return null;
    const trialEndsAt = subscriptionGate.data?.trial_ends_at
      ? new Date(subscriptionGate.data.trial_ends_at).getTime()
      : null;
    if (!trialEndsAt) return null;
    const days = Math.ceil((trialEndsAt - Date.now()) / 86_400_000);
    return days === 1 || days === 2 ? days : null;
  })();
  const trialNoticeKey =
    trialDaysLeft != null && barber ? `trial_notice_dismissed_${barber.barbershop_id}_${trialDaysLeft}` : null;
  const [trialNoticeDismissed, setTrialNoticeDismissed] = useState(false);
  useEffect(() => {
    setTrialNoticeDismissed(trialNoticeKey ? localStorage.getItem(trialNoticeKey) === "1" : false);
  }, [trialNoticeKey]);

  useEffect(() => {
    if (mp === "ok") toast.success("Mercado Pago conectado!");
    if (mp === "erro") toast.error("Falha ao conectar o Mercado Pago", { description: mp_msg });
  }, [mp, mp_msg]);

  useEffect(() => {
    if (!loading && !session) navigate({ to: "/auth" });
  }, [loading, session, navigate]);

  // No celular, a tela de Início é sempre a primeira ao abrir o app — mesmo
  // que a URL já tenha uma aba de uma sessão anterior (favorito, atalho na
  // tela inicial, ou aba lembrada de antes dessa tela existir). As duas
  // exceções são links com destino intencional: retorno do OAuth do Mercado
  // Pago (`mp`, sempre manda de volta pra Pagamentos) e o fluxo de "Assinar
  // agora" no cadastro (`assinar`, manda pro Painel pra mostrar os planos) —
  // nesses casos respeita a aba que veio na URL. No desktop continua como já
  // era (URL antiga/favoritada apontando pro "dashboard" padrão faz o admin
  // cair direto no Caixa). Só verifica uma vez por carregamento da página —
  // clicar em "Painel"/"Início" na barra durante o uso não remonta o
  // componente, então isso nunca briga com uma navegação explícita.
  const appliedDefaultTabRef = useRef(false);
  useEffect(() => {
    if (appliedDefaultTabRef.current || loading || !barber) return;
    appliedDefaultTabRef.current = true;
    // As duas exceções (`mp`/`assinar`) valem em qualquer plataforma — por
    // isso são checadas antes de decidir entre celular ou computador, não
    // só dentro do caminho do celular (já aconteceu de "cair no caixa"
    // derrubar o `assinar=1` da URL no computador por faltar essa checagem
    // aqui fora).
    if (mp || assinar) return;
    if (isMobile) {
      if (tabParam !== "inicio") {
        navigate({ to: "/painel", search: { tab: "inicio" }, replace: true });
      }
    } else if (barber.is_admin && (tabParam === undefined || tabParam === "dashboard")) {
      navigate({ to: "/painel", search: { tab: "caixa" }, replace: true });
    }
  }, [loading, barber, tabParam, navigate, isMobile, mp, assinar]);

  // "Início" só existe no celular — se a URL apontar pra lá no desktop
  // (link compartilhado, ou a janela foi redimensionada), volta pro normal.
  useEffect(() => {
    if (!isMobile && tab === "inicio") {
      navigate({ to: "/painel", search: { tab: "dashboard" }, replace: true });
    }
  }, [isMobile, tab, navigate]);

  if (loading) {
    return <BrandLoadingScreen />;
  }

  if (!session) return null;

  if (!barber) {
    const currentEmail = session.user.email || "sem e-mail";
    const currentUid = session.user.id;
    const adminName = String(
      session.user.user_metadata?.name || currentEmail.split("@")[0] || "Admin",
    ).replaceAll("'", "''");
    const linkSql = `-- Cole este bloco inteiro no SQL Editor do MESMO projeto conectado ao app.
-- Ele corrige visibilidade/RLS da tabela barbers e libera admin para o UID logado.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE public.barbers
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS is_admin boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.barbers
    WHERE user_id = auth.uid()
      AND is_admin = true
  );
$$;

GRANT SELECT ON public.barbers TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.barbers TO authenticated;
GRANT ALL ON public.barbers TO service_role;

ALTER TABLE public.barbers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS barbers_select_all ON public.barbers;
DROP POLICY IF EXISTS barbers_insert_admin ON public.barbers;
DROP POLICY IF EXISTS barbers_update_own ON public.barbers;
DROP POLICY IF EXISTS barbers_delete_admin ON public.barbers;

CREATE POLICY barbers_select_all ON public.barbers
  FOR SELECT USING (true);

CREATE POLICY barbers_insert_admin ON public.barbers
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY barbers_update_own ON public.barbers
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid() OR public.is_admin())
  WITH CHECK (user_id = auth.uid() OR public.is_admin());

CREATE POLICY barbers_delete_admin ON public.barbers
  FOR DELETE TO authenticated
  USING (public.is_admin());

DO $$
BEGIN
  UPDATE public.barbers
  SET name = '${adminName}',
      is_admin = true
  WHERE user_id = '${currentUid}';

  IF NOT FOUND THEN
    INSERT INTO public.barbers (id, user_id, name, is_admin)
    VALUES (gen_random_uuid(), '${currentUid}', '${adminName}', true);
  END IF;
END $$;

SELECT id, name, user_id, is_admin
FROM public.barbers
WHERE user_id = '${currentUid}';`;

    return (
      <div className="mx-auto max-w-md px-5 py-20 text-center">
        <BrandMark size={48} />
        <h1 className="mt-4 text-xl font-semibold">Sua conta não está vinculada</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Ainda não encontrei um registro em <span className="brand-text">barbers</span> para este login.
          Rode o SQL abaixo e depois atualize o acesso.
        </p>
        <div className="surface mt-5 text-left">
          <p className="mb-4 rounded-lg border border-brand-from/30 bg-brand-from/10 p-3 text-xs text-muted-foreground">
            Você está conectado como <span className="font-semibold text-foreground">{currentEmail}</span>. Se
            o e-mail correto for outro, saia e entre/crie a conta com o e-mail certo antes de rodar o SQL.
          </p>
          {error && (
            <p className="mb-4 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
              Erro ao consultar barbers: {error.message}
            </p>
          )}
          <p className="text-xs font-medium uppercase text-muted-foreground">E-mail</p>
          <p className="mt-1 break-all text-xs">{currentEmail}</p>
          <p className="text-xs font-medium uppercase text-muted-foreground">Seu UID</p>
          <p className="mt-1 break-all font-mono text-xs">{currentUid}</p>
          <p className="mt-4 text-xs font-medium uppercase text-muted-foreground">
            SQL para liberar admin
          </p>
          <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-secondary p-3 text-xs text-secondary-foreground">
            {linkSql}
          </pre>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <Button
              variant="outline"
              onClick={async () => {
                await navigator.clipboard.writeText(linkSql);
                toast.success("SQL copiado");
              }}
            >
              <Copy /> Copiar SQL
            </Button>
            <Button
              variant="hero"
              onClick={async () => {
                await refetchBarber();
                toast.success("Acesso verificado");
              }}
            >
              <RefreshCw /> Atualizar acesso
            </Button>
          </div>
        </div>
        <Button
          className="mt-6"
          variant="outline"
          onClick={async () => {
            await supabase.auth.signOut();
            navigate({ to: "/auth" });
          }}
        >
          <LogOut /> Sair
        </Button>
      </div>
    );
  }

  if (subscriptionGate.loading) {
    return <BrandLoadingScreen />;
  }

  if (subscriptionGate.blocked && subscriptionGate.reason) {
    return (
      <SubscriptionBlockedScreen
        reason={subscriptionGate.reason}
        isAdmin={barber.is_admin}
        accessToken={session.access_token}
        subscriptionData={subscriptionGate.data}
        onSignOut={handleSignOut}
        signingOut={signingOut}
      />
    );
  }

  // Veio do "Assinar agora" no modal do login: a barbearia acabou de ser
  // criada (ainda em teste, não bloqueada) e a pessoa já pediu pra ir direto
  // pra tela de planos, em vez de cair no painel normal.
  const wantsToSubscribeNow =
    assinar === "1" && barber.is_admin && subscriptionGate.data?.subscription_status !== "active";
  if (wantsToSubscribeNow) {
    return (
      <SubscriptionBlockedScreen
        reason="welcome"
        isAdmin={barber.is_admin}
        accessToken={session.access_token}
        subscriptionData={subscriptionGate.data}
        onSignOut={handleSignOut}
        signingOut={signingOut}
        onDismiss={() =>
          navigate({ to: "/painel", search: { tab: isMobile ? "inicio" : "dashboard" } })
        }
        newShopNotice={showNewShopNotice}
        onDismissNewShopNotice={() => setShowNewShopNotice(false)}
      />
    );
  }

  const items = NAV.filter(
    (n) =>
      (!n.adminOnly || barber.is_admin) &&
      (!n.barberOnly || !barber.is_admin) &&
      // Barbeiro comum só vê Pagamentos quando o admin ativa o split por subcontas.
      (n.id !== "pagamentos" || barber.is_admin || splitOn),
  );

  async function handleSignOut() {
    setSigningOut(true);
    await supabase.auth.signOut();
    navigate({ to: "/auth" });
  }

  return (
    <div
      className={cn(
        "min-h-screen md:pb-0 md:pl-56",
        // Na tela Início do celular não existe a barra de baixo, então não
        // reserva espaço pra ela (senão a tela ganha rolagem à toa).
        tab === "inicio" && isMobile ? "pb-0" : "pb-24",
      )}
    >
      {/* Fundo escolhido pelo barbeiro (Perfil): uma imagem pra tela Início do
          celular e outra pras demais abas (celular e desktop). */}
      <AppBackground
        src={backgroundUrl(
          tab === "inicio" && isMobile ? (barber.bg_home ?? DEFAULT_HOME_BG) : (barber.bg_tabs ?? BG_PLAIN),
        )}
      />
      <header className="liquid-glass-bar sticky top-0 z-30 border-b border-border bg-background/80 backdrop-blur-md">
        <div
          // O cabeçalho é sempre igual em todas as abas — só o conteúdo
          // abaixo dele (main) muda de largura dependendo da aba.
          className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3 md:max-w-none md:grid md:grid-cols-[1fr_auto_1fr] md:gap-4 md:px-8"
        >
          <div className="flex items-center gap-3">
            {shopLogo ? (
              <img
                src={shopLogo}
                alt={shopName ?? "logo"}
                className="h-9 w-9 rounded-xl object-cover"
              />
            ) : (
              <BrandMark size={36} />
            )}
            <div className="leading-tight">
              <p className="text-xs font-bold text-[color:var(--brand-from)] md:hidden">
                {shopName ? shopName : "Olá,"}
              </p>
              <p className="flex items-center gap-2 font-semibold md:font-medium">
                {barber.name}
                {barber.is_admin && (
                  <span className="brand-gradient hidden rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white md:inline-block">
                    Admin
                  </span>
                )}
              </p>
            </div>
            {barber.is_admin && (
              <span className="brand-gradient ml-2 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white md:hidden">
                Admin
              </span>
            )}
          </div>

          {/* Nome da barbearia, grande e centralizado no meio do cabeçalho — só
              desktop. Sombra na cor do tema (--brand-from, a mesma cor que o
              barbeiro escolhe em Perfil) — uma sombra escura simples não
              aparecia num fundo já escuro, mas um brilho colorido aparece. */}
          <p
            className="hidden truncate text-center text-3xl font-extrabold leading-none md:block"
            style={{
              textShadow:
                "0 0 10px var(--brand-from), 0 0 22px var(--brand-from), 0 2px 4px rgba(0,0,0,0.6)",
            }}
          >
            {shopName}
          </p>

          <div className="md:justify-self-end">
            {isMobile && tab !== "inicio" ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => navigate({ to: "/painel", search: { tab: "inicio" }, replace: true })}
              >
                <Home /> Início
              </Button>
            ) : (
              <Button variant="ghost" size="sm" onClick={handleSignOut} disabled={signingOut}>
                <LogOut /> Sair
              </Button>
            )}
          </div>
        </div>
      </header>

      {showNewShopNotice && barber.is_admin && (
        <div className="mx-auto max-w-5xl px-4 pt-4 md:px-8">
          <NewShopNotice onDismiss={() => setShowNewShopNotice(false)} />
        </div>
      )}

      {showManualNotice && barber.is_admin && (
        <div className="mx-auto max-w-5xl px-4 pt-4 md:px-8">
          <ReadManualNotice onDismiss={() => setShowManualNotice(false)} />
        </div>
      )}

      {trialDaysLeft != null && !trialNoticeDismissed && barber.is_admin && (
        <div className="mx-auto max-w-5xl px-4 pt-4 md:px-8">
          <TrialEndingSoonNotice
            daysLeft={trialDaysLeft}
            onDismiss={() => {
              if (trialNoticeKey) localStorage.setItem(trialNoticeKey, "1");
              setTrialNoticeDismissed(true);
            }}
          />
        </div>
      )}

      <main
        className={cn(
          "mx-auto px-4 py-6",
          // Caixa/Painel/Agenda ocupam a largura toda da tela no desktop
          // (cards em grade, como a Caixa já tinha).
          FULL_WIDTH_TABS.includes(tab) ? "max-w-5xl md:max-w-none md:px-8" : "max-w-5xl",
          tab === "inicio" && isMobile && "py-3",
        )}
      >
        {tab === "inicio" && isMobile && <InicioGrid items={items} navigate={navigate} />}
        {tab === "caixa" && barber.is_admin && <CaixaTab barber={barber} />}
        {tab === "dashboard" && <DashboardTab barber={barber} />}
        {tab === "agenda" && <AgendaTab barber={barber} />}
        {tab === "servicos" && <ServicosTab barber={barber} />}
        {tab === "horarios" && <HorariosTab barber={barber} />}
        {tab === "historico" && <HistoricoTab barber={barber} />}
        {tab === "barbeiros" && barber.is_admin && <BarbeirosTab />}
        {tab === "pagamentos" && (barber.is_admin || splitOn) && <PagamentosTab barber={barber} />}
        {tab === "faturamentos" && barber.is_admin && <FaturamentoTab barber={barber} />}
        {tab === "planos" && barber.is_admin && <PlanosTab barber={barber} />}
        {tab === "fidelidade" && barber.is_admin && <FidelidadeTab barber={barber} />}
        {tab === "produtos" && <ProdutosTab barber={barber} />}
        {tab === "producao" && !barber.is_admin && <ProducaoBarbeiroTab barber={barber} />}
        {tab === "clientes" && <ClientesTab barber={barber} />}
        {tab === "perfil" && <PerfilTab barber={barber} email={session.user.email ?? null} />}


      </main>

      {/* Desktop: menu lateral fixo à esquerda, vale pra todas as seções do painel. */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-56 flex-col border-r border-border bg-background/95 backdrop-blur-md md:flex">
        <p className="px-5 pb-2 pt-5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Menu
        </p>
        <nav className="flex-1 space-y-1 overflow-y-auto px-3 pb-4">
          {items.map((n) => {
            const active = tab === n.id;
            const Icon = n.icon;
            return (
              <Link
                key={n.id}
                to="/painel"
                search={{ tab: n.id }}
                replace
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center justify-center gap-2.5 rounded-xl px-3 py-2.5 text-base font-semibold transition-colors",
                  active
                    ? "bg-[color:var(--brand-from)]/10 text-[var(--brand-from)]"
                    : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
                )}
              >
                <Icon className="size-5 shrink-0" />
                {n.label}
              </Link>
            );
          })}
        </nav>
      </aside>

      {!(tab === "inicio" && isMobile) && (
        <nav
          className={cn(
            "fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/90 backdrop-blur-md transition-transform md:hidden",
            keyboardOpen && "pointer-events-none translate-y-full",
          )}
        >
          <div className="mx-auto max-w-5xl overflow-x-auto">
            <div className="flex min-w-max items-center gap-1 px-2 py-1">
              {items.map((n) => {
                const active = tab === n.id;
                const Icon = n.icon;
                return (
                  <Link
                    key={n.id}
                    to="/painel"
                    search={{ tab: n.id }}
                    replace
                    className={cn(
                      "flex min-w-[64px] flex-col items-center gap-1 rounded-xl px-3 py-1.5 text-[11px] font-medium transition-colors",
                      active
                        ? "text-[var(--brand-from)]"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon className={cn("size-5", active && "drop-shadow-[0_0_8px_var(--brand-from)]")} />
                    {n.label}
                  </Link>
                );
              })}
            </div>
          </div>
          <div style={{ height: "env(safe-area-inset-bottom)" }} />
          <span className="hidden">{loc.pathname}</span>
        </nav>
      )}
    </div>
  );
}

function InicioGrid({
  items,
  navigate,
}: {
  items: { id: Tab; label: string; icon: React.ElementType; adminOnly?: boolean }[];
  navigate: ReturnType<typeof useNavigate>;
}) {
  // Vidro líquido (ver .liquid-glass em styles.css). 2 colunas; a grade tem a
  // altura exata da área livre da tela (100dvh menos o cabeçalho e as
  // margens) e reparte essa altura entre as linhas — assim todos os
  // atalhos preenchem a tela sem precisar rolar (14 do admin = 7 linhas).
  const rows = Math.max(1, Math.ceil(items.length / 2));
  return (
    <div
      className="grid grid-cols-2 gap-2"
      style={{
        height: "calc(100dvh - 5.75rem)",
        gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
      }}
    >
      {items.map((n) => {
        const Icon = n.icon;
        return (
          <button
            key={n.id}
            type="button"
            onClick={() => navigate({ to: "/painel", search: { tab: n.id }, replace: true })}
            className="liquid-glass liquid-glass-tint flex min-h-0 min-w-0 flex-col items-center justify-center gap-2 rounded-2xl px-2 text-center text-white transition-transform active:scale-[0.97]"
          >
            <Icon className="size-11 shrink-0 drop-shadow-[0_2px_3px_rgb(0_0_0/0.45)]" strokeWidth={1.75} />
            <span className="w-full truncate text-sm font-semibold leading-tight [text-shadow:0_1px_3px_rgb(0_0_0/0.55)]">
              {n.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

type ScreenReason = SubscriptionGateReason | "welcome";

const SUBSCRIPTION_GATE_COPY: Record<
  ScreenReason,
  { title: string; message: string; icon: React.ElementType; tone: "alert" | "neutral" }
> = {
  trial_expired: {
    title: "Seu teste grátis acabou",
    message:
      "O período de 7 dias de teste terminou. Assine um plano para continuar usando o painel.",
    icon: Lock,
    tone: "alert",
  },
  past_due: {
    title: "Pagamento pendente",
    message:
      "Identificamos uma falha no pagamento da sua assinatura. Regularize para continuar usando o painel.",
    icon: AlertTriangle,
    tone: "alert",
  },
  canceled: {
    title: "Assinatura cancelada",
    message: "Sua assinatura foi cancelada. Assine novamente para continuar usando o painel.",
    icon: Lock,
    tone: "alert",
  },
  welcome: {
    title: "Escolha seu plano",
    message: "Você optou por assinar direto. Escolha um plano abaixo para continuar.",
    icon: Sparkles,
    tone: "neutral",
  },
};

const PLATFORM_PLAN_INFO: Record<
  "monthly" | "semiannual" | "yearly",
  { label: string; price: number; caption?: string }
> = {
  monthly: { label: "Mensal", price: 59, caption: "Cobrança recorrente, renova automático" },
  semiannual: {
    label: "Semestral",
    price: 49,
    caption: `Equivalente a ${brl(294)} a cada 6 meses · compromisso de 6 meses`,
  },
  yearly: {
    label: "Anual",
    price: 39,
    caption: `Equivalente a ${brl(468)}/ano · compromisso de 12 meses`,
  },
};

/** Aviso fechável mostrado assim que uma barbearia nova é criada. */
function NewShopNotice({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="relative flex items-start gap-3 rounded-xl border border-brand-from/30 bg-brand-from/10 p-3 pr-9 text-left text-sm text-muted-foreground">
      <p>
        Acesse pelo seu computador ou tablet em{" "}
        <span className="font-semibold text-foreground">www.appbarbearias.com.br</span>
      </p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Fechar aviso"
        className="absolute right-2 top-2 text-muted-foreground hover:text-foreground"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}

function ReadManualNotice({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="relative flex items-start gap-3 rounded-xl border border-brand-from/30 bg-brand-from/10 p-3 pr-9 text-left text-sm text-muted-foreground">
      <p>
        Antes de começar, dá uma olhada no manual do app: ele está na aba{" "}
        <span className="font-semibold text-foreground">Perfil</span>.
      </p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Fechar aviso"
        className="absolute right-2 top-2 text-muted-foreground hover:text-foreground"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}

function TrialEndingSoonNotice({
  daysLeft,
  onDismiss,
}: {
  daysLeft: number;
  onDismiss: () => void;
}) {
  return (
    <div className="relative flex items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/10 p-3 pr-9 text-left text-sm text-foreground">
      <p>
        {daysLeft === 1
          ? "Falta 1 dia para o fim do seu teste grátis."
          : `Faltam ${daysLeft} dias para o fim do seu teste grátis.`}{" "}
        <span className="text-muted-foreground">
          Depois disso o painel fica bloqueado até você assinar um plano.
        </span>
      </p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Fechar aviso"
        className="absolute right-2 top-2 text-muted-foreground hover:text-foreground"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}

function SubscriptionBlockedScreen({
  reason,
  isAdmin,
  accessToken,
  subscriptionData,
  onSignOut,
  signingOut,
  onDismiss,
  newShopNotice,
  onDismissNewShopNotice,
}: {
  reason: ScreenReason;
  isAdmin: boolean;
  accessToken: string;
  subscriptionData: SubscriptionStatusResponse | undefined;
  onSignOut: () => void;
  signingOut: boolean;
  /** Só passado no modo "welcome": permite seguir sem assinar agora (o teste grátis continua normal). */
  onDismiss?: () => void;
  /** Barbearia acabou de ser criada agora: mostra o aviso "acesse pelo computador" no topo. */
  newShopNotice?: boolean;
  onDismissNewShopNotice?: () => void;
}) {
  const copy = SUBSCRIPTION_GATE_COPY[reason];
  const Icon = copy.icon;
  const isAlert = copy.tone === "alert";
  const showPlayBilling = useShouldUsePlayBilling();

  // Só ambíguo pro caso de trial nunca assinado (ou o convite direto do
  // "Assinar agora" no cadastro): subscription_id fica preso no último valor
  // mesmo depois de a barbearia reassinar, então em past_due/canceled sempre
  // mostramos os planos de novo (é a ação certa).
  const awaitingConfirmation =
    (reason === "trial_expired" || reason === "welcome") && !!subscriptionData?.subscription_id;
  const [showPlansAnyway, setShowPlansAnyway] = useState(false);

  const subscribe = useMutation({
    mutationFn: async (plan: "monthly" | "semiannual" | "yearly") => {
      const result = await postPublicApi<{ init_point?: string }>(
        "/api/public/platform-subscription-create",
        { plan },
        accessToken,
      );
      if (!result?.init_point) throw new Error("Não foi possível iniciar a assinatura.");
      return result.init_point;
    },
    onSuccess: (initPoint) => {
      window.location.href = initPoint;
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="mx-auto flex min-h-screen max-w-2xl flex-col items-center justify-center px-5 py-20 text-center">
      {newShopNotice && onDismissNewShopNotice && (
        <div className="mb-6 w-full">
          <NewShopNotice onDismiss={onDismissNewShopNotice} />
        </div>
      )}
      <BrandMark size={48} />
      <div
        className={cn(
          "mt-4 flex size-14 items-center justify-center rounded-full",
          isAlert ? "bg-destructive/10" : "bg-[color:var(--brand-from)]/10",
        )}
      >
        <Icon className={cn("size-7", isAlert ? "text-destructive" : "text-[var(--brand-from)]")} />
      </div>
      <h1 className="mt-4 text-xl font-semibold">{copy.title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{copy.message}</p>
      {!showPlayBilling && (
        <p className="mt-1 text-sm text-muted-foreground">
          Cancele sua assinatura sem complicações, direto no app.
        </p>
      )}

      {!isAdmin ? (
        <p className="mt-6 rounded-xl border border-border bg-secondary/40 p-4 text-sm text-muted-foreground">
          Peça para o administrador da barbearia regularizar a assinatura.
        </p>
      ) : showPlayBilling ? (
        <GooglePlayPlanPicker accessToken={accessToken} />
      ) : awaitingConfirmation && !showPlansAnyway ? (
        <div className="mt-6 w-full rounded-xl border border-border bg-secondary/40 p-4">
          <Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" />
          <p className="mt-2 text-sm font-medium">Aguardando confirmação do pagamento…</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Isso costuma levar só alguns segundos depois de você concluir o pagamento no Mercado
            Pago.
          </p>
          <button
            type="button"
            className="mt-3 text-xs text-muted-foreground underline underline-offset-2"
            onClick={() => setShowPlansAnyway(true)}
          >
            Tentar novamente com outro plano
          </button>
        </div>
      ) : (
        <div className="mt-6 grid w-full grid-cols-1 gap-3 sm:grid-cols-3">
          {(Object.keys(PLATFORM_PLAN_INFO) as (keyof typeof PLATFORM_PLAN_INFO)[]).map((plan) => {
            const info = PLATFORM_PLAN_INFO[plan];
            return (
              <div key={plan} className="surface flex flex-col p-4 text-left">
                <p className="text-sm font-semibold">{info.label}</p>
                <p className="brand-text mt-1 text-lg font-bold">
                  {brl(info.price)}
                  <span className="text-xs font-normal text-muted-foreground">/mês</span>
                </p>
                {info.caption && (
                  <p className="mt-1 text-xs text-muted-foreground">{info.caption}</p>
                )}
                <Button
                  variant="hero"
                  className="mt-4 w-full md:mt-auto"
                  disabled={subscribe.isPending}
                  onClick={() => subscribe.mutate(plan)}
                >
                  {subscribe.isPending ? <Loader2 className="animate-spin" /> : "Assinar"}
                </Button>
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-6 grid w-full gap-2">
        {onDismiss && (
          <Button variant="ghost" onClick={onDismiss}>
            Continuar com teste grátis
          </Button>
        )}
        <Button variant="outline" onClick={onSignOut} disabled={signingOut}>
          <LogOut /> Sair
        </Button>
      </div>
    </div>
  );
}
