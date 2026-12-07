const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  PermissionsBitField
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
  MONGO_URI,
  GEMINI_API_KEY,
  OPENAI_API_KEY
} = process.env;

// Sistem logları (yaddaşda saxlanır)
const systemLogs = [];
function addLog(type, message) {
  const time = new Date().toLocaleTimeString('az-AZ', { hour12: false });
  systemLogs.unshift({ id: Date.now() + Math.random(), time, type, message });
  if (systemLogs.length > 80) systemLogs.pop();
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
  aiEnabled: { type: Boolean, default: true },
  aiChannelId: { type: String, default: '' },
  aiSystemPrompt: {
    type: String,
    default: 'Sən VexoriaMC Discord serverinin səmimi, qısa və köməksevər Azərbaycan dilli AI köməkçisisən.'
  },
  levelEnabled: { type: Boolean, default: true },
  levelChannelId: { type: String, default: '' },
  ticketEnabled: { type: Boolean, default: true },
  ticketPanelChannelId: { type: String, default: '' },
  ticketCategoryId: { type: String, default: '' },
  tempVoiceEnabled: { type: Boolean, default: true },
  tempVoiceTriggerId: { type: String, default: '' },
  logsEnabled: { type: Boolean, default: true },
  disabledCommands: { type: [String], default: [] }
}, { timestamps: true });

const GuildConfig = mongoose.model('GuildConfig', guildConfigSchema);

// Təhlükəsiz yaddaş + MongoDB ehtiyat qatı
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
    aiEnabled: true,
    aiChannelId: '',
    aiSystemPrompt: 'Sən VexoriaMC Discord serverinin səmimi, qısa və köməksevər Azərbaycan dilli AI köməkçisisən.',
    levelEnabled: true,
    levelChannelId: '',
    ticketEnabled: true,
    ticketPanelChannelId: '',
    ticketCategoryId: '',
    tempVoiceEnabled: true,
    tempVoiceTriggerId: '',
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

// ========================
// AI MÜHƏRRİKİ (GEMINI + OPENAI)
// ========================
async function askGemini(cleanPrompt, systemPrompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const res = await axios.post(
    url,
    {
      contents: [
        {
          parts: [
            {
              text: `${systemPrompt || 'Sən köməksevər AI asistansan.'}\n\nİstifadəçi: ${cleanPrompt}\nCavab (qısa və aydın):`
            }
          ]
        }
      ]
    },
    { timeout: 10000 }
  );
  const reply = res.data?.candidates?.[0]?.content?.parts?.[0]?.text;
  return reply ? reply.trim().slice(0, 1800) : null;
}

async function askOpenAI(cleanPrompt, systemPrompt) {
  const res = await axios.post(
    'https://api.openai.com/v1/chat/completions',
    {
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: systemPrompt || 'Sən köməksevər AI asistansan.' },
        { role: 'user', content: cleanPrompt }
      ],
      max_tokens: 500
    },
    {
      headers: {
        Authorization: `Bearer ${OPENAI_API_KEY}`,
        'Content-Type': 'application/json'
      },
      timeout: 10000
    }
  );
  const reply = res.data?.choices?.[0]?.message?.content;
  return reply ? reply.trim().slice(0, 1800) : null;
}

