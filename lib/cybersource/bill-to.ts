// billTo для CyberSource (data.orderInformation.billTo в capture context Unified Checkout): данные
// плательщика из профиля — имя, e-mail, телефон, страна. Адреса нет (вариант A). Используется только
// в CIT (оплата на сайте, смена карты); автосписания (MIT) и void/refund/capture/reversal не меняются.
// Значения — персональные данные: не логировать (см. csRequest — тела запросов не попадают в лог).

export type BillTo = {
  firstName?: string;
  lastName?: string;
  email?: string;
  phoneNumber?: string;
  country: "MD";
};

export type BillToUser = { name: string | null; email: string | null; phone: string | null };

const NAME_MAX = 60; // firstName / lastName — до 60 символов
const EMAIL_MAX = 255;

// «Иванов  Иван Иванович» → first «Иванов», last «Иван Иванович». Одно слово — в оба поля.
export function splitName(name: string | null | undefined): { firstName?: string; lastName?: string } {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return {};
  const first = parts[0];
  const last = parts.length === 1 ? first : parts.slice(1).join(" ");
  return { firstName: first.slice(0, NAME_MAX), lastName: last.slice(0, NAME_MAX) };
}

// Молдавские номера → E.164 (+373XXXXXXXX). Иное (в т.ч. мусор) → null: поле просто опускается.
export function normalizePhone(phone: string | null | undefined): string | null {
  const p = (phone ?? "").replace(/[\s\-()]/g, "");
  if (/^\+373\d{8}$/.test(p)) return p;
  if (/^0\d{8}$/.test(p)) return `+373${p.slice(1)}`;
  return null;
}

export function buildBillTo(user: BillToUser): BillTo {
  const out: BillTo = { country: "MD" };
  const { firstName, lastName } = splitName(user.name);
  if (firstName && lastName) {
    out.firstName = firstName;
    out.lastName = lastName;
  }
  const email = (user.email ?? "").trim();
  if (email) out.email = email.slice(0, EMAIL_MAX);
  const phone = normalizePhone(user.phone);
  if (phone) out.phoneNumber = phone;
  return out;
}
