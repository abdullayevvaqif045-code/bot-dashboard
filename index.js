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
  PermissionsBitField,
  ApplicationCommandOptionType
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

// Sistem logları
const systemLogs = [];
function addLog(type, message) {
  const time = new Date().toLocaleTimeString('az-AZ', { hour12: false });
  systemLogs.unshift({ id: Date.now() + Math.random(), time, type, message });
  if (systemLogs.length > 120) systemLogs.pop();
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
        actionType: { type: String, default: 'reply' }, // reply | clear | kick | ban | mute | slowmode
        response: { type: String, default: '' },
        adminOnly: { type: Boolean, default: false }
      }
    ],
    default: []
  },
  customPanels: {
    type: [
      {
        id: { type: String, required: true },
        title: { type: String, required: true },
        description: { type: String, required: true },
        color: { type: String, default: '#ef4444' },
        buttonLabel: { type: String, default: 'Məlumat Al' },
        buttonReply: { type: String, default: 'Panel düyməsinə basıldı!' }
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
  tempVoiceCategoryId: { type: String, default: '' },
  countingChannelId: { type: String, default: '' },
  wordGameChannelId: { type: String, default: '' },
  logsEnabled: { type: Boolean, default: true },
  disabledCommands: { type: [String], default: [] }
}, { timestamps: true });

const GuildConfig = mongoose.model('GuildConfig', guildConfigSchema);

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
    customPanels: [],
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
    tempVoiceCategoryId: '',
    countingChannelId: '',
    wordGameChannelId: '',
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

function parseHexColor(hex) {
  const clean = (hex || '#ef4444').replace('#', '').trim();
  const num = parseInt(clean, 16);
  return Number.isNaN(num) ? 0xef4444 : num;
}

function isAdminMember(interaction) {
  return Boolean(
    interaction.memberPermissions?.has(PermissionsBitField.Flags.Administrator) ||
    interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild)
  );
}



// ========================
// 4 AYRI TİCKET PANELİ + XÜSUSİ PANEL
// ========================
const TICKET_TYPES = {
  destek: {
    key: 'destek',
    label: 'Dəstək Ticketi',
    emoji: '🎧',
    color: 0x3b82f6,
    prefix: 'destek',
    desc: 'Server, oyun və ümumi problemlər üçün Dəstək ticketi aç.',
    guide: 'Lütfən problemini və varsa nick/ID məlumatını aydın şəkildə yaz.'
  },
  sikayet: {
    key: 'sikayet',
    label: 'Şikayət Ticketi',
    emoji: '🚨',
    color: 0xef4444,
    prefix: 'sikayet',
    desc: 'Oyunçu və ya qayda pozuntusu barədə Şikayət ticketi aç.',
    guide: 'Şikayət etdiyin şəxsin adını, hadisənin vaxtını və sübut/əlavə qeydləri paylaş.'
  },
  partnerlik: {
    key: 'partnerlik',
    label: 'Partnerlik Ticketi',
    emoji: '🤝',
    color: 0x10b981,
    prefix: 'partner',
    desc: 'Server, layihə və ya komanda əməkdaşlığı üçün Partnerlik ticketi aç.',
    guide: 'Layihənin adını, üzv/oyunçu sayını və partnerlik təklifini yaz.'
  },
  heyet: {
    key: 'heyet',
    label: 'Heyətə Müraciət Ticketi',
    emoji: '🛡️',
    color: 0xf59e0b,
    prefix: 'heyet',
    desc: 'Komandaya qoşulmaq və ya rəhbər heyətinə xüsusi müraciət üçün ticket aç.',
    guide: 'Adını, yaşını, təcrübəni və hansı sahədə kömək etmək istədiyini qeyd et.'
  }
};

function buildSingleTicketPanel(typeKey) {
  const t = TICKET_TYPES[typeKey] || TICKET_TYPES.destek;
  const embed = new EmbedBuilder()
    .setColor(t.color)
    .setTitle(`${t.emoji} ${t.label}`)
    .setDescription(`${t.desc}\n\n*Aşağıdakı düyməyə basaraq özünə xüsusi ticket kanalı aç.*`)
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`open_ticket_${t.key}`)
      .setLabel(t.label)
      .setEmoji(t.emoji)
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

async function sendTicketPanelByType(channel, typeKey) {
  if (!channel || !channel.isTextBased()) return false;
  if (typeKey === 'all') {
    for (const k of Object.keys(TICKET_TYPES)) {
      await channel.send(buildSingleTicketPanel(k));
    }
    return true;
  }
  await channel.send(buildSingleTicketPanel(typeKey));
  return true;
}

async function sendCustomPanelToChannel(channel, panelObj) {
  if (!channel || !channel.isTextBased()) return false;
  const embed = new EmbedBuilder()
    .setColor(parseHexColor(panelObj.color))
    .setTitle(panelObj.title)
    .setDescription(panelObj.description)
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`cpanel_${panelObj.id}`)
      .setLabel((panelObj.buttonLabel || 'Düymə').slice(0, 80))
      .setStyle(ButtonStyle.Primary)
  );

  await channel.send({ embeds: [embed], components: [row] });
  return true;
}

// ========================
// ÖZƏL SƏS OTAQLARI & ƏLAVƏ SƏS PANELİ
// ========================
const tempVoiceRooms = new Map();

function buildVoiceControlPanel(voiceChannelId, ownerId, locked, userLimit, channelName = 'Özəl Otaq') {
  const embed = new EmbedBuilder()
    .setColor(0x8b5cf6)
    .setTitle('🎛️ Özəl Səs Otağı İdarəetmə Paneli')
    .setDescription(
      `Otaq: <#${voiceChannelId}> (**${channelName}**)\n` +
      `Sahib: <@${ownerId}>\n` +
      `Status: **${locked ? '🔒 Kilidli' : '🔓 Açıq'}** | Limit: **${userLimit > 0 ? userLimit : 'Limitsiz'}**`
    )
    .setFooter({ text: 'Üzv atmaq/əlavə etmək üçün /ses-at və /ses-ekle əmrlərindən də istifadə edə bilərsən.' });

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`vp_lock_${voiceChannelId}`)
      .setLabel(locked ? 'Kilidi Aç' : 'Kilitle')
      .setEmoji(locked ? '🔓' : '🔒')
      .setStyle(locked ? ButtonStyle.Success : ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`vp_inc_${voiceChannelId}`)
      .setLabel('Say Artır (+1)')
      .setEmoji('➕')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`vp_dec_${voiceChannelId}`)
      .setLabel('Say Azalt (-1)')
      .setEmoji('➖')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`vp_kick_${voiceChannelId}`)
      .setLabel('Son Gələni At')
      .setEmoji('👢')
      .setStyle(ButtonStyle.Danger)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`vp_rename_${voiceChannelId}`)
      .setLabel('Adı Yenilə')
      .setEmoji('✏️')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`vp_delete_${voiceChannelId}`)
      .setLabel('Otağı Sil')
      .setEmoji('🗑️')
      .setStyle(ButtonStyle.Danger)
  );

  return { embeds: [embed], components: [row1, row2] };
}

async function resolveTempVoiceCategory(guild, config) {
  if (config?.tempVoiceCategoryId) {
    const existingCat = guild.channels.cache.get(config.tempVoiceCategoryId);
    if (existingCat && existingCat.type === ChannelType.GuildCategory) return existingCat.id;
  }
  const foundByName = guild.channels.cache.find(
    (c) => c.type === ChannelType.GuildCategory && c.name.toLowerCase().includes('özəl')
  );
  if (foundByName) return foundByName.id;

  const createdCat = await guild.channels.create({
    name: '🎙️ Özəl Otaqlar',
    type: ChannelType.GuildCategory
  });
  return createdCat.id;
}

// ========================
// OwO BALANS & OYUNLAR
// ========================
const owoWallets = new Map();

function getWallet(userId) {
  if (!owoWallets.has(userId)) {
    owoWallets.set(userId, { coins: 250, lastDaily: 0 });
  }
  return owoWallets.get(userId);
}

