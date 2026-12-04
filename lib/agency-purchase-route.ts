import { prisma } from "@/lib/prisma";
import { hasOwnAgencyCsSubscription } from "@/lib/agency-subscription-service";

// Куда ведёт кнопка покупки мест (purpose=AGENCY_SEATS в /api/payments/start):
//   new         — у владельца ещё нет агентства: первая покупка (CyberSource или VictoriaBank — по
//                 переключателю провайдера, как раньше);
//   topup       — агентство есть и у владельца подписка агентства CyberSource: докупка (AGENCY_TOPUP)
//                 ВСЕГДА через CyberSource — не зависит ни от PAYMENT_PROVIDER, ни от CS_BETA_ONLY;
//   unavailable — агентство есть, подписки CyberSource нет: докупка недоступна (VictoriaBank не
//                 используется, платёж не создаётся) — сообщение и обращение в поддержку.
export type AgencyPurchaseRoute = "new" | "topup" | "unavailable";

export async function agencyPurchaseRoute(userId: string): Promise<AgencyPurchaseRoute> {
  const existing = await prisma.agency.findUnique({ where: { ownerId: userId }, select: { id: true } });
  if (!existing) return "new";
  return (await hasOwnAgencyCsSubscription(userId)) ? "topup" : "unavailable";
}
