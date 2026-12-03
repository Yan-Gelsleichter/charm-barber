import { createSign } from "node:crypto";

/**
 * Confirmação de compras da assinatura da plataforma feitas pelo app
 * Android (Google Play Billing) — fala com a Play Developer API (Android
 * Publisher API v3). Nada aqui é usado pelo site: só os endpoints que
 * atendem o app Android chamam essas funções.
 *
 * Credenciais SEMPRE via variável de ambiente (GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
 * VITE_ANDROID_PACKAGE_NAME), nunca fixas no código.
 *
 * O caminho exato da API (get/acknowledge via subscriptionsv2 + o endpoint
 * legado de acknowledge) segue a documentação oficial do Google, mas ainda
 * não foi testado contra uma compra de verdade — só será possível confirmar
 * isso com a conta do Play Console e um app de teste publicado.
 */

type ServiceAccount = { client_email: string; private_key: string };

function parseServiceAccount(): ServiceAccount | null {
  const raw = process.env["GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"];
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ServiceAccount>;
    if (!parsed.client_email || !parsed.private_key) return null;
    return { client_email: parsed.client_email, private_key: parsed.private_key };
  } catch {
    console.error("Google Play: GOOGLE_PLAY_SERVICE_ACCOUNT_JSON não é um JSON válido.");
    return null;
  }
}

function getAndroidPackageName(): string | null {
  const packageName = (process.env["VITE_ANDROID_PACKAGE_NAME"] ?? "").trim();
  return packageName || null;
}

/** true só quando as credenciais do SERVIDOR (não só os IDs de produto) estão configuradas. */
export function isGooglePlayServerConfigured(): boolean {
  return Boolean(parseServiceAccount() && getAndroidPackageName());
}

export function googlePlayProductIdForPlan(plan: "monthly" | "semiannual" | "yearly"): string | null {
  const envKey =
    plan === "monthly"
      ? "VITE_GOOGLE_PLAY_PRODUCT_MONTHLY"
      : plan === "semiannual"
        ? "VITE_GOOGLE_PLAY_PRODUCT_SEMIANNUAL"
        : "VITE_GOOGLE_PLAY_PRODUCT_YEARLY";
  const value = (process.env[envKey] ?? "").trim();
  return value || null;
}

export function planForGooglePlayProductId(productId: string): "monthly" | "semiannual" | "yearly" | null {
  if (productId === googlePlayProductIdForPlan("monthly")) return "monthly";
  if (productId === googlePlayProductIdForPlan("semiannual")) return "semiannual";
  if (productId === googlePlayProductIdForPlan("yearly")) return "yearly";
  return null;
}

/** Pede um access token OAuth2 pro Google via "JWT bearer flow" da conta de serviço, sem depender de nenhuma lib externa. */
async function getGoogleAccessToken(account: ServiceAccount): Promise<string | null> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claims = {
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/androidpublisher",
    aud: "https://oauth2.googleapis.com/token",
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  };
  const unsigned = `${Buffer.from(JSON.stringify(header)).toString("base64url")}.${Buffer.from(
    JSON.stringify(claims),
  ).toString("base64url")}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  let signature: string;
  try {
    signature = signer.sign(account.private_key).toString("base64url");
  } catch (error) {
    console.error("Google Play: chave privada da conta de serviço inválida.", error);
    return null;
  }
  const assertion = `${unsigned}.${signature}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!res.ok) {
    console.error("Google Play: falha ao obter access token", await res.text().catch(() => ""));
    return null;
  }
  const body = (await res.json().catch(() => null)) as { access_token?: string } | null;
  return body?.access_token ?? null;
}

