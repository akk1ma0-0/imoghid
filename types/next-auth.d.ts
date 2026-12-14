import type { SubscriptionPlan, UserRole } from "@prisma/client";
import type { DefaultSession } from "next-auth";

// Расширяем типы NextAuth, добавляя поля из нашей модели User.
declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      plan: SubscriptionPlan | null;
      planActive: boolean;
      emailConfirmed: boolean;
      role: UserRole;
      hasSingleAccess: boolean;
      isAgencyOwner: boolean;
    } & DefaultSession["user"];
  }

  interface User {
    plan: SubscriptionPlan | null;
    planActive: boolean;
    emailConfirmed: boolean;
    role: UserRole;
    sessionVersion: number;
    hasSingleAccess: boolean;
    isAgencyOwner: boolean;
    // «Ține-mă minte»; undefined/true — по умолчанию (lib/auth-config.ts).
    remember?: boolean;
  }
}

// JWT-интерфейс объявлен в @auth/core/jwt (next-auth/jwt лишь реэкспортирует его),
// поэтому аугментировать нужно исходный модуль.
declare module "@auth/core/jwt" {
  interface JWT {
    id: string;
    plan: SubscriptionPlan | null;
    planActive: boolean;
    emailConfirmed: boolean;
    role: UserRole;
    sessionVersion: number;
    hasSingleAccess: boolean;
    isAgencyOwner: boolean;
    // false — вход без «Ține-mă minte» (лимит бездействия); нет claim — как true.
    rm?: boolean;
  }
}
