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
const PORT = process.env.PORT || 3000;

const {
  TOKEN,
  CLIENT_ID,
  CLIENT_SECRET,
  CALLBACK_URL,
  MONGO_URI
} = process.env;

// Son sistem logları (yaddaşda saxlanır)
const systemLogs = [];
function addLog(type, message) {
  const time = new Date().toLocaleTimeString('az-AZ', { hour12: false });
  systemLogs.unshift({ id: Date.now() + Math.random(), time, type, message });
  if (systemLogs.length > 50) systemLogs.pop();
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

// Server ayarları sxemi
const guildConfigSchema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  prefix: { type: String, default: '/' },
  welcomeEnabled: { type: Boolean, default: false },
  autoReplyEnabled: { type: Boolean, default: false },
  autoReplyTrigger: { type: String, default: 'salam' },
  autoReplyResponse: { type: String, default: 'Salam! VexoriaMC botuna xoş gəlmisən.' },
  logsEnabled: { type: Boolean, default: true },
  disabledCommands: { type: [String], default: [] }
}, { timestamps: true });

const GuildConfig = mongoose.model('GuildConfig', guildConfigSchema);

// Slash (/) əmrlərinin siyahısı
const slashCommands = [
  new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Botun gecikməsini və statusunu göstərir'),
  new SlashCommandBuilder()
    .setName('serverinfo')
    .setDescription('Cari Discord serveri haqqında məlumat verir'),
  new SlashCommandBuilder()
    .setName('help')
    .setDescription('VexoriaMC botunun mövcud əmrlərini göstərir')
].map((cmd) => cmd.toJSON());

async function registerSlashCommands() {
  if (!TOKEN || !CLIENT_ID) return;
  try {
    const rest = new REST({ version: '10' }).setToken(TOKEN);
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: slashCommands });
    console.log('Slash (/) əmrləri uğurla qeydiyyatdan keçdi.');
    addLog('INFO', 'Slash (/) əmrləri Discord-da yeniləndi.');
  } catch (err) {
    console.error('Slash əmr qeydiyyat xətası:', err.message);
    addLog('ERROR', `Slash əmr qeydiyyat xətası: ${err.message}`);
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
  await registerSlashCommands();
});

// Slash (/) əmrlərinin icrası
client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  const { commandName, guild } = interaction;
  let config = null;
  if (guild) {
    config = await GuildConfig.findOne({ guildId: guild.id }).catch(() => null);
  }

  if (config && Array.isArray(config.disabledCommands) && config.disabledCommands.includes(commandName)) {
    return interaction.reply({
      content: `\`/${commandName}\` əmri bu serverdə paneldən söndürülüb.`,
      ephemeral: true
    });
  }

  if (commandName === 'ping') {
    await interaction.reply(`Pong! Gecikmə: **${client.ws.ping}ms** | Sistem: **Online**`);
    if (!config || config.logsEnabled) {
      addLog('CMD', `${interaction.user.tag} /ping əmrini işlətdi (${guild ? guild.name : 'DM'}).`);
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
    if (!config || config.logsEnabled) {
      addLog('CMD', `${interaction.user.tag} /serverinfo əmrini işlətdi (${guild.name}).`);
    }
  } else if (commandName === 'help') {
    await interaction.reply(
      '**VexoriaMC Bot Əmrləri:**\n' +
      '• `/ping` — Botun gecikməsini yoxlayır\n' +
      '• `/serverinfo` — Server məlumatlarını göstərir\n' +
      '• `/help` — Əmr siyahısını göstərir'
    );
  }
});