async function generateAIReply(userPrompt, systemPrompt) {
  const cleanPrompt = (userPrompt || '').trim();
  if (!cleanPrompt) return 'Buyur, nə soruşmaq istəyirsən?';

  if (GEMINI_API_KEY) {
    try {
      const gemReply = await askGemini(cleanPrompt, systemPrompt);
      if (gemReply) return gemReply;
    } catch (err) {
      console.error('Gemini API xətası:', err.message);
      addLog('ERROR', `Gemini xətası: ${err.message}`);
    }
  }

  if (OPENAI_API_KEY) {
    try {
      const oaiReply = await askOpenAI(cleanPrompt, systemPrompt);
      if (oaiReply) return oaiReply;
    } catch (err) {
      console.error('OpenAI API xətası:', err.message);
      addLog('ERROR', `OpenAI xətası: ${err.message}`);
    }
  }

  const lower = cleanPrompt.toLowerCase();
  if (lower.includes('ip')) return 'VexoriaMC server IP ünvanı: **play.vexoriamc.xyz**';
  if (lower.includes('salam') || lower.includes('necəsən') || lower.includes('necesen')) {
    return 'Salam! Əlayam, VexoriaMC AI aktivdir. Sənə necə kömək edə bilərəm?';
  }
  return `AI cavabı: "${cleanPrompt}" barədə sualını aldım! Tam AI cavabları üçün Render-də \`GEMINI_API_KEY\` və ya \`OPENAI_API_KEY\` əlavə et.`;
}

// ========================
// TICKET PANELİ KÖMƏKÇİ FUNKSİYA
// ========================
async function sendTicketPanelToChannel(channel) {
  if (!channel || !channel.isTextBased()) return false;

  const embed = new EmbedBuilder()
    .setColor(0xef4444)
    .setTitle('🎫 VexoriaMC Dəstək / Ticket Paneli')
    .setDescription(
      'Adminlərlə əlaqə saxlamaq, şikayət və ya müraciət göndərmək üçün aşağıdakı **Ticket Aç** düyməsinə bas.\n\n' +
      '• Hər istifadəçi üçün ayrıca şəxsi kanal açılır\n' +
      '• İşin bitdikdə kanal daxilindən ticketi bağlaya bilərsən'
    )
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('open_ticket_btn')
      .setLabel('Ticket Aç')
      .setEmoji('📩')
      .setStyle(ButtonStyle.Danger)
  );

  await channel.send({ embeds: [embed], components: [row] });
  return true;
}

// ========================
// ÖZƏL SƏS OTAQLARI İZLƏMƏ
// ========================
const tempCreatedVoiceChannels = new Set(); // channelId

// ========================
// XP & LEVEL-UP SİSTEMİ
// ========================
const userXpMap = new Map();
const xpCooldown = new Map();

async function addUserXP(guild, member, amount, config) {
  if (!guild || !member || member.user?.bot) return null;
  if (config && config.levelEnabled === false) return null;

  const key = `${guild.id}:${member.id}`;
  const current = userXpMap.get(key) || {
    xp: 0,
    level: 1,
    username: member.user.username
  };

  current.username = member.user.username;
  current.xp += amount;

  const neededXp = current.level * 100;
  let leveledUp = false;

  if (current.xp >= neededXp) {
    current.xp -= neededXp;
    current.level += 1;
    leveledUp = true;
  }

  userXpMap.set(key, current);

  if (leveledUp) {
    addLog('LEVEL', `${member.user.tag} Level ${current.level} oldu!`);
    if (config?.levelChannelId) {
      const ch = guild.channels.cache.get(config.levelChannelId);
      if (ch && ch.isTextBased()) {
        const embed = new EmbedBuilder()
          .setColor(0x22c55e)
          .setTitle('🎉 LEVEL UP!')
          .setDescription(`Təbriklər <@${member.id}>! Yeni səviyyəyə çatdın: **Level ${current.level}**`)
          .addFields({ name: 'Növbəti hədəf', value: `${current.level * 100} XP`, inline: true })
          .setTimestamp();
        await ch.send({ embeds: [embed] }).catch(() => {});
      }
    }
  }

  return { ...current, leveledUp };
}

