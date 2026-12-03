import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { createSupabaseAdmin } from "@/lib/supabase-admin.server";
import {
  getGooglePlaySubscription,
  acknowledgeGooglePlaySubscription,
  mapGooglePlayState,
  googlePlayProductIdForPlan,
  isGooglePlayServerConfigured,
} from "@/lib/google-play.server";

/**
 * Chamado só pelo app Android (TWA), assim que uma compra do Google Play
 * Billing é concluída no aparelho. Confirma a compra com o Google, a
 * reconhece (acknowledge — obrigatório dentro de 3 dias) e grava o
 * resultado na barbearia. Nunca aceita barbershop_id do corpo: sempre
 * deriva do bearer token, igual aos outros endpoints de assinatura.
 */

const requestSchema = z.object({
  plan: z.enum(["monthly", "semiannual", "yearly"]),
  purchase_token: z.string().min(1),
});

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
};

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store", ...CORS_HEADERS },
  });
}

export const Route = createFileRoute("/api/public/platform-subscription-google-confirm")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: CORS_HEADERS }),
      POST: async ({ request }) => {
        try {
          if (!isGooglePlayServerConfigured()) {
            return json({ error: "Assinatura pelo Google Play ainda não está configurada." }, 503);
          }

          const parsed = requestSchema.safeParse(await request.json().catch(() => null));
          if (!parsed.success) return json({ error: "Dados da compra inválidos." }, 400);
          const { plan, purchase_token: purchaseToken } = parsed.data;

          const productId = googlePlayProductIdForPlan(plan);
          if (!productId) return json({ error: "Plano sem produto configurado no Google Play." }, 503);

          const admin = createSupabaseAdmin();
          if (!admin) return json({ error: "Serviço temporariamente indisponível." }, 503);

          const authorization = request.headers.get("authorization") ?? "";
          if (!authorization.startsWith("Bearer ")) {
            return json({ error: "É preciso estar logado." }, 401);
          }
          const bearer = authorization.slice("Bearer ".length).trim();
          const { data: userData, error: authError } = await admin.auth.getUser(bearer);
          const user = userData.user;
          if (authError || !user) return json({ error: "Sessão inválida. Entre novamente." }, 401);

          const { data: adminBarber } = await admin
            .from("barbers")
            .select("barbershop_id")
            .eq("user_id", user.id)
            .eq("is_admin", true)
            .maybeSingle();
          const barbershopId = (adminBarber as { barbershop_id?: string } | null)?.barbershop_id;
          if (!barbershopId) {
            return json({ error: "Só o administrador da barbearia pode assinar." }, 403);
          }

          const { data: shop } = await admin
            .from("barbershops")
            .select("subscription_status, billing_provider")
            .eq("id", barbershopId)
            .maybeSingle();
          const shopRow = shop as
            | { subscription_status?: string | null; billing_provider?: string | null }
            | null;

          // Trava de cobrança em dobro: não deixa uma assinatura ativa do
          // Mercado Pago (site) ser substituída por engano por uma do
          // Google Play vinda do app.
          if (shopRow?.subscription_status === "active" && shopRow.billing_provider !== "google_play") {
            return json(
              { error: "Já existe uma assinatura ativa por outro meio. Cancele-a antes de assinar pelo app." },
              409,
            );
          }

          const purchaseResult = await getGooglePlaySubscription(purchaseToken);
          if (!purchaseResult.ok) return json({ error: purchaseResult.error }, 502);
          const purchase = purchaseResult.value;

          const purchasedProductId = purchase.lineItems?.[0]?.productId;
          if (purchasedProductId && purchasedProductId !== productId) {
            return json({ error: "A compra não corresponde ao plano selecionado." }, 400);
          }

          const mapped = mapGooglePlayState(purchase);
          if (mapped.status !== "active" && mapped.status !== "past_due") {
            return json({ error: "Essa compra ainda não está confirmada pelo Google." }, 409);
          }

          if (purchase.acknowledgementState !== "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED") {
            const ack = await acknowledgeGooglePlaySubscription(purchaseToken, productId);
            if (!ack.ok) return json({ error: ack.error }, 502);
          }

          const expiryTime = purchase.lineItems?.[0]?.expiryTime;
          const { error: updateError } = await admin
            .from("barbershops")
            .update({
              billing_provider: "google_play",
              subscription_plan: plan,
              subscription_status: mapped.status,
              cancel_at_period_end: mapped.cancelAtPeriodEnd,
              current_period_ends_at: expiryTime ?? null,
              google_play_purchase_token: purchaseToken,
              pending_plan_change: null,
            })
            .eq("id", barbershopId);
          if (updateError) {
            console.error("Assinatura Google Play: falha ao gravar compra confirmada", updateError);
            return json({ error: "Não foi possível registrar a assinatura." }, 500);
          }

          return json({ ok: true });
        } catch (error) {
          console.error("Assinatura Google Play: erro inesperado ao confirmar compra", error);
          return json({ error: "Não foi possível confirmar a assinatura." }, 500);
        }
      },
    },
  },
});
