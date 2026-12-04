// HTML (в т.ч. вставки из Word) → чистый текст для показа и разбора.

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

// Источники иногда кодируют дважды («&amp;atilde;») — декодируем до стабильного результата (≤ 2 раз).
export function decodeEntities(s: string): string {
  const once = decodeOnce(s);
  return once.includes("&") ? decodeOnce(once) : once;
}

function decodeOnce(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    const named: Record<string, string> = {
      ...ENTITIES,
      icirc: "î", acirc: "â", atilde: "ă", Atilde: "Ă", Acirc: "Â", Icirc: "Î", abreve: "ă", Abreve: "Ă", scedil: "ş", Scedil: "Ş", tcedil: "ţ", Tcedil: "Ţ",
      laquo: "«", raquo: "»", ndash: "–", mdash: "—", ldquo: "“", rdquo: "”", bdquo: "„", hellip: "…",
    };
    return named[e] ?? m;
  });
}

// Блочные теги → перевод строки; <style>/<script>/<head>/комментарии — целиком прочь.
// Переводы строк внутри исходного HTML (Word переносит строки посреди фраз) — это пробелы.
export function htmlToLines(html: string): string[] {
  const s = html
    .replace(/\r?\n/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/li|\/div|\/tr|\/h\d|\/summary|\/details|hr)\b[^>]*>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(s)
    .split("\n")
    .map((l) => l.replace(/[ \t\r\f\v ]+/g, " ").trim())
    .filter((l) => l.length > 0);
}

export function htmlToText(html: string): string {
  return htmlToLines(html).join("\n");
}