// ========================
// ÇOXFUNKSİYALI MINECRAFT & MİNİ OYUNLAR
// ========================
const mcQuestions = [
  { q: 'Minecraft-da Nether portalı qurmaq üçün minimum neçə Obsidian bloku lazımdır?', a: ['10', 'on'] },
  { q: 'Creeper partlayışından sonra musiqili disk düşməsi üçün onu hansı mob vurub öldürməlidir?', a: ['skeleton', 'skelet'] },
  { q: 'End dünyasındakı əsas bossun adı nədir?', a: ['ender dragon', 'enderdragon', 'ejderha'] },
  { q: 'Minecraft-da brilyant (diamond) qazmaq üçün ən azı hansı qazma lazımdır?', a: ['demir', 'dəmir', 'iron', 'iron pickaxe'] },
  { q: 'Warden hansı biomda ortaya çıxır?', a: ['deep dark', 'ancient city'] },
  { q: 'Bir stack (tam yığın) standart blok neçə ədəddir?', a: ['64'] },
  { q: 'Minecraft-da Bed (yataq) hansı dünyada partlayır? (Overworld / Nether)', a: ['nether', 'end'] },
  { q: 'Totem of Undying hansı mob-dan düşür?', a: ['evoker'] },
  { q: 'Netherite külçəsi hazırlamaq üçün Netherite Scrap ilə hansı külçə birləşdirilir?', a: ['qizil', 'qızıl', 'gold', 'gold ingot'] },
  { q: 'Minecraft-da su altında nəfəs almaq üçün hansı iksir istifadə olunur?', a: ['water breathing'] }
];

const activeChannelGames = new Map();

function createGameRound(mode = 'mc') {
  if (mode === 'math') {
    const a = Math.floor(Math.random() * 40) + 10;
    const b = Math.floor(Math.random() * 35) + 5;
    return {
      type: 'Riyaziyyat Yarışı',
      question: `Sürətli hesablama: **${a} + ${b} = ?**`,
      answers: [String(a + b)],
      rewardXp: 20
    };
  }
  if (mode === 'scramble') {
    const words = ['minecraft', 'vexoria', 'diamond', 'creeper', 'redstone', 'obsidian', 'netherite'];
    const word = words[Math.floor(Math.random() * words.length)];
    const shuffled = word.split('').sort(() => Math.random() - 0.5).join('');
    return {
      type: 'Söz Tapmacası',
      question: `Qarışıq hərflərdən düzgün Minecraft sözünü tap: **\`${shuffled}\`**`,
      answers: [word],
      rewardXp: 25
    };
  }
  const item = mcQuestions[Math.floor(Math.random() * mcQuestions.length)];
  return {
    type: 'Minecraft Viktorina',
    question: item.q,
    answers: item.a,
    rewardXp: 30
  };
}

// ========================
// ƏSAS SİSTEM SLASH (/) ƏMRLƏRİ
// ========================
const baseSlashCommands = [
  new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Botun gecikməsini və statusunu göstərir'),
  new SlashCommandBuilder()
    .setName('serverinfo')
    .setDescription('Cari Discord serveri haqqında məlumat verir'),
  new SlashCommandBuilder()
    .setName('help')
    .setDescription('VexoriaMC botunun bütün əmrlərini göstərir'),
  new SlashCommandBuilder()
    .setName('ai')
    .setDescription('Gemini / OpenAI süni intellektinə sual ver')
    .addStringOption((opt) =>
      opt.setName('sual').setDescription('AI-ya vermək istədiyin sual').setRequired(true)
    ),
  new SlashCommandBuilder()
    .setName('oyun')
    .setDescription('Minecraft sualları və mini oyunlar başladır (XP qazandırır)')
    .addStringOption((opt) =>
      opt
        .setName('nov')
        .setDescription('Oyun növünü seç')
        .setRequired(false)
        .addChoices(
          { name: 'Minecraft Sualı (+30 XP)', value: 'mc' },
          { name: 'Sürətli Riyaziyyat (+20 XP)', value: 'math' },
          { name: 'MC Söz Tapmacası (+25 XP)', value: 'scramble' }
        )
    ),
  new SlashCommandBuilder()
    .setName('rank')
    .setDescription('Cari XP və Level səviyyəni göstərir'),
  new SlashCommandBuilder()
    .setName('top')
    .setDescription('Serverin XP liderlər cədvəlini göstərir'),
  new SlashCommandBuilder()
    .setName('ticket-panel')
    .setDescription('Bu kanala düyməli Ticket açma paneli göndərir'),
  new SlashCommandBuilder()
    .setName('ticket-bagla')
    .setDescription('Hazırkı ticket kanalını bağlayır və silir'),
  new SlashCommandBuilder()
    .setName('otaq-panel')
    .setDescription('Özəl Otaq Yaratma səs kanalını yaradır və aktivləşdirir')
].map((cmd) => cmd.toJSON());