async function callAndroidPublisher(
  accessToken: string,
  path: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; body: unknown }> {
  const res = await fetch(`https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${path}`, {
    ...init,
    headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${accessToken}` },
  });
  const body = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, body };
}

export type GooglePlaySubscriptionState =
  | "SUBSCRIPTION_STATE_UNSPECIFIED"
  | "SUBSCRIPTION_STATE_PENDING"
  | "SUBSCRIPTION_STATE_ACTIVE"
  | "SUBSCRIPTION_STATE_PAUSED"
  | "SUBSCRIPTION_STATE_IN_GRACE_PERIOD"
  | "SUBSCRIPTION_STATE_ON_HOLD"
  | "SUBSCRIPTION_STATE_CANCELED"
  | "SUBSCRIPTION_STATE_EXPIRED";

export type SubscriptionPurchaseV2 = {
  subscriptionState?: GooglePlaySubscriptionState;
  acknowledgementState?:
    | "ACKNOWLEDGEMENT_STATE_UNSPECIFIED"
    | "ACKNOWLEDGEMENT_STATE_PENDING"
    | "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED";
  lineItems?: {
    productId?: string;
    expiryTime?: string;
    autoRenewingPlan?: { autoRenewEnabled?: boolean };
  }[];
};

type GooglePlayResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Busca o estado atual (fonte da verdade) de uma compra de assinatura no Google. */
export async function getGooglePlaySubscription(
  purchaseToken: string,
): Promise<GooglePlayResult<SubscriptionPurchaseV2>> {
  const account = parseServiceAccount();
  const packageName = getAndroidPackageName();
  if (!account || !packageName) return { ok: false, error: "Google Play não configurado no servidor." };

  const accessToken = await getGoogleAccessToken(account);
  if (!accessToken) return { ok: false, error: "Não foi possível autenticar com o Google." };

  const { ok, body } = await callAndroidPublisher(
    accessToken,
    `${encodeURIComponent(packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`,
  );
  if (!ok) return { ok: false, error: "Compra não encontrada no Google Play." };
  return { ok: true, value: body as SubscriptionPurchaseV2 };
}

/**
 * Confirma (reconhece) a compra no Google — obrigatório em até 3 dias,
 * senão o Google reembolsa e revoga a compra sozinho. Reconhecer uma
 * compra que já estava reconhecida não é um erro (o Google responde 400
 * nesse caso) — tratamos como sucesso, pra aceitar reenvios sem problema.
 */
export async function acknowledgeGooglePlaySubscription(
  purchaseToken: string,
  productId: string,
): Promise<{ ok: boolean; error?: string }> {
  const account = parseServiceAccount();
  const packageName = getAndroidPackageName();
  if (!account || !packageName) return { ok: false, error: "Google Play não configurado no servidor." };

  const accessToken = await getGoogleAccessToken(account);
  if (!accessToken) return { ok: false, error: "Não foi possível autenticar com o Google." };

  const { ok, status } = await callAndroidPublisher(
    accessToken,
    `${encodeURIComponent(packageName)}/purchases/subscriptions/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}:acknowledge`,
    { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
  );
  if (!ok && status !== 400) return { ok: false, error: "Não foi possível confirmar a compra com o Google." };
  return { ok: true };
}

/** Traduz o estado do Google para o mesmo enum usado em barbershops.subscription_status. */
export function mapGooglePlayState(purchase: SubscriptionPurchaseV2): {
  status: "active" | "past_due" | "canceled";
  cancelAtPeriodEnd: boolean;
} {
  const state = purchase.subscriptionState;
  const autoRenew = purchase.lineItems?.[0]?.autoRenewingPlan?.autoRenewEnabled ?? true;

  if (state === "SUBSCRIPTION_STATE_ACTIVE" || state === "SUBSCRIPTION_STATE_IN_GRACE_PERIOD") {
    return {
      status: state === "SUBSCRIPTION_STATE_IN_GRACE_PERIOD" ? "past_due" : "active",
      cancelAtPeriodEnd: !autoRenew,
    };
  }
  if (state === "SUBSCRIPTION_STATE_ON_HOLD") return { status: "past_due", cancelAtPeriodEnd: false };
  return { status: "canceled", cancelAtPeriodEnd: false };
}

/** Segredo simples usado pra autenticar o aviso automático (webhook) do Google — nunca a credencial da conta de serviço. */
export function googlePlayWebhookSecret(): string | null {
  const secret = (process.env["GOOGLE_PLAY_WEBHOOK_SECRET"] ?? "").trim();
  return secret || null;
}