async function handleOwoCommand(user, subArgsText) {
  const wallet = getWallet(user.id);
  const parts = (subArgsText || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const action = parts[0] || 'bal';

  if (action === 'bal' || action === 'cash' || action === 'pul') {
    return `🐾 **${user.username}** — Balans: **${wallet.coins} OwO**`;
  }

  if (action === 'daily') {
    const now = Date.now();
    const cooldown = 12 * 60 * 60 * 1000;
    if (now - wallet.lastDaily < cooldown) {
      const leftMin = Math.ceil((cooldown - (now - wallet.lastDaily)) / 60000);
      return `⏳ Gündəlik OwO artıq götürülüb! Yenidən **${leftMin} dəqiqə** sonra yoxla.`;
    }
    const reward = Math.floor(Math.random() * 150) + 150;
    wallet.coins += reward;
    wallet.lastDaily = now;
    return `🎁 **${user.username}** gündəlik **+${reward} OwO** qazandı! Yeni balans: **${wallet.coins} OwO**`;
  }

  if (action === 'cf' || action === 'coinflip') {
    const bet = Math.max(10, Math.min(Number(parts[1]) || 50, wallet.coins));
    if (wallet.coins < 10) return '❌ Minimum 10 OwO mərc etmək lazımdır. `/owo daily` yaz!';
    const choice = (parts[2] === 't' || parts[2] === 'tura') ? 'tura' : 'yazi';
    const flip = Math.random() < 0.5 ? 'yazi' : 'tura';
    if (choice === flip) {
      wallet.coins += bet;
      return `🪙 Nəticə: **${flip.toUpperCase()}**! **+${bet} OwO** qazandın! Balans: **${wallet.coins} OwO**`;
    }
    wallet.coins -= bet;
    return `🪙 Nəticə: **${flip.toUpperCase()}**! **-${bet} OwO** itirdin! Balans: **${wallet.coins} OwO**`;
  }

  if (action === 'slots' || action === 's') {
    const bet = Math.max(10, Math.min(Number(parts[1]) || 50, wallet.coins));
    if (wallet.coins < 10) return '❌ Slot üçün ən azı 10 OwO lazımdır.';
    const symbols = ['🍒', '💎', '🦊', '⚡', '👑'];
    const r1 = symbols[Math.floor(Math.random() * symbols.length)];
    const r2 = symbols[Math.floor(Math.random() * symbols.length)];
    const r3 = symbols[Math.floor(Math.random() * symbols.length)];
    wallet.coins -= bet;
    if (r1 === r2 && r2 === r3) {
      const win = bet * 4;
      wallet.coins += win;
      return `🎰 **[ ${r1} | ${r2} | ${r3} ]**\n🎉 JACKPOT! **+${win} OwO** qazandın! Balans: **${wallet.coins} OwO**`;
    }
    if (r1 === r2 || r2 === r3 || r1 === r3) {
      const win = Math.floor(bet * 1.5);
      wallet.coins += win;
      return `🎰 **[ ${r1} | ${r2} | ${r3} ]**\n✨ Uyğunluq! **+${win} OwO** qazandın! Balans: **${wallet.coins} OwO**`;
    }
    return `🎰 **[ ${r1} | ${r2} | ${r3} ]**\nUduzdun (**-${bet} OwO**). Balans: **${wallet.coins} OwO**`;
  }

  return `🐾 **OwO Əmrləri:**\n• \`/owo bal\` — Balansı göstərir\n• \`/owo daily\` — Gündəlik OwO\n• \`/owo cf 50 yazi\` — Yazı/Tura\n• \`/owo slots 50\` — Slot oyunu`;
}

// ========================
// SAYI SAYMA & SÖZ OYUNU SİSTEMİ
// ========================
const countingState = new Map();
const wordGameState = new Map();
const WORD_POOL = ['vexoria', 'diamond', 'creeper', 'redstone', 'portal', 'obsidian', 'nether', 'dragon', 'emerald', 'elytra'];

function getCounting(guildId) {
  if (!countingState.has(guildId)) {
    countingState.set(guildId, { currentNumber: 0, lastUserId: null });
  }
  return countingState.get(guildId);
}

function getWordGame(guildId) {
  if (!wordGameState.has(guildId)) {
    const startWord = WORD_POOL[Math.floor(Math.random() * WORD_POOL.length)];
    wordGameState.set(guildId, {
      mode: 'chain',
      lastWord: startWord,
      secretWord: null,
      attemptsLeft: 6
    });
  }
  return wordGameState.get(guildId);
}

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
  { q: 'Totem of Undying hansı mob-dan düşür?', a: ['evoker'] },
  { q: 'Netherite külçəsi hazırlamaq üçün Netherite Scrap ilə hansı külçə birləşdirilir?', a: ['qizil', 'qızıl', 'gold', 'gold ingot'] }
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
// SLASH (/) ƏMRLƏRİ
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
    .setDescription('Bütün sistem əmrlərini göstərir'),
  new SlashCommandBuilder()
    .setName('duyuru')
    .setDescription('Bu kanala Duyuru / Elan göndərir (Yalnız Yönəticilər)')
    .addStringOption((opt) => opt.setName('basliq').setDescription('Duyuru başlığı').setRequired(true))
    .addStringOption((opt) => opt.setName('metn').setDescription('Duyuru mətni').setRequired(true)),
  new SlashCommandBuilder()
    .setName('clear')
    .setDescription('Kanaldakı son mesajları silir (1-100)')
    .addIntegerOption((opt) =>
      opt.setName('say').setDescription('Silinəcək mesaj sayı (1-100)').setRequired(true).setMinValue(1).setMaxValue(100)
    ),
  new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Seçilmiş istifadəçini serverdən çıxarır')
    .addUserOption((opt) => opt.setName('uzv').setDescription('Atılacaq üzv').setRequired(true))
    .addStringOption((opt) => opt.setName('sebeb').setDescription('Səbəb').setRequired(false)),
  new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Seçilmiş istifadəçini serverdən qadağan edir (ban)')
    .addUserOption((opt) => opt.setName('uzv').setDescription('Banlanacaq üzv').setRequired(true))
    .addStringOption((opt) => opt.setName('sebeb').setDescription('Səbəb').setRequired(false)),
  new SlashCommandBuilder()
    .setName('mute')
    .setDescription('Seçilmiş istifadəçini müvəqqəti səssizləşdirir (timeout)')
    .addUserOption((opt) => opt.setName('uzv').setDescription('Mute ediləcək üzv').setRequired(true))
    .addIntegerOption((opt) => opt.setName('deqiqe').setDescription('Müddət (dəqiqə, 1-1440)').setRequired(true).setMinValue(1).setMaxValue(1440))
    .addStringOption((opt) => opt.setName('sebeb').setDescription('Səbəb').setRequired(false)),
  new SlashCommandBuilder()
    .setName('ai')
    .setDescription('Gemini / OpenAI süni intellektinə sual ver')
    .addStringOption((opt) =>
      opt.setName('sual').setDescription('AI-ya vermək istədiyin sual').setRequired(true)
    ),
  new SlashCommandBuilder()
    .setName('oyun')
    .setDescription('Minecraft sualları və mini oyunlar başladır (+XP)')
    .addStringOption((opt) =>
      opt
        .setName('nov')
        .setDescription('Oyun növü')
        .setRequired(false)
        .addChoices(
          { name: 'Minecraft Sualı (+30 XP)', value: 'mc' },
          { name: 'Sürətli Riyaziyyat (+20 XP)', value: 'math' },
          { name: 'MC Söz Tapmacası (+25 XP)', value: 'scramble' }
        )
    ),
  new SlashCommandBuilder()
    .setName('owo')
    .setDescription('OwO balans, daily, coinflip və slots oyunları')
    .addStringOption((opt) =>
      opt.setName('emr').setDescription('Məs: bal, daily, cf 50 yazi, slots 50').setRequired(false)
    ),
  new SlashCommandBuilder()
    .setName('sayisayma')
    .setDescription('Sayı sayma oyununun cari rəqəmini göstərir və ya başlatır'),
  new SlashCommandBuilder()
    .setName('sozoyunu')
    .setDescription('Zəncirvari söz oyunu və ya gizli söz tapmacası başladır')
    .addStringOption((opt) =>
      opt
        .setName('rejimi')
        .setDescription('Rejim')
        .setRequired(false)
        .addChoices(
          { name: 'Son Hərflə Söz Zənciri', value: 'chain' },
          { name: 'Gizli Söz Tapmacası', value: 'wordle' }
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
    .setDescription('4 ayrı ticket panelindən birini və ya hamısını göndərir')
    .addStringOption((opt) =>
      opt
        .setName('nov')
        .setDescription('Ticket panel növü')
        .setRequired(false)
        .addChoices(
          { name: 'Hamısı (4 Ayrı Panel)', value: 'all' },
          { name: 'Dəstək Ticketi', value: 'destek' },
          { name: 'Şikayət Ticketi', value: 'sikayet' },
          { name: 'Partnerlik Ticketi', value: 'partnerlik' },
          { name: 'Heyətə Müraciət Ticketi', value: 'heyet' }
        )
    ),
  new SlashCommandBuilder()
    .setName('ticket-bagla')
    .setDescription('Hazırkı ticket kanalını bağlayır'),
  new SlashCommandBuilder()
    .setName('otaq-panel')
    .setDescription('Özəl Otaq Yaratma səs kanalını kateqoriya ilə birlikdə yaradır'),
  new SlashCommandBuilder()
    .setName('ses-panel')
    .setDescription('Hazırkı özəl səs otağı üçün əlavə idarəetmə paneli açır'),
  new SlashCommandBuilder()
    .setName('ses-at')
    .setDescription('Özəl səs otağından seçilmiş istifadəçini çıxarır')
    .addUserOption((opt) => opt.setName('uzv').setDescription('Çıxarılacaq üzv').setRequired(true)),
  new SlashCommandBuilder()
    .setName('ses-ekle')
    .setDescription('Özəl səs otağına müəyyən üzvə giriş icazəsi verir')
    .addUserOption((opt) => opt.setName('uzv').setDescription('Əlavə ediləcək üzv').setRequired(true))
].map((cmd) => cmd.toJSON());

function buildCustomCommandJson(c) {
  const builder = new SlashCommandBuilder()
    .setName(c.name)
    .setDescription((c.description || 'Xüsusi əmr').slice(0, 100));

  if (c.adminOnly || ['clear', 'kick', 'ban', 'mute', 'slowmode'].includes(c.actionType)) {
    builder.setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator);
  }

  if (c.actionType === 'clear') {
    builder.addIntegerOption((opt) =>
      opt.setName('say').setDescription('Silinəcək mesaj sayı (1-100)').setRequired(true).setMinValue(1).setMaxValue(100)
    );
  } else if (c.actionType === 'kick' || c.actionType === 'ban') {
    builder.addUserOption((opt) => opt.setName('uzv').setDescription('Hədəf üzv').setRequired(true));
    builder.addStringOption((opt) => opt.setName('sebeb').setDescription('Səbəb').setRequired(false));
  } else if (c.actionType === 'mute') {
    builder.addUserOption((opt) => opt.setName('uzv').setDescription('Hədəf üzv').setRequired(true));
    builder.addIntegerOption((opt) => opt.setName('deqiqe').setDescription('Müddət (dəqiqə)').setRequired(true).setMinValue(1).setMaxValue(1440));
    builder.addStringOption((opt) => opt.setName('sebeb').setDescription('Səbəb').setRequired(false));
  } else if (c.actionType === 'slowmode') {
    builder.addIntegerOption((opt) =>
      opt.setName('saniye').setDescription('Slowmode saniyə (0-21600)').setRequired(true).setMinValue(0).setMaxValue(21600)
    );
  }

  return builder.toJSON();
}

async function registerGlobalCommands() {
  if (!TOKEN || !CLIENT_ID) return;
  try {
    const rest = new REST({ version: '10' }).setToken(TOKEN);
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: baseSlashCommands });
    console.log('Əsas Slash (/) əmrləri qeydiyyatdan keçdi.');
    addLog('INFO', 'Paneldən moderasiya və xüsusi əmr yaratma aktivdir.');
  } catch (err) {
    console.error('Global slash xətası:', err.message);
    addLog('ERROR', `Global slash xətası: ${err.message}`);
  }
}

async function syncGuildSlashCommands(guildId) {
  if (!TOKEN || !CLIENT_ID || !guildId) return;
  try {
    const config = await getConfigSafe(guildId);
    const customList = (config?.customCommands || []).map(buildCustomCommandJson);

    const rest = new REST({ version: '10' }).setToken(TOKEN);
    await rest.put(Routes.applicationGuildCommands(CLIENT_ID, guildId), { body: customList });
    addLog('CMD', `Server (${guildId}) üçün ${customList.length} panel əmri sinxronlaşdı.`);
  } catch (err) {
    console.error('Guild slash sinxronizasiya xətası:', err.message);
  }
}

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

