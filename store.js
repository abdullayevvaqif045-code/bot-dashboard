// Bellek içi tablolar + kalıcı yazma (Supabase ya da yerel dosya). Tüm ayarlar sunucu id + sunucu adıyla kaydedilir.
const { backend } = require('./persist');

const writeErrors = [];
const fail = (name, e) => { console.error(`[${name}] yazılamadı:`, e.message); writeErrors.push(e.message); };

class Table {
  constructor(name, keys) { this.name = name; this.keys = keys; this.map = new Map(); this.dirty = new Map(); }
  k(row) { return this.keys.map((x) => String(row[x])).join('|'); }
  async load() { for (const r of await backend.loadAll(this.name)) this.map.set(this.k(r), r); }
  get(...kv) { return this.map.get(kv.map(String).join('|')); }
  all() { return [...this.map.values()]; }
  where(fn) { return this.all().filter(fn); }
  set(row, { lazy = false } = {}) {
    const key = this.k(row);
    const merged = { ...(this.map.get(key) || {}), ...row };
    this.map.set(key, merged);
    if (lazy) this.dirty.set(key, merged);
    else backend.upsert(this.name, merged, this.keys.join(',')).catch((e) => fail(this.name, e));
    return merged;
  }
  del(where) {
    for (const [k, r] of this.map) if (Object.entries(where).every(([a, b]) => String(r[a]) === String(b))) { this.map.delete(k); this.dirty.delete(k); }
    backend.remove(this.name, where).catch((e) => fail(this.name, e));
  }
  async flush() {
    if (!this.dirty.size) return;
    const rows = [...this.dirty.values()]; this.dirty.clear();
    try { await backend.upsert(this.name, rows, this.keys.join(',')); } catch (e) { console.error(`[${this.name}] toplu yazma hatası:`, e.message); rows.forEach((r) => this.dirty.set(this.k(r), r)); }
  }
}

const T = {
  settings: new Table('kidneon_settings', ['guild_id', 'key']),
  levels: new Table('kidneon_levels', ['guild_id', 'user_id']),
  levelRoles: new Table('kidneon_level_roles', ['guild_id', 'level']),
  boosts: new Table('kidneon_boosts', ['guild_id', 'user_id']),
  rooms: new Table('kidneon_rooms', ['channel_id']),
  roleInfo: new Table('kidneon_role_info', ['guild_id', 'role_id']),
  tickets: new Table('kidneon_tickets', ['channel_id']),
  pending: new Table('kidneon_pending_roles', ['guild_id', 'user_id']),
  games: new Table('kidneon_games', ['guild_id', 'game']),
  invites: new Table('kidneon_invites', ['guild_id', 'user_id']),
  invited: new Table('kidneon_invited', ['guild_id', 'user_id']),
  giveaways: new Table('kidneon_giveaways', ['message_id']),
  rolepanels: new Table('kidneon_rolepanels', ['message_id']),
};

async function init() {
  for (const t of Object.values(T)) await t.load();
  setInterval(() => T.levels.flush(), 30000).unref?.();
}
async function flushAll() { for (const t of Object.values(T)) await t.flush(); require('./persist').file.flush(); }

// ---- Ayarlar (sunucu başına)
const settings = {
  get: (gid, key) => T.settings.get(gid, key)?.value ?? null,
  set(guild, key, value) { T.settings.set({ guild_id: guild.id, guild_name: guild.name, key, value: String(value), updated_at: new Date().toISOString() }); },
  del(guildId, key) { T.settings.del({ guild_id: guildId, key }); },
  all: (gid) => Object.fromEntries(T.settings.where((r) => r.guild_id === gid).map((r) => [r.key, r.value])),
  // Sunucu adı değişince tüm satırlardaki adı güncelle
  syncName(guild) {
    for (const r of T.settings.where((x) => x.guild_id === guild.id && x.guild_name !== guild.name)) T.settings.set({ ...r, guild_name: guild.name });
  },
};

module.exports = { T, init, flushAll, settings, writeErrors };
      