async function registerGlobalCommands() {
  if (!TOKEN || !CLIENT_ID) return;
  try {
    const rest = new REST({ version: '10' }).setToken(TOKEN);
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: baseSlashCommands });
    console.log('Əsas Slash (/) əmrləri qeydiyyatdan keçdi.');
    addLog('INFO', 'Ticket, Özəl Otaq, AI, Oyunlar və XP əmrləri yeniləndi.');
  } catch (err) {
    console.error('Global slash xətası:', err.message);
    addLog('ERROR', `Global slash xətası: ${err.message}`);
  }
}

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
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates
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

// Özəl Səs Otağı Yaratma və Boş Otağı Silmə
client.on('voiceStateUpdate', async (oldState, newState) => {
  try {
    const guild = newState.guild || oldState.guild;
    if (!guild) return;
    const config = await getConfigSafe(guild.id);

    // 1. Trigger səs kanalına daxil olanda özəl otaq yarat
    if (
      config?.tempVoiceEnabled !== false &&
      config?.tempVoiceTriggerId &&
      newState.channelId === config.tempVoiceTriggerId &&
      oldState.channelId !== config.tempVoiceTriggerId &&
      newState.member &&
      !newState.member.user.bot
    ) {
      const cleanUsername = newState.member.user.username.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'Oyunçu';
      const createdChannel = await guild.channels.create({
        name: `🔒 ${cleanUsername}-Otağı`,
        type: ChannelType.GuildVoice,
        parent: newState.channel?.parentId || null,
        permissionOverwrites: [
          {
            id: guild.roles.everyone.id,
            allow: [PermissionsBitField.Flags.Connect, PermissionsBitField.Flags.ViewChannel]
          },
          {
            id: newState.member.id,
            allow: [
              PermissionsBitField.Flags.ManageChannels,
              PermissionsBitField.Flags.MoveMembers,
              PermissionsBitField.Flags.MuteMembers,
              PermissionsBitField.Flags.DeafenMembers
            ]
          }
        ]
      });

      tempCreatedVoiceChannels.add(createdChannel.id);
      await newState.member.voice.setChannel(createdChannel).catch(() => {});
      addLog('VOICE-ROOM', `${newState.member.user.tag} üçün özəl səs otağı yaradıldı.`);
    }

    // 2. Yaradılmış özəl otaq boş qalanda avtomatik sil
    if (oldState.channelId && tempCreatedVoiceChannels.has(oldState.channelId)) {
      const leftChannel = guild.channels.cache.get(oldState.channelId);
      if (leftChannel && leftChannel.members.size === 0) {
        tempCreatedVoiceChannels.delete(leftChannel.id);
        await leftChannel.delete().catch(() => {});
        addLog('VOICE-ROOM', `Boş qalan özəl otaq silindi: ${leftChannel.name}`);
      }
    }
  } catch (err) {
    console.error('Özəl səs otağı xətası:', err.message);
  }
});