// Özəl Səs Otağı Yaratma (Kateqoriya altında) + Boş Otağı Silmə
client.on('voiceStateUpdate', async (oldState, newState) => {
  try {
    const guild = newState.guild || oldState.guild;
    if (!guild) return;
    const config = await getConfigSafe(guild.id);

    if (
      config?.tempVoiceEnabled !== false &&
      config?.tempVoiceTriggerId &&
      newState.channelId === config.tempVoiceTriggerId &&
      oldState.channelId !== config.tempVoiceTriggerId &&
      newState.member &&
      !newState.member.user.bot
    ) {
      const categoryId = await resolveTempVoiceCategory(guild, config);
      const cleanUsername = newState.member.user.username.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'Oyunçu';

      const createdChannel = await guild.channels.create({
        name: `🎙️ ${cleanUsername}-Otağı`,
        type: ChannelType.GuildVoice,
        parent: categoryId,
        userLimit: 0,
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

      tempVoiceRooms.set(createdChannel.id, {
        ownerId: newState.member.id,
        locked: false,
        userLimit: 0,
        renameCounter: 1
      });

      await newState.member.voice.setChannel(createdChannel).catch(() => {});

      try {
        await createdChannel.send(
          buildVoiceControlPanel(createdChannel.id, newState.member.id, false, 0, createdChannel.name)
        );
      } catch (_) {}

      addLog('VOICE-ROOM', `${newState.member.user.tag} üçün kateqoriyada özəl otaq yaradıldı.`);
    }

    if (oldState.channelId && tempVoiceRooms.has(oldState.channelId)) {
      const leftChannel = guild.channels.cache.get(oldState.channelId);
      if (leftChannel && leftChannel.members.size === 0) {
        tempVoiceRooms.delete(leftChannel.id);
        await leftChannel.delete().catch(() => {});
        addLog('VOICE-ROOM', `Boş qalan özəl otaq silindi: ${leftChannel.name}`);
      }
    }
  } catch (err) {
    console.error('Özəl səs otağı xətası:', err.message);
  }
});

// Düymə və Slash (/) Əmrləri
client.on('interactionCreate', async (interaction) => {
  if (interaction.isButton()) {
    const id = interaction.customId;

    if (id.startsWith('cpanel_')) {
      const panelId = id.replace('cpanel_', '');
      const cfg = interaction.guild ? await getConfigSafe(interaction.guild.id) : null;
      const foundPanel = (cfg?.customPanels || []).find((p) => p.id === panelId);
      return interaction.reply({
        content: foundPanel?.buttonReply || 'Panel düyməsinə basıldı!',
        ephemeral: true
      });
    }

    if (id.startsWith('open_ticket_')) {
      const typeKey = id.replace('open_ticket_', '');
      const tInfo = TICKET_TYPES[typeKey] || TICKET_TYPES.destek;
      const guild = interaction.guild;
      if (!guild) return;

      const config = await getConfigSafe(guild.id);
      const safeUser = interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 14) || interaction.user.id;
      const chName = `${tInfo.prefix}-${safeUser}`;

      const existing = guild.channels.cache.find((ch) => ch.name === chName);
      if (existing) {
        return interaction.reply({
          content: `Sənin artıq açıq **${tInfo.label}** kanalın var: <#${existing.id}>`,
          ephemeral: true
        });
      }

      try {
        const ticketChannel = await guild.channels.create({
          name: chName,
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

        const tEmbed = new EmbedBuilder()
          .setColor(tInfo.color)
          .setTitle(`${tInfo.emoji} ${tInfo.label} Açıldı`)
          .setDescription(`Salam <@${interaction.user.id}>!\n\n${tInfo.guide}`);

        await ticketChannel.send({ embeds: [tEmbed], components: [closeRow] });
        addLog('TICKET', `${interaction.user.tag} [${tInfo.label}] açdı (#${ticketChannel.name}).`);

        return interaction.reply({
          content: `✅ **${tInfo.label}** yaradıldı: <#${ticketChannel.id}>`,
          ephemeral: true
        });
      } catch (err) {
        return interaction.reply({
          content: 'Ticket yaradıla bilmədi. Botun `Manage Channels` icazəsini yoxla.',
          ephemeral: true
        });
      }
    }

    if (id === 'close_ticket_btn') {
      await interaction.reply('🔒 Ticket 3 saniyə sonra bağlanacaq...');
      addLog('TICKET', `${interaction.user.tag} #${interaction.channel?.name} ticketini bağladı.`);
      setTimeout(() => interaction.channel?.delete().catch(() => {}), 3000);
      return;
    }

    if (id.startsWith('vp_')) {
      const [, action, targetVoiceId] = id.split('_');
      const vch = interaction.guild?.channels?.cache?.get(targetVoiceId);
      const roomMeta = tempVoiceRooms.get(targetVoiceId);

      if (!vch || !roomMeta) {
        return interaction.reply({ content: 'Bu özəl otaq artıq aktiv deyil.', ephemeral: true });
      }
      if (roomMeta.ownerId !== interaction.user.id && !interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageChannels)) {
        return interaction.reply({ content: 'Bu səs panelini yalnız otaq sahibi idarə edə bilər.', ephemeral: true });
      }

      if (action === 'lock') {
        roomMeta.locked = !roomMeta.locked;
        await vch.permissionOverwrites.edit(interaction.guild.roles.everyone.id, {
          Connect: !roomMeta.locked
        });
        await interaction.update(buildVoiceControlPanel(vch.id, roomMeta.ownerId, roomMeta.locked, roomMeta.userLimit, vch.name));
        return;
      }

      if (action === 'inc') {
        roomMeta.userLimit = Math.min(99, (roomMeta.userLimit || 0) + 1);
        await vch.setUserLimit(roomMeta.userLimit);
        await interaction.update(buildVoiceControlPanel(vch.id, roomMeta.ownerId, roomMeta.locked, roomMeta.userLimit, vch.name));
        return;
      }

      if (action === 'dec') {
        roomMeta.userLimit = Math.max(0, (roomMeta.userLimit || 0) - 1);
        await vch.setUserLimit(roomMeta.userLimit);
        await interaction.update(buildVoiceControlPanel(vch.id, roomMeta.ownerId, roomMeta.locked, roomMeta.userLimit, vch.name));
        return;
      }

      if (action === 'kick') {
        const candidate = vch.members.find((m) => m.id !== roomMeta.ownerId);
        if (!candidate) {
          return interaction.reply({ content: 'Səsdən çıxarılacaq başqa üzv yoxdur.', ephemeral: true });
        }
        await candidate.voice.disconnect().catch(() => {});
        return interaction.reply({ content: `👢 **${candidate.user.username}** səs otağından çıxarıldı.`, ephemeral: true });
      }

      if (action === 'rename') {
        roomMeta.renameCounter = (roomMeta.renameCounter || 1) + 1;
        const nextName = `🎙️ ${interaction.user.username}-Otağı-${roomMeta.renameCounter}`;
        await vch.setName(nextName).catch(() => {});
        await interaction.update(buildVoiceControlPanel(vch.id, roomMeta.ownerId, roomMeta.locked, roomMeta.userLimit, nextName));
        return;
      }

      if (action === 'delete') {
        tempVoiceRooms.delete(vch.id);
        await interaction.reply('🗑️ Özəl otaq silinir...');
        await vch.delete().catch(() => {});
        return;
      }
    }
  }

  if (!interaction.isChatInputCommand()) return;

  const { commandName, guild } = interaction;
  const config = guild ? await getConfigSafe(guild.id) : null;

  // Paneldən yaradılmış Xüsusi & Moderasiya `/` əmrləri
  if (config && Array.isArray(config.customCommands)) {
    const customCmd = config.customCommands.find((c) => c.name === commandName);
    if (customCmd) {
      const needsMod = customCmd.adminOnly || ['clear', 'kick', 'ban', 'mute', 'slowmode'].includes(customCmd.actionType);
      if (needsMod && !isAdminMember(interaction)) {
        return interaction.reply({
          content: '⛔ Bu əmri yalnız yönəticilər (Admin) işlədə bilər!',
          ephemeral: true
        });
      }

      if (customCmd.actionType === 'clear') {
        const say = interaction.options.getInteger('say') || 10;
        const deleted = await interaction.channel?.bulkDelete(say, true).catch(() => null);
        addLog('MOD', `[/${customCmd.name}] ${interaction.user.tag} ${deleted?.size || 0} mesaj sildi.`);
        return interaction.reply({ content: `🧹 **${deleted?.size || 0}** mesaj silindi.`, ephemeral: true });
      }

      if (customCmd.actionType === 'kick') {
        const target = interaction.options.getUser('uzv');
        const reason = interaction.options.getString('sebeb') || customCmd.response || 'Səbəb göstərilməyib';
        const member = await guild?.members.fetch(target.id).catch(() => null);
        if (!member || !member.kickable) return interaction.reply({ content: 'Bu üzvü kick etmək mümkün deyil.', ephemeral: true });
        await member.kick(reason);
        addLog('MOD', `[/${customCmd.name}] ${target.tag} kick edildi.`);
        return interaction.reply(`👢 **${target.tag}** serverdən çıxarıldı. Səbəb: *${reason}*`);
      }

      if (customCmd.actionType === 'ban') {
        const target = interaction.options.getUser('uzv');
        const reason = interaction.options.getString('sebeb') || customCmd.response || 'Səbəb göstərilməyib';
        const member = await guild?.members.fetch(target.id).catch(() => null);
        if (member && !member.bannable) return interaction.reply({ content: 'Bu üzvü banlamaq mümkün deyil.', ephemeral: true });
        await guild?.members.ban(target.id, { reason });
        addLog('MOD', `[/${customCmd.name}] ${target.tag} banlandı.`);
        return interaction.reply(`🔨 **${target.tag}** serverdən banlandı. Səbəb: *${reason}*`);
      }

      if (customCmd.actionType === 'mute') {
        const target = interaction.options.getUser('uzv');
        const deqiqe = interaction.options.getInteger('deqiqe') || 10;
        const reason = interaction.options.getString('sebeb') || customCmd.response || 'Səbəb göstərilməyib';
        const member = await guild?.members.fetch(target.id).catch(() => null);
        if (!member || !member.moderatable) return interaction.reply({ content: 'Bu üzvə mute tətbiq etmək mümkün deyil.', ephemeral: true });
        await member.timeout(deqiqe * 60 * 1000, reason);
        addLog('MOD', `[/${customCmd.name}] ${target.tag} ${deqiqe} dəq mute edildi.`);
        return interaction.reply(`🔇 **${target.tag}** **${deqiqe} dəqiqə** mute edildi. Səbəb: *${reason}*`);
      }

      if (customCmd.actionType === 'slowmode') {
        const saniye = interaction.options.getInteger('saniye') ?? 0;
        await interaction.channel?.setRateLimitPerUser(saniye).catch(() => {});
        addLog('MOD', `[/${customCmd.name}] Slowmode ${saniye}s edildi.`);
        return interaction.reply(`🐢 Kanal slowmode **${saniye} saniyə** olaraq təyin edildi.`);
      }

      await interaction.reply(customCmd.response || '✅ Əmr icra edildi.');
      return;
    }
  }

  if (config?.disabledCommands?.includes(commandName)) {
    return interaction.reply({ content: `\`/${commandName}\` əmri söndürülüb.`, ephemeral: true });
  }

  if (commandName === 'duyuru') {
    if (!isAdminMember(interaction)) {
      return interaction.reply({ content: '⛔ Duyuru göndərmək üçün yönətici icazəsi lazımdır.', ephemeral: true });
    }
    const basliq = interaction.options.getString('basliq');
    const metn = interaction.options.getString('metn');
    const embed = new EmbedBuilder()
      .setColor(0xef4444)
      .setTitle(`📢 ${basliq}`)
      .setDescription(metn)
      .setFooter({ text: `Göndərən: ${interaction.user.username}` })
      .setTimestamp();
    await interaction.channel?.send({ embeds: [embed] });
    addLog('DUYURU', `${interaction.user.tag} duyuru göndərdi: "${basliq}"`);
    return interaction.reply({ content: '✅ Duyuru göndərildi!', ephemeral: true });
  }

  if (commandName === 'clear') {
    if (!guild || !interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageMessages)) {
      return interaction.reply({ content: 'Bu əmr üçün `Manage Messages` icazəsi lazımdır.', ephemeral: true });
    }
    const count = interaction.options.getInteger('say');
    const deleted = await interaction.channel?.bulkDelete(count, true).catch(() => null);
    addLog('MOD', `${interaction.user.tag} #${interaction.channel?.name} kanalında ${deleted?.size || 0} mesaj sildi.`);
    return interaction.reply({ content: `🧹 **${deleted?.size || 0}** mesaj silindi.`, ephemeral: true });
  }

  if (commandName === 'kick') {
    if (!guild || !interaction.memberPermissions?.has(PermissionsBitField.Flags.KickMembers)) {
      return interaction.reply({ content: 'Bu əmr üçün `Kick Members` icazəsi lazımdır.', ephemeral: true });
    }
    const target = interaction.options.getUser('uzv');
    const reason = interaction.options.getString('sebeb') || 'Səbəb göstərilməyib';
    const member = await guild.members.fetch(target.id).catch(() => null);
    if (!member) return interaction.reply({ content: 'Üzv tapılmadı.', ephemeral: true });
    if (!member.kickable) return interaction.reply({ content: 'Bu üzvü kick etmək mümkün deyil.', ephemeral: true });
    await member.kick(reason);
    addLog('MOD', `${interaction.user.tag} ${target.tag} istifadəçisini kick etdi (${reason}).`);
    return interaction.reply(`👢 **${target.tag}** serverdən çıxarıldı. Səbəb: *${reason}*`);
  }

  if (commandName === 'ban') {
    if (!guild || !interaction.memberPermissions?.has(PermissionsBitField.Flags.BanMembers)) {
      return interaction.reply({ content: 'Bu əmr üçün `Ban Members` icazəsi lazımdır.', ephemeral: true });
    }
    const target = interaction.options.getUser('uzv');
    const reason = interaction.options.getString('sebeb') || 'Səbəb göstərilməyib';
    const member = await guild.members.fetch(target.id).catch(() => null);
    if (member && !member.bannable) {
      return interaction.reply({ content: 'Bu üzvü banlamaq mümkün deyil.', ephemeral: true });
    }
    await guild.members.ban(target.id, { reason });
    addLog('MOD', `${interaction.user.tag} ${target.tag} istifadəçisini banladı (${reason}).`);
    return interaction.reply(`🔨 **${target.tag}** serverdən banlandı. Səbəb: *${reason}*`);
  }

  if (commandName === 'mute') {
    if (!guild || !interaction.memberPermissions?.has(PermissionsBitField.Flags.ModerateMembers)) {
      return interaction.reply({ content: 'Bu əmr üçün `Moderate Members` icazəsi lazımdır.', ephemeral: true });
    }
    const target = interaction.options.getUser('uzv');
    const minutes = interaction.options.getInteger('deqiqe');
    const reason = interaction.options.getString('sebeb') || 'Səbəb göstərilməyib';
    const member = await guild.members.fetch(target.id).catch(() => null);
    if (!member || !member.moderatable) {
      return interaction.reply({ content: 'Bu üzvə mute tətbiq etmək mümkün deyil.', ephemeral: true });
    }
    await member.timeout(minutes * 60 * 1000, reason);
    addLog('MOD', `${interaction.user.tag} ${target.tag} istifadəçisini ${minutes} dəqiqə mute etdi.`);
    return interaction.reply(`🔇 **${target.tag}** **${minutes} dəqiqə** müddətinə mute edildi. Səbəb: *${reason}*`);
  }

  if (commandName === 'ping') {
    await interaction.reply(`Pong! Gecikmə: **${client.ws.ping}ms** | Sistem: **Online**`);
  } else if (commandName === 'serverinfo') {
    if (!guild) return interaction.reply({ content: 'Yalnız serverdə işləyir.', ephemeral: true });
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
    await interaction.reply(
      '**VexoriaMC Sistem Əmrləri:**\n' +
      '• **Duyuru & Moderasiya:** `/duyuru`, `/clear`, `/kick`, `/ban`, `/mute` (+ Paneldən yaratdığın bütün əmrlər)\n' +
      '• **AI & Oyunlar:** `/ai`, `/oyun`, `/owo`, `/sayisayma`, `/sozoyunu`\n' +
      '• **Panellər:** `/ticket-panel`, `/ticket-bagla`, `/otaq-panel`, `/ses-panel`, `/ses-at`, `/ses-ekle`\n' +
      '• **Digər:** `/rank`, `/top`, `/ping`, `/serverinfo`'
    );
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
  } else if (commandName === 'owo') {
    const sub = interaction.options.getString('emr') || 'bal';
    const resText = await handleOwoCommand(interaction.user, sub);
    await interaction.reply(resText);
  } else if (commandName === 'sayisayma') {
    if (!guild) return;
    if (!config.countingChannelId) {
      await setConfigSafe(guild.id, { ...config, countingChannelId: interaction.channelId });
    }
    const st = getCounting(guild.id);
    await interaction.reply(
      `🔢 **Sayı Sayma Oyunu** <#${config.countingChannelId || interaction.channelId}> kanalında aktivdir!\n` +
      `Cari rəqəm: **${st.currentNumber}** → Növbəti yazılmalı rəqəm: **${st.currentNumber + 1}**`
    );
  } else if (commandName === 'sozoyunu') {
    if (!guild) return;
    const mode = interaction.options.getString('rejimi') || 'chain';
    if (!config.wordGameChannelId) {
      await setConfigSafe(guild.id, { ...config, wordGameChannelId: interaction.channelId });
    }
    const wg = getWordGame(guild.id);
    wg.mode = mode;
    if (mode === 'wordle') {
      const secret = WORD_POOL[Math.floor(Math.random() * WORD_POOL.length)];
      wg.secretWord = secret;
      wg.attemptsLeft = 6;
      await interaction.reply(
        `🔤 **Gizli Söz Tapmacası** başladı! Söz **${secret.length} hərfdən** ibarətdir, **${secret[0].toUpperCase()}** hərfi ilə başlayır. Cəhd: **6**. Sözü bu kanala yaz!`
      );
    } else {
      const startWord = WORD_POOL[Math.floor(Math.random() * WORD_POOL.length)];
      wg.lastWord = startWord;
      const lastChar = startWord.slice(-1).toUpperCase();
      await interaction.reply(
        `🔗 **Söz Zənciri** başladı! Başlanğıc söz: **${startWord}** → Növbəti söz **${lastChar}** hərfi ilə başlamalıdır!`
      );
    }
  } else if (commandName === 'rank') {
    if (!guild) return;
    const key = `${guild.id}:${interaction.user.id}`;
    const stats = userXpMap.get(key) || { xp: 0, level: 1 };
    await interaction.reply(`🏅 **${interaction.user.username}** — **Level ${stats.level}** | XP: **${stats.xp} / ${stats.level * 100}**`);
  } else if (commandName === 'top') {
    if (!guild) return;
    const entries = [];
    for (const [k, val] of userXpMap.entries()) {
      if (k.startsWith(`${guild.id}:`)) entries.push(val);
    }
    entries.sort((a, b) => (b.level * 1000 + b.xp) - (a.level * 1000 + a.xp));
    const top5 = entries.slice(0, 5);
    if (!top5.length) return interaction.reply('Hələ XP yoxdur.');
    await interaction.reply(`🏆 **Liderlər Cədvəli:**\n` + top5.map((u, i) => `**${i + 1}.** ${u.username} — Level **${u.level}** (${u.xp} XP)`).join('\n'));
  } else if (commandName === 'ticket-panel') {
    if (!guild) return;
    const nov = interaction.options.getString('nov') || 'all';
    await sendTicketPanelByType(interaction.channel, nov);
    await interaction.reply({ content: '✅ Ticket panel(lər)i göndərildi!', ephemeral: true });
  } else if (commandName === 'ticket-bagla') {
    await interaction.reply('🔒 Ticket bağlanır...');
    setTimeout(() => interaction.channel?.delete().catch(() => {}), 2500);
  } else if (commandName === 'otaq-panel') {
    if (!guild) return;
    const categoryId = await resolveTempVoiceCategory(guild, config);
    const voiceCh = await guild.channels.create({
      name: '➕ Özəl Otaq Yarat',
      type: ChannelType.GuildVoice,
      parent: categoryId
    });
    await setConfigSafe(guild.id, {
      ...config,
      tempVoiceEnabled: true,
      tempVoiceTriggerId: voiceCh.id,
      tempVoiceCategoryId: categoryId
    });
    await interaction.reply(`✅ **${voiceCh.name}** kanalı yaradıldı! Giriş edəndə yeni otaqlar kateqoriyada açılacaq.`);
  } else if (commandName === 'ses-panel') {
    const vch = interaction.member?.voice?.channel;
    const meta = vch ? tempVoiceRooms.get(vch.id) : null;
    if (!vch || !meta) {
      return interaction.reply({ content: 'Əvvəlcə özəl səs otağına daxil ol.', ephemeral: true });
    }
    await interaction.reply(
      buildVoiceControlPanel(vch.id, meta.ownerId, meta.locked, meta.userLimit, vch.name)
    );
  } else if (commandName === 'ses-at') {
    const targetUser = interaction.options.getUser('uzv');
    const vch = interaction.member?.voice?.channel;
    const meta = vch ? tempVoiceRooms.get(vch.id) : null;
    if (!vch || !meta) return interaction.reply({ content: 'Özəl səs otağında olmalısan.', ephemeral: true });
    if (meta.ownerId !== interaction.user.id) return interaction.reply({ content: 'Yalnız otaq sahibi səsdən ata bilər.', ephemeral: true });
    const targetMember = await guild.members.fetch(targetUser.id).catch(() => null);
    if (!targetMember?.voice?.channelId || targetMember.voice.channelId !== vch.id) {
      return interaction.reply({ content: 'Bu istifadəçi sənin otağında deyil.', ephemeral: true });
    }
    await targetMember.voice.disconnect().catch(() => {});
    await interaction.reply(`👢 **${targetUser.username}** səs otağından çıxarıldı.`);
  } else if (commandName === 'ses-ekle') {
    const targetUser = interaction.options.getUser('uzv');
    const vch = interaction.member?.voice?.channel;
    if (!vch || !tempVoiceRooms.has(vch.id)) {
      return interaction.reply({ content: 'Özəl səs otağında olmalısan.', ephemeral: true });
    }
    await vch.permissionOverwrites.edit(targetUser.id, {
      Connect: true,
      ViewChannel: true
    });
    await interaction.reply(`✅ <@${targetUser.id}> artıq **${vch.name}** səs otağına daxil ola bilər.`);
  }
});

// Mesaj Hadisələri: XP, Oyunlar, Sayı Sayma, Söz Oyunu, Oto Cevap, AI Kanalı
client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild) return;

  const config = await getConfigSafe(message.guild.id);
  const contentTrim = message.content.trim();
  const contentLower = contentTrim.toLowerCase();

  const cdKey = `${message.guild.id}:${message.author.id}`;
  const now = Date.now();
  if (!xpCooldown.get(cdKey) || now - xpCooldown.get(cdKey) > 10000) {
    xpCooldown.set(cdKey, now);
    await addUserXP(message.guild, message.member, 10, config);
  }

  const activeGame = activeChannelGames.get(message.channel.id);
  if (activeGame && activeGame.answers.includes(contentLower)) {
    activeChannelGames.delete(message.channel.id);
    const updated = await addUserXP(message.guild, message.member, activeGame.rewardXp, config);
    await message.reply(`🎉 Düzdür <@${message.author.id}>! **+${activeGame.rewardXp} XP** qazandın! (Level **${updated?.level || 1}**)`);
    return;
  }

  if (config.countingChannelId && config.countingChannelId === message.channel.id && /^-?\d+$/.test(contentTrim)) {
    const st = getCounting(message.guild.id);
    const num = Number(contentTrim);
    const expected = st.currentNumber + 1;

    if (num === expected && st.lastUserId !== message.author.id) {
      st.currentNumber = num;
      st.lastUserId = message.author.id;
      await message.react('✅').catch(() => {});
      await addUserXP(message.guild, message.member, 5, config);
    } else {
      st.currentNumber = 0;
      st.lastUserId = null;
      await message.reply(`❌ Səhv sayım (${contentTrim})! Sayım **0**-a sıfırlandı. Yenidən **1**-dən başla!`);
    }
    return;
  }

  if (config.wordGameChannelId && config.wordGameChannelId === message.channel.id && /^[a-zA-ZəğüşıöçƏĞÜŞİÖÇ]{2,25}$/.test(contentTrim)) {
    const wg = getWordGame(message.guild.id);
    if (wg.mode === 'wordle' && wg.secretWord) {
      if (contentLower === wg.secretWord) {
        const found = wg.secretWord;
        wg.secretWord = WORD_POOL[Math.floor(Math.random() * WORD_POOL.length)];
        wg.attemptsLeft = 6;
        await addUserXP(message.guild, message.member, 25, config);
        await message.reply(`🎉 Təbriklər <@${message.author.id}>! Gizli sözü tapdın: **${found}** (+25 XP)! Yeni söz seçildi.`);
      } else {
        wg.attemptsLeft -= 1;
        if (wg.attemptsLeft <= 0) {
          const oldSecret = wg.secretWord;
          wg.secretWord = WORD_POOL[Math.floor(Math.random() * WORD_POOL.length)];
          wg.attemptsLeft = 6;
          await message.reply(`❌ Cəhdlər bitdi! Gizli söz **${oldSecret}** idi. Yeni söz: **${wg.secretWord.length}** hərf!`);
        } else {
          await message.reply(`🔎 Yanlış söz. Qalan cəhd: **${wg.attemptsLeft}**`);
        }
      }
      return;
    }

    const requiredStart = wg.lastWord.slice(-1).toLowerCase();
    if (contentLower.startsWith(requiredStart)) {
      wg.lastWord = contentLower;
      const nextLetter = contentLower.slice(-1).toUpperCase();
      await addUserXP(message.guild, message.member, 10, config);
      await message.reply(`🔗 **${contentLower}** qəbul edildi (+10 XP)! Növbəti söz **${nextLetter}** hərfi ilə başlamalıdır.`);
    } else {
      await message.reply(`⚠️ Söz **${requiredStart.toUpperCase()}** hərfi ilə başlamalıdır! (Son söz: **${wg.lastWord}**)`);
    }
    return;
  }

  if (config?.autoReplyEnabled !== false && Array.isArray(config?.autoReplies)) {
    const matched = config.autoReplies.find(
      (item) => item.trigger && item.trigger.trim().toLowerCase() === contentLower
    );
    if (matched) {
      await message.reply(matched.response).catch(() => {});
      return;
    }
  }

  if (config?.aiEnabled !== false && config?.aiChannelId && config.aiChannelId === message.channel.id) {
    await message.channel.sendTyping().catch(() => {});
    const aiReply = await generateAIReply(contentTrim, config?.aiSystemPrompt);
    await message.reply(aiReply).catch(() => {});
  }
});

