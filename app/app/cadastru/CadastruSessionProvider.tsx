"use client";

import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { useSession } from "next-auth/react";

import { getCadastruStore, type CadSessionState, type CadastruSessionStore } from "@/lib/cadastru-session";

// Состояние «Verificare imobil» живёт выше страницы (см. lib/cadastru-session.ts): уход в другой раздел
// не отменяет запрос и не теряет результат. Привязка к пользователю — по сессии; выход/смена
// пользователя очищает память и sessionStorage. В демо (нет сессии) ничего не пишется в sessionStorage.
const Ctx = createContext<CadastruSessionStore | null>(null);

export function CadastruSessionProvider({ children }: { children: ReactNode }) {
  const { data, status } = useSession();
  const store = getCadastruStore();

  useEffect(() => {
    if (status === "loading") return;
    store.bindUser(status === "authenticated" ? (data?.user?.id ?? null) : null);
  }, [status, data?.user?.id, store]);

  return <Ctx.Provider value={store}>{children}</Ctx.Provider>;
}

export function useCadastruSession(): { store: CadastruSessionStore; snap: CadSessionState } {
  const store = useContext(Ctx);
  if (!store) throw new Error("CadastruSessionProvider отсутствует");
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
  return { store, snap };
}
