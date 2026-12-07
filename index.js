const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  EmbedBuilder
} = require('discord.js');
const express = require('express');
const session = require('express-session');
const mongoose = require('mongoose');
const axios = require('axios');
const path = require('path');

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;

const {
  TOKEN,
  CLIENT_ID,
  CLIENT_SECRET,
  CALLBACK_URL,
  MONGO_URI
} = process.env;

// Sistem logları (yaddaşda saxlanır)
const systemLogs = [];
function addLog(type, message) {
  const time = new Date().toLocaleTimeString('az-AZ', { hour12: false });
  systemLogs.unshift({ id: Date.now() + Math.random(), time, type, message });
  if (systemLogs.length > 60) systemLogs.pop();
}

// MongoDB bağlantısı
if (MONGO_URI) {
  mongoose.connect(MONGO_URI)
    .then(() => {
      console.log('MongoDB qoşuldu');
      addLog('INFO', 'MongoDB verilənlər bazasına qoşuldu.');
    })
    .catch((err) => {
      console.error('MongoDB xətası:', err.message);
      addLog('ERROR', `MongoDB xətası: ${err.message}`);
    });
}

// Server ayarları, limitsiz Oto Cevap və limitsiz Slash Komutlar sxemi
const guildConfigSchema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  prefix: { type: String, default: '/' },
  welcomeEnabled: { type: Boolean, default: false },
  autoReplyEnabled: { type: Boolean, default: true },
  autoReplies: {
    type: [
      {
        trigger: { type: String, required: true },
        response: { type: String, required: true }
      }
    ],
    default: [
      { trigger: 'sa', response: 'Aleykum salam! Xoş gəlmisən.' },
      { trigger: 'necesiz', response: 'Yaxşıyıq, sən necəsən?' }
    ]
  },
  customCommands: {
    type: [
      {
        name: { type: String, required: true },
        description: { type: String, default: 'Xüsusi əmr' },
        response: { type: String, required: true }
      }
    ],
    default: []
  },
  logsEnabled: { type: Boolean, default: true },
  disabledCommands: { type: [String], default: [] }
}, { timestamps: true });

const GuildConfig = mongoose.model('GuildConfig', guildConfigSchema);

// Təhlükəsiz yaddaş + MongoDB ehtiyat qatı (xəta və ilişmə olmasın deyə)
const memoryConfigs = new Map();

function defaultCfg(guildId) {
  return {
    guildId,
    prefix: '/',
    welcomeEnabled: false,
    autoReplyEnabled: true,
    autoReplies: [
      { trigger: 'sa', response: 'Aleykum salam! Xoş gəlmisən.' },
      { trigger: 'necesiz', response: 'Yaxşıyıq, sən necəsən?' }
    ],
    customCommands: [],
    logsEnabled: true,
    disabledCommands: []
  };
}

function runWithTimeout(promise, ms = 2000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('DB_TIMEOUT')), ms))
  ]);
}

async function getConfigSafe(guildId) {
  if (!guildId) return defaultCfg('');
  const cached = memoryConfigs.get(guildId);
  if (mongoose.connection.readyState === 1) {
    try {
      const doc = await runWithTimeout(GuildConfig.findOne({ guildId }).lean());
      if (doc) {
        const merged = { ...defaultCfg(guildId), ...doc };
        memoryConfigs.set(guildId, merged);
        return merged;
      }
    } catch (_) {}
  }
  return cached || defaultCfg(guildId);
}

async function setConfigSafe(guildId, data) {
  const next = { ...defaultCfg(guildId), ...data, guildId };
  memoryConfigs.set(guildId, next);

  if (mongoose.connection.readyState === 1) {
    try {
      await runWithTimeout(
        GuildConfig.findOneAndUpdate({ guildId }, next, { upsert: true, new: true })
      );
    } catch (err) {
      console.error('MongoDB yazma xətası (yaddaşda saxlandı):', err.message);
    }
  }
  return next;
}

// Əsas sistem Slash (/) əmrləri
const baseSlashCommands = [
  new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Botun gecikməsini və statusunu göstərir'),
  new SlashCommandBuilder()
    .setName('serverinfo')
    .setDescription('Cari Discord serveri haqqında məlumat verir'),
  new SlashCommandBuilder()
    .setName('help')
    .setDescription('VexoriaMC botunun bütün əmrlərini göstərir')
].map((cmd) => cmd.toJSON());

