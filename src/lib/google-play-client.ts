/**
 * Lado do app Android (TWA): fala com o Google Play Billing através da
 * Digital Goods API + Payment Request API, do próprio navegador. Só
 * funciona de dentro do app Android de verdade — em qualquer outro lugar,
 * essas funções simplesmente não encontram a API e devolvem "indisponível"
 * sem lançar erro.
 */

type DigitalGoodsPrice = { currency: string; value: string };

type DigitalGoodsServiceLike = {
  getDetails: (ids: string[]) => Promise<{ itemId: string; price: DigitalGoodsPrice; title?: string }[]>;
};

type WindowWithDigitalGoods = Window & {
  getDigitalGoodsService?: (paymentMethod: string) => Promise<DigitalGoodsServiceLike>;
};

function getWindowWithDigitalGoods(): WindowWithDigitalGoods | null {
  if (typeof window === "undefined") return null;
  return window as WindowWithDigitalGoods;
}

/** Preço de cada produto, direto do Google Play — nunca um valor fixo nosso. */
export async function getGooglePlayPrices(productIds: string[]): Promise<Record<string, DigitalGoodsPrice>> {
  const win = getWindowWithDigitalGoods();
  if (!win?.getDigitalGoodsService || productIds.length === 0) return {};
  try {
    const service = await win.getDigitalGoodsService("https://play.google.com/billing");
    const details = await service.getDetails(productIds);
    const byId: Record<string, DigitalGoodsPrice> = {};
    for (const item of details) {
      if (item?.itemId && item?.price) byId[item.itemId] = item.price;
    }
    return byId;
  } catch {
    return {};
  }
}

export type GooglePlayPurchaseResult = { purchaseToken: string } | { error: string };

/** Abre o fluxo de compra do Google Play. Nunca lança: qualquer falha volta como { error }. */
export async function purchaseGooglePlaySubscription(productId: string): Promise<GooglePlayPurchaseResult> {
  if (typeof window === "undefined" || typeof window.PaymentRequest === "undefined") {
    return { error: "Pagamento do Google Play não disponível neste app." };
  }
  try {
    const request = new PaymentRequest(
      [{ supportedMethods: "https://play.google.com/billing", data: { sku: productId } }],
      { total: { label: "Total", amount: { currency: "BRL", value: "0" } } },
    );
    const response = await request.show();
    const details = response.details as { purchaseToken?: string } | null;
    const purchaseToken = details?.purchaseToken;
    await response.complete("success");
    if (!purchaseToken) return { error: "Compra concluída, mas sem código de confirmação." };
    return { purchaseToken };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return { error: "Compra cancelada." };
    }
    console.error("Google Play Billing: falha na compra", error);
    return { error: "Não foi possível completar a compra." };
  }
}
