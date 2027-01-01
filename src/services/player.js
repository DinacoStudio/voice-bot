const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  entersState,
  StreamType,
  getVoiceConnection,
} = require('@discordjs/voice');
const sodium = require('libsodium-wrappers');
const { Readable } = require('stream');
const { getTTSAudioSources } = require('./tts');
const { sanitizeText, sanitizeTextWithDiagnostics } = require('../utils/sanitize');
const { logSanitizerDrop } = require('../utils/sanitizerLog');
const config = require('../../config.json');

const MAX_QUEUE_SIZE = 50;
const SYNTHESIS_LOOKAHEAD = 3;
const PLAYBACK_TIMEOUT_MS = 120_000;

class GuildPlayerManager {
  constructor() {
    this.guilds = new Map();
    this.sodiumReady = sodium.ready;
  }

  getGuildState(guildId) {
    if (!this.guilds.has(guildId)) {
      const player = createAudioPlayer();
      this.guilds.set(guildId, {
        connection: null,
        player: player,
        queue: [],
        isPlaying: false,
        synthesizing: 0,
        playbackTimer: null,
        voice: config.defaultVoice,
        currentChannelId: null,
      });

      const state = this.guilds.get(guildId);

      state.player.on(AudioPlayerStatus.Idle, () => {
        this.clearPlaybackTimer(state);
        state.isPlaying = false;
        this.processQueue(guildId, state);
      });

      state.player.on('error', (error) => {
        console.error(`[AudioPlayer Error in guild ${guildId}]:`, error.message);
      });
    }
    return this.guilds.get(guildId);
  }

  clearPlaybackTimer(state) {
    if (state.playbackTimer) {
      clearTimeout(state.playbackTimer);
      state.playbackTimer = null;
    }
  }

  discardItem(item) {
    item.controller?.abort();
    for (const source of item.sources || []) {
      if (source instanceof Readable) source.destroy();
    }
  }

  resetQueue(state) {
    for (const item of state.queue.splice(0)) this.discardItem(item);
    this.clearPlaybackTimer(state);
    state.isPlaying = false;
    state.player.stop(true);
  }