// Global sistem əmrlərini qeydiyyatdan keçir
async function registerGlobalCommands() {
  if (!TOKEN || !CLIENT_ID) return;
  try {
    const rest = new REST({ version: '10' }).setToken(TOKEN);
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: baseSlashCommands });
    console.log('Əsas Slash (/) əmrləri qeydiyyatdan keçdi.');
    addLog('INFO', 'Əsas Slash (/) əmrləri yeniləndi.');
  } catch (err) {
    console.error('Global slash xətası:', err.message);
    addLog('ERROR', `Global slash xətası: ${err.message}`);
  }
}

// Konkret server üçün əlavə edilmiş xüsusi /əmrləri Discord-da sinxronlaşdır
async function syncGuildSlashCommands(guildId) {
  if (!TOKEN || !CLIENT_ID || !guildId) return;
  try {
    const config = await getConfigSafe(guildId);
    const customList = (config?.customCommands || []).map((c) =>
      new SlashCommandBuilder()
        .setName(c.name)
        .setDescription((c.description || 'Xüsusi əmr').slice(0, 100))
        .toJSON()
    );

    const rest = new REST({ version: '10' }).setToken(TOKEN);
    await rest.put(Routes.applicationGuildCommands(CLIENT_ID, guildId), { body: customList });
    addLog('CMD', `Server (${guildId}) üçün ${customList.length} xüsusi /əmr yeniləndi.`);
  } catch (err) {
    console.error('Guild slash sinxronizasiya xətası:', err.message);
    addLog('ERROR', `Guild slash xətası (${guildId}): ${err.message}`);
  }
}

// Discord Bot
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

client.once('ready', async () => {
  console.log(`Bot aktivdir: ${client.user.tag}`);
  addLog('ONLINE', `Bot aktivdir: ${client.user.tag}`);
  await registerGlobalCommands();

  const configs = Array.from(memoryConfigs.values());
  for (const cfg of configs) {
    if (cfg.customCommands && cfg.customCommands.length > 0) {
      await syncGuildSlashCommands(cfg.guildId);
    }
  }
});

// Slash (/) əmrlərinin icrası (həm sistem, həm xüsusi əmrlər)
client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  const { commandName, guild } = interaction;
  const config = guild ? await getConfigSafe(guild.id) : null;

  if (config && Array.isArray(config.customCommands)) {
    const customCmd = config.customCommands.find((c) => c.name === commandName);
    if (customCmd) {
      await interaction.reply(customCmd.response);
      if (config.logsEnabled !== false) {
        addLog('CMD', `${interaction.user.tag} /${commandName} xüsusi əmrini işlətdi.`);
      }
      return;
    }
  }

  if (config?.disabledCommands?.includes(commandName)) {
    return interaction.reply({
      content: `\`/${commandName}\` əmri paneldən söndürülüb.`,
      ephemeral: true
    });
  }

  if (commandName === 'ping') {
    await interaction.reply(`Pong! Gecikmə: **${client.ws.ping}ms** | Sistem: **Online**`);
    if (!config || config.logsEnabled !== false) {
      addLog('CMD', `${interaction.user.tag} /ping əmrini işlətdi.`);
    }
  } else if (commandName === 'serverinfo') {
    if (!guild) {
      return interaction.reply({ content: 'Bu əmr yalnız server daxilində işləyir.', ephemeral: true });
    }
    const embed = new EmbedBuilder()
      .setColor(0xef4444)
      .setTitle(`${guild.name} — Server Məlumatı`)
      .addFields(
        { name: 'Server ID', value: `\`${guild.id}\``, inline: true },
        { name: 'Üzv sayı', value: `${guild.memberCount || 'Bilinmir'}`, inline: true },
        { name: 'Aktiv Prefix', value: `\`${config?.prefix || '/'}\``, inline: true }
      )
      .setTimestamp();
    await interaction.reply({ embeds: [embed] });
    if (!config || config.logsEnabled !== false) {
      addLog('CMD', `${interaction.user.tag} /serverinfo əmrini işlətdi.`);
    }
  } else if (commandName === 'help') {
    const customNames = (config?.customCommands || []).map((c) => `• \`/${c.name}\` — ${c.description}`);
    const lines = [
      '**VexoriaMC Sistem Əmrləri:**',
      '• `/ping` — Botun gecikməsini yoxlayır',
      '• `/serverinfo` — Server məlumatlarını göstərir',
      '• `/help` — Əmr siyahısını göstərir'
    ];
    if (customNames.length > 0) {
      lines.push('', '**Xüsusi Server Əmrləri:**', ...customNames);
    }
    await interaction.reply(lines.join('\n'));
  }
});

