import { createFileRoute } from "@tanstack/react-router";

import { createSupabaseAdmin } from "@/lib/supabase-admin.server";
import {
  createPlatformPreapproval,
  cancelPlatformPreapproval,
  type PlatformPlan,
} from "@/lib/platform-subscription.server";
import { mpPlatformCredentials } from "@/lib/mp-platform.server";

/**
 * Chamada periodicamente por um scheduler externo (com
 * "Authorization: Bearer <CRON_SECRET>", mesmo padrão de
 * api/cron/appointment-reminders.ts). Faz manutenção periódica de assinaturas:
 *   - upgrade de plano da PLATAFORMA (pending_plan_change='semiannual'|'yearly'),
 *     na data certa (current_period_ends_at)
 *   - cancelamento da assinatura da PLATAFORMA (cancel_at_period_end=true) —
 *     a preapproval já foi cancelada de verdade no Mercado Pago no momento
 *     do clique; aqui só rebaixa o acesso local pra "canceled"
 *   - expira assinaturas de CLIENTE (client_subscriptions) que ficaram
 *     "pending" por checkout abandonado — nunca confirmadas pelo Mercado Pago
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = { from: (table: string) => any };

type UpgradeRow = {
  id: string;
  subscription_id: string | null;
  mp_payer_email: string | null;
  pending_plan_change: PlatformPlan;
};

async function processUpgrades(admin: Admin, nowIso: string, requestUrl: string) {
  const { data, error } = await admin
    .from("barbershops")
    .select("id, subscription_id, mp_payer_email, pending_plan_change")
    .in("pending_plan_change", ["semiannual", "yearly"])
    .eq("subscription_status", "active")
    .lte("current_period_ends_at", nowIso);
  if (error) {
    console.error("process-plan-changes: falha ao buscar upgrades pendentes", error);
    return { processed: 0, upgraded: 0, failed: 0 };
  }

  const rows = (data ?? []) as UpgradeRow[];
  let upgraded = 0;
  let failed = 0;

  for (const row of rows) {
    const payerEmail = (row.mp_payer_email ?? "").trim();
    if (!payerEmail) {
      console.error("process-plan-changes: barbearia sem mp_payer_email, pulando upgrade", { id: row.id });
      failed += 1;
      continue;
    }

    const created = await createPlatformPreapproval({
      barbershopId: row.id,
      plan: row.pending_plan_change,
      payerEmail,
      requestUrl,
    });
    if (!created.ok) {
      console.error("process-plan-changes: falha ao criar preapproval do novo plano", {
        id: row.id,
        plan: row.pending_plan_change,
        error: created.error,
      });
      failed += 1;
      continue;
    }

    const { data: updatedRows, error: updateError } = await admin
      .from("barbershops")
      .update({
        subscription_id: created.preapprovalId,
        subscription_plan: row.pending_plan_change,
        pending_plan_change: null,
      })
      .eq("id", row.id)
      .eq("pending_plan_change", row.pending_plan_change)
      .select("id");
    const committed = Array.isArray(updatedRows) && updatedRows.length > 0;

    if (updateError || !committed) {
      if (updateError) {
        console.error("process-plan-changes: falha ao gravar troca de plano", updateError);
      } else {
        console.warn("process-plan-changes: outra execução já processou, desfazendo preapproval nova", {
          id: row.id,
        });
      }
      await cancelPlatformPreapproval(created.preapprovalId);
      failed += 1;
      continue;
    }

    if (row.subscription_id) {
      await cancelPlatformPreapproval(row.subscription_id);
    }
    upgraded += 1;
  }

  return { processed: rows.length, upgraded, failed };
}

async function processCancellations(admin: Admin, nowIso: string) {
  const { data, error } = await admin
    .from("barbershops")
    .select("id")
    .eq("cancel_at_period_end", true)
    .eq("subscription_status", "active")
    .lte("current_period_ends_at", nowIso);
  if (error) {
    console.error("process-plan-changes: falha ao buscar cancelamentos pendentes", error);
    return { processed: 0, canceled: 0 };
  }

  const rows = (data ?? []) as { id: string }[];
  let canceled = 0;

  for (const row of rows) {
    const { data: updatedRows, error: updateError } = await admin
      .from("barbershops")
      .update({ subscription_status: "canceled", cancel_at_period_end: false })
      .eq("id", row.id)
      .eq("cancel_at_period_end", true)
      .select("id");
    if (updateError) {
      console.error("process-plan-changes: falha ao efetivar cancelamento", { id: row.id, error: updateError });
      continue;
    }
    if (Array.isArray(updatedRows) && updatedRows.length > 0) canceled += 1;
  }

  return { processed: rows.length, canceled };
}

// Checkout abandonado (cliente foi ao Mercado Pago mas nunca concluiu a
// autorização): sem isso, a assinatura fica "pending" pra sempre.
const PENDING_CLIENT_SUBSCRIPTION_EXPIRY_HOURS = 24;

type PendingClientSubscriptionRow = {
  id: string;
  barbershop_id: string;
  mp_preapproval_id: string | null;
};

/** Best-effort: mesma resolução de token de mercadopago-subscription-cancel.ts. */
async function cancelClientPreapproval(admin: Admin, barbershopId: string, preapprovalId: string) {
  const { data: shop } = await admin
    .from("barbershops")
    .select("mp_access_token")
    .eq("id", barbershopId)
    .maybeSingle();
  const platform = mpPlatformCredentials();
  const token =
    String((shop as { mp_access_token?: string | null } | null)?.mp_access_token ?? "").trim() ||
    platform?.accessToken ||
    "";
  if (!token) return false;
  try {
    const res = await fetch(
      `https://api.mercadopago.com/preapproval/${encodeURIComponent(preapprovalId)}`,
      {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ status: "cancelled" }),
      },
    );
    return res.ok;
  } catch (error) {
    console.error("process-plan-changes: falha ao cancelar preapproval de cliente", { preapprovalId, error });
    return false;
  }
}

