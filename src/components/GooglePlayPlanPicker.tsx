import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { AndroidBillingNotice } from "@/components/AndroidBillingNotice";
import { PLAY_BILLING_PRODUCT_IDS, isPlayBillingConfigured } from "@/lib/android-app";
import { getGooglePlayPrices, purchaseGooglePlaySubscription } from "@/lib/google-play-client";
import { postPublicApi } from "@/lib/api-fetch";

type Plan = "monthly" | "semiannual" | "yearly";
type GooglePrice = { currency: string; value: string };

const PLAN_META: Record<Plan, { label: string; months: number }> = {
  monthly: { label: "Mensal", months: 0 },
  semiannual: { label: "Semestral", months: 6 },
  yearly: { label: "Anual", months: 12 },
};

function formatPrice(price: GooglePrice | null | undefined): string | null {
  if (!price) return null;
  const amount = Number(price.value);
  if (!Number.isFinite(amount)) return null;
  try {
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency: price.currency || "BRL" }).format(amount);
  } catch {
    return `${price.currency} ${price.value}`;
  }
}

/**
 * Botões de assinatura via Google Play Billing — só usados dentro do app
 * Android (TWA), e só quando os IDs de produto já foram configurados. O
 * preço de cada plano vem direto do Google (getDetails da Digital Goods
 * API); nunca do nosso texto fixo. Antes de cobrar, mostra claramente o
 * valor mensal, o total do compromisso e que o cancelamento só produz
 * efeito no fim do período.
 */
export function GooglePlayPlanPicker({ accessToken }: { accessToken: string }) {
  const [prices, setPrices] = useState<Record<Plan, GooglePrice | null> | null>(null);
  const [selectedPlan, setSelectedPlan] = useState<Plan | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const ids = (Object.keys(PLAN_META) as Plan[])
        .map((plan) => PLAY_BILLING_PRODUCT_IDS[plan])
        .filter((id): id is string => Boolean(id));
      const byId = await getGooglePlayPrices(ids);
      if (cancelled) return;
      const byPlan: Record<Plan, GooglePrice | null> = { monthly: null, semiannual: null, yearly: null };
      for (const plan of Object.keys(PLAN_META) as Plan[]) {
        const id = PLAY_BILLING_PRODUCT_IDS[plan];
        byPlan[plan] = (id && byId[id]) || null;
      }
      setPrices(byPlan);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const subscribe = useMutation({
    mutationFn: async (plan: Plan) => {
      const productId = PLAY_BILLING_PRODUCT_IDS[plan];
      if (!productId) throw new Error("Plano indisponível.");
      const purchase = await purchaseGooglePlaySubscription(productId);
      if ("error" in purchase) throw new Error(purchase.error);
      const result = await postPublicApi<{ ok?: boolean; error?: string }>(
        "/api/public/platform-subscription-google-confirm",
        { plan, purchase_token: purchase.purchaseToken },
        accessToken,
      );
      if (!result?.ok) throw new Error(result?.error ?? "Não foi possível confirmar a assinatura.");
    },
    onSuccess: () => {
      toast.success("Assinatura confirmada! Em poucos segundos o acesso libera.");
      setSelectedPlan(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!isPlayBillingConfigured()) {
    return <AndroidBillingNotice className="mt-6 w-full" />;
  }

  if (!prices) {
    return (
      <div className="mt-6 flex w-full justify-center">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const availablePlans = (Object.keys(PLAN_META) as Plan[]).filter((plan) => prices[plan]);
  if (availablePlans.length === 0) {
    return <AndroidBillingNotice className="mt-6 w-full" />;
  }

  if (selectedPlan && prices[selectedPlan]) {
    const price = prices[selectedPlan] as GooglePrice;
    const months = PLAN_META[selectedPlan].months;
    const monthlyAmount = Number(price.value);
    const total =
      months > 0 && Number.isFinite(monthlyAmount)
        ? formatPrice({ currency: price.currency, value: String(monthlyAmount * months) })
        : null;

    return (
      <div className="mt-6 w-full space-y-3 rounded-xl border border-border bg-secondary/40 p-4 text-left">
        <p className="text-sm font-semibold">{PLAN_META[selectedPlan].label}</p>
        <p className="text-sm text-muted-foreground">
          Valor mensal: <span className="font-medium text-foreground">{formatPrice(price)}/mês</span>
        </p>
        {total && (
          <p className="text-sm text-muted-foreground">
            Total do compromisso ({months} {months === 1 ? "mês" : "meses"}):{" "}
            <span className="font-medium text-foreground">{total}</span>
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          {months > 0
            ? `Esse plano tem compromisso de ${months} meses: cancelando antes do fim desse período, as parcelas restantes continuam sendo cobradas normalmente. O cancelamento só passa a valer, parando novas cobranças, depois que o compromisso termina.`
            : "Esse plano não tem compromisso mínimo — você pode cancelar quando quiser."}
        </p>
        <div className="flex gap-2 pt-1">
          <Button
            size="sm"
            variant="hero"
            onClick={() => subscribe.mutate(selectedPlan)}
            disabled={subscribe.isPending}
          >
            {subscribe.isPending ? <Loader2 className="animate-spin" /> : "Confirmar assinatura"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setSelectedPlan(null)} disabled={subscribe.isPending}>
            Voltar
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-6 grid w-full grid-cols-1 gap-3 sm:grid-cols-3">
      {availablePlans.map((plan) => (
        <div key={plan} className="surface flex flex-col p-4 text-left">
          <p className="text-sm font-semibold">{PLAN_META[plan].label}</p>
          <p className="brand-text mt-1 text-lg font-bold">
            {formatPrice(prices[plan])}
            <span className="text-xs font-normal text-muted-foreground">/mês</span>
          </p>
          {PLAN_META[plan].months > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">
              Parcelado em {PLAN_META[plan].months}x, com compromisso de {PLAN_META[plan].months} meses
            </p>
          )}
          <Button variant="hero" className="mt-4 w-full md:mt-auto" onClick={() => setSelectedPlan(plan)}>
            Assinar
          </Button>
        </div>
      ))}
    </div>
  );
}