// Mesaj əmrləri və limitsiz Oto Cevap
client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild) return;

  const config = await getConfigSafe(message.guild.id);
  const prefix = config?.prefix || '/';

  if (config?.autoReplyEnabled !== false && Array.isArray(config?.autoReplies)) {
    const contentLower = message.content.trim().toLowerCase();
    const matched = config.autoReplies.find(
      (item) => item.trigger && item.trigger.trim().toLowerCase() === contentLower
    );
    if (matched) {
      await message.reply(matched.response).catch(() => {});
      if (config.logsEnabled !== false) {
        addLog('AUTOREPLY', `${message.guild.name}: "${matched.trigger}" -> cavab verildi.`);
      }
      return;
    }
  }

  if (message.content === `${prefix}ping` || message.content === '!ping') {
    if (config?.disabledCommands?.includes('ping')) return;
    await message.reply(`Pong! Gecikmə: **${client.ws.ping}ms**`);
    if (!config || config.logsEnabled !== false) {
      addLog('CMD', `${message.author.tag} ${prefix}ping əmrini işlətdi.`);
    }
  }
});

if (TOKEN) {
  client.login(TOKEN).catch((err) => {
    console.error('Bot login xətası:', err.message);
    addLog('ERROR', `Bot login xətası: ${err.message}`);
  });
}

// Express və EJS ayarları
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(session({
  secret: CLIENT_SECRET || 'gizli-sessiya-acari',
  resave: false,
  saveUninitialized: false
}));

// Ana səhifə
app.get('/', async (req, res) => {
  const tab = req.query.tab || 'overview';
  const selectedGuildId = req.query.guild || (req.session.guilds?.[0]?.id) || null;

  let activeConfig = null;
  if (selectedGuildId) {
    activeConfig = await getConfigSafe(selectedGuildId);
  }

  res.render('index', {
    user: req.session.user || null,
    guilds: req.session.guilds || [],
    selectedGuildId,
    activeConfig: activeConfig || defaultCfg(selectedGuildId || ''),
    tab,
    logs: systemLogs,
    clientId: CLIENT_ID,
    botTag: client.user ? client.user.tag : 'VexoriaMC-Bot',
    botOnline: Boolean(client.user),
    ping: client.ws.ping >= 0 ? client.ws.ping : 0,
    guildCount: client.guilds?.cache?.size || 0,
    saved: req.query.saved === '1',
    errorMsg: req.query.err || null
  });
});

// Yeni Oto Cevap əlavə et
app.post('/autoreply/add', async (req, res) => {
  try {
    if (!req.session.user) return res.redirect('/login');

    const guildId = req.body.guildId;
    const trigger = (req.body.trigger || '').trim().slice(0, 100);
    const response = (req.body.response || '').trim().slice(0, 1000);

    if (!guildId || !trigger || !response) {
      return res.redirect(`/?tab=autoreply&guild=${encodeURIComponent(guildId || '')}&err=Bos+sahe+buraxmayin`);
    }

    const hasPermission = (req.session.guilds || []).some((g) => g.id === guildId);
    if (!hasPermission) return res.status(403).send('İcazə yoxdur.');

    const config = await getConfigSafe(guildId);
    const list = [...(config.autoReplies || [])];

    const existingIndex = list.findIndex(
      (item) => item.trigger.toLowerCase() === trigger.toLowerCase()
    );

    if (existingIndex >= 0) {
      list[existingIndex] = { trigger, response };
    } else {
      list.push({ trigger, response });
    }

    await setConfigSafe(guildId, { ...config, autoReplies: list });
    addLog('AUTOREPLY', `Yeni oto-cevap əlavə edildi: "${trigger}"`);
    return res.redirect(`/?tab=autoreply&guild=${encodeURIComponent(guildId)}&saved=1`);
  } catch (err) {
    console.error('Oto-cevap əlavə xətası:', err.message);
    return res.redirect(`/?tab=autoreply&guild=${encodeURIComponent(req.body.guildId || '')}&err=Xeta+bas+verdi`);
  }
});

