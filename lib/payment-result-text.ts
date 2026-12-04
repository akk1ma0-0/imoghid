// Текст страницы /payment-result по типу платежа. Подписка и места агентства — «abonamentul se
// activează»; разовые платежи («O accesare», sobre-limit) и неизвестный тип — нейтрально, про доступ.
const SUBSCRIPTION_PURPOSES = new Set(["SUBSCRIPTION", "AGENCY_SEATS", "AGENCY_TOPUP"]);

export function paymentResultText(purpose: string | null | undefined) {
  const received = (order?: string) => `Vă mulțumim! Am primit comanda dvs.${order ? ` (nr. ${order})` : ""}.`;
  if (purpose && SUBSCRIPTION_PURPOSES.has(purpose)) {
    return {
      title: "Comanda a fost primită",
      lead: (order?: string) => `${received(order)} Confirmarea plății se procesează automat — abonamentul se activează imediat ce banca confirmă tranzacția.`,
      hint: "Dacă planul nu apare imediat, reîmprospătați pagina contului peste câteva momente.",
    };
  }
  return {
    title: "Comanda a fost primită",
    lead: (order?: string) => `${received(order)} Confirmarea plății se procesează automat — accesul se activează imediat ce banca confirmă tranzacția.`,
    hint: "Dacă accesul nu apare imediat, reîmprospătați pagina peste câteva momente.",
  };
}