// Düymə və Slash (/) əmrlərinin icrası
client.on('interactionCreate', async (interaction) => {
  // Ticket Düymələri
  if (interaction.isButton()) {
    if (interaction.customId === 'open_ticket_btn') {
      const guild = interaction.guild;
      if (!guild) return;

      const config = await getConfigSafe(guild.id);
      const safeName = `ticket-${interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 18) || interaction.user.id}`;

      const existing = guild.channels.cache.find((ch) => ch.name === safeName);
      if (existing) {
        return interaction.reply({
          content: `Sənin artıq açıq ticket kanalın var: <#${existing.id}>`,
          ephemeral: true
        });
      }

      try {
        const ticketChannel = await guild.channels.create({
          name: safeName,
          type: ChannelType.GuildText,
          parent: config?.ticketCategoryId || null,
          permissionOverwrites: [
            {
              id: guild.roles.everyone.id,
              deny: [PermissionsBitField.Flags.ViewChannel]
            },
            {
              id: interaction.user.id,
              allow: [
                PermissionsBitField.Flags.ViewChannel,
                PermissionsBitField.Flags.SendMessages,
                PermissionsBitField.Flags.ReadMessageHistory
              ]
            },
            {
              id: client.user.id,
              allow: [
                PermissionsBitField.Flags.ViewChannel,
                PermissionsBitField.Flags.SendMessages,
                PermissionsBitField.Flags.ManageChannels
              ]
            }
          ]
        });

        const closeRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('close_ticket_btn')
            .setLabel('Ticketi Bağla')
            .setEmoji('🔒')
            .setStyle(ButtonStyle.Secondary)
        );

        await ticketChannel.send({
          content: `Salam <@${interaction.user.id}>! Ticketin açıldı. Problemini və ya sualını bura yaz, səlahiyyətli şəxslər tezliklə cavab verəcək.`,
          components: [closeRow]
        });

        addLog('TICKET', `${interaction.user.tag} yeni ticket açdı (#${ticketChannel.name}).`);
        return interaction.reply({
          content: `✅ Ticket kanalın yaradıldı: <#${ticketChannel.id}>`,
          ephemeral: true
        });
      } catch (err) {
        console.error('Ticket yaratma xətası:', err.message);
        return interaction.reply({
          content: 'Ticket kanalı yaradılarkən xəta baş verdi. Botun `Manage Channels` icazəsini yoxla.',
          ephemeral: true
        });
      }
    }

    if (interaction.customId === 'close_ticket_btn') {
      await interaction.reply('🔒 Ticket 3 saniyə sonra bağlanacaq...');
      addLog('TICKET', `${interaction.user.tag} #${interaction.channel?.name} ticketini bağladı.`);
      setTimeout(() => {
        interaction.channel?.delete().catch(() => {});
      }, 3000);
      return;
    }
  }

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
        { name: 'AI Status', value: config?.aiEnabled !== false ? 'Aktiv' : 'Sönülü', inline: true }
      )
      .setTimestamp();
    await interaction.reply({ embeds: [embed] });
  } else if (commandName === 'help') {
    const customNames = (config?.customCommands || []).map((c) => `• \`/${c.name}\` — ${c.description}`);
    const lines = [
      '**VexoriaMC Sistem Əmrləri:**',
      '• `/ai` — Gemini / OpenAI ilə söhbət et',
      '• `/oyun` — Minecraft sualları və mini oyunlar (+XP)',
      '• `/rank` & `/top` — XP və Level sıralaması',
      '• `/ticket-panel` & `/ticket-bagla` — Ticket sistemi',
      '• `/otaq-panel` — Özəl səs otağı yaratma kanalı',
      '• `/ping` • `/serverinfo` • `/help`'
    ];
    if (customNames.length > 0) {
      lines.push('', '**Xüsusi Server Əmrləri:**', ...customNames);
    }
    await interaction.reply(lines.join('\n'));
  } else if (commandName === 'ai') {
    const prompt = interaction.options.getString('sual');
    await interaction.deferReply();
    const reply = await generateAIReply(prompt, config?.aiSystemPrompt);
    await interaction.editReply(reply);
    addLog('AI', `${interaction.user.tag} /ai soruşdu.`);
  } else if (commandName === 'oyun') {
    const mode = interaction.options.getString('nov') || 'mc';
    const round = createGameRound(mode);
    activeChannelGames.set(interaction.channelId, round);

    const embed = new EmbedBuilder()
      .setColor(0xf59e0b)
      .setTitle(`🎮 ${round.type} (+${round.rewardXp} XP)`)
      .setDescription(`${round.question}\n\n*Düzgün cavabı bu kanala yaz!*`);
    await interaction.reply({ embeds: [embed] });
    addLog('GAME', `${interaction.user.tag} ${round.type} başlatdı.`);
  } else if (commandName === 'rank') {
    if (!guild) return;
    const key = `${guild.id}:${interaction.user.id}`;
    const stats = userXpMap.get(key) || { xp: 0, level: 1 };
    const needed = stats.level * 100;
    await interaction.reply(
      `🏅 **${interaction.user.username}** — **Level ${stats.level}** | XP: **${stats.xp} / ${needed}**`
    );
  } else if (commandName === 'top') {
    if (!guild) return;
    const entries = [];
    for (const [k, val] of userXpMap.entries()) {
      if (k.startsWith(`${guild.id}:`)) entries.push(val);
    }
    entries.sort((a, b) => (b.level * 1000 + b.xp) - (a.level * 1000 + a.xp));
    const top5 = entries.slice(0, 5);
    if (!top5.length) {
      return interaction.reply('Hələ heç kim XP qazanmayıb. Mesaj yazaraq və ya `/oyun` oynayaraq XP topla!');
    }
    const text = top5
      .map((u, i) => `**${i + 1}.** ${u.username} — Level **${u.level}** (${u.xp} XP)`)
      .join('\n');
    await interaction.reply(`🏆 **${guild.name} Liderlər Cədvəli:**\n${text}`);
  } else if (commandName === 'ticket-panel') {
    if (!guild) return interaction.reply({ content: 'Bu əmr yalnız serverdə işləyir.', ephemeral: true });
    await sendTicketPanelToChannel(interaction.channel);
    await interaction.reply({ content: '✅ Ticket paneli bu kanala göndərildi!', ephemeral: true });
  } else if (commandName === 'ticket-bagla') {
    if (!interaction.channel?.name?.startsWith('ticket-')) {
      return interaction.reply({ content: 'Bu əmr yalnız ticket kanallarında işləyir.', ephemeral: true });
    }
    await interaction.reply('🔒 Ticket bağlanır...');
    setTimeout(() => interaction.channel.delete().catch(() => {}), 2500);
  } else if (commandName === 'otaq-panel') {
    if (!guild) return interaction.reply({ content: 'Bu əmr yalnız serverdə işləyir.', ephemeral: true });
    try {
      const voiceCh = await guild.channels.create({
        name: '🎙️ Özəl Otaq Yarat',
        type: ChannelType.GuildVoice
      });
      await setConfigSafe(guild.id, {
        ...config,
        tempVoiceEnabled: true,
        tempVoiceTriggerId: voiceCh.id
      });
      addLog('VOICE-ROOM', `Özəl otaq yaratma kanalı yaradıldı: ${voiceCh.name}`);
      await interaction.reply(`✅ **${voiceCh.name}** səs kanalı yaradıldı! Bu kanala girən kimi hər kəsə özəl otaq açılacaq.`);
    } catch (err) {
      await interaction.reply({ content: 'Səs kanalı yaradıla bilmədi. Botun icazələrini yoxla.', ephemeral: true });
    }
  }
});