// Oto Cevap sil
app.post('/autoreply/delete', async (req, res) => {
  try {
    if (!req.session.user) return res.redirect('/login');

    const { guildId, index } = req.body;
    const hasPermission = (req.session.guilds || []).some((g) => g.id === guildId);
    if (!hasPermission) return res.status(403).send('İcazə yoxdur.');

    const config = await getConfigSafe(guildId);
    const list = [...(config.autoReplies || [])];
    const idx = Number(index);
    if (!Number.isNaN(idx) && idx >= 0 && idx < list.length) {
      const removed = list.splice(idx, 1);
      await setConfigSafe(guildId, { ...config, autoReplies: list });
      addLog('AUTOREPLY', `Oto-cevap silindi: "${removed[0]?.trigger}"`);
    }

    return res.redirect(`/?tab=autoreply&guild=${encodeURIComponent(guildId)}&saved=1`);
  } catch (err) {
    console.error('Oto-cevap silmə xətası:', err.message);
    return res.redirect(`/?tab=autoreply&guild=${encodeURIComponent(req.body.guildId || '')}&err=Xeta+bas+verdi`);
  }
});

// Yeni xüsusi Slash (/) əmri əlavə et
app.post('/commands/add', async (req, res) => {
  try {
    if (!req.session.user) return res.redirect('/login');

    const guildId = req.body.guildId;
    const rawName = (req.body.name || '').trim().toLowerCase().replace(/^\/+/, '');
    const cleanName = rawName.replace(/[^a-z0-9_-]/g, '').slice(0, 32);
    const description = (req.body.description || 'Xüsusi əmr').trim().slice(0, 100);
    const response = (req.body.response || '').trim().slice(0, 1500);

    if (!guildId || !cleanName || !response) {
      return res.redirect(`/?tab=commands&guild=${encodeURIComponent(guildId || '')}&err=Emr+adi+(ingilis+herfleri)+ve+cavab+yazilmalidir`);
    }

    if (['ping', 'serverinfo', 'help'].includes(cleanName)) {
      return res.redirect(`/?tab=commands&guild=${encodeURIComponent(guildId)}&err=Bu+ad+sistem+emri+ucun+ayrilib`);
    }

    const hasPermission = (req.session.guilds || []).some((g) => g.id === guildId);
    if (!hasPermission) return res.status(403).send('İcazə yoxdur.');

    const config = await getConfigSafe(guildId);
    const list = [...(config.customCommands || [])];

    const existingIdx = list.findIndex((c) => c.name === cleanName);
    if (existingIdx >= 0) {
      list[existingIdx] = { name: cleanName, description, response };
    } else {
      list.push({ name: cleanName, description, response });
    }

    await setConfigSafe(guildId, { ...config, customCommands: list });
    syncGuildSlashCommands(guildId).catch((err) => console.error('Sync xətası:', err.message));
    return res.redirect(`/?tab=commands&guild=${encodeURIComponent(guildId)}&saved=1`);
  } catch (err) {
    console.error('Əmr əlavə xətası:', err.message);
    return res.redirect(`/?tab=commands&guild=${encodeURIComponent(req.body.guildId || '')}&err=Xeta+bas+verdi`);
  }
});

// Xüsusi Slash (/) əmrini sil
app.post('/commands/delete', async (req, res) => {
  try {
    if (!req.session.user) return res.redirect('/login');

    const { guildId, name } = req.body;
    const hasPermission = (req.session.guilds || []).some((g) => g.id === guildId);
    if (!hasPermission) return res.status(403).send('İcazə yoxdur.');

    const config = await getConfigSafe(guildId);
    const list = (config.customCommands || []).filter((c) => c.name !== name);

    await setConfigSafe(guildId, { ...config, customCommands: list });
    syncGuildSlashCommands(guildId).catch((err) => console.error('Sync xətası:', err.message));

    return res.redirect(`/?tab=commands&guild=${encodeURIComponent(guildId)}&saved=1`);
  } catch (err) {
    console.error('Əmr silmə xətası:', err.message);
    return res.redirect(`/?tab=commands&guild=${encodeURIComponent(req.body.guildId || '')}&err=Xeta+bas+verdi`);
  }
});

