// Kalıcılık katmanı: önce Supabase (NeonTV veritabanı); .env'de yoksa yerel JSON dosyası (data/kidneon.json).
// Tüm tablolar bellekte tutulur (hızlı okuma); yazmalar buraya arka planda gönderilir.
const fs = require('fs');
const path = require('path');

const URL_BASE = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const KEY = (process.env.SUPABASE_SERVICE_KEY || '').trim();
const useDb = Boolean(URL_BASE && KEY);
const enc = encodeURIComponent;

async function rest(method, pathQuery, { body, prefer, range } = {}) {
  const headers = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
  if (prefer) headers.Prefer = prefer;
  if (range) headers.Range = range;
  const res = await fetch(`${URL_BASE}/rest/v1/${pathQuery}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  if (!res.ok && res.status !== 416) {
    const hint = res.status === 401 || res.status === 403 ? ' (SUPABASE_SERVICE_KEY yanlış: publishable/anon değil, secret/service_role anahtarı gerekir)' : res.status === 404 ? ' (tablo yok: SQL 21 çalıştırıldı mı?)' : '';
    throw new Error(`DB ${res.status}${hint}: ${(await res.text()).slice(0, 150)}`);
  }
  const txt = await res.text();
  return txt ? JSON.parse(txt) : [];
}

// ---------------- Supabase
const db = {
  name: 'Supabase',
  async loadAll(table) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const rows = await rest('GET', `${table}?select=*`, { range: `${from}-${from + 999}` });
      out.push(...rows);
      if (rows.length < 1000) break;
    }
    return out;
  },
  async upsert(table, rows, conflict) {
    const list = [].concat(rows);
    for (let i = 0; i < list.length; i += 500) {
      await rest('POST', `${table}?on_conflict=${conflict}`, { body: list.slice(i, i + 500), prefer: 'resolution=merge-duplicates,return=minimal' });
    }
  },
  async remove(table, where) {
    const q = Object.entries(where).map(([k, v]) => `${k}=eq.${enc(v)}`).join('&');
    await rest('DELETE', `${table}?${q}`);
  },
};

// ---------------- Yerel dosya (yedek)
const DATA_DIR = path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'kidneon.json');
let fileData = null;
let timer = null;
const file = {
  name: 'yerel dosya (data/kidneon.json)',
  _load() {
    if (fileData) return;
    try { fileData = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { fileData = {}; }
  },
  _save() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(FILE + '.tmp', JSON.stringify(fileData));
        fs.renameSync(FILE + '.tmp', FILE);
      } catch (e) { console.error('Yerel kayıt yazılamadı:', e.message); }
    }, 1500);
    timer.unref?.();
  },
  async loadAll(table) { this._load(); return [...(fileData[table] || [])]; },
  async upsert(table, rows, conflict) {
    this._load();
    const keys = conflict.split(',');
    const arr = (fileData[table] ||= []);
    for (const r of [].concat(rows)) {
      const i = arr.findIndex((x) => keys.every((k) => String(x[k]) === String(r[k])));
      if (i >= 0) arr[i] = { ...arr[i], ...r }; else arr.push({ ...r });
    }
    this._save();
  },
  async remove(table, where) {
    this._load();
    fileData[table] = (fileData[table] || []).filter((x) => !Object.entries(where).every(([k, v]) => String(x[k]) === String(v)));
    this._save();
  },
  flush() {
    if (!fileData) return;
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(fileData)); } catch {}
  },
};

module.exports = { backend: useDb ? db : file, useDb, file };
