// GET /api/auth/verify-email: токен подтверждает ИМЕННО своего владельца, одноразовый; без сессии → as=none.
// Нужен PostgreSQL → только при DB_TESTS=1.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

const enabled = process.env.DB_TESTS === "1";

describe("verify-email route", { skip: !enabled && "DB_TESTS!=1" }, () => {
  let prisma: typeof import("@/lib/prisma").prisma;
  let GET: typeof import("@/app/api/auth/verify-email/route").GET;
  const run = Date.now();
  const ids: string[] = [];

  before(async () => {
    ({ prisma } = await import("@/lib/prisma"));
    ({ GET } = await import("@/app/api/auth/verify-email/route"));
  });
  after(async () => {
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });

  async function mk(tag: string) {
    const u = await prisma.user.create({ data: { email: `ve-${tag}-${run}@vbtest.local`, name: tag, passwordHash: "x" } });
    ids.push(u.id);
    const token = `tok-${tag}-${run}`;
    await prisma.emailVerificationToken.create({ data: { userId: u.id, token, expiresAt: new Date(Date.now() + 3600_000) } });
    return { id: u.id, token };
  }
  const call = (token: string) => GET(new Request(`http://localhost:3000/api/auth/verify-email?token=${token}`));

  it("подтверждает владельца токена, редирект с as=none (нет сессии), токен одноразовый", async () => {
    const a = await mk("a");
    const other = await mk("b");
    const res = await call(a.token);
    const loc = res.headers.get("location") ?? "";
    assert.match(loc, /\/email-verificat\?status=success&as=none$/);
    assert.ok((await prisma.user.findUnique({ where: { id: a.id } }))!.emailVerified);
    // чужой аккаунт не тронут
    assert.equal((await prisma.user.findUnique({ where: { id: other.id } }))!.emailVerified, null);
    // повтор — invalid
    assert.match((await call(a.token)).headers.get("location") ?? "", /status=invalid/);
  });
});
