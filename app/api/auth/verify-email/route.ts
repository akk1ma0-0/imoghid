import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { auth } from "@/auth";
import { sessionRelation } from "@/lib/verify-outcome";

// GET /api/auth/verify-email?token=... — подтверждение e-mail по одноразовому токену.
// Токен подтверждает именно тот аккаунт, на который выдан, независимо от текущей сессии.
// Успех → /email-verificat?status=success&as=same|other|none: `as` — как текущая сессия относится к
// владельцу токена; по нему страница либо продолжает, либо (other) выходит и ведёт на /login.
// Сервер сессию не меняет и в аккаунт не входит. Истёк/невалиден → ?status=expired|invalid.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const origin = url.origin;
  const token = url.searchParams.get("token");
  const to = (status: string, type?: string, as?: string) =>
    NextResponse.redirect(
      `${origin}/email-verificat?status=${status}${type ? `&type=${type}` : ""}${as ? `&as=${as}` : ""}`,
    );

  if (!token) return to("invalid");

  const row = await prisma.emailVerificationToken.findUnique({ where: { token } });
  if (!row) return to("invalid");

  if (row.expiresAt.getTime() <= Date.now()) {
    // Истёкший токен удаляем, чтобы не копился.
    await prisma.emailVerificationToken.delete({ where: { id: row.id } }).catch(() => {});
    return to("expired", row.newEmail ? "change" : undefined);
  }

  // ── Смена e-mail (токен привязан к новому адресу) ──
  if (row.newEmail) {
    // Гонка: за время ожидания подтверждения адрес мог занять другой пользователь.
    const taken = await prisma.user.findUnique({
      where: { email: row.newEmail },
      select: { id: true },
    });
    if (taken && taken.id !== row.userId) {
      await prisma.emailVerificationToken.deleteMany({ where: { userId: row.userId } });
      return to("invalid", "change");
    }
    // Меняем e-mail и помечаем подтверждённым; чистим все токены пользователя.
    // Сессии НЕ инвалидируем — смена e-mail не разлогинивает (для «выйти везде» есть
    // отдельное явное действие в профиле, дёргающее sessionVersion).
    await prisma.$transaction([
      prisma.user.update({
        where: { id: row.userId },
        data: { email: row.newEmail, emailVerified: new Date() },
      }),
      prisma.emailVerificationToken.deleteMany({ where: { userId: row.userId } }),
    ]);
    return to("success", "change", await relationOf(row.userId));
  }

  // ── Верификация текущего e-mail при регистрации (без изменений) ──
  await prisma.$transaction([
    prisma.user.update({ where: { id: row.userId }, data: { emailVerified: new Date() } }),
    prisma.emailVerificationToken.deleteMany({ where: { userId: row.userId } }),
  ]);

  return to("success", undefined, await relationOf(row.userId));
}

async function relationOf(ownerId: string) {
  let sessionUserId: string | null = null;
  try {
    sessionUserId = (await auth())?.user?.id ?? null;
  } catch {
    /* сессию не прочитать — как «нет сессии» */
  }
  return sessionRelation(sessionUserId, ownerId);
}
