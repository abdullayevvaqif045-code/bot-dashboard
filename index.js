const { Client, GatewayIntentBits } = require('discord.js');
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

// MongoDB bağlantısı
if (MONGO_URI) {
  mongoose.connect(MONGO_URI)
    .then(() => console.log('MongoDB qoşuldu'))
    .catch((err) => console.error('MongoDB xətası:', err.message));
}

// Sadə server ayarları sxemi
const guildConfigSchema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  prefix: { type: String, default: '!' },
  welcomeEnabled: { type: Boolean, default: false }
}, { timestamps: true });

const GuildConfig = mongoose.model('GuildConfig', guildConfigSchema);

// Discord Bot
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

client.once('ready', () => {
  console.log(`Bot aktivdir: ${client.user.tag}`);
});

client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild) return;

  let config = await GuildConfig.findOne({ guildId: message.guild.id }).catch(() => null);
  const prefix = config?.prefix || '!';

  if (message.content === `${prefix}ping`) {
    message.reply(`Pong! Gecikmə: ${client.ws.ping}ms`);
  }
});

if (TOKEN) {
  client.login(TOKEN).catch((err) => console.error('Bot login xətası:', err.message));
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
app.get('/', (req, res) => {
  res.render('index', {
    user: req.session.user || null,
    guilds: req.session.guilds || [],
    clientId: CLIENT_ID,
    botTag: client.user ? client.user.tag : 'Yüklənir...'
  });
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

    // Administrator icazəsi olan serverlər (0x8)
    const adminGuilds = guildsRes.data.filter((g) => (BigInt(g.permissions) & 0x8n) === 0x8n);

    req.session.user = userRes.data;
    req.session.guilds = adminGuilds;
    res.redirect('/');
  } catch (err) {
    console.error('OAuth2 xətası:', err.message);
    res.status(500).send('Discord girişində xəta baş verdi.');
  }
});

// Server idarə paneli
app.get('/manage/:guildId', async (req, res) => {
  if (!req.session.user) return res.redirect('/login');

  const { guildId } = req.params;
  const guild = (req.session.guilds || []).find((g) => g.id === guildId);
  if (!guild) return res.status(403).send('Bu serveri idarə etmək icazəniz yoxdur.');

  let config = await GuildConfig.findOne({ guildId }).catch(() => null);
  if (!config) {
    config = { guildId, prefix: '!', welcomeEnabled: false };
  }

  res.render('manage', { user: req.session.user, guild, config, saved: req.query.saved === '1' });
});

app.post('/manage/:guildId', async (req, res) => {
  if (!req.session.user) return res.redirect('/login');

  const { guildId } = req.params;
  const prefix = (req.body.prefix || '!').trim().slice(0, 5);
  const welcomeEnabled = req.body.welcomeEnabled === 'on';

  await GuildConfig.findOneAndUpdate(
    { guildId },
    { guildId, prefix, welcomeEnabled },
    { upsert: true, new: true }
  );

  res.redirect(`/manage/${guildId}?saved=1`);
});

// Çıxış
app.get('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

app.listen(PORT, () => {
  console.log(`Dashboard işləyir: http://localhost:${PORT}`);
});
  
