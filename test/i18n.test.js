import assert from "node:assert/strict";
import { test } from "node:test";

import { createTranslator, normalizeLanguage } from "../src/i18n.js";

test("normalizeLanguage accepts aliases and rejects unknown values", () => {
  assert.equal(normalizeLanguage("en"), "en");
  assert.equal(normalizeLanguage("EN-us"), "en");
  assert.equal(normalizeLanguage("zh"), "zh-CN");
  assert.equal(normalizeLanguage("zh-hans"), "zh-CN");
  assert.equal(normalizeLanguage("cn"), "zh-CN");
  assert.equal(normalizeLanguage("zh-tw"), "zh-TW");
  assert.equal(normalizeLanguage("tw"), "zh-TW");
  assert.equal(normalizeLanguage("fr"), undefined);
  assert.equal(normalizeLanguage(""), undefined);
});

test("translators fall back to English and interpolate variables", () => {
  const en = createTranslator("en");
  const zh = createTranslator("zh-CN");
  const tw = createTranslator("zh-TW");
  assert.equal(en("table.model"), "MODEL");
  assert.equal(zh("table.model"), "模型");
  assert.equal(tw("table.model"), "模型");
  assert.equal(zh("summaryCounts", { turns: 2, calls: 3, errors: 0, unpriced: 0 }), "轮次 2 · 调用 3 · 错误 0 · 未定价轮次 0");
  assert.equal(en("missing.key"), "missing.key");
});