async function processClientSubscriptionCancellations(admin: Admin, nowIso: string) {
  const { data, error } = await admin
    .from("client_subscriptions")
    .select("id")
    .eq("cancel_at_period_end", true)
    .eq("status", "active")
    .lte("current_period_end", nowIso);
  if (error) {
    console.error("process-plan-changes: falha ao buscar cancelamentos de cliente pendentes", error);
    return { processed: 0, canceled: 0 };
  }

  const rows = (data ?? []) as { id: string }[];
  let canceled = 0;
  for (const row of rows) {
    // A preapproval já foi cancelada de verdade no Mercado Pago no momento
    // do clique (mercadopago-subscription-cancel.ts) — aqui só rebaixa o
    // acesso local, igual ao equivalente pra assinatura da plataforma.
    const { data: updatedRows, error: updateError } = await admin
      .from("client_subscriptions")
      .update({ status: "cancelled", cancel_at_period_end: false })
      .eq("id", row.id)
      .eq("cancel_at_period_end", true)
      .select("id");
    if (updateError) {
      console.error("process-plan-changes: falha ao efetivar cancelamento de cliente", {
        id: row.id,
        error: updateError,
      });
      continue;
    }
    if (Array.isArray(updatedRows) && updatedRows.length > 0) canceled += 1;
  }
  return { processed: rows.length, canceled };
}

async function processExpiredClientSubscriptions(admin: Admin) {
  const cutoff = new Date(
    Date.now() - PENDING_CLIENT_SUBSCRIPTION_EXPIRY_HOURS * 3_600_000,
  ).toISOString();
  const { data, error } = await admin
    .from("client_subscriptions")
    .select("id, barbershop_id, mp_preapproval_id")
    .eq("status", "pending")
    .lte("created_at", cutoff);
  if (error) {
    console.error("process-plan-changes: falha ao buscar assinaturas de cliente pendentes vencidas", error);
    return { processed: 0, expired: 0 };
  }

  const rows = (data ?? []) as PendingClientSubscriptionRow[];
  let expired = 0;
  for (const row of rows) {
    if (row.mp_preapproval_id) {
      await cancelClientPreapproval(admin, row.barbershop_id, row.mp_preapproval_id);
    }
    const { data: updatedRows, error: updateError } = await admin
      .from("client_subscriptions")
      .update({ status: "cancelled" })
      .eq("id", row.id)
      .eq("status", "pending")
      .select("id");
    if (updateError) {
      console.error("process-plan-changes: falha ao expirar assinatura de cliente", {
        id: row.id,
        error: updateError,
      });
      continue;
    }
    if (Array.isArray(updatedRows) && updatedRows.length > 0) expired += 1;
  }
  return { processed: rows.length, expired };
}

export const Route = createFileRoute("/api/cron/process-plan-changes")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const cronSecret = process.env["CRON_SECRET"];
        if (cronSecret) {
          const authorization = request.headers.get("authorization") ?? "";
          if (authorization !== `Bearer ${cronSecret}`) {
            return new Response("unauthorized", { status: 401 });
          }
        }

        const admin = createSupabaseAdmin();
        if (!admin) return new Response("misconfigured", { status: 500 });

        const nowIso = new Date().toISOString();
        const [upgrades, cancellations, clientCancellations, expiredClientSubscriptions] = await Promise.all([
          processUpgrades(admin, nowIso, request.url),
          processCancellations(admin, nowIso),
          processClientSubscriptionCancellations(admin, nowIso),
          processExpiredClientSubscriptions(admin),
        ]);

        return Response.json({
          upgrades_processed: upgrades.processed,
          upgraded: upgrades.upgraded,
          upgrade_failed: upgrades.failed,
          cancellations_processed: cancellations.processed,
          canceled: cancellations.canceled,
          client_subscription_cancellations_processed: clientCancellations.processed,
          client_subscriptions_canceled: clientCancellations.canceled,
          client_subscriptions_processed: expiredClientSubscriptions.processed,
          client_subscriptions_expired: expiredClientSubscriptions.expired,
        });
      },
    },
  },
});
