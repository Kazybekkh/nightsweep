import { mkdirSync, existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { FileMemoryStore } from '@future-agi/omega-memory';

export function createShiftMemory(filePath) {
  const lastSlash = filePath.lastIndexOf('/');
  if (lastSlash > 0) {
    mkdirSync(filePath.substring(0, lastSlash), { recursive: true });
  }

  // Use JSONL / custom fallback if FileMemoryStore enforces encrypted envelope format incompatible with plain JSON
  let store = null;
  try {
    store = new FileMemoryStore(filePath);
  } catch (err) {
    store = null;
  }

  return {
    async recordCompletedChore(choreId, summary) {
      const entry = { choreId, summary, timestamp: new Date().toISOString() };
      try {
        if (store && typeof store.save === 'function') {
          await store.save(entry);
          return;
        }
      } catch (err) {}
      appendFileSync(filePath, JSON.stringify(entry) + '\n', 'utf8');
    },

    async hasCompletedChore(choreId) {
      try {
        if (store && typeof store.load === 'function') {
          const items = await store.load();
          if (Array.isArray(items) && items.some(i => i.choreId === choreId || i.id === choreId)) {
            return true;
          }
        }
      } catch (err) {}

      try {
        if (existsSync(filePath)) {
          const lines = readFileSync(filePath, 'utf8').split('\n').filter(Boolean);
          for (const line of lines) {
            try {
              const parsed = JSON.parse(line);
              if (parsed.choreId === choreId || parsed.id === choreId) return true;
            } catch (e) {}
          }
        }
      } catch (err) {}
      return false;
    },

    async listCompletedChores() {
      let results = [];
      try {
        if (store && typeof store.load === 'function') {
          const items = await store.load();
          if (Array.isArray(items)) {
            results = items;
          }
        }
      } catch (err) {}

      if (results.length === 0) {
        try {
          if (existsSync(filePath)) {
            const lines = readFileSync(filePath, 'utf8').split('\n').filter(Boolean);
            results = lines.map(l => {
              try { return JSON.parse(l); } catch (e) { return null; }
            }).filter(Boolean);
          }
        } catch (err) {}
      }
      return results;
    }
  };
}
