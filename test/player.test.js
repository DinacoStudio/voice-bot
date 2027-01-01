"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");
const test = require("node:test");

const voicePath = require.resolve("@discordjs/voice");
const voice = require(voicePath);
const ttsPath = require.resolve("../src/services/tts");
const tts = require(ttsPath);
const requests = [];
const played = [];
const player = new EventEmitter();
player.play = (source) => {
  player.source = source;
  played.push(source);
};
player.stop = () => {
  if (!player.source) return false;
  player.source = null;
  player.emit(voice.AudioPlayerStatus.Idle);
  return true;
};

let joinVoiceChannelImpl = voice.joinVoiceChannel;
let entersStateImpl = voice.entersState;

require.cache[voicePath].exports = {
  ...voice,
  createAudioPlayer: () => player,
  createAudioResource: (source) => source,
  joinVoiceChannel: (...args) => joinVoiceChannelImpl(...args),
  entersState: (...args) => entersStateImpl(...args),
};
require.cache[ttsPath].exports = {
  getTTSAudioSources(text, selectedVoice, { signal }) {
    return new Promise((resolve, reject) => {
      requests.push({ text, selectedVoice, signal, resolve, reject });
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  },
};
const manager = require("../src/services/player");
require.cache[voicePath].exports = voice;
require.cache[ttsPath].exports = tts;

test("synthesizes ahead in parallel and plays complete phrases in queue order", async (t) => {
  const guildId = "queue-test";
  const state = manager.getGuildState(guildId);
  state.connection = {
    state: { status: voice.VoiceConnectionStatus.Ready },
    destroy() {},
  };
  t.after(() => manager.leaveChannel(guildId));
  const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
  const fishVoice = "fish:" + "a".repeat(32);
  for (const text of ["Первая фраза", "Вторая фраза", "Третья фраза", "Четвёртая фраза"]) {
    assert.equal(await manager.enqueue(guildId, text, null, { voice: fishVoice }), true);
  }
  assert.equal(requests.length, 3);
  assert.ok(requests.every(({ selectedVoice }) => selectedVoice === fishVoice));
  const second = Readable.from("second");
  requests[1].resolve([second]);
  await nextTurn();
  assert.deepEqual(played, []);

  const first = Readable.from("first");
  const leftover = Readable.from("first continued");
  requests[0].resolve([first, leftover]);
  await nextTurn();
  assert.deepEqual(played, [first]);
  assert.equal(requests.length, 4);

  manager.skip(guildId);
  assert.ok(leftover.destroyed);
  assert.deepEqual(played, [first, second]);
  player.stop(); // The second phrase has finished, while the third is synthesizing.
  requests[2].reject(new Error("provider unavailable"));
  const fourth = Readable.from("fourth");
  requests[3].resolve([fourth]);
  await nextTurn();
  assert.deepEqual(played, [first, second, fourth]);

  player.stop();
  await manager.enqueue(guildId, "Пропустить синтез", null, { voice: fishVoice });
  await manager.enqueue(guildId, "Оставить в очереди", null, { voice: fishVoice });
  manager.skip(guildId);
  assert.ok(requests[4].signal.aborted);
  assert.equal(requests[5].signal.aborted, false);
  manager.leaveChannel(guildId);
  assert.ok(requests[5].signal.aborted);
  await nextTurn();
  assert.deepEqual(played, [first, second, fourth]);
});

test("blocking stops only the selected user's current and queued speech", async t => {
  const guildId = "blacklist-test";
  const state = manager.getGuildState(guildId);
  state.connection = { state: { status: voice.VoiceConnectionStatus.Ready }, destroy() {} };
  t.after(() => manager.leaveChannel(guildId));
  const start = requests.length;
  for (const userId of ["a", "b", "a"]) {
    await manager.enqueue(guildId, "Пример текста", null, {}, { userId });
  }
  requests[start].resolve([Readable.from("audio")]);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(state.isPlaying);
  manager.removeUser(guildId, "a");
  assert.equal(state.isPlaying, false);
  assert.deepEqual(state.queue.map(item => item.userId), ["b"]);
  assert.ok(requests[start + 2].signal.aborted);
  assert.equal(requests[start + 1].signal.aborted, false);
});

test("joinChannel reports the pre-destroy status and disconnect details when connection fails", async () => {
  const guildId = "join-failure-test";
  let destroyed = false;

  const fakeConnection = new EventEmitter();
  fakeConnection.state = { status: voice.VoiceConnectionStatus.Signalling };
  fakeConnection.subscribe = () => {};
  fakeConnection.destroy = () => {
    destroyed = true;
    fakeConnection.state = { status: voice.VoiceConnectionStatus.Destroyed };
    fakeConnection.emit(voice.VoiceConnectionStatus.Destroyed);
  };

  joinVoiceChannelImpl = () => fakeConnection;
  entersStateImpl = async () => {
    fakeConnection.state = {
      status: voice.VoiceConnectionStatus.Disconnected,
      closeCode: 4017,
      reason: 0,
    };
    fakeConnection.emit("stateChange", {}, fakeConnection.state);
    throw new Error("The operation was aborted");
  };

  try {
    await assert.rejects(
      () => manager.joinChannel({
        id: "voice-1",
        guild: { id: guildId, voiceAdapterCreator: () => ({}) },
      }),
      /status: disconnected, closeCode: 4017, disconnectReason: 0/,
    );
    assert.equal(destroyed, true);
    assert.equal(manager.getState(guildId).connection, null);
  } finally {
    joinVoiceChannelImpl = voice.joinVoiceChannel;
    entersStateImpl = voice.entersState;
    manager.leaveChannel(guildId);
  }
});
