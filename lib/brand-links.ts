// Куда ведёт логотип ImoGhid: внутри приложения — на первую вкладку (Verificare imobil),
// на публичных страницах (вход, регистрация, юридические тексты) — на «/».
export function logoHref(area: "app" | "public"): string {
  return area === "app" ? "/app/cadastru" : "/";
}
