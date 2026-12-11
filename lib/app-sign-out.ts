"use client";

import { signOut } from "next-auth/react";

import { clearCadastruSession } from "@/lib/cadastru-session";

// Единая точка выхода из аккаунта: сначала очищаем сохранённое состояние «Verificare imobil»
// (память и sessionStorage), затем обычный signOut.
export function appSignOut(options?: Parameters<typeof signOut>[0]) {
  clearCadastruSession();
  return signOut(options);
}
