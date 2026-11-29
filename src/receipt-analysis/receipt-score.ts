import type { ParsedReceipt } from './receipt-parser';

export interface ExpectedPurchase {
  brandName: string;
  productName: string;
  /** Variant SKUs, other shops' codes and GTINs of the product. */
  codes: string[];
  /** When the shopper uploaded the receipt. */
  claimedAt: Date;
}

export interface ReceiptChecks {
  brandMatch: boolean;
  productMatch: boolean;
  dateOk: boolean;
  score: number;
}

/** Fewer than this many letters/digits means we couldn't read it. */
export const MIN_READABLE_CHARS = 20;
const MAX_AGE_DAYS = 3 * 365;
const DAY = 24 * 60 * 60 * 1000;

/** Lowercase letters and digits only (any script), for loose matching. */
export const compact = (value: string) =>
  value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

const words = (value: string) =>
  value
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3);

export function isReadable(text: string) {
  return compact(text).length >= MIN_READABLE_CHARS;
}

/**
 * Checks the receipt against the claimed purchase and gives a 0-100 score:
 * brand 35, product 35, date 20, total 5, shop name 5. A receipt another
 * shopper already used scores at most 10.
 */
export function checkReceipt(
  text: string,
  parsed: ParsedReceipt,
  expected: ExpectedPurchase,
  isDuplicate: boolean,
): ReceiptChecks {
  const haystack = compact(text);
  const brand = compact(expected.brandName);
  const brandMatch = brand.length >= 3 && haystack.includes(brand);

  const codeMatch = expected.codes
    .map(compact)
    .filter((code) => code.length >= 4)
    .some((code) => haystack.includes(code));
  const nameWords = words(expected.productName);
  const textWords = new Set(words(text));
  const nameHits = nameWords.filter((w) => textWords.has(w)).length;
  const nameMatch = nameWords.length > 0 && nameHits / nameWords.length >= 0.6;
  const productMatch = codeMatch || nameMatch;

  const date = parsed.purchaseDate?.getTime();
  const claimed = expected.claimedAt.getTime();
  const dateOk =
    date !== undefined &&
    date <= claimed + DAY &&
    date >= claimed - MAX_AGE_DAYS * DAY;

  let score =
    (brandMatch ? 35 : 0) +
    (productMatch ? 35 : 0) +
    (dateOk ? 20 : 0) +
    (parsed.totalMinor !== undefined ? 5 : 0) +
    (parsed.shopName ? 5 : 0);
  if (isDuplicate) score = Math.min(score, 10);

  return { brandMatch, productMatch, dateOk, score };
}
