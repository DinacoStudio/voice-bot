"use strict";

/*
 * Text accepted by a speech engine is deliberately much smaller than text
 * accepted by Discord.  This module is dependency-free and all transformations
 * are deterministic: markup cleanup and noise detection run before truncation.
 * Returning an empty string means that
 * the message must not be queued for TTS.
 */

const { removeRepeatedNoise, isKeyboardNoise } = require("./ttsNoise");
const SANITIZER_VERSION = "2026-12-07.1";

function stripDiscordAndMarkdown(value) {
  let text = value.normalize("NFC").replace(/\r\n?/g, "\n");

  // Content which is not prose.
  text = text
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/<a?:[A-Za-z0-9_~]+:\d+>/g, " ")
    .replace(/<@!?\d+>|<@&\d+>|<#\d+>|<t:\d+(?::[tTdDfFR])?>|<\/?[A-Za-z][^>\n]*>/g, " ")
    .replace(/\[([^\n]+?)\]\((?:https?|ftp):\/\/[^\n)]*\)/giu, "$1 ссылка удалена")
    .replace(/\b(?:https?|ftp):\/\/[^\s<>()]+|\bwww\.[^\s<>()]+/giu, " ссылка удалена ")
    .replace(/^\s{0,3}(?:#{1,6}|>+|[-+*]\s+|\d+[.)]\s+)\s*/gm, "")
    .replace(/^\s*\[[ xX]\]\s*/gm, "")
    .replace(/(?:\*\*\*|___|\*\*|__|~~|\|\||\*|_)/g, "")
    .replace(/^\s*[-*_]{3,}\s*$/gm, " ")
    .replace(/\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}\uFE0E\uFE0F\u200D\u20E3]/gu, " ")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "");

  // IDs, card-like values and other very long numbers are unpleasant for TTS.
  // Keep ordinary years, dates and small quantities intact.
  text = text
    .replace(/\b0[xх]\d{6,}\b/giu, " ")
    .replace(/\d{6,}/g, " число ");

  // Only characters which can usefully affect pronunciation or pauses survive.
  return text
    .replace(/[^\p{L}\p{M}\p{N}\s.,!?;:'"«»()\-—–…]/gu, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, ". ")
    .replace(/([.,!?;:])\1+/g, "$1")
    .replace(/\.{2,}/g, "…")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function collapseUrlPlaceholders(text) {
  return text.replace(/ссылка удалена(?:[\s.,!?;]+ссылка удалена)+/giu, "ссылка удалена");
}

function lettersOnly(word) {
  return word.toLocaleLowerCase("ru-RU").replace(/[^\p{L}\p{M}]/gu, "");
}

function repeatingUnit(word) {
  const value = lettersOnly(word);
  if (value.length < 6) return null;
  for (let offset = 0; offset < Math.min(8, value.length); offset++) {
    const tail = value.slice(offset);
    for (let size = 1; size <= Math.min(8, Math.floor(tail.length / 4)); size++) {
      const unit = tail.slice(0, size);
      let repeats = 0;
      while (tail.startsWith(unit, repeats * size)) repeats++;
      const covered = repeats * size;
      if (repeats >= 3 && covered >= value.length * 0.5) {
        return unit;
      }
    }
  }
  return null;
}

function isPeriodicNoise(text) {
  const value = text.toLocaleLowerCase("ru-RU").replace(/\s+/g, "");
  if (value.length < 30) return false;
  for (let size = 1; size <= Math.min(100, Math.floor(value.length / 3)); size++) {
    const unit = value.slice(0, size);
    let matches = 0;
    for (let i = 0; i < value.length; i++) if (value[i] === unit[i % size]) matches++;
    if (matches / value.length >= 0.86) return true;
  }
  return false;
}

function isDenseGeneratedNoise(text) {
  const compact = text.replace(/\s+/g, "");
  if (compact.length < 24) return false;
  if ((text.match(/\s/g) || []).length / Math.max(1, text.length) > 0.03) return false;

  const digitRuns = compact.match(/\d{2,}/g) || [];
  const letterRuns = compact.match(/[\p{L}\p{M}]{4,}/gu) || [];
  const requiredGroups = compact.length >= 70 ? 3 : 2;
  if (digitRuns.length < requiredGroups || letterRuns.length < requiredGroups) return false;

  let repeatedUnits = 0;
  for (const run of letterRuns) {
    const value = lettersOnly(run);
    if (repeatingUnit(value) || /([\p{L}\p{M}]{2,5})\1/iu.test(value)) repeatedUnits++;
  }
  return repeatedUnits >= requiredGroups;
}

function truncateNaturally(text, maxLength) {
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength - 1).replace(/[\uD800-\uDBFF]$/, "");
  const boundary = Math.max(cut.lastIndexOf(" "), cut.lastIndexOf("."), cut.lastIndexOf(","));
  return `${(boundary >= maxLength * 0.65 ? cut.slice(0, boundary) : cut).trim()}…`;
}

function sanitizerDiagnostics(reason, text = "", extra = {}) {
  return {
    text,
    reason,
    version: SANITIZER_VERSION,
    modulePath: __filename,
    ...extra,
  };
}

function sanitizeTextWithDiagnostics(input, maxLength = 200) {
  if (typeof input !== "string") return sanitizerDiagnostics("not-a-string");
  if (!input.trim()) return sanitizerDiagnostics("blank");
  const limit = Number.isFinite(maxLength) ? Math.max(1, Math.floor(maxLength)) : 200;
  const inputLength = input.length;
  if (isDenseGeneratedNoise(input)) return sanitizerDiagnostics("dense-generated-noise", "", { inputLength, limit });
  let text = stripDiscordAndMarkdown(input);
  text = collapseUrlPlaceholders(text);
  if (!/[\p{L}\p{N}]/u.test(text)) return sanitizerDiagnostics("no-letters-or-digits-after-markup", "", { inputLength, limit });
  if (isPeriodicNoise(text)) return sanitizerDiagnostics("periodic-noise", "", { inputLength, cleanLength: text.length, limit });
  const compactLength = text.replace(/\s/g, "").length;
  const punctuationLength = (text.match(/[.,!?;:'"()\-—–…]/g) || []).length;
  const letterLength = (text.match(/[\p{L}\p{M}]/gu) || []).length;
  if (compactLength >= 12 && punctuationLength / compactLength >= 0.42 && letterLength <= 40) {
    return sanitizerDiagnostics("punctuation-heavy-noise", "", { inputLength, cleanLength: text.length, limit });
  }

  text = removeRepeatedNoise(text)
    .replace(/\s+/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/^[\s.,!?;:…—-]+|[\s,;:—-]+$/g, "")
    .replace(/([.,!?;:])(?:\s*[.,!?;:])+/g, "$1")
    .trim();

  if (!/[\p{L}\p{N}]/u.test(text)) {
    return sanitizerDiagnostics("repeated-noise", "", { inputLength, limit });
  }
  if (isKeyboardNoise(text)) {
    return sanitizerDiagnostics("keyboard-noise", "", { inputLength, cleanLength: text.length, limit });
  }
  const output = truncateNaturally(text, limit);
  return sanitizerDiagnostics("ok", output, { inputLength, cleanLength: text.length, outputLength: output.length, limit });
}

function sanitizeText(input, maxLength = 200) {
  return sanitizeTextWithDiagnostics(input, maxLength).text;
}

module.exports = { SANITIZER_VERSION, sanitizeText, sanitizeTextWithDiagnostics, stripDiscordAndMarkdown };