if (TOKEN) {
  client.login(TOKEN).catch((err) => {
    console.error('Bot login xətası:', err.message);
    addLog('ERROR', `Bot login xətası: ${err.message}`);
  });
}

// Express & EJS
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

function getGuildCategories(guildId) {
  const g = client.guilds?.cache?.get(guildId);
  if (!g) return [];
  return g.channels.cache
    .filter((ch) => ch.type === ChannelType.GuildCategory)
    .map((ch) => ({ id: ch.id, name: ch.name }));
}

app.get('/', async (req, res) => {
  const tab = req.query.tab || 'overview';
  const selectedGuildId = req.query.guild || (req.session.guilds?.[0]?.id) || null;
  const activeConfig = selectedGuildId ? await getConfigSafe(selectedGuildId) : defaultCfg('');

  res.render('index', {
    user: req.session.user || null,
    guilds: req.session.guilds || [],
    selectedGuildId,
    channels: selectedGuildId ? getGuildTextChannels(selectedGuildId) : [],
    voiceChannels: selectedGuildId ? getGuildVoiceChannels(selectedGuildId) : [],
    categories: selectedGuildId ? getGuildCategories(selectedGuildId) : [],
    activeConfig,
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

// Duyuru Göndər
app.post('/announcement/send', async (req, res) => {
  try {
    if (!req.session.user) return res.redirect('/login');
    const guildId = req.body.guildId;
    const channelId = req.body.channelId;
    const title = (req.body.title || '').trim().slice(0, 200);
    const description = (req.body.description || '').trim().slice(0, 3000);
    const color = req.body.color || '#ef4444';

    const guild = client.guilds?.cache?.get(guildId);
    const channel = guild?.channels?.cache?.get(channelId);
    if (!channel || !title || !description) {
      return res.redirect(`/?tab=announcement&guild=${encodeURIComponent(guildId || '')}&err=Kanal,+basliq+ve+metn+lazimdir`);
    }

    const embed = new EmbedBuilder()
      .setColor(parseHexColor(color))
      .setTitle(`📢 ${title}`)
      .setDescription(description)
      .setTimestamp();

    await channel.send({ embeds: [embed] });
    addLog('DUYURU', `#${channel.name} kanalına duyuru göndərildi: "${title}"`);
    return res.redirect(`/?tab=announcement&guild=${encodeURIComponent(guildId)}&saved=1`);
  } catch (err) {
    return res.redirect(`/?tab=announcement&guild=${encodeURIComponent(req.body.guildId || '')}&err=Gonderile+bilmedi`);
  }
});

// İstənilən Xüsusi Panel Yarat və Göndər
app.post('/custom-panel/create', async (req, res) => {
  try {
    if (!req.session.user) return res.redirect('/login');
    const guildId = req.body.guildId;
    const channelId = req.body.channelId;
    const title = (req.body.title || '').trim().slice(0, 200);
    const description = (req.body.description || '').trim().slice(0, 2500);
    const color = req.body.color || '#ef4444';
    const buttonLabel = (req.body.buttonLabel || 'Düymə').trim().slice(0, 80);
    const buttonReply = (req.body.buttonReply || 'Panel düyməsinə basıldı!').trim().slice(0, 1000);

    const guild = client.guilds?.cache?.get(guildId);
    const channel = guild?.channels?.cache?.get(channelId);
    if (!channel || !title || !description) {
      return res.redirect(`/?tab=custompanel&guild=${encodeURIComponent(guildId || '')}&err=Kanal,+basliq+ve+metn+lazimdir`);
    }

    const panelId = Date.now().toString(36);
    const panelObj = { id: panelId, title, description, color, buttonLabel, buttonReply };

    const config = await getConfigSafe(guildId);
    const list = [...(config.customPanels || []), panelObj];
    await setConfigSafe(guildId, { ...config, customPanels: list });

    await sendCustomPanelToChannel(channel, panelObj);
    addLog('PANEL', `#${channel.name} kanalına xüsusi panel göndərildi: "${title}"`);
    return res.redirect(`/?tab=custompanel&guild=${encodeURIComponent(guildId)}&saved=1`);
  } catch (err) {
    return res.redirect(`/?tab=custompanel&guild=${encodeURIComponent(req.body.guildId || '')}&err=Panel+yaradila+bilmedi`);
  }
});

// 4 Ayrı Ticket Panelindən Seçiləni Göndər
app.post('/ticket/send-panel', async (req, res) => {
  try {
    if (!req.session.user) return res.redirect('/login');
    const guildId = req.body.guildId;
    const channelId = req.body.ticketPanelChannelId;
    const panelType = req.body.panelType || 'all';

    const guild = client.guilds?.cache?.get(guildId);
    const channel = guild?.channels?.cache?.get(channelId);
    if (!channel) {
      return res.redirect(`/?tab=panels&guild=${encodeURIComponent(guildId || '')}&err=Kanal+tapilmadi`);
    }

    await sendTicketPanelByType(channel, panelType);
    addLog('TICKET', `#${channel.name} kanalına [${panelType}] ticket paneli göndərildi.`);
    return res.redirect(`/?tab=panels&guild=${encodeURIComponent(guildId)}&saved=1`);
  } catch (err) {
    return res.redirect(`/?tab=panels&guild=${encodeURIComponent(req.body.guildId || '')}&err=Panel+gonderile+bilmedi`);
  }
});

// Oto Cevap Əlavə / Sil
app.post('/autoreply/add', async (req, res) => {
  try {
    if (!req.session.user) return res.redirect('/login');
    const guildId = req.body.guildId;
    const trigger = (req.body.trigger || '').trim().slice(0, 100);
    const response = (req.body.response || '').trim().slice(0, 1000);
    if (!guildId || !trigger || !response) {
      return res.redirect(`/?tab=autoreply&guild=${encodeURIComponent(guildId || '')}&err=Bos+sahe`);
    }
    const config = await getConfigSafe(guildId);
    const list = [...(config.autoReplies || [])];
    const idx = list.findIndex((i) => i.trigger.toLowerCase() === trigger.toLowerCase());
    if (idx >= 0) list[idx] = { trigger, response };
    else list.push({ trigger, response });
    await setConfigSafe(guildId, { ...config, autoReplies: list });
    return res.redirect(`/?tab=autoreply&guild=${encodeURIComponent(guildId)}&saved=1`);
  } catch (err) {
    return res.redirect(`/?tab=autoreply&guild=${encodeURIComponent(req.body.guildId || '')}&err=Xeta`);
  }
});

app.post('/autoreply/delete', async (req, res) => {
  try {
    if (!req.session.user) return res.redirect('/login');
    const { guildId, index } = req.body;
    const config = await getConfigSafe(guildId);
    const list = [...(config.autoReplies || [])];
    const idx = Number(index);
    if (!Number.isNaN(idx) && idx >= 0 && idx < list.length) {
      list.splice(idx, 1);
      await setConfigSafe(guildId, { ...config, autoReplies: list });
    }
    return res.redirect(`/?tab=autoreply&guild=${encodeURIComponent(guildId)}&saved=1`);
  } catch (err) {
    return res.redirect(`/?tab=autoreply&guild=${encodeURIComponent(req.body.guildId || '')}&err=Xeta`);
  }
});

// Xüsusi & Moderasiya Slash Əmr Əlavə / Sil
app.post('/commands/add', async (req, res) => {
  try {
    if (!req.session.user) return res.redirect('/login');
    const guildId = req.body.guildId;
    const cleanName = (req.body.name || '').trim().toLowerCase().replace(/^\/+/, '').replace(/[^a-z0-9_-]/g, '').slice(0, 32);
    const description = (req.body.description || 'Xüsusi / moderasiya əmri').trim().slice(0, 100);
    const actionType = req.body.actionType || 'reply';
    const response = (req.body.response || '').trim().slice(0, 1500);
    const adminOnly = req.body.adminOnly === 'on';

    if (!guildId || !cleanName || (actionType === 'reply' && !response)) {
      return res.redirect(`/?tab=commands&guild=${encodeURIComponent(guildId || '')}&err=Emr+adi+ve+mezmun+lazimdir`);
    }
    const config = await getConfigSafe(guildId);
    const list = [...(config.customCommands || [])];
    const newObj = { name: cleanName, description, actionType, response, adminOnly };
    const idx = list.findIndex((c) => c.name === cleanName);
    if (idx >= 0) list[idx] = newObj;
    else list.push(newObj);
    await setConfigSafe(guildId, { ...config, customCommands: list });
    syncGuildSlashCommands(guildId).catch(() => {});
    return res.redirect(`/?tab=commands&guild=${encodeURIComponent(guildId)}&saved=1`);
  } catch (err) {
    return res.redirect(`/?tab=commands&guild=${encodeURIComponent(req.body.guildId || '')}&err=Xeta`);
  }
});

app.post('/commands/delete', async (req, res) => {
  try {
    if (!req.session.user) return res.redirect('/login');
    const { guildId, name } = req.body;
    const config = await getConfigSafe(guildId);
    const list = (config.customCommands || []).filter((c) => c.name !== name);
    await setConfigSafe(guildId, { ...config, customCommands: list });
    syncGuildSlashCommands(guildId).catch(() => {});
    return res.redirect(`/?tab=commands&guild=${encodeURIComponent(guildId)}&saved=1`);
  } catch (err) {
    return res.redirect(`/?tab=commands&guild=${encodeURIComponent(req.body.guildId || '')}&err=Xeta`);
  }
});

// Bütün Ayarları Saxla
app.post('/save-settings', async (req, res) => {
  try {
    if (!req.session.user) return res.redirect('/login');
    const guildId = req.body.guildId || req.session.guilds?.[0]?.id;
    const tab = req.body.tab || 'settings';
    if (!guildId) return res.redirect('/?tab=' + tab);

    const current = await getConfigSafe(guildId);

    const nextCfg = {
      ...current,
      prefix: req.body.prefix !== undefined ? (req.body.prefix || '/').trim().slice(0, 5) : current.prefix,
      autoReplyEnabled: req.body.settingsForm === '1' ? req.body.autoReplyEnabled === 'on' : current.autoReplyEnabled,
      logsEnabled: req.body.settingsForm === '1' ? req.body.logsEnabled === 'on' : current.logsEnabled,
      aiEnabled: req.body.aiForm === '1' ? req.body.aiEnabled === 'on' : current.aiEnabled,
      aiChannelId: req.body.aiChannelId !== undefined ? req.body.aiChannelId.trim() : current.aiChannelId,
      aiSystemPrompt: req.body.aiSystemPrompt !== undefined ? req.body.aiSystemPrompt.trim().slice(0, 600) : current.aiSystemPrompt,
      levelEnabled: req.body.aiForm === '1' ? req.body.levelEnabled === 'on' : current.levelEnabled,
      levelChannelId: req.body.levelChannelId !== undefined ? req.body.levelChannelId.trim() : current.levelChannelId,
      ticketEnabled: req.body.panelsForm === '1' ? req.body.ticketEnabled === 'on' : current.ticketEnabled,
      ticketPanelChannelId: req.body.ticketPanelChannelId !== undefined ? req.body.ticketPanelChannelId.trim() : current.ticketPanelChannelId,
      ticketCategoryId: req.body.ticketCategoryId !== undefined ? req.body.ticketCategoryId.trim() : current.ticketCategoryId,
      tempVoiceEnabled: req.body.panelsForm === '1' ? req.body.tempVoiceEnabled === 'on' : current.tempVoiceEnabled,
      tempVoiceTriggerId: req.body.tempVoiceTriggerId !== undefined ? req.body.tempVoiceTriggerId.trim() : current.tempVoiceTriggerId,
      tempVoiceCategoryId: req.body.tempVoiceCategoryId !== undefined ? req.body.tempVoiceCategoryId.trim() : current.tempVoiceCategoryId,
      countingChannelId: req.body.gamesForm === '1' ? (req.body.countingChannelId || '').trim() : current.countingChannelId,
      wordGameChannelId: req.body.gamesForm === '1' ? (req.body.wordGameChannelId || '').trim() : current.wordGameChannelId
    };

    await setConfigSafe(guildId, nextCfg);
    addLog('PANEL', `Server (${guildId}) ayarları yeniləndi.`);
    return res.redirect(`/?tab=${encodeURIComponent(tab)}&guild=${encodeURIComponent(guildId)}&saved=1`);
  } catch (err) {
    return res.redirect(`/?tab=settings&guild=${encodeURIComponent(req.body.guildId || '')}&err=Xeta`);
  }
});

// Discord OAuth2
app.get('/login', (req, res) => {
  if (!CLIENT_ID || !CALLBACK_URL) return res.status(500).send('CLIENT_ID və ya CALLBACK_URL yoxdur.');
  const url = `https://discord.com/api/oauth2/authorize?client_id=${encodeURIComponent(CLIENT_ID)}&redirect_uri=${encodeURIComponent(CALLBACK_URL)}&response_type=code&scope=identify%20guilds`;
  res.redirect(url);
});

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
      axios.get('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${accessToken}` } }),
      axios.get('https://discord.com/api/users/@me/guilds', { headers: { Authorization: `Bearer ${accessToken}` } })
    ]);
    req.session.user = userRes.data;
    req.session.guilds = guildsRes.data.filter((g) => (BigInt(g.permissions) & 0x8n) === 0x8n);
    res.redirect('/');
  } catch (err) {
    res.status(500).send('Discord girişində xəta baş verdi.');
  }
});

