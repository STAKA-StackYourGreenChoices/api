/**
 * Turns OCR text from a shop receipt into structured facts. Receipts are
 * messy, so every field is best effort and may be missing. Dates are read
 * day-first, as Indian receipts print them.
 */

export interface ReceiptLine {
  text: string;
  amountMinor: number;
}

export interface ParsedReceipt {
  shopName?: string;
  purchaseDate?: Date;
  totalMinor?: number;
  lines: ReceiptLine[];
}

const MONTHS: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  sept: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

/** An amount at the end of a line: 1,299.00 / ₹ 1299 / Rs. 1,29,999.50 */
const TRAILING_AMOUNT =
  /(?:₹|rs\.?|inr)?\s*(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(?:\/-)?\s*$/i;
const TOTAL_LABEL =
  /\b(grand\s*total|net\s*(?:amount|payable|total|amt)|amount\s*(?:payable|due|paid)|total\s*(?:amount|payable|amt)?|bill\s*amount|to\s*pay)\b/i;
const NOT_TOTAL =
  /\b(sub\s*-?\s*total|total\s*(?:qty|quantity|items?|savings?|discount|tax|gst))\b/i;
const NOT_ITEM =
  /\b(total|sub\s*-?\s*total|c?gst|sgst|igst|vat|tax|discount|round(?:ing)?\s*off|change|cash|card|upi|paid|balance|tender|savings?)\b/i;
const HEADER_NOISE =
  /\b(tax\s*invoice|invoice|bill\s*(?:no|number)|gstin|cin|phone|ph\.?|mob|tel|date|time|cashier|receipt|welcome)\b/i;

export function toMinor(raw: string): number | undefined {
  const value = Number(raw.replace(/,/g, ''));
  return Number.isFinite(value) ? Math.round(value * 100) : undefined;
}

function validDate(year: number, month: number, day: number) {
  const fullYear = year < 100 ? 2000 + year : year;
  const date = new Date(Date.UTC(fullYear, month, day));
  return date.getUTCFullYear() === fullYear &&
    date.getUTCMonth() === month &&
    date.getUTCDate() === day
    ? date
    : undefined;
}

/** The first plausible date in the text. */
export function findDate(text: string): Date | undefined {
  const patterns: [RegExp, (m: RegExpMatchArray) => Date | undefined][] = [
    // 2026-11-05
    [
      /\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/,
      (m) => validDate(+m[1], +m[2] - 1, +m[3]),
    ],
    // 05/11/2026, 5-11-26, 05.11.2026 (day first)
    [
      /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/,
      (m) => validDate(+m[3], +m[2] - 1, +m[1]),
    ],
    // 05 Nov 2026, 5-Nov-26
    [
      /\b(\d{1,2})[\s-]*([a-z]{3,4})[a-z]*[\s,-]*(\d{4}|\d{2})\b/i,
      (m) => {
        const month = MONTHS[m[2].toLowerCase()];
        return month === undefined ? undefined : validDate(+m[3], month, +m[1]);
      },
    ],
    // Nov 5, 2026
    [
      /\b([a-z]{3,4})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/i,
      (m) => {
        const month = MONTHS[m[1].toLowerCase()];
        return month === undefined ? undefined : validDate(+m[3], month, +m[2]);
      },
    ],
  ];
  for (const [pattern, build] of patterns) {
    for (const match of text.matchAll(new RegExp(pattern, 'gi'))) {
      const date = build(match);
      if (date) return date;
    }
  }
  return undefined;
}

export function parseReceipt(text: string): ParsedReceipt {
  const rows = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const shopName = rows
    .slice(0, 6)
    .find(
      (row) =>
        (row.match(/\p{L}/gu)?.length ?? 0) >= 3 &&
        !HEADER_NOISE.test(row) &&
        !TRAILING_AMOUNT.test(row) &&
        !findDate(row),
    )
    ?.slice(0, 80);

  // The last "total"-like line wins; "grand total" beats a plain "total".
  let totalMinor: number | undefined;
  let totalRank = 0;
  for (const row of rows) {
    if (!TOTAL_LABEL.test(row) || NOT_TOTAL.test(row)) continue;
    const amount = row.match(TRAILING_AMOUNT);
    if (!amount) continue;
    const rank = /grand|net|payable|to\s*pay/i.test(row) ? 2 : 1;
    if (rank >= totalRank) {
      totalMinor = toMinor(amount[1]);
      totalRank = rank;
    }
  }

  const lines: ReceiptLine[] = [];
  for (const row of rows) {
    if (NOT_ITEM.test(row) || HEADER_NOISE.test(row)) continue;
    const amount = row.match(TRAILING_AMOUNT);
    if (!amount || amount.index === undefined) continue;
    const label = row.slice(0, amount.index).trim();
    if ((label.match(/\p{L}/gu)?.length ?? 0) < 3) continue;
    const amountMinor = toMinor(amount[1]);
    if (amountMinor !== undefined)
      lines.push({ text: label.slice(0, 120), amountMinor });
    if (lines.length >= 50) break;
  }

  return { shopName, purchaseDate: findDate(text), totalMinor, lines };
}
