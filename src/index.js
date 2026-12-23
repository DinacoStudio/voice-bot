require('dotenv').config();
const { Client, GatewayIntentBits, ActivityType, Events, MessageFlags } = require('discord.js');
const sodium = require('libsodium-wrappers');
const playerManager = require('./services/player');
const settings = require('./services/settings');
const { registerSlashCommands, registerGuildCommands, handleSlashCommand } = require('./commands/slashCommands');
const { sanitizeTextWithDiagnostics } = require('./utils/sanitize');
const { logSanitizerDrop, logSanitizerLoad } = require('./utils/sanitizerLog');
const config = require('../config.json');
const pendingMessages = new Map();

function scheduleMessageFlush(key, delayMs) {
  const pending = pendingMessages.get(key);
  if (!pending) return;

  clearTimeout(pending.timer);
  pending.timer = setTimeout(() => {
    flushMessages(key).catch((error) => console.error('[Message Merge Error]:', error));
  }, delayMs);
}

async function flushMessages(key) {
  const pending = pendingMessages.get(key);
  if (!pending) return;
  pendingMessages.delete(key);

  const guildSettings = settings.getGuild(pending.guildId);
  if (!guildSettings.autoTts) return;

  const rawText = pending.parts.join('. ');
  const sanitized = sanitizeTextWithDiagnostics(rawText, guildSettings.maxTextLength);
  if (!sanitized.text) {
    logSanitizerDrop('auto-merge-flush', sanitized, rawText);
    return;
  }

  const authorName = guildSettings.readAuthorName ? pending.authorName : null;
  const userSettings = settings.getUser(pending.userId);
  await playerManager.enqueue(pending.guildId, sanitized.text, authorName, userSettings,
    { messageId: pending.lastId, userId: pending.userId });
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageTyping,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.MessageContent,
  ],
});

// Use ClientReady event (or 'ready')
client.once(Events.ClientReady, async () => {
  // Ensure libsodium encryption is ready
  await sodium.ready;

  console.log(`=========================================`);
  console.log(`🤖 TTS Bot вошел как ${client.user.tag}`);
  logSanitizerLoad();
  console.log(`=========================================`);

  // Register Slash Commands (/)
  const token = process.env.DISCORD_TOKEN;
  if (token) {
    await registerSlashCommands(client.user.id, token, client.guilds.cache.keys());
  }

  client.user.setActivity(`/help | Neural TTS Voice Bot`, { type: ActivityType.Listening });
});

client.on(Events.GuildCreate, guild => {
  registerGuildCommands(client.user.id, client.rest, [guild.id])
    .catch(error => console.error('[Guild Commands]', error.message));
});

