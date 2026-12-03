import { Smartphone } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Mostrado no lugar de preços/botões do Mercado Pago dentro do app Android
 * (TWA), enquanto a assinatura via Google Play não estiver configurada.
 * Nunca mostra erro nem redireciona para o Mercado Pago.
 */
export function AndroidBillingNotice({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "surface flex flex-col items-center gap-2 p-4 text-center text-sm text-muted-foreground",
        className,
      )}
    >
      <Smartphone className="size-5" />
      <p>A assinatura por aqui ainda não está disponível. Em breve você poderá assinar direto pelo app.</p>
    </div>
  );
}