  async joinChannel(voiceChannel) {
    await this.sodiumReady;

    const guildId = voiceChannel.guild.id;
    const state = this.getGuildState(guildId);

    // If already connected to this channel, return existing connection
    if (
      state.connection &&
      state.currentChannelId === voiceChannel.id &&
      state.connection.state.status !== VoiceConnectionStatus.Destroyed &&
      state.connection.state.status !== VoiceConnectionStatus.Disconnected
    ) {
      await entersState(state.connection, VoiceConnectionStatus.Ready, 20_000);
      return state.connection;
    }

    // Destroy existing connection if moving to a new channel
    if (state.connection) {
      this.resetQueue(state);
      try {
        state.connection.destroy();
      } catch (error) {
        console.error(`[Voice Move Error in guild ${guildId}]:`, error);
      }
    }

    const connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: guildId,
      adapterCreator: voiceChannel.guild.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: false,
    });

    state.lastSpokenMessageId = null;
    state.connection = connection;
    state.currentChannelId = voiceChannel.id;
    connection.subscribe(state.player);
    connection.on(VoiceConnectionStatus.Ready, () => this.processQueue(guildId, state));
    connection.once(VoiceConnectionStatus.Destroyed, () => {
      if (state.connection !== connection) return;
      state.connection = null;
      state.currentChannelId = null;
      this.resetQueue(state);
    });

    connection.on('error', (error) => {
      console.error(`[Voice Connection Error in guild ${guildId}]:`, error);
    });

    let lastStatus = connection.state.status;
    let lastCloseCode = null;
    let lastDisconnectReason = null;

    connection.on('stateChange', (_oldState, newState) => {
      if (newState.status !== VoiceConnectionStatus.Destroyed) {
        lastStatus = newState.status;
      }
      if (newState.status === VoiceConnectionStatus.Disconnected) {
        lastDisconnectReason = newState.reason ?? null;
        lastCloseCode = newState.closeCode ?? null;
      }
    });

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch (error) {
        if (state.connection === connection && connection.state.status !== VoiceConnectionStatus.Destroyed) {
          try { connection.destroy(); } catch (e) {}
        }
      }
    });

    // Do not report a successful join until Discord can actually receive audio.
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
      return connection;
    } catch (error) {
      const currentStatus = connection.state.status;
      const reportedStatus =
        currentStatus === VoiceConnectionStatus.Destroyed && lastStatus !== VoiceConnectionStatus.Destroyed
          ? lastStatus
          : currentStatus;
      const details = [
        `status: ${reportedStatus}`,
        lastCloseCode != null ? `closeCode: ${lastCloseCode}` : null,
        lastDisconnectReason != null ? `disconnectReason: ${lastDisconnectReason}` : null,
      ].filter(Boolean).join(', ');
      console.error(
        `[Voice Join Failed in guild ${guildId}] channel=${voiceChannel.id} (${details}):`,
        error?.message || error
      );
      if (currentStatus !== VoiceConnectionStatus.Destroyed) {
        try { connection.destroy(); } catch (e) {}
      }
      throw new Error(
        `Не удалось подключиться к голосовому каналу (${details}).`
      );
    }
  }

  leaveChannel(guildId) {
    const state = this.guilds.get(guildId);

    if (state) {
      this.resetQueue(state);
    }

    // Use both our state and discord.js' connection registry. This also
    // handles a stale/lost manager state and guarantees that /leave really
    // removes the active voice connection.
    const connections = new Set([
      state?.connection,
      getVoiceConnection(guildId),
    ].filter(Boolean));

    let disconnected = false;
    for (const connection of connections) {
      try {
        if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
          connection.destroy();
        }
        disconnected = true;
      } catch (error) {
        console.error(`[Voice Leave Error in guild ${guildId}]:`, error);
      }
    }

    if (state) {
      state.connection = null;
      state.currentChannelId = null;
    }

    this.guilds.delete(guildId);
    return disconnected;
  }

  async enqueue(guildId, text, authorName = null, userOptions = {}, { messageId = null, userId } = {}) {
    const state = this.guilds.get(guildId);
    if (!state?.connection) return false;

    // Filter the body before adding the author. A valid author name must not
    // make an empty or spam-only message meaningful at the TTS boundary.
    const sanitized = sanitizeTextWithDiagnostics(text, 1000);
    const cleanText = sanitized.text;
    if (!cleanText) {
      logSanitizerDrop('player-enqueue', sanitized, text);
      return false;
    }
    const cleanAuthor = authorName ? sanitizeText(authorName, 80) : '';
    const fullText = cleanAuthor ? `${cleanAuthor} говорит: ${cleanText}` : cleanText;

    if (state.queue.length >= MAX_QUEUE_SIZE) {
      console.warn(`[Queue Full in guild ${guildId}]: message dropped`);
      return false;
    }

    state.queue.push({
      messageId,
      userId,
      text: fullText,
      voice: userOptions.voice || state.voice,
      options: { ...userOptions },
      controller: null,
      sources: null,
    });
    this.processQueue(guildId, state);
    return true;
  }

  async synthesize(guildId, state, item) {
    const controller = new AbortController();
    item.controller = controller;
    state.synthesizing++;
    try {
      item.sources = await getTTSAudioSources(item.text, item.voice, {
        ...item.options,
        signal: controller.signal,
      });
      if (controller.signal.aborted) this.discardItem(item);
    } catch (error) {
      item.sources = [];
      if (!controller.signal.aborted) {
        console.error(`[Queue Synthesis Error in guild ${guildId}]:`, error.message);
      }
    } finally {
      state.synthesizing--;
      this.processQueue(guildId, state);
    }
  }

  processQueue(guildId, state) {
    if (this.guilds.get(guildId) !== state || !state.connection) return;

    if (!state.isPlaying && state.connection.state.status === VoiceConnectionStatus.Ready) {
      while (state.queue[0]?.sources) {
        const item = state.queue[0];
        if (!item.sources.length) {
          state.queue.shift();
          continue;
        }

        const source = item.sources.shift();
        try {
          const resource = createAudioResource(source, { inputType: StreamType.Arbitrary });
          state.isPlaying = true;
          state.player.play(resource);
          state.lastSpokenMessageId = item.messageId;
          state.playbackTimer = setTimeout(() => {
            console.error(`[Playback Timeout in guild ${guildId}]: skipping stuck audio`);
            this.skip(guildId);
          }, PLAYBACK_TIMEOUT_MS);
          break;
        } catch (error) {
          if (source instanceof Readable) source.destroy();
          state.isPlaying = false;
          console.error(`[Queue Playback Error in guild ${guildId}]:`, error.message);
        }
      }
    }

    // Bound both parallel requests and the number of buffered phrases ahead of playback.
    const lookahead = SYNTHESIS_LOOKAHEAD + Number(state.isPlaying);
    for (const item of state.queue.slice(0, lookahead)) {
      if (state.synthesizing >= SYNTHESIS_LOOKAHEAD) break;
      if (!item.controller) void this.synthesize(guildId, state, item);
    }
  }

  removeUser(guildId, userId) {
    const state = this.guilds.get(guildId);
    if (!state) return;
    for (let i = state.queue.length - 1; i > 0; i--) {
      if (state.queue[i].userId === userId) this.discardItem(state.queue.splice(i, 1)[0]);
    }
    if (state.queue[0]?.userId === userId) this.skip(guildId);
  }

  skip(guildId) {
    const state = this.guilds.get(guildId);
    const item = state?.queue.shift();
    if (!item) return;

    this.discardItem(item);
    this.clearPlaybackTimer(state);
    state.isPlaying = false;
    state.player.stop(true);
    this.processQueue(guildId, state);
  }

  leaveAll() {
    for (const guildId of [...this.guilds.keys()]) {
      this.leaveChannel(guildId);
    }
  }

  setVoice(guildId, voiceKeyOrName) {
    const state = this.getGuildState(guildId);
    const available = config.availableVoices;

    if (available[voiceKeyOrName]) {
      state.voice = available[voiceKeyOrName].voice;
    } else {
      state.voice = voiceKeyOrName;
    }
    return state.voice;
  }

  getState(guildId) {
    return this.guilds.get(guildId);
  }
}

module.exports = new GuildPlayerManager();