// Mesaj əmrləri, XP, Oyun Cavabları, limitsiz Oto Cevap və AI Kanalı
client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild) return;

  const config = await getConfigSafe(message.guild.id);
  const contentTrim = message.content.trim();
  const contentLower = contentTrim.toLowerCase();
  const prefix = config?.prefix || '/';

  // 1. Mesaja görə XP (10 saniyə cooldown ilə)
  const cdKey = `${message.guild.id}:${message.author.id}`;
  const now = Date.now();
  if (!xpCooldown.get(cdKey) || now - xpCooldown.get(cdKey) > 10000) {
    xpCooldown.set(cdKey, now);
    await addUserXP(message.guild, message.member, 10, config);
  }

  // 2. Aktiv oyun cavabı yoxlanışı
  const activeGame = activeChannelGames.get(message.channel.id);
  if (activeGame && activeGame.answers.includes(contentLower)) {
    activeChannelGames.delete(message.channel.id);
    const updated = await addUserXP(message.guild, message.member, activeGame.rewardXp, config);
    await message.reply(
      `🎉 Düzdür <@${message.author.id}>! **+${activeGame.rewardXp} XP** qazandın! (Cari: **Level ${updated?.level || 1}**)`
    );
    if (config.logsEnabled !== false) {
      addLog('GAME', `${message.author.tag} oyunda düzgün cavab verdi (+${activeGame.rewardXp} XP).`);
    }
    return;
  }

  // 3. Oto Cevap siyahısı üzrə yoxlanış
  if (config?.autoReplyEnabled !== false && Array.isArray(config?.autoReplies)) {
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

  // 4. Seçilmiş AI kanalında yazılan hər mesaja AI cavab versin
  if (config?.aiEnabled !== false && config?.aiChannelId && config.aiChannelId === message.channel.id) {
    await message.channel.sendTyping().catch(() => {});
    const aiReply = await generateAIReply(contentTrim, config?.aiSystemPrompt);
    await message.reply(aiReply).catch(() => {});
    if (config.logsEnabled !== false) {
      addLog('AI', `AI kanalında ${message.author.tag} mesajına cavab verildi.`);
    }
    return;
  }

  // 5. Prefix əmri
  if (contentTrim === `${prefix}ping` || contentTrim === '!ping') {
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

function getGuildTextChannels(guildId) {
  const g = client.guilds?.cache?.get(guildId);
  if (!g) return [];
  return g.channels.cache
    .filter((ch) => ch.isTextBased() && !ch.isThread())
    .map((ch) => ({ id: ch.id, name: ch.name }));
}

function getGuildVoiceChannels(guildId) {
  const g = client.guilds?.cache?.get(guildId);
  if (!g) return [];
  return g.channels.cache
    .filter((ch) => ch.type === ChannelType.GuildVoice)
    .map((ch) => ({ id: ch.id, name: ch.name }));
}

// Ana səhifə
app.get('/', async (req, res) => {
  const tab = req.query.tab || 'overview';
  const selectedGuildId = req.query.guild || (req.session.guilds?.[0]?.id) || null;

  let activeConfig = null;
  if (selectedGuildId) {
    activeConfig = await getConfigSafe(selectedGuildId);
  }

  const channels = selectedGuildId ? getGuildTextChannels(selectedGuildId) : [];
  const voiceChannels = selectedGuildId ? getGuildVoiceChannels(selectedGuildId) : [];

  res.render('index', {
    user: req.session.user || null,
    guilds: req.session.guilds || [],
    selectedGuildId,
    channels,
    voiceChannels,
    activeConfig: activeConfig || defaultCfg(selectedGuildId || ''),
    tab,
    logs: systemLogs,
    hasGeminiKey: Boolean(GEMINI_API_KEY),
    hasOpenAiKey: Boolean(OPENAI_API_KEY),
    clientId: CLIENT_ID,
    botTag: client.user ? client.user.tag : 'VexoriaMC-Bot',
    botOnline: Boolean(client.user),
    ping: client.ws.ping >= 0 ? client.ws.ping : 0,
    guildCount: client.guilds?.cache?.size || 0,
    saved: req.query.saved === '1',
    errorMsg: req.query.err || null
  });
});

// Paneldən Ticket Paneli göndər
app.post('/ticket/send-panel', async (req, res) => {
  try {
    if (!req.session.user) return res.redirect('/login');
    const guildId = req.body.guildId;
    const channelId = req.body.ticketPanelChannelId;

    const guild = client.guilds?.cache?.get(guildId);
    const channel = guild?.channels?.cache?.get(channelId);
    if (!channel) {
      return res.redirect(`/?tab=panels&guild=${encodeURIComponent(guildId || '')}&err=Ticket+kanali+tapilmadi`);
    }

    await sendTicketPanelToChannel(channel);
    addLog('TICKET', `#${channel.name} kanalına Ticket paneli göndərildi.`);
    return res.redirect(`/?tab=panels&guild=${encodeURIComponent(guildId)}&saved=1`);
  } catch (err) {
    return res.redirect(`/?tab=panels&guild=${encodeURIComponent(req.body.guildId || '')}&err=Panel+gonderile+bilmedi`);
  }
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

    const reserved = ['ping', 'serverinfo', 'help', 'ai', 'oyun', 'rank', 'top', 'ticket-panel', 'ticket-bagla', 'otaq-panel'];
    if (reserved.includes(cleanName)) {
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

// Ümumi, AI, Level-Up, Ticket və Özəl Otaq ayarlarını yadda saxla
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

    const welcomeEnabled = req.body.settingsForm === '1'
      ? req.body.welcomeEnabled === 'on'
      : Boolean(current?.welcomeEnabled);

    const autoReplyEnabled = req.body.settingsForm === '1'
      ? req.body.autoReplyEnabled === 'on'
      : (current?.autoReplyEnabled !== undefined ? current.autoReplyEnabled : true);

    const logsEnabled = req.body.settingsForm === '1'
      ? req.body.logsEnabled === 'on'
      : (current?.logsEnabled !== undefined ? current.logsEnabled : true);

    const aiEnabled = req.body.aiForm === '1'
      ? req.body.aiEnabled === 'on'
      : (current?.aiEnabled !== undefined ? current.aiEnabled : true);

    const aiChannelId = req.body.aiChannelId !== undefined
      ? req.body.aiChannelId.trim()
      : (current?.aiChannelId || '');

    const aiSystemPrompt = req.body.aiSystemPrompt !== undefined
      ? req.body.aiSystemPrompt.trim().slice(0, 600)
      : (current?.aiSystemPrompt || '');

    const levelEnabled = req.body.aiForm === '1'
      ? req.body.levelEnabled === 'on'
      : (current?.levelEnabled !== undefined ? current.levelEnabled : true);

    const levelChannelId = req.body.levelChannelId !== undefined
      ? req.body.levelChannelId.trim()
      : (current?.levelChannelId || '');

    const ticketEnabled = req.body.panelsForm === '1'
      ? req.body.ticketEnabled === 'on'
      : (current?.ticketEnabled !== undefined ? current.ticketEnabled : true);

    const ticketPanelChannelId = req.body.ticketPanelChannelId !== undefined
      ? req.body.ticketPanelChannelId.trim()
      : (current?.ticketPanelChannelId || '');

    const tempVoiceEnabled = req.body.panelsForm === '1'
      ? req.body.tempVoiceEnabled === 'on'
      : (current?.tempVoiceEnabled !== undefined ? current.tempVoiceEnabled : true);

    const tempVoiceTriggerId = req.body.tempVoiceTriggerId !== undefined
      ? req.body.tempVoiceTriggerId.trim()
      : (current?.tempVoiceTriggerId || '');

    let disabledCommands = current?.disabledCommands || [];
    if (req.body.commandForm === '1') {
      const allCmds = ['ping', 'serverinfo', 'help', 'ai', 'oyun', 'rank', 'top', 'ticket-panel', 'ticket-bagla', 'otaq-panel'];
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
      aiEnabled,
      aiChannelId,
      aiSystemPrompt,
      levelEnabled,
      levelChannelId,
      ticketEnabled,
      ticketPanelChannelId,
      tempVoiceEnabled,
      tempVoiceTriggerId,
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
  res.redirect(`/?tab=panels&guild=${encodeURIComponent(req.params.guildId)}`);
});

// Çıxış
app.get('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

app.listen(PORT, () => {
  console.log(`Dashboard işləyir: http://localhost:${PORT}`);
  addLog('INFO', `Dashboard ${PORT} portunda işə düşdü.`);
});