app.get('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

app.listen(PORT, () => {
  console.log(`Dashboard işləyir: http://localhost:${PORT}`);
  addLog('INFO', `Dashboard ${PORT} portunda işə düşdü.`);
});
// ========================
// SONA ƏLAVƏ: PANELƏ "ROL VER" (addrole) ƏMR TİPİ
// ========================
(function attachPanelAddRoleSupport() {
  if (typeof buildCustomCommandJson === 'function') {
    const originalBuildCustomCommandJson = buildCustomCommandJson;
    buildCustomCommandJson = function (c) {
      const json = originalBuildCustomCommandJson(c);
      if (c && c.actionType === 'addrole') {
        const hasUzv = Array.isArray(json.options) && json.options.some((o) => o.name === 'uzv');
        if (!hasUzv) {
          json.options = [
            ...(json.options || []),
            {
              name: 'uzv',
              description: 'Rol veriləcək üzv',
              type: ApplicationCommandOptionType.User,
              required: true
            }
          ];
        }
        json.default_member_permissions = PermissionsBitField.Flags.Administrator.toString();
      }
      return json;
    };
  }

  if (typeof client !== 'undefined' && client) {
    client.on('interactionCreate', async (interaction) => {
      if (!interaction.isChatInputCommand()) return;
      const guild = interaction.guild;
      if (!guild || typeof getConfigSafe !== 'function') return;

      const config = await getConfigSafe(guild.id);
      const customCmd = (config?.customCommands || []).find(
        (c) => c.name === interaction.commandName && c.actionType === 'addrole'
      );
      if (!customCmd) return;

      const hasAdmin =
        interaction.memberPermissions?.has(PermissionsBitField.Flags.Administrator) ||
        interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild);

      if (!hasAdmin) {
        return interaction.reply({
          content: '⛔ Bu rol vermə əmrini yalnız yönəticilər (Admin) işlədə bilər!',
          ephemeral: true
        });
      }

      const targetUser = interaction.options.getUser('uzv');
      const member = await guild.members.fetch(targetUser.id).catch(() => null);
      if (!member) {
        return interaction.reply({ content: '⚠️ İstifadəçi serverdə tapılmadı.', ephemeral: true });
      }

      const roleQuery = (customCmd.response || '').trim();
      const role =
        guild.roles.cache.get(roleQuery) ||
        guild.roles.cache.find((r) => r.name.toLowerCase() === roleQuery.toLowerCase());

      if (!role) {
        return interaction.reply({
          content: '⚠️ Rol tapılmadı! Paneldə əmrin cavab/rol sahəsinə veriləcək **Rol ID-sini** və ya dəqiq **Rol Adını** yaz.',
          ephemeral: true
        });
      }

      try {
        await member.roles.add(role);
        if (typeof addLog === 'function') {
          addLog('ROLE', `[/${customCmd.name}] ${targetUser.tag} üzvünə "${role.name}" rolu verildi.`);
        }
        return interaction.reply(`🛡️ **${targetUser.tag}** istifadəçisinə **${role.name}** rolu verildi!`);
      } catch (err) {
        return interaction.reply({
          content: '❌ Rol verilə bilmədi. Botun `Manage Roles` icazəsini və rol sıralamasını yoxla.',
          ephemeral: true
        });
      }
    });
  }
})();
// ========================
// SONA ƏLAVƏ: UNIVERSAL DİNAMİK SLASH KOMUT YARADICI (PARAMETRLƏR + RANDOM + İŞLƏR)
// ========================
(function attachUniversalCommandBuilder() {
  // Parametr sətrini parse edir: "uzv:user, say:number, sebeb:text"
  function parseCustomOptions(optionsSpec) {
    if (!optionsSpec || typeof optionsSpec !== 'string') return [];
    const parts = optionsSpec.split(',').map((s) => s.trim()).filter(Boolean);
    const parsed = [];

    for (const part of parts.slice(0, 6)) {
      const [rawName, rawType] = part.split(':').map((x) => (x || '').trim().toLowerCase());
      const cleanOptName = (rawName || '').replace(/[^a-z0-9_-]/g, '').slice(0, 25);
      if (!cleanOptName) continue;

      let optType = ApplicationCommandOptionType.String;
      let desc = `${cleanOptName} daxil et`;

      if (rawType === 'number' || rawType === 'reqem' || rawType === 'int') {
        optType = ApplicationCommandOptionType.Integer;
        desc = `${cleanOptName} (rəqəm)`;
      } else if (rawType === 'user' || rawType === 'uzv') {
        optType = ApplicationCommandOptionType.User;
        desc = `${cleanOptName} (üzv seç)`;
      } else if (rawType === 'channel' || rawType === 'kanal') {
        optType = ApplicationCommandOptionType.Channel;
        desc = `${cleanOptName} (kanal seç)`;
      } else if (rawType === 'role' || rawType === 'rol') {
        optType = ApplicationCommandOptionType.Role;
        desc = `${cleanOptName} (rol seç)`;
      }

      parsed.push({
        name: cleanOptName,
        description: desc,
        type: optType,
        required: true
      });
    }
    return parsed;
  }

  // Mövcud buildCustomCommandJson funksiyasını genişləndiririk
  if (typeof buildCustomCommandJson === 'function') {
    const prevBuilder = buildCustomCommandJson;
    buildCustomCommandJson = function (c) {
      if (c && c.actionType && c.actionType.startsWith('dyn_')) {
        const dynOptions = parseCustomOptions(c.optionsSpec || '');
        const cmdJson = {
          name: c.name,
          description: (c.description || 'Xüsusi əmr').slice(0, 100),
          options: dynOptions
        };
        if (c.adminOnly) {
          cmdJson.default_member_permissions = PermissionsBitField.Flags.Administrator.toString();
        }
        return cmdJson;
      }
      return prevBuilder(c);
    };
  }

  // Paneldən universal əmr əlavə etmək üçün route
  if (typeof app !== 'undefined' && app) {
    app.post('/commands/add-universal', async (req, res) => {
      try {
        if (!req.session?.user) return res.redirect('/login');
        const guildId = req.body.guildId;
        const cleanName = (req.body.name || '')
          .trim()
          .toLowerCase()
          .replace(/^\/+/, '')
          .replace(/[^a-z0-9_-]/g, '')
          .slice(0, 32);

        const description = (req.body.description || 'Xüsusi əmr').trim().slice(0, 100);
        const actionType = req.body.actionType || 'dyn_reply';
        const optionsSpec = (req.body.optionsSpec || '').trim().slice(0, 250);
        const response = (req.body.response || '').trim().slice(0, 2000);
        const extraData = (req.body.extraData || '').trim().slice(0, 200);
        const adminOnly = req.body.adminOnly === 'on';

        if (!guildId || !cleanName) {
          return res.redirect(`/?tab=commands&guild=${encodeURIComponent(guildId || '')}&err=Emr+adi+bos+ola+bilmez`);
        }

        const config = await getConfigSafe(guildId);
        const list = [...(config.customCommands || [])];
        const cmdObj = {
          name: cleanName,
          description,
          actionType,
          optionsSpec,
          response,
          extraData,
          adminOnly
        };

        const idx = list.findIndex((c) => c.name === cleanName);
        if (idx >= 0) list[idx] = cmdObj;
        else list.push(cmdObj);

        await setConfigSafe(guildId, { ...config, customCommands: list });
        if (typeof syncGuildSlashCommands === 'function') {
          syncGuildSlashCommands(guildId).catch(() => {});
        }
        return res.redirect(`/?tab=commands&guild=${encodeURIComponent(guildId)}&saved=1`);
      } catch (err) {
        return res.redirect(`/?tab=commands&guild=${encodeURIComponent(req.body.guildId || '')}&err=Xeta`);
      }
    });
  }

  // Dinamik əmrlərin icrası
  if (typeof client !== 'undefined' && client) {
    client.on('interactionCreate', async (interaction) => {
      if (!interaction.isChatInputCommand() || !interaction.guild) return;
      if (typeof getConfigSafe !== 'function') return;

      const config = await getConfigSafe(interaction.guild.id);
      const customCmd = (config?.customCommands || []).find(
        (c) => c.name === interaction.commandName && c.actionType && c.actionType.startsWith('dyn_')
      );
      if (!customCmd) return;

      if (customCmd.adminOnly) {
        const isAdm =
          interaction.memberPermissions?.has(PermissionsBitField.Flags.Administrator) ||
          interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild);
        if (!isAdm) {
          return interaction.reply({
            content: '⛔ Bu əmri yalnız yönəticilər (Admin) işlədə bilər!',
            ephemeral: true
          });
        }
      }

      // İstifadəçinin daxil etdiyi bütün parametrləri toplayırıq
      const values = {};
      let firstUser = null;
      let firstNumber = null;
      let firstString = '';

      for (const opt of interaction.options.data) {
        if (opt.user) {
          values[opt.name] = `<@${opt.user.id}>`;
          if (!firstUser) firstUser = opt.user;
        } else if (typeof opt.value === 'number') {
          values[opt.name] = String(opt.value);
          if (firstNumber === null) firstNumber = opt.value;
        } else if (opt.channel) {
          values[opt.name] = `<#${opt.channel.id}>`;
        } else if (opt.role) {
          values[opt.name] = `<@&${opt.role.id}>`;
        } else if (opt.value !== undefined) {
          values[opt.name] = String(opt.value);
          if (!firstString) firstString = String(opt.value);
        }
      }

      function fillTemplate(text) {
        let out = (text || '')
          .replace(/\{user\}/gi, `<@${interaction.user.id}>`)
          .replace(/\{username\}/gi, interaction.user.username)
          .replace(/\{server\}/gi, interaction.guild.name);
        for (const [k, v] of Object.entries(values)) {
          out = out.replace(new RegExp(`\\{${k}\\}`, 'gi'), v);
        }
        return out;
      }

      const mode = customCmd.actionType;

      // 1. Random siyahıdan seçim (məs: /ask)
      if (mode === 'dyn_random') {
        const lines = (customCmd.response || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (!lines.length) {
          return interaction.reply({ content: '⚠️ Siyahıda heç bir sətir yoxdur.', ephemeral: true });
        }
        const picked = fillTemplate(lines[Math.floor(Math.random() * lines.length)]);
        const embed = new EmbedBuilder()
          .setColor(0xf59e0b)
          .setTitle(`🎲 ${customCmd.description || customCmd.name}`)
          .setDescription(picked)
          .setFooter({ text: `İstifadə etdi: ${interaction.user.username}` });
        return interaction.reply({ embeds: [embed] });
      }

      // 2. Mesaj silmə (clear)
      if (mode === 'dyn_clear') {
        const count = Math.max(1, Math.min(100, firstNumber || 10));
        const deleted = await interaction.channel?.bulkDelete(count, true).catch(() => null);
        return interaction.reply({
          content: fillTemplate(customCmd.response || `🧹 **${deleted?.size || 0}** mesaj silindi.`),
          ephemeral: true
        });
      }

      // 3. Rol vermə / alma
      if (mode === 'dyn_addrole' || mode === 'dyn_removerole') {
        if (!firstUser) {
          return interaction.reply({ content: '⚠️ Bu əmr üçün `uzv:user` parametri lazımdır.', ephemeral: true });
        }
        const member = await interaction.guild.members.fetch(firstUser.id).catch(() => null);
        const roleQuery = (customCmd.extraData || customCmd.response || '').trim();
        const role =
          interaction.guild.roles.cache.get(roleQuery) ||
          interaction.guild.roles.cache.find((r) => r.name.toLowerCase() === roleQuery.toLowerCase());

        if (!member || !role) {
          return interaction.reply({ content: '⚠️ Üzv və ya Rol tapılmadı (Rol ID/Adını yoxla).', ephemeral: true });
        }
        if (mode === 'dyn_addrole') {
          await member.roles.add(role).catch(() => {});
          return interaction.reply(`🛡️ **${firstUser.tag}** üzvünə **${role.name}** rolu verildi!`);
        } else {
          await member.roles.remove(role).catch(() => {});
          return interaction.reply(`🗑️ **${firstUser.tag}** üzvündən **${role.name}** rolu alındı!`);
        }
      }

      // 4. Kick / Ban / Mute
      if (mode === 'dyn_kick' || mode === 'dyn_ban' || mode === 'dyn_mute') {
        if (!firstUser) {
          return interaction.reply({ content: '⚠️ Bu əmr üçün `uzv:user` parametri lazımdır.', ephemeral: true });
        }
        const member = await interaction.guild.members.fetch(firstUser.id).catch(() => null);
        const reason = firstString || customCmd.response || 'Səbəb göstərilməyib';

        if (mode === 'dyn_kick') {
          if (!member || !member.kickable) return interaction.reply({ content: 'Kick edilə bilmədi.', ephemeral: true });
          await member.kick(reason);
          return interaction.reply(`👢 **${firstUser.tag}** kick edildi. Səbəb: *${reason}*`);
        }
        if (mode === 'dyn_ban') {
          if (member && !member.bannable) return interaction.reply({ content: 'Ban edilə bilmədi.', ephemeral: true });
          await interaction.guild.members.ban(firstUser.id, { reason });
          return interaction.reply(`🔨 **${firstUser.tag}** banlandı. Səbəb: *${reason}*`);
        }
        if (mode === 'dyn_mute') {
          const mins = Math.max(1, Math.min(1440, firstNumber || 10));
          if (!member || !member.moderatable) return interaction.reply({ content: 'Mute edilə bilmədi.', ephemeral: true });
          await member.timeout(mins * 60 * 1000, reason);
          return interaction.reply(`🔇 **${firstUser.tag}** **${mins} dəqiqə** mute edildi. Səbəb: *${reason}*`);
        }
      }

      // 5. Sadə / Şablon cavab (dyn_reply)
      const finalReply = fillTemplate(customCmd.response || '✅ Əmr icra edildi.');
      return interaction.reply(finalReply);
    });
  }
})();
          
        }
        if (typeof onStatusUpdate === 'function') {
          onStatusUpdate(`✅ **${BOT_USERNAME}** (\`${host}:${port}\`) serverə girdi, \`/login\` göndərdi və gözləyir!`);
        }
      }, 1500);
    }

    mcClient.on('login', () => {
      sessionState.status = 'Serverə daxil oldu (Login edilir...)';
      if (typeof addLog === 'function') {
        addLog('MC-BOT', `[${BOT_USERNAME}] ${host}:${port} serverinə qoşuldu.`);
      }
      triggerLoginOnce('login');
    });

    mcClient.on('spawn', () => {
      sessionState.status = 'Spawn oldu — Gözləmədədir';
      triggerLoginOnce('spawn');
    });

    // Serverdən gələn mesajlarda register/login tələbi görsə, bir daha yoxlayır
    mcClient.on('player_chat', (packet) => {
      const msg = (packet?.unsignedContent || packet?.formattedMessage || '').toString().toLowerCase();
      if (msg.includes('/register') && !sessionState.loggedIn) {
        sendChatCommand(`/register ${password} ${password}`);
        setTimeout(() => sendChatCommand(`/login ${password}`), 1000);
      } else if (msg.includes('/login') && !sessionState.loggedIn) {
        sendChatCommand(`/login ${password}`);
      }
    });

    mcClient.on('error', (err) => {
      sessionState.status = `Xəta: ${err.message}`;
      if (typeof addLog === 'function') {
        addLog('ERROR', `[${BOT_USERNAME}] MC qoşulma xətası (${host}:${port}): ${err.message}`);
      }
    });

    mcClient.on('end', (reason) => {
      sessionState.status = `Bağlantı kəsildi (${reason || 'end'})`;
      if (typeof addLog === 'function') {
        addLog('MC-BOT', `[${BOT_USERNAME}] ${host}:${port} bağlantısı sonlandı: ${reason || 'end'}`);
      }
    });

    // Bağlantının canlı qalması üçün yüngül yoxlama (gözləmə rejimi)
    const keepAliveTimer = setInterval(() => {
      if (!mcSessions.has(sessionKey) || mcSessions.get(sessionKey).client !== mcClient) {
        clearInterval(keepAliveTimer);
      }
    }, 30000);
  }

  if (typeof client !== 'undefined' && client) {
    client.on('interactionCreate', async (interaction) => {
      if (!interaction.isChatInputCommand()) return;
      if (interaction.commandName !== 'qatil') return;

      const host = (interaction.options.getString('host') || DEFAULT_MC_HOST).trim();
      const port = interaction.options.getInteger('port') || DEFAULT_MC_PORT;
      const password = (interaction.options.getString('sifre') || DEFAULT_MC_PASSWORD).trim();
      const guildId = interaction.guildId || 'dm';

      await interaction.reply({
        content: `⏳ **${BOT_USERNAME}** adı ilə \`${host}:${port}\` serverinə qoşulur və \`/login\` edilir...`
      });

      connectAndLoginMcBot({
        guildId,
        host,
        port,
        password,
        onStatusUpdate: async (statusText) => {
          await interaction.editReply({ content: statusText }).catch(() => {});
        }
      });
    });
// ========================
// SONA ƏLAVƏ: CANLI OYUN KONSOLU & /qatil DƏSTƏYİ (DÜZƏLDİLMİŞ)
// ========================
(function attachWorkingMcBotAndConsole() {
  let mc = null;
  try {
    mc = require('minecraft-protocol');
  } catch (e) {
    if (typeof addLog === 'function') addLog('ERROR', `minecraft-protocol tapılmadı: ${e.message}`);
    return;
  }

  const DEFAULT_HOST = process.env.MC_BOT_HOST || 'play.vexoriamc.xyz';
  const DEFAULT_PORT = Number(process.env.MC_BOT_PORT) || 25565;
  const DEFAULT_PASS = process.env.MC_BOT_PASSWORD || 'Vexoria123';
  const BOT_NAME = 'VexoriaMC-Bot-1';

  const liveState = {
    connected: false,
    username: BOT_NAME,
    host: DEFAULT_HOST,
    port: DEFAULT_PORT,
    status: 'Gözləyir (/qatil yaz)',
    health: 20,
    food: 20,
    pos: { x: 0, y: 0, z: 0 },
    lines: [],
    client: null
  };

  function logLine(tag, text) {
    const clean = String(text || '').replace(/§[0-9a-fk-or]/gi, '').trim();
    if (!clean) return;
    const time = new Date().toLocaleTimeString('az-AZ', { hour12: false });
    liveState.lines.push({ time, tag, text: clean });
    if (liveState.lines.length > 150) liveState.lines.shift();
    if (typeof addLog === 'function') addLog('MC-BOT', `[${tag}] ${clean}`);
  }

  function extractText(node) {
    if (!node) return '';
    if (typeof node === 'string') return node;
    let out = node.text || node.translate || '';
    if (Array.isArray(node.extra)) {
      for (const item of node.extra) out += extractText(item);
    }
    return out;
  }

  // Oyuna əmr və ya mesaj göndərmək (fərqli MC versiyalarına uyğun)
  function sendToMc(clientObj, text) {
    if (!clientObj) return false;
    const msg = String(text || '').trim();
    if (!msg) return false;

    try {
      if (msg.startsWith('/')) {
        const cmdBody = msg.slice(1);
        // 1.19+ chat_command paketi
        try {
          clientObj.write('chat_command', {
            command: cmdBody,
            timestamp: BigInt(Date.now()),
            salt: BigInt(0),
            argumentSignatures: [],
            signedPreview: false,
            messageCount: 0,
            acknowledged: Buffer.alloc(3)
          });
          return true;
        } catch (_) {}

        // Köhnə / alternativ versiyalar üçün chat paketi
        try {
          clientObj.write('chat', { message: msg });
          return true;
        } catch (_) {}

        try {
          clientObj.write('chat_message', { message: msg });
          return true;
        } catch (_) {}
      } else {
        try {
          clientObj.write('chat', { message: msg });
          return true;
        } catch (_) {}

        try {
          clientObj.write('chat_message', { message: msg });
          return true;
        } catch (_) {}
      }
    } catch (err) {
      logLine('XƏTA', `Göndərilə bilmədi: ${err.message}`);
    }
    return false;
  }

  function startBot({ host, port, password, onReadyStatus }) {
    if (liveState.client) {
      try {
        liveState.client.removeAllListeners();
        liveState.client.end('Yenidən qoşulur');
      } catch (_) {}
    }

    liveState.connected = false;
    liveState.host = host;
    liveState.port = port;
    liveState.status = 'Qoşulur...';
    logLine('QOŞULMA', `${BOT_NAME} → ${host}:${port}`);

    let bot;
    try {
      bot = mc.createClient({
        host,
        port,
        username: BOT_NAME,
        auth: 'offline',
        skipValidation: true
      });
    } catch (err) {
      liveState.status = `Xəta: ${err.message}`;
      logLine('XƏTA', err.message);
      if (onReadyStatus) onReadyStatus(`❌ Qoşulma xətası: ${err.message}`);
      return;
    }

    liveState.client = bot;
    let loggedInOnce = false;

    const doLogin = (source) => {
      if (loggedInOnce) return;
      loggedInOnce = true;
      setTimeout(() => {
        const sent = sendToMc(bot, `/login ${password}`);
        liveState.connected = true;
        liveState.status = 'Online — Login göndərildi / Gözləmədə';
        logLine('LOGIN', `(${source}) /login göndərildi (${sent ? 'OK' : 'yoxla'})`);
        if (onReadyStatus) {
          onReadyStatus(`✅ **${BOT_NAME}** (\`${host}:${port}\`) serverə girdi, \`/login\` göndərdi və gözləyir!`);
        }
      }, 1500);
    };

    bot.on('login', () => {
      liveState.connected = true;
      liveState.status = 'Daxil oldu — Login edilir...';
      logLine('GİRİŞ', 'Serverə qoşuldu.');
      doLogin('login');
    });

    bot.on('spawn', () => {
      liveState.connected = true;
      liveState.status = 'Online — Oyunda gözləyir';
      logLine('SPAWN', 'Oyunda spawn oldu.');
      doLogin('spawn');
    });

    bot.on('update_health', (p) => {
      if (typeof p?.health === 'number') liveState.health = Math.round(p.health);
      if (typeof p?.food === 'number') liveState.food = Math.round(p.food);
    });

    bot.on('position', (p) => {
      if (p && typeof p.x === 'number') {
        liveState.pos = { x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) };
      }
    });

    bot.on('chat', (p) => {
      try {
        const parsed = typeof p.message === 'string' ? JSON.parse(p.message) : p.message;
        const txt = extractText(parsed);
        if (txt) logLine('CHAT', txt);
      } catch (_) {
        if (p?.message) logLine('CHAT', String(p.message));
      }
    });

    bot.on('player_chat', (p) => {
      const txt = p?.unsignedContent || p?.plainMessage || p?.formattedMessage;
      if (txt) logLine('CHAT', typeof txt === 'string' ? txt : extractText(txt));
    });

    bot.on('system_chat', (p) => {
      if (p?.content) {
        try {
          const parsed = typeof p.content === 'string' ? JSON.parse(p.content) : p.content;
          logLine('SERVER', extractText(parsed));
        } catch (_) {
          logLine('SERVER', String(p.content));
        }
      }
    });

    bot.on('kick_disconnect', (p) => {
      liveState.connected = false;
      liveState.status = 'Kick edildi';
      logLine('KICK', extractText(p?.reason) || 'Serverdən atıldı');
    });

    bot.on('end', (reason) => {
      liveState.connected = false;
      liveState.status = `Bağlantı kəsildi (${reason || 'end'})`;
      logLine('ÇIXIŞ', String(reason || 'end'));
    });

    bot.on('error', (err) => {
      liveState.connected = false;
      liveState.status = `Xəta: ${err.message}`;
      logLine('XƏTA', err.message);
    });
  }

  // Discord /qatil əmrini qeydiyyata alır və işlədir
  const qatilCmd = new SlashCommandBuilder()
    .setName('qatil')
    .setDescription('VexoriaMC-Bot-1 ilə serverə girir, login edir və gözləyir')
    .addStringOption((o) => o.setName('host').setDescription('Server IP').setRequired(false))
    .addIntegerOption((o) => o.setName('port').setDescription('Port').setRequired(false).setMinValue(1).setMaxValue(65535))
    .addStringOption((o) => o.setName('sifre').setDescription('/login şifrəsi').setRequired(false))
    .toJSON();

  if (typeof registerGlobalCommands === 'function') {
    const prevReg = registerGlobalCommands;
    registerGlobalCommands = async function () {
      if (typeof baseSlashCommands !== 'undefined' && Array.isArray(baseSlashCommands)) {
        if (!baseSlashCommands.some((c) => c.name === 'qatil')) {
          baseSlashCommands.push(qatilCmd);
        }
      }
      return prevReg();
// ========================
// /qatil + CANLI OYUN & KONSOL (SADƏ VƏ TƏHLÜKƏSİZ)
// ========================
(function () {
  var mc = null;
  try {
    mc = require('minecraft-protocol');
  } catch (err) {
    if (typeof addLog === 'function') {
      addLog('ERROR', 'minecraft-protocol yoxdur: ' + err.message);
    }
    return;
  }

  var SlashCmd = null;
  try {
    SlashCmd = require('discord.js').SlashCommandBuilder;
  } catch (err) {
    SlashCmd = null;
  }

  var DEFAULT_HOST = process.env.MC_BOT_HOST || 'play.vexoriamc.xyz';
  var DEFAULT_PORT = Number(process.env.MC_BOT_PORT) || 25565;
  var DEFAULT_PASS = process.env.MC_BOT_PASSWORD || 'Vexoria123';
  var BOT_NAME = 'VexoriaMC-Bot-1';

  var mcBox = {
    connected: false,
    username: BOT_NAME,
    host: DEFAULT_HOST,
    port: DEFAULT_PORT,
    status: 'Gözləyir (/qatil yaz)',
    health: 20,
    food: 20,
    pos: { x: 0, y: 0, z: 0 },
    lines: [],
    client: null
  };

  function addMcLine(tag, text) {
    var clean = String(text || '').replace(/\u00a7[0-9a-fk-or]/gi, '').trim();
    if (!clean) return;
    var time = new Date().toLocaleTimeString('az-AZ', { hour12: false });
    mcBox.lines.push({ time: time, tag: tag, text: clean });
    if (mcBox.lines.length > 150) {
      mcBox.lines.shift();
    }
    if (typeof addLog === 'function') {
      addLog('MC-BOT', '[' + tag + '] ' + clean);
    }
  }

  function readMcText(node) {
    if (!node) return '';
    if (typeof node === 'string') return node;
    var out = node.text || node.translate || '';
    if (Array.isArray(node.extra)) {
      for (var i = 0; i < node.extra.length; i++) {
        out += readMcText(node.extra[i]);
      }
    }
    return out;
  }

  function writeMcMessage(botClient, text) {
    if (!botClient) return false;
    var msg = String(text || '').trim();
    if (!msg) return false;

    try {
      if (msg.charAt(0) === '/') {
        try {
          botClient.write('chat_command', { command: msg.slice(1) });
          return true;
        } catch (e1) {}
        try {
          botClient.write('chat', { message: msg });
          return true;
        } catch (e2) {}
        try {
          botClient.write('chat_message', { message: msg });
          return true;
        } catch (e3) {}
        return false;
      } else {
        try {
          botClient.write('chat', { message: msg });
          return true;
        } catch (e4) {}
        try {
          botClient.write('chat_message', { message: msg });
          return true;
        } catch (e5) {}
        return false;
      }
    } catch (err) {
      addMcLine('XƏTA', 'Yazılmadı: ' + err.message);
      return false;
    }
  }

  function joinAndWait(host, port, password, onDone) {
    if (mcBox.client) {
      try {
        mcBox.client.removeAllListeners();
        mcBox.client.end();
      } catch (e) {}
    }

    mcBox.connected = false;
    mcBox.host = host;
    mcBox.port = port;
    mcBox.status = 'Qoşulur...';
    addMcLine('QOŞULMA', BOT_NAME + ' -> ' + host + ':' + port);

    var botClient;
    try {
      botClient = mc.createClient({
        host: host,
        port: port,
        username: BOT_NAME,
        auth: 'offline',
        skipValidation: true
      });
    } catch (err) {
      mcBox.status = 'Xəta: ' + err.message;
      addMcLine('XƏTA', err.message);
      if (onDone) onDone('❌ Xəta: ' + err.message);
      return;
    }

    mcBox.client = botClient;
    var loginDone = false;

    function runLogin(fromEvent) {
      if (loginDone) return;
      loginDone = true;
      setTimeout(function () {
        writeMcMessage(botClient, '/login ' + password);
        mcBox.connected = true;
        mcBox.status = 'Online — Login edildi / Gözləyir';
        addMcLine('LOGIN', '(' + fromEvent + ') /login göndərildi və gözləyir.');
        if (onDone) {
          onDone('✅ **' + BOT_NAME + '** (`' + host + ':' + port + '`) serverə girdi, `/login` etdi və gözləyir!');
        }
      }, 1500);
    }

    botClient.on('login', function () {
      mcBox.connected = true;
      mcBox.status = 'Daxil oldu — Login edilir...';
      addMcLine('GİRİŞ', 'Serverə daxil oldu.');
      runLogin('login');
    });

    botClient.on('spawn', function () {
      mcBox.connected = true;
      mcBox.status = 'Online — Oyunda gözləyir';
      addMcLine('SPAWN', 'Oyunda gözləmədədir.');
      runLogin('spawn');
    });

    botClient.on('update_health', function (p) {
      if (p && typeof p.health === 'number') mcBox.health = Math.round(p.health);
      if (p && typeof p.food === 'number') mcBox.food = Math.round(p.food);
    });

    botClient.on('position', function (p) {
      if (p && typeof p.x === 'number') {
        mcBox.pos = { x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) };
      }
    });

    botClient.on('chat', function (p) {
      try {
        var parsed = typeof p.message === 'string' ? JSON.parse(p.message) : p.message;
        var txt = readMcText(parsed);
        if (txt) addMcLine('CHAT', txt);
      } catch (e) {
        if (p && p.message) addMcLine('CHAT', String(p.message));
      }
    });

    botClient.on('player_chat', function (p) {
      var txt = (p && (p.unsignedContent || p.plainMessage || p.formattedMessage)) || '';
      if (txt) addMcLine('CHAT', typeof txt === 'string' ? txt : readMcText(txt));
    });

    botClient.on('system_chat', function (p) {
      if (p && p.content) {
        try {
          var parsed = typeof p.content === 'string' ? JSON.parse(p.content) : p.content;
          addMcLine('SERVER', readMcText(parsed));
        } catch (e) {
          addMcLine('SERVER', String(p.content));
        }
      }
    });

    botClient.on('kick_disconnect', function (p) {
      mcBox.connected = false;
      mcBox.status = 'Kick olundu';
      addMcLine('KICK', readMcText(p && p.reason) || 'Kick edildi');
    });

    botClient.on('end', function (reason) {
      mcBox.connected = false;
      mcBox.status = 'Bağlantı bitdi';
      addMcLine('ÇIXIŞ', String(reason || 'end'));
    });

    botClient.on('error', function (err) {
      mcBox.connected = false;
      mcBox.status = 'Xəta: ' + err.message;
      addMcLine('XƏTA', err.message);
    });
  }

  if (SlashCmd && typeof registerGlobalCommands === 'function') {
    var oldReg = registerGlobalCommands;
    registerGlobalCommands = async function () {
      if (typeof baseSlashCommands !== 'undefined' && Array.isArray(baseSlashCommands)) {
        var exists = baseSlashCommands.some(function (c) { return c.name === 'qatil'; });
        if (!exists) {
          var cmdObj = new SlashCmd()
            .setName('qatil')
            .setDescription('VexoriaMC-Bot-1 ilə serverə girir, login edir və gözləyir')
            .addStringOption(function (o) { return o.setName('host').setDescription('Server IP').setRequired(false); })
            .addIntegerOption(function (o) { return o.setName('port').setDescription('Port').setRequired(false).setMinValue(1).setMaxValue(65535); })
            .addStringOption(function (o) { return o.setName('sifre').setDescription('/login şifrəsi').setRequired(false); })
            .toJSON();
          baseSlashCommands.push(cmdObj);
        }
      }
      return oldReg();
    };
  }

  if (typeof client !== 'undefined' && client) {
    client.on('interactionCreate', async function (interaction) {
      if (!interaction.isChatInputCommand() || interaction.commandName !== 'qatil') return;

      var host = (interaction.options.getString('host') || DEFAULT_HOST).trim();
      var port = interaction.options.getInteger('port') || DEFAULT_PORT;
      var pass = (interaction.options.getString('sifre') || DEFAULT_PASS).trim();

      await interaction.reply({
        content: '⏳ **' + BOT_NAME + '** adı ilə `' + host + ':' + port + '` serverinə qoşulur və `/login` edir...'
      });

      joinAndWait(host, port, pass, async function (replyMsg) {
        await interaction.editReply({ content: replyMsg }).catch(function () {});
      });
    });
  }

  if (typeof app !== 'undefined' && app) {
    app.get('/api/mc-live', function (req, res) {
      res.json({
        connected: mcBox.connected,
        username: mcBox.username,
        host: mcBox.host,
        port: mcBox.port,
        status: mcBox.status,
        health: mcBox.health,
        food: mcBox.food,
        pos: mcBox.pos,
        lines: mcBox.lines
      });
    });

    app.post('/api/mc-console/send', function (req, res) {
      if (!req.session || !req.session.user) {
        return res.status(401).json({ ok: false, error: 'Əvvəlcə Discord ilə giriş et.' });
      }
      var cmd = String((req.body && req.body.command) || '').trim();
      if (!cmd) {
        return res.status(400).json({ ok: false, error: 'Boş əmr yazmaq olmaz.' });
      }
      if (!mcBox.client || !mcBox.connected) {
        return res.status(400).json({ ok: false, error: 'Bot aktiv deyil. Əvvəlcə /qatil yaz.' });
      }
      var sent = writeMcMessage(mcBox.client, cmd);
      if (sent) addMcLine('KONSOL', '> ' + cmd);
      return res.json({ ok: sent, error: sent ? null : 'Göndərilə bilmədi.' });
    });

    app.post('/api/mc-console/disconnect', function (req, res) {
      if (!req.session || !req.session.user) {
        return res.status(401).json({ ok: false });
      }
      if (mcBox.client) {
        try { mcBox.client.end(); } catch (e) {}
      }
      mcBox.connected = false;
      mcBox.status = 'Dayandırıldı';
      addMcLine('SİSTEM', 'Bot ayrıldı.');
      return res.json({ ok: true });
    });
  }
})();