// Ümumi ayarları və sistem əmrlərini yadda saxla
app.post('/save-settings', async (req, res) => {
  try {
    if (!req.session.user) return res.redirect('/login');

    const guildId = req.body.guildId || req.session.guilds?.[0]?.id;
    const tab = req.body.tab || 'settings';
    if (!guildId) return res.redirect('/?tab=' + tab);

    const hasPermission = (req.session.guilds || []).some((g) => g.id === guildId);
    if (!hasPermission) return res.status(403).send('Bu serveri idarə etmək icazəniz yoxdur.');

    const current = await getConfigSafe(guildId);

    const prefix = req.body.prefix !== undefined
      ? (req.body.prefix || '/').trim().slice(0, 5)
      : (current?.prefix || '/');

    const welcomeEnabled = req.body.welcomeEnabled !== undefined
      ? req.body.welcomeEnabled === 'on'
      : Boolean(current?.welcomeEnabled);

    const autoReplyEnabled = req.body.autoReplyEnabled !== undefined
      ? req.body.autoReplyEnabled === 'on'
      : (current?.autoReplyEnabled !== undefined ? current.autoReplyEnabled : true);

    const logsEnabled = req.body.logsEnabled !== undefined
      ? req.body.logsEnabled === 'on'
      : (current?.logsEnabled !== undefined ? current.logsEnabled : true);

    let disabledCommands = current?.disabledCommands || [];
    if (req.body.commandForm === '1') {
      const allCmds = ['ping', 'serverinfo', 'help'];
      const enabledList = Array.isArray(req.body.enabledCommands)
        ? req.body.enabledCommands
        : (req.body.enabledCommands ? [req.body.enabledCommands] : []);
      disabledCommands = allCmds.filter((c) => !enabledList.includes(c));
    }

    await setConfigSafe(guildId, {
      ...current,
      prefix,
      welcomeEnabled,
      autoReplyEnabled,
      logsEnabled,
      disabledCommands
    });

    addLog('PANEL', `Server (${guildId}) üçün ayarlar yeniləndi.`);
    return res.redirect(`/?tab=${encodeURIComponent(tab)}&guild=${encodeURIComponent(guildId)}&saved=1`);
  } catch (err) {
    console.error('Ayar saxlama xətası:', err.message);
    return res.redirect(`/?tab=settings&guild=${encodeURIComponent(req.body.guildId || '')}&err=Xeta+bas+verdi`);
  }
});

// Discord OAuth2 giriş
app.get('/login', (req, res) => {
  if (!CLIENT_ID || !CALLBACK_URL) {
    return res.status(500).send('CLIENT_ID və ya CALLBACK_URL təyin edilməyib.');
  }
  const url = `https://discord.com/api/oauth2/authorize?client_id=${encodeURIComponent(CLIENT_ID)}&redirect_uri=${encodeURIComponent(CALLBACK_URL)}&response_type=code&scope=identify%20guilds`;
  res.redirect(url);
});

// Discord OAuth2 callback
app.get('/callback', async (req, res) => {
  const { code } = req.query;
  if (!code) return res.redirect('/');

  try {
    const params = new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      grant_type: 'authorization_code',
      code,
      redirect_uri: CALLBACK_URL
    });

    const tokenRes = await axios.post('https://discord.com/api/oauth2/token', params.toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });

    const accessToken = tokenRes.data.access_token;

    const [userRes, guildsRes] = await Promise.all([
      axios.get('https://discord.com/api/users/@me', {
        headers: { Authorization: `Bearer ${accessToken}` }
      }),
      axios.get('https://discord.com/api/users/@me/guilds', {
        headers: { Authorization: `Bearer ${accessToken}` }
      })
    ]);

    const adminGuilds = guildsRes.data.filter((g) => (BigInt(g.permissions) & 0x8n) === 0x8n);

    req.session.user = userRes.data;
    req.session.guilds = adminGuilds;
    addLog('AUTH', `${userRes.data.username} panelə daxil oldu.`);
    res.redirect('/');
  } catch (err) {
    console.error('OAuth2 xətası:', err.message);
    addLog('ERROR', `OAuth2 giriş xətası: ${err.message}`);
    res.status(500).send('Discord girişində xəta baş verdi.');
  }
});

// Köhnə /manage/:guildId yönləndirməsi
app.get('/manage/:guildId', (req, res) => {
  res.redirect(`/?tab=settings&guild=${encodeURIComponent(req.params.guildId)}`);
});

// Çıxış
app.get('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

app.listen(PORT, () => {
  console.log(`Dashboard işləyir: http://localhost:${PORT}`);
  addLog('INFO', `Dashboard ${PORT} portunda işə düşdü.`);
});
