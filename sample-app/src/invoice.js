export function calculateLineTotal(qty, unitPrice) {
  if (typeof qty !== 'number' || typeof unitPrice !== 'number' || Number.isNaN(qty) || Number.isNaN(unitPrice)) {
    throw new TypeError('Quantity and unit price must be valid numbers.');
  }
  if (qty < 0 || unitPrice < 0) {
    throw new RangeError('Quantity and unit price cannot be negative.');
  }
  const total = qty * unitPrice;
  return Math.round(total * 100) / 100;
}

export function calculateInvoiceSummary(items, taxRate = 0, discountPercent = 0) {
  if (!Array.isArray(items)) {
    throw new TypeError('Items must be an array.');
  }
  if (typeof taxRate !== 'number' || taxRate < 0) {
    throw new RangeError('Tax rate must be a non-negative number.');
  }
  if (typeof discountPercent !== 'number' || discountPercent < 0 || discountPercent > 100) {
    throw new RangeError('Discount percent must be between 0 and 100.');
  }

  let subtotal = 0;
  for (const item of items) {
    if (!item || typeof item.qty !== 'number' || typeof item.unitPrice !== 'number') {
      throw new TypeError('Each item must have numeric qty and unitPrice.');
    }
    subtotal += calculateLineTotal(item.qty, item.unitPrice);
  }
  subtotal = Math.round(subtotal * 100) / 100;

  const discountAmount = Math.round((subtotal * (discountPercent / 100)) * 100) / 100;
  const taxableAmount = Math.max(0, subtotal - discountAmount);
  const taxAmount = Math.round((taxableAmount * (taxRate / 100)) * 100) / 100;
  const total = Math.round((taxableAmount + taxAmount) * 100) / 100;

  return {
    subtotal,
    discountAmount,
    taxAmount,
    total
  };
}

export function formatCurrency(amount, currency = 'USD') {
  if (typeof amount !== 'number' || Number.isNaN(amount)) {
    throw new TypeError('Amount must be a valid number.');
  }
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency
    }).format(amount);
  } catch (err) {
    throw new RangeError(`Invalid currency code: ${currency}`);
  }
}
