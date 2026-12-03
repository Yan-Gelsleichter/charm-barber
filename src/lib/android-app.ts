import { useState } from "react";

const ANDROID_APP_STORAGE_KEY = "ab_android_app";

/**
 * Quando o Chrome abre o site dentro do app Android (TWA), document.referrer
 * fica "android-app://<pacote>". Guardamos esse resultado no próprio
 * aparelho porque navegações internas (SPA) não repetem esse referrer.
 */
function referrerLooksLikeAndroidApp(): boolean {
  if (typeof document === "undefined") return false;
  const referrer = document.referrer || "";
  if (!referrer.startsWith("android-app://")) return false;
  const expectedPackage = import.meta.env.VITE_ANDROID_PACKAGE_NAME as string | undefined;
  return !expectedPackage || referrer === `android-app://${expectedPackage}`;
}

/** true só quando o site está sendo exibido dentro do app Android (TWA). */
export function isAndroidApp(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (window.localStorage.getItem(ANDROID_APP_STORAGE_KEY) === "1") return true;
  } catch {
    // localStorage indisponível (ex.: modo privado) — segue sem cache.
  }
  const detected = referrerLooksLikeAndroidApp();
  if (detected) {
    try {
      window.localStorage.setItem(ANDROID_APP_STORAGE_KEY, "1");
    } catch {
      // ignora falha ao salvar
    }
  }
  return detected;
}

/** Interruptor geral do Google Play Billing. Só afeta o app Android — o site nunca usa isso. Ligado por padrão. */
export function isPlayBillingEnabled(): boolean {
  return import.meta.env.VITE_PLAY_BILLING_ENABLED !== "false";
}

export const PLAY_BILLING_PRODUCT_IDS = {
  monthly: import.meta.env.VITE_GOOGLE_PLAY_PRODUCT_MONTHLY as string | undefined,
  semiannual: import.meta.env.VITE_GOOGLE_PLAY_PRODUCT_SEMIANNUAL as string | undefined,
  yearly: import.meta.env.VITE_GOOGLE_PLAY_PRODUCT_YEARLY as string | undefined,
};

/** true só quando os 3 IDs de produto já foram cadastrados no Google Play Console. */
export function isPlayBillingConfigured(): boolean {
  return Boolean(
    PLAY_BILLING_PRODUCT_IDS.monthly &&
      PLAY_BILLING_PRODUCT_IDS.semiannual &&
      PLAY_BILLING_PRODUCT_IDS.yearly,
  );
}

/** true quando a tela deve mostrar os controles do app Android em vez do Mercado Pago. */
export function shouldUsePlayBilling(): boolean {
  return isAndroidApp() && isPlayBillingEnabled();
}

/** Mesma checagem de {@link shouldUsePlayBilling}, estável durante toda a visita ao componente. */
export function useShouldUsePlayBilling(): boolean {
  const [value] = useState(() => shouldUsePlayBilling());
  return value;
}