// Mesaj əmrləri və Oto Cevap
client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild) return;

  const config = await GuildConfig.findOne({ guildId: message.guild.id }).catch(() => null);
  const prefix = config?.prefix || '/';

  // Oto Cevap yoxlanışı
  if (config?.autoReplyEnabled && config.autoReplyTrigger && config.autoReplyResponse) {
    const contentLower = message.content.trim().toLowerCase();
    const triggerLower = config.autoReplyTrigger.trim().toLowerCase();
    if (triggerLower && contentLower === triggerLower) {
      await message.reply(config.autoReplyResponse).catch(() => {});
      if (config.logsEnabled) {
        addLog('AUTOREPLY', `${message.guild.name}: "${config.autoReplyTrigger}" açar sözünə cavab verildi.`);
      }
      return;
    }
  }

  // Prefix əmri (!ping və ya seçilmiş prefix + ping)
  if (message.content === `${prefix}ping` || message.content === '!ping') {
    if (config?.disabledCommands?.includes('ping')) return;
    await message.reply(`Pong! Gecikmə: **${client.ws.ping}ms**`);
    if (!config || config.logsEnabled) {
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

// Ana səhifə (Tünd panel + yan menyu)
app.get('/', async (req, res) => {
  const tab = req.query.tab || 'overview';
  const selectedGuildId = req.query.guild || (req.session.guilds?.[0]?.id) || null;

  let activeConfig = null;
  if (selectedGuildId) {
    activeConfig = await GuildConfig.findOne({ guildId: selectedGuildId }).catch(() => null);
  }

  res.render('index', {
    user: req.session.user || null,
    guilds: req.session.guilds || [],
    selectedGuildId,
    activeConfig: activeConfig || {
      guildId: selectedGuildId || '',
      prefix: '/',
      welcomeEnabled: false,
      autoReplyEnabled: false,
      autoReplyTrigger: 'salam',
      autoReplyResponse: 'Salam! VexoriaMC botuna xoş gəlmisən.',
      logsEnabled: true,
      disabledCommands: []
    },
    tab,
    logs: systemLogs,
    clientId: CLIENT_ID,
    botTag: client.user ? client.user.tag : 'VexoriaMC-Bot',
    botOnline: Boolean(client.user),
    ping: client.ws.ping >= 0 ? client.ws.ping : 0,
    guildCount: client.guilds?.cache?.size || 0,
    saved: req.query.saved === '1'
  });
});

// Paneldən ayarları yadda saxlamaq
app.post('/save-settings', async (req, res) => {
  if (!req.session.user) return res.redirect('/login');

  const guildId = req.body.guildId || req.session.guilds?.[0]?.id;
  const tab = req.body.tab || 'settings';
  if (!guildId) return res.redirect('/?tab=' + tab);

  const hasPermission = (req.session.guilds || []).some((g) => g.id === guildId);
  if (!hasPermission) return res.status(403).send('Bu serveri idarə etmək icazəniz yoxdur.');

  const current = await GuildConfig.findOne({ guildId }).catch(() => null);

  const prefix = req.body.prefix !== undefined
    ? (req.body.prefix || '/').trim().slice(0, 5)
    : (current?.prefix || '/');

  const welcomeEnabled = req.body.welcomeEnabled !== undefined
    ? req.body.welcomeEnabled === 'on'
    : Boolean(current?.welcomeEnabled);

  const autoReplyEnabled = req.body.autoReplyEnabled !== undefined
    ? req.body.autoReplyEnabled === 'on'
    : Boolean(current?.autoReplyEnabled);

  const logsEnabled = req.body.logsEnabled !== undefined
    ? req.body.logsEnabled === 'on'
    : (current?.logsEnabled !== undefined ? current.logsEnabled : true);

  const autoReplyTrigger = req.body.autoReplyTrigger !== undefined
    ? req.body.autoReplyTrigger.trim().slice(0, 100)
    : (current?.autoReplyTrigger || 'salam');

  const autoReplyResponse = req.body.autoReplyResponse !== undefined
    ? req.body.autoReplyResponse.trim().slice(0, 500)
    : (current?.autoReplyResponse || 'Salam! VexoriaMC botuna xoş gəlmisən.');

  let disabledCommands = current?.disabledCommands || [];
  if (req.body.commandForm === '1') {
    const allCmds = ['ping', 'serverinfo', 'help'];
    const enabledList = Array.isArray(req.body.enabledCommands)
      ? req.body.enabledCommands
      : (req.body.enabledCommands ? [req.body.enabledCommands] : []);
    disabledCommands = allCmds.filter((c) => !enabledList.includes(c));
  }

  await GuildConfig.findOneAndUpdate(
    { guildId },
    {
      guildId,
      prefix,
      welcomeEnabled,
      autoReplyEnabled,
      autoReplyTrigger,
      autoReplyResponse,
      logsEnabled,
      disabledCommands
    },
    { upsert: true, new: true }
  );

  addLog('PANEL', `Server (${guildId}) üçün ayarlar yeniləndi (${tab}).`);
  res.redirect(`/?tab=${encodeURIComponent(tab)}&guild=${encodeURIComponent(guildId)}&saved=1`);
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

// Köhnə /manage/:guildId marşrutunu yeni panelə yönləndir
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
