import assert from "node:assert/strict";
import { test } from "node:test";

import { createMoneyFormatter, normalizeCurrency, normalizeCurrencyRates } from "../src/money.js";

test("normalizeCurrency and normalizeCurrencyRates validate input", () => {
  assert.equal(normalizeCurrency("cny"), "CNY");
  assert.equal(normalizeCurrency("usd"), "USD");
  assert.equal(normalizeCurrency("btc"), undefined);
  assert.deepEqual(normalizeCurrencyRates({ cny: 7.3, USD: 1, bad: 2, TWD: -1 }), { CNY: 7.3, USD: 1 });
});

test("money formatter converts USD and formats with symbol", () => {
  const cny = createMoneyFormatter({ currency: "CNY", rates: { CNY: 7.2 } });
  assert.equal(cny.code, "CNY");
  assert.equal(cny.rate, 7.2);
  assert.equal(cny.convert(1), 7.2);
  assert.equal(cny.format(1), "¥7.20");
  assert.equal(cny.format(0.0001), "¥0.000720");
  assert.equal(cny.format(null), "—");

  const usd = createMoneyFormatter({ currency: "USD", rates: { USD: 1 } });
  assert.equal(usd.format(0.00227322), "$0.002273");
});

test("money formatter falls back to built-in approximate rates", () => {
  const twd = createMoneyFormatter({ currency: "TWD" });
  assert.equal(twd.rate, 32);
  assert.equal(twd.format(10), "NT$320.00");
});
