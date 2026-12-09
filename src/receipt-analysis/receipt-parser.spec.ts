import { findDate, parseReceipt, toMinor } from './receipt-parser';
import { checkReceipt, isReadable } from './receipt-score';

const RECEIPT = `TERRA THREADS STORE
Phoenix Mall, Bengaluru
GSTIN 29ABCDE1234F1Z5
TAX INVOICE   Bill No: 4411
Date: 05/11/2026  Time 18:42
ORGANIC COTTON TEE M  TT-TEE-M   1,299.00
Recycled Denim 32               2,499.00
Sub Total                        3,798.00
CGST 2.5%                           94.95
SGST 2.5%                           94.95
Grand Total                  Rs. 3,987.90
UPI                              3,987.90
Thank you for shopping!`;

describe('receipt parser', () => {
  it('reads shop, date, total and item lines', () => {
    const parsed = parseReceipt(RECEIPT);
    expect(parsed.shopName).toBe('TERRA THREADS STORE');
    expect(parsed.purchaseDate?.toISOString().slice(0, 10)).toBe('2026-11-05');
    expect(parsed.totalMinor).toBe(398790);
    expect(parsed.lines).toEqual([
      { text: 'ORGANIC COTTON TEE M TT-TEE-M', amountMinor: 129900 },
      { text: 'Recycled Denim 32', amountMinor: 249900 },
    ]);
  });

  it.each([
    ['Date 2026-11-05', '2026-11-05'],
    ['05-11-26', '2026-11-05'],
    ['5 Nov 2026', '2026-11-05'],
    ['Nov 5, 2026', '2026-11-05'],
    ['31/02/2026 then 01.03.2026', '2026-03-01'],
  ])('finds the date in %s', (text, iso) => {
    expect(findDate(text)?.toISOString().slice(0, 10)).toBe(iso);
  });

  it('handles Indian digit grouping', () => {
    expect(toMinor('1,29,999.50')).toBe(12999950);
  });
});

describe('checkReceipt', () => {
  const expected = {
    brandName: 'Terra Threads',
    productName: 'Organic Cotton Tee',
    codes: ['TT-TEE-M', '8901234500019'],
    claimedAt: new Date('2026-11-10'),
  };

  it('scores a receipt that shows brand, product, date and total', () => {
    const checks = checkReceipt(
      RECEIPT,
      parseReceipt(RECEIPT),
      expected,
      false,
    );
    expect(checks).toEqual({
      brandMatch: true,
      productMatch: true,
      dateOk: true,
      score: 100,
    });
  });

  it('caps a receipt another shopper used', () => {
    expect(
      checkReceipt(RECEIPT, parseReceipt(RECEIPT), expected, true).score,
    ).toBe(10);
  });

  it('does not accept a future or very old date', () => {
    const future = { ...expected, claimedAt: new Date('2026-10-01') };
    expect(
      checkReceipt(RECEIPT, parseReceipt(RECEIPT), future, false).dateOk,
    ).toBe(false);
    const late = { ...expected, claimedAt: new Date('2030-01-01') };
    expect(
      checkReceipt(RECEIPT, parseReceipt(RECEIPT), late, false).dateOk,
    ).toBe(false);
  });

  it('finds a product by name when no code is printed', () => {
    const text = 'Some Shop\nterra threads organic tee 999.00\n01/11/2026';
    const checks = checkReceipt(text, parseReceipt(text), expected, false);
    expect(checks.productMatch).toBe(true);
  });

  it('treats a near-empty read as unreadable', () => {
    expect(isReadable('~ ~ .. 12')).toBe(false);
    expect(isReadable(RECEIPT)).toBe(true);
  });
});
