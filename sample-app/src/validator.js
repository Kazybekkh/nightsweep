export function isValidEmail(email) {
  if (typeof email !== 'string') {
    return false;
  }
  // Simple robust regex for email validation
  const emailRegex = /^[^\s@]+@[^\s@.]+\.[^\s@]+$/;
  return emailRegex.test(email);
}

export function isValidInvoiceId(id) {
  if (typeof id !== 'string') {
    return false;
  }
  // Format INV-YYYY-XXXX
  const invoiceIdRegex = /^INV-\d{4}-\d{4}$/;
  return invoiceIdRegex.test(id);
}

export function validateInvoicePayload(payload) {
  const errors = [];

  if (!payload || typeof payload !== 'object') {
    return { valid: false, errors: ['Payload must be an object.'] };
  }

  if (!isValidInvoiceId(payload.invoiceId)) {
    errors.push('Invalid or missing invoiceId (expected format INV-YYYY-XXXX).');
  }

  if (!isValidEmail(payload.customerEmail)) {
    errors.push('Invalid or missing customerEmail.');
  }

  if (!Array.isArray(payload.items) || payload.items.length === 0) {
    errors.push('Items must be a non-empty array.');
  } else {
    payload.items.forEach((item, index) => {
      if (!item || typeof item.description !== 'string' || item.description.trim() === '') {
        errors.push(`Item at index ${index} must have a description.`);
      }
      if (typeof item.qty !== 'number' || item.qty <= 0 || Number.isNaN(item.qty)) {
        errors.push(`Item at index ${index} must have a positive quantity.`);
      }
      if (typeof item.unitPrice !== 'number' || item.unitPrice < 0 || Number.isNaN(item.unitPrice)) {
        errors.push(`Item at index ${index} must have a non-negative unit price.`);
      }
    });
  }

  return {
    valid: errors.length === 0,
    errors
  };
}
