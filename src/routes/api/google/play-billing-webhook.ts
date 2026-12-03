import { createFileRoute } from "@tanstack/react-router";

import { createSupabaseAdmin } from "@/lib/supabase-admin.server";
import { getGooglePlaySubscription, mapGooglePlayState, googlePlayWebhookSecret } from "@/lib/google-play.server";

/**
 * Recebe os avisos automáticos do Google (Real-time Developer
 * Notifications, via Pub/Sub push) sobre a assinatura da plataforma:
 * renovação, cancelamento, falha de pagamento, etc.
 *
 * Protegido por um segredo simples na URL (configurado junto com o
 * Pub/Sub no Google Cloud: .../api/google/play-billing-webhook?token=...),
 * já que o Pub/Sub push não assina a requisição com nossas credenciais.
 *
 * Sempre busca o estado mais atual direto no Google (nunca confia só no
 * conteúdo do aviso) antes de atualizar a barbearia — por isso é seguro
 * receber o mesmo aviso mais de uma vez.
 */

type PubSubPushBody = {
  message?: { data?: string; messageId?: string };
};

type DeveloperNotification = {
  packageName?: string;
  subscriptionNotification?: {
    notificationType?: number;
    purchaseToken?: string;
    subscriptionId?: string;
  };
};

function ok(message = "ok") {
  return new Response(message, { status: 200 });
}

export const Route = createFileRoute("/api/google/play-billing-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const expectedSecret = googlePlayWebhookSecret();
        if (!expectedSecret) {
          console.error("Webhook Google Play: GOOGLE_PLAY_WEBHOOK_SECRET não configurado.");
          return new Response("not configured", { status: 503 });
        }
        const url = new URL(request.url);
        if (url.searchParams.get("token") !== expectedSecret) {
          return new Response("unauthorized", { status: 401 });
        }

        const body = (await request.json().catch(() => null)) as PubSubPushBody | null;
        const encodedData = body?.message?.data;
        if (!encodedData) return ok("no data");

        let notification: DeveloperNotification;
        try {
          notification = JSON.parse(Buffer.from(encodedData, "base64").toString("utf8"));
        } catch (error) {
          console.error("Webhook Google Play: aviso com formato inválido", error);
          return ok("invalid payload");
        }

        const purchaseToken = notification.subscriptionNotification?.purchaseToken;
        if (!purchaseToken) return ok("not a subscription notification");

        const purchaseResult = await getGooglePlaySubscription(purchaseToken);
        if (!purchaseResult.ok) {
          // Erro de rede/autenticação com o Google: devolve 500 pra que o
          // Pub/Sub tente de novo mais tarde (pode ser transitório).
          console.error("Webhook Google Play: falha ao confirmar estado da compra", purchaseResult.error);
          return new Response("google api error", { status: 500 });
        }

        const admin = createSupabaseAdmin();
        if (!admin) return new Response("admin client unavailable", { status: 500 });

        const { data: shop } = await admin
          .from("barbershops")
          .select("id")
          .eq("google_play_purchase_token", purchaseToken)
          .maybeSingle();
        const barbershopId = (shop as { id?: string } | null)?.id;
        if (!barbershopId) {
          console.warn("Webhook Google Play: nenhuma barbearia com esse token de compra", { purchaseToken });
          return ok("no matching barbershop");
        }

        const mapped = mapGooglePlayState(purchaseResult.value);
        const expiryTime = purchaseResult.value.lineItems?.[0]?.expiryTime;
        const { error } = await admin
          .from("barbershops")
          .update({
            subscription_status: mapped.status,
            cancel_at_period_end: mapped.cancelAtPeriodEnd,
            current_period_ends_at: expiryTime ?? null,
          })
          .eq("id", barbershopId);
        if (error) {
          console.error("Webhook Google Play: falha ao atualizar barbearia", error);
          return new Response("update failed", { status: 500 });
        }

        return ok();
      },
    },
  },
});
