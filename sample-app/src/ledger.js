export class Ledger {
  constructor() {
    this.entries = [];
  }

  addEntry(entry) {
    if (!entry || typeof entry !== 'object') {
      throw new TypeError('Entry must be an object.');
    }
    if (!entry.id) {
      throw new Error('Entry must have an id.');
    }
    if (this.entries.some(e => e.id === entry.id)) {
      throw new Error(`Duplicate entry id: ${entry.id}`);
    }
    if (!entry.account || typeof entry.account !== 'string') {
      throw new Error('Entry must have a valid account string.');
    }
    if (typeof entry.amount !== 'number' || Number.isNaN(entry.amount)) {
      throw new TypeError('Entry amount must be a number.');
    }

    this.entries.push({
      id: entry.id,
      account: entry.account,
      amount: entry.amount,
      date: entry.date ? new Date(entry.date) : new Date(),
      description: entry.description || ''
    });
    return this;
  }

  getBalance(account) {
    if (typeof account !== 'string') {
      throw new TypeError('Account must be a string.');
    }
    const filtered = this.getEntriesByAccount(account);
    const sum = filtered.reduce((acc, curr) => acc + curr.amount, 0);
    return Math.round(sum * 100) / 100;
  }

  getEntriesByAccount(account) {
    if (typeof account !== 'string') {
      throw new TypeError('Account must be a string.');
    }
    return this.entries.filter(e => e.account === account);
  }

  exportSummary() {
    const accountsMap = {};
    for (const entry of this.entries) {
      if (!accountsMap[entry.account]) {
        accountsMap[entry.account] = 0;
      }
      accountsMap[entry.account] += entry.amount;
    }

    const summary = {};
    for (const [acc, total] of Object.entries(accountsMap)) {
      summary[acc] = Math.round(total * 100) / 100;
    }

    return {
      totalEntries: this.entries.length,
      accounts: summary,
      exportedAt: new Date().toISOString()
    };
  }
}