// Handle Slash Commands (/)
client.on(Events.InteractionCreate, async (interaction) => {
  try {
    await handleSlashCommand(interaction, (guildId, userId) => {
      const key = `${guildId}:${userId}`;
      clearTimeout(pendingMessages.get(key)?.timer);
      pendingMessages.delete(key);
      playerManager.removeUser(guildId, userId);
    });
  } catch (error) {
    console.error('[Interaction Error]:', error);
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp({ content: '❌ Произошла ошибка при выполнении команды!', flags: MessageFlags.Ephemeral }).catch(() => {});
    } else {
      await interaction.reply({ content: '❌ Произошла ошибка при выполнении команды!', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }
});

// Auto TTS Logic for Voice Channel Members
client.on(Events.MessageCreate, (message) => handleAutoMessage(message));
client.on(Events.MessageUpdate, (before, message) => {
  if (before.partial || message.partial || before.content === message.content) return;
  return handleAutoMessage(message, before);
});

async function handleAutoMessage(message, before) {
  // Ignore bots, DMs
  if (message.author.bot || !message.guild) return;

  const state = playerManager.getState(message.guild.id);

  // Check if bot is connected to a voice channel in this guild
  if (state && state.connection && state.currentChannelId) {
    const guildSettings = settings.getGuild(message.guild.id);
    if (!guildSettings.autoTts) return;

    const memberVoice = message.member?.voice;

    // Check if message sender is in the SAME voice channel as the bot
    if (memberVoice && memberVoice.channelId === state.currentChannelId) {
      if (settings.blacklist.has(message.guild.id, message.author.id)) return;

      // If config.readOnlyMuted is enabled, only read if user's mic is muted
      if (guildSettings.readOnlyMuted) {
        const isMuted = memberVoice.selfMute || memberVoice.serverMute;
        if (!isMuted) return;
      }

      // Clean the text
      const sanitized = sanitizeTextWithDiagnostics(message.content, guildSettings.maxTextLength);
      const cleanText = sanitized.text;
      const key = `${message.guild.id}:${message.author.id}`;
      if (before) {
        const previous = sanitizeTextWithDiagnostics(before.content, guildSettings.maxTextLength);
        if (previous.text === cleanText) return;
        const batch = pendingMessages.get(key);
        if (batch?.lastId === message.id) {
          batch.parts.pop();
          batch.length = batch.parts.join('. ').length;
          batch.lastId = null;
          if (!cleanText && !batch.parts.length) {
            clearTimeout(batch.timer);
            pendingMessages.delete(key);
          }
        } else {
          if (!cleanText || state.lastSpokenMessageId !== message.id ||
              state.isPlaying || state.queue.length) return;
          for (const other of pendingMessages.values()) {
            if (other.guildId === message.guild.id) return;
          }
          return playerManager.enqueue(message.guild.id, `ой блять, ${cleanText}`,
            null, settings.getUser(message.author.id), { messageId: message.id, userId: message.author.id });
        }
      }
      if (!cleanText) {
        logSanitizerDrop('auto-message', sanitized, message.content);
        return;
      }

      // Merge consecutive messages from the same member. The timer restarts for
      // every new message and fires when the member has stopped sending text.
      const pending = pendingMessages.get(key) || {
        guildId: message.guild.id,
        userId: message.author.id,
        authorName: message.member.displayName,
        parts: [],
        length: 0,
      };
      const separatorLength = pending.parts.length ? 2 : 0;
      const remaining = Math.max(0, guildSettings.maxTextLength - pending.length - separatorLength);
      if (remaining > 0) {
        pending.lastId = message.id;
        pending.parts.push(cleanText.slice(0, remaining));
        pending.length += separatorLength + Math.min(cleanText.length, remaining);
      }
      pendingMessages.set(key, pending);
      scheduleMessageFlush(key, guildSettings.mergeDelayMs);

      if (!before && guildSettings.reactionEnabled) {
        message.react('🎙️').catch(() => {});
      }
    }
  }
}

// Discord has no "TypingStop" event. TypingStart is therefore used as a
// promise that another message is being composed: keep the existing batch
// open until the message arrives, with a safety timeout for abandoned input.
client.on(Events.TypingStart, (typing) => {
  if (!typing.guild || typing.user.bot) return;

  const key = `${typing.guild.id}:${typing.user.id}`;
  if (!pendingMessages.has(key)) return;

  scheduleMessageFlush(key, config.typingGraceMs || 10_000);
});

// Auto-disconnect when bot is left alone in voice channel
client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  const guildId = oldState.guild.id;
  const state = playerManager.getState(guildId);
  const guildSettings = settings.getGuild(guildId);

  if (guildSettings.autoDisconnect && state && state.connection && state.currentChannelId) {
    const channel = oldState.guild.channels.cache.get(state.currentChannelId);
    if (channel) {
      const humanMembers = channel.members.filter((m) => !m.user.bot);
      if (humanMembers.size === 0) {
        console.log(`[Voice] Guild ${guildId}: Голосовой канал пуст. Отключение...`);
        playerManager.leaveChannel(guildId);
      }
    }
  }
});

client.on('error', (err) => console.error('[Client Error]:', err));
process.on('unhandledRejection', (err) => console.error('[Unhandled Rejection]:', err));
process.on('uncaughtException', (err) => {
  console.error('[Uncaught Exception]:', err);
  process.exitCode = 1;
  shutdown('uncaughtException');
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Shutdown]: ${signal}`);
  for (const pending of pendingMessages.values()) clearTimeout(pending.timer);
  pendingMessages.clear();
  playerManager.leaveAll();
  client.destroy();
  settings.close();
  setTimeout(() => process.exit(process.exitCode || 0), 250).unref();
}

process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));

const token = process.env.DISCORD_TOKEN;
if (!token || token === 'your_bot_token_here') {
  console.error('❌ ОШИБКА: DISCORD_TOKEN не указан в файле .env!');
  process.exit(1);
}

client.login(token);
