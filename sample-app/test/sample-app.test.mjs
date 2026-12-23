import test from 'node:test';
import assert from 'node:assert/strict';

import { calculateLineTotal, calculateInvoiceSummary, formatCurrency } from '../src/invoice.js';
import { Ledger } from '../src/ledger.js';
import { isValidEmail, isValidInvoiceId, validateInvoicePayload } from '../src/validator.js';

test('Invoice calculations and formatting', () => {
  assert.equal(calculateLineTotal(2, 10.5), 21.0);
  assert.throws(() => calculateLineTotal(-1, 10), RangeError);
  assert.throws(() => calculateLineTotal(2, '10'), TypeError);

  const summary = calculateInvoiceSummary([
    { qty: 2, unitPrice: 50 },
    { qty: 1, unitPrice: 100 }
  ], 10, 10);

  // Subtotal: 200, Discount 10% (20), Taxable: 180, Tax 10% (18), Total: 198
  assert.equal(summary.subtotal, 200);
  assert.equal(summary.discountAmount, 20);
  assert.equal(summary.taxAmount, 18);
  assert.equal(summary.total, 198);

  assert.equal(formatCurrency(1234.5), '$1,234.50');
  assert.equal(formatCurrency(-1234.5), '-$1,234.50');
  assert.throws(() => formatCurrency('abc'), TypeError);
  assert.throws(() => formatCurrency(NaN), TypeError);
  assert.throws(() => formatCurrency(1234.5, 'INVALID'), RangeError);
});

test('calculateInvoiceSummary zero tax, negative tax validation, and boundary discounts', () => {
  // Zero tax
  const summaryZeroTax = calculateInvoiceSummary([
    { qty: 2, unitPrice: 50 }
  ], 0, 10);
  assert.equal(summaryZeroTax.subtotal, 100);
  assert.equal(summaryZeroTax.discountAmount, 10);
  assert.equal(summaryZeroTax.taxAmount, 0);
  assert.equal(summaryZeroTax.total, 90);

  // Negative tax validation
  assert.throws(() => calculateInvoiceSummary([{ qty: 1, unitPrice: 100 }], -5, 0), RangeError);

  // Boundary discounts: 0% and 100%
  const summary0Discount = calculateInvoiceSummary([{ qty: 1, unitPrice: 100 }], 10, 0);
  assert.equal(summary0Discount.subtotal, 100);
  assert.equal(summary0Discount.discountAmount, 0);
  assert.equal(summary0Discount.taxAmount, 10);
  assert.equal(summary0Discount.total, 110);

  const summary100Discount = calculateInvoiceSummary([{ qty: 1, unitPrice: 100 }], 10, 100);
  assert.equal(summary100Discount.subtotal, 100);
  assert.equal(summary100Discount.discountAmount, 100);
  assert.equal(summary100Discount.taxAmount, 0);
  assert.equal(summary100Discount.total, 0);

  // Out of bounds discounts (< 0, > 100)
  assert.throws(() => calculateInvoiceSummary([{ qty: 1, unitPrice: 100 }], 10, -1), RangeError);
  assert.throws(() => calculateInvoiceSummary([{ qty: 1, unitPrice: 100 }], 10, 101), RangeError);
});

test('calculateInvoiceSummary empty items array and invalid item structures', () => {
  const emptySummary = calculateInvoiceSummary([], 10, 15);
  assert.equal(emptySummary.subtotal, 0);
  assert.equal(emptySummary.discountAmount, 0);
  assert.equal(emptySummary.taxAmount, 0);
  assert.equal(emptySummary.total, 0);

  assert.throws(() => calculateInvoiceSummary('not-an-array'), TypeError);
  assert.throws(() => calculateInvoiceSummary([null]), TypeError);
  assert.throws(() => calculateInvoiceSummary([{ qty: '2', unitPrice: 50 }]), TypeError);
  assert.throws(() => calculateInvoiceSummary([{ qty: 2, unitPrice: '50' }]), TypeError);
  assert.throws(() => calculateInvoiceSummary([{ qty: 2 }]), TypeError);
});

test('Ledger core functionality', () => {
  const ledger = new Ledger();
  ledger.addEntry({ id: 'E1', account: 'assets', amount: 500, description: 'Capital' });
  ledger.addEntry({ id: 'E2', account: 'expenses', amount: -150, description: 'Supplies' });
  ledger.addEntry({ id: 'E3', account: 'assets', amount: 250, description: 'Revenue' });

  assert.equal(ledger.getBalance('assets'), 750);
  assert.equal(ledger.getBalance('expenses'), -150);
  assert.equal(ledger.getBalance('unknown-account'), 0);

  assert.throws(() => ledger.getBalance(123), TypeError);
  assert.throws(() => ledger.getBalance(null), TypeError);
  assert.throws(() => ledger.getBalance(undefined), TypeError);

  const assetsEntries = ledger.getEntriesByAccount('assets');
  assert.equal(assetsEntries.length, 2);
  assert.equal(assetsEntries[0].id, 'E1');
  assert.equal(assetsEntries[1].id, 'E3');

  const unknownEntries = ledger.getEntriesByAccount('unknown-account');
  assert.equal(unknownEntries.length, 0);

  assert.throws(() => ledger.getEntriesByAccount(123), TypeError);
  assert.throws(() => ledger.getEntriesByAccount(null), TypeError);
  assert.throws(() => ledger.getEntriesByAccount(undefined), TypeError);

  const summary = ledger.exportSummary();
  assert.equal(summary.totalEntries, 3);
  assert.deepEqual(summary.accounts, { assets: 750, expenses: -150 });

  // Test duplicate ID prevention
  assert.throws(() => {
    ledger.addEntry({ id: 'E1', account: 'assets', amount: 100 });
  }, /Duplicate entry id/);
});

