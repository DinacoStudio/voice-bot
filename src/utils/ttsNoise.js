"use strict";

const WORD = /[\p{L}\p{M}\p{N}]+(?:[-'][\p{L}\p{M}\p{N}]+)*/gu;
const SEPARATOR = /^[\s.,!?;:…—–-]*$/u;

function isRepeatedToken(word) {
  const letters = word.toLowerCase().replace(/[-']|\p{N}/gu, "");
  const characters = Array.from(letters);
  if (characters.length < 8) return false;
  const longRun = letters.match(/(\p{L})\1{4,}/u)?.[0];
  if (longRun && Array.from(longRun).length >= characters.length * 0.6) return true;

  // Allow a short prefix or suffix around a repeated block.
  for (let offset = 0; offset < Math.min(4, characters.length); offset++) {
    for (let size = 1; size <= Math.min(8, Math.floor((characters.length - offset) / 4)); size++) {
      let end = offset + size;
      while (end < characters.length && characters[end] === characters[offset + (end - offset) % size]) end++;
      if (end - offset >= Math.max(4 * size, characters.length * 0.8)) return true;
    }
  }
  return false;
}

function removeRepeatedNoise(text) {
  const tokens = Array.from(text.matchAll(WORD), ({ 0: word, index: offset }) => {
    const lower = word.toLowerCase();
    return {
      word,
      offset,
      lower,
      stretched: lower.replace(/(\p{L})\1+/gu, "$1"),
      series: lower.match(/^(\p{L}{4,}?)[a-z]?\d{2,}$/u)?.[1],
    };
  });
  const removed = new Set();

  for (let start = 0; start < tokens.length;) {
    const first = tokens[start];
    let end = start + 1;
    while (end < tokens.length) {
      const previous = tokens[end - 1];
      const next = tokens[end];
      const gap = text.slice(previous.offset + previous.word.length, next.offset);
      if (!SEPARATOR.test(gap)) break;
      if (first.lower !== next.lower && first.stretched !== next.stretched &&
          !(first.series && first.series === next.series)) break;
      end++;
    }
    if (end - start >= 4) {
      for (let i = start; i < end; i++) removed.add(i);
    }
    start = end;
  }

  let index = 0;
  return text.replace(WORD, (word) => {
    const repeated = removed.has(index++) || isRepeatedToken(word);
    return repeated ? " " : word;
  });
}

function isKeyboardNoise(text) {
  const words = text.toLowerCase().match(WORD) || [];
  if (words.length < 8) return false;
  const shortFragments = words.filter((word) => word.length <= 2).length;
  const punctuation = (text.match(/[.,!?;:]/g) || []).length;
  if (punctuation >= 16 && shortFragments >= 0.75 * words.length &&
      punctuation >= 2 * (text.match(/\s/g) || []).length) return true;

  const soundFragments = words.filter((word) => {
    const syllables = word.split("-");
    return syllables.length >= 3 && syllables.every((part) =>
      /^\p{L}{1,5}$/u.test(part) && !/[аеёиоуыэюяaeiouy]/iu.test(part),
    );
  });
  if (soundFragments.length >= 6 && soundFragments.length >= 0.65 * words.length) return true;

  const letters = text.toLowerCase().match(/\p{L}/gu) || [];
  const frequencies = new Map();
  for (const letter of letters) frequencies.set(letter, (frequencies.get(letter) || 0) + 1);
  const mostCommon = [...frequencies.values()].sort((a, b) => b - a).slice(0, 5);
  const dominant = mostCommon[0] || 0;
  const topThree = mostCommon.slice(0, 3).reduce((sum, count) => sum + count, 0);
  if (dominant >= 0.5 * letters.length && letters.length >= 24) return true;
  if (topThree >= 0.88 * letters.length && letters.length >= 24) return true;

  const latinFragments = words.filter((word) =>
    /^[a-z]{4,}$/.test(word) &&
    /[^aeiouy]{3}/.test(word) &&
    word.replace(/[^aeiouy]/g, "").length <= word.length * 0.25,
  );
  return latinFragments.length >= 12 && latinFragments.length >= 0.65 * words.length &&
    mostCommon.reduce((sum, count) => sum + count, 0) >= 0.65 * letters.length;
}

module.exports = { removeRepeatedNoise, isKeyboardNoise };
