// Small vector helpers for profile math (vectors are plain number arrays).
export const zeros = (n) => new Array(n).fill(0);
export const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
export const norm = (a) => Math.sqrt(dot(a, a));
export const scale = (a, k) => a.map((x) => x * k);
export const addScaled = (a, b, k) => a.map((x, i) => x + b[i] * k);
export const normalize = (a) => { const n = norm(a); return n ? a.map((x) => x / n) : a; };
// Exponential decay factor for elapsed ms at a given half-life.
export const decay = (elapsedMs, halfLifeMs) => Math.pow(0.5, Math.max(0, elapsedMs) / halfLifeMs);
// pgvector values arrive as arrays once the type parser is registered, or as '[..]' text if a
// query raced the (async) registration: accept both.
export const asArr = (v) => (v == null ? null : Array.isArray(v) ? v : typeof v === 'string' ? JSON.parse(v) : Array.from(v));
