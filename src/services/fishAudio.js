const FISH_VOICE_PREFIX = 'fish:';
const FISH_TIMEOUT_MS = 90_000;
const FISH_VOICE_ID = /^[a-f0-9]{32}$/i;

function isFishVoice(voice) {
  return voice.startsWith(FISH_VOICE_PREFIX) && FISH_VOICE_ID.test(voice.slice(FISH_VOICE_PREFIX.length));
}

function getFishAudioKey() {
  return process.env.FISH_API_KEY?.trim();
}

async function requestFishAudio(text, voice, rate, volume, signal) {
  const key = getFishAudioKey();
  if (!key) throw new Error('FISH_API_KEY is missing');

  const timeout = AbortSignal.timeout(FISH_TIMEOUT_MS);
  const response = await fetch('https://api.fish.audio/v1/tts', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      model: process.env.FISH_TTS_MODEL?.trim() || 's3-pro-free',
    },
    body: JSON.stringify({
      text,
      reference_id: voice.slice(FISH_VOICE_PREFIX.length),
      format: 'mp3',
      prosody: {
        speed: Math.min(2, Math.max(0.5, rate)),
        volume: 20 * Math.log10(Math.min(100, Math.max(20, volume)) / 100),
      },
    }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: 'error',
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Fish Audio returned HTTP ${response.status}`);
  }
  return response.body;
}

module.exports = { FISH_VOICE_PREFIX, FISH_VOICE_ID, FISH_TIMEOUT_MS, isFishVoice, getFishAudioKey, requestFishAudio };