test('Ledger.addEntry validation for invalid entries', () => {
  const ledger = new Ledger();

  // Missing id
  assert.throws(() => ledger.addEntry({ account: 'assets', amount: 100 }), /id/);
  assert.throws(() => ledger.addEntry({ id: '', account: 'assets', amount: 100 }), /id/);
  assert.throws(() => ledger.addEntry({ id: null, account: 'assets', amount: 100 }), /id/);
  assert.throws(() => ledger.addEntry({ id: undefined, account: 'assets', amount: 100 }), /id/);

  // Missing or non-string account
  assert.throws(() => ledger.addEntry({ id: 'E4', amount: 100 }), /account/);
  assert.throws(() => ledger.addEntry({ id: 'E5', account: '', amount: 100 }), /account/);
  assert.throws(() => ledger.addEntry({ id: 'E6', account: null, amount: 100 }), /account/);
  assert.throws(() => ledger.addEntry({ id: 'E7', account: 123, amount: 100 }), /account/);
  assert.throws(() => ledger.addEntry({ id: 'E8', account: {}, amount: 100 }), /account/);

  // Non-numeric amount
  assert.throws(() => ledger.addEntry({ id: 'E9', account: 'assets', amount: '100' }), TypeError);
  assert.throws(() => ledger.addEntry({ id: 'E10', account: 'assets', amount: null }), TypeError);
  assert.throws(() => ledger.addEntry({ id: 'E11', account: 'assets', amount: undefined }), TypeError);
  assert.throws(() => ledger.addEntry({ id: 'E12', account: 'assets', amount: NaN }), TypeError);
  assert.throws(() => ledger.addEntry({ id: 'E13', account: 'assets', amount: {} }), TypeError);

  // Non-object entry (arrays are typeof object in JS, so [] evaluates entry.id as undefined)
  assert.throws(() => ledger.addEntry(null), TypeError);
  assert.throws(() => ledger.addEntry(undefined), TypeError);
  assert.throws(() => ledger.addEntry('not-an-object'), TypeError);
  assert.throws(() => ledger.addEntry(123), TypeError);
  assert.throws(() => ledger.addEntry([]), /id/);
});

test('Validator core functionality', () => {
  assert.equal(isValidEmail('test@example.com'), true);
  assert.equal(isValidEmail('user.name+tag@sub.domain.org'), true);
  assert.equal(isValidEmail('invalid-email'), false);
  assert.equal(isValidEmail('missing-at-domain.com'), false);
  assert.equal(isValidEmail('missingdomain@'), false);
  assert.equal(isValidEmail('@missingusername.com'), false);
  assert.equal(isValidEmail('spaces in@domain.com'), false);
  assert.equal(isValidEmail('email@domain withspaces.com'), false);
  assert.equal(isValidEmail(null), false);
  assert.equal(isValidEmail(undefined), false);
  assert.equal(isValidEmail(12345), false);
  assert.equal(isValidEmail({}), false);
  assert.equal(isValidEmail(['test@example.com']), false);

  assert.equal(isValidInvoiceId('INV-2023-0001'), true);
  assert.equal(isValidInvoiceId('INV-1999-9999'), true);
  assert.equal(isValidInvoiceId('INV-2023-123'), false);
  assert.equal(isValidInvoiceId('INV-2023-12345'), false);
  assert.equal(isValidInvoiceId('INV-23-0001'), false);
  assert.equal(isValidInvoiceId('INV-ABCD-0001'), false);
  assert.equal(isValidInvoiceId('INC-2023-0001'), false);
  assert.equal(isValidInvoiceId('inv-2023-0001'), false);
  assert.equal(isValidInvoiceId('INV-2023-0001-EXTRA'), false);
  assert.equal(isValidInvoiceId(null), false);
  assert.equal(isValidInvoiceId(undefined), false);
  assert.equal(isValidInvoiceId(12345), false);
  assert.equal(isValidInvoiceId({}), false);
  assert.equal(isValidInvoiceId(['INV-2023-0001']), false);

  const payload = {
    invoiceId: 'INV-2023-0042',
    customerEmail: 'client@example.com',
    items: [
      { description: 'Consulting', qty: 10, unitPrice: 150 }
    ]
  };

  const result = validateInvoicePayload(payload);
  assert.equal(result.valid, true);
  assert.equal(result.errors.length, 0);
});
