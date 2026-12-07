"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { Readable } = require("node:stream");
const fs = require("node:fs");
const path = require("node:path");
const { getTTSAudioSources, guardEdgeTTSStreams, readAudioStream } = require("../src/services/tts");

test("example24 cannot reach any speech provider", async () => {
  const text = fs.readFileSync(path.join(__dirname, "..", "examples", "example24.txt"), "utf8");
  assert.deepEqual(await getTTSAudioSources(text), []);
});

test("Edge guard ignores WebSocket frames for an unknown request", () => {
  let pushed = 0;
  const fake = {
    _streams: { known: {} },
    _pushAudioData() { pushed++; },
    _pushMetadata() { pushed++; },
  };
  guardEdgeTTSStreams(fake);
  fake._pushAudioData(Buffer.from("bad"), "unknown");
  fake._pushMetadata(Buffer.from("bad"), undefined);
  fake._pushAudioData(Buffer.from("ok"), "known");
  assert.equal(pushed, 1);
  assert.doesNotThrow(() => {
    fake._streams.unknown.turnEnded = true;
    fake._streams.unknown.audio.push(null);
  });
});

test("Edge stream errors are converted to a rejected promise", async () => {
  const stream = new Readable({ read() {} });
  const result = readAudioStream(stream, 1000);
  stream.destroy(new Error("socket failed"));
  await assert.rejects(result, /socket failed/);
});

test("Edge stream is fully buffered before playback", async () => {
  const stream = Readable.from([Buffer.from("one"), Buffer.from("two")]);
  assert.equal((await readAudioStream(stream)).toString(), "onetwo");
});

test("Fish Audio forwards queue cancellation to the HTTP request", async (t) => {
  const savedKey = process.env.FISH_API_KEY;
  const savedFetch = global.fetch;
  const voiceId = "a".repeat(32);
  const controller = new AbortController();
  process.env.FISH_API_KEY = "test-key";
  t.after(() => {
    if (savedKey === undefined) delete process.env.FISH_API_KEY;
    else process.env.FISH_API_KEY = savedKey;
    global.fetch = savedFetch;
  });

  const requests = [];
  global.fetch = (url, { body, signal }) => {
    requests.push({ url, referenceId: JSON.parse(body).reference_id, signal });
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  };
  const audio = getTTSAudioSources("Проверка отмены озвучки", `fish:${voiceId}`, {
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(audio, { name: "AbortError" });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://api.fish.audio/v1/tts");
  assert.equal(requests[0].referenceId, voiceId);
  assert.ok(requests[0].signal.aborted);
});
