// Run: npm run test:unit   (Node 22.6+; uses built-in type stripping)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatKobo,
  koboToInput,
  milliToQuantity,
  parseNairaToKobo,
  parseQuantityMilli,
  previewLineTotalKobo,
} from "./money.ts";

test("parseNairaToKobo: whole naira, commas and symbol", () => {
  assert.equal(parseNairaToKobo("85000"), 8_500_000);
  assert.equal(parseNairaToKobo("₦85,000"), 8_500_000);
  assert.equal(parseNairaToKobo(" 1,500 "), 150_000);
  assert.equal(parseNairaToKobo("0"), 0);
});

test("parseNairaToKobo: kobo decimals without float error", () => {
  assert.equal(parseNairaToKobo("0.1"), 10);
  assert.equal(parseNairaToKobo("0.29"), 29); // 0.29 * 100 = 28.999… in floats
  assert.equal(parseNairaToKobo("1150.07"), 115_007);
  assert.equal(parseNairaToKobo("19.9"), 1_990);
});

test("parseNairaToKobo: rejects invalid input", () => {
  for (const bad of ["", "-5", "1.234", "abc", "1e5", "1..2", "₦", "10000000000.01"]) {
    assert.equal(parseNairaToKobo(bad), null, bad);
  }
});

test("parseQuantityMilli", () => {
  assert.equal(parseQuantityMilli("2"), 2000);
  assert.equal(parseQuantityMilli("2.5"), 2500);
  assert.equal(parseQuantityMilli("0.333"), 333);
  for (const bad of ["0", "0.000", "-1", "1.2345", "x", ""]) assert.equal(parseQuantityMilli(bad), null, bad);
});

test("previewLineTotalKobo matches the database rounding rule", () => {
  assert.equal(previewLineTotalKobo(2500, 333), 833); // 832.5 → 833
  assert.equal(previewLineTotalKobo(333, 100), 33); // 33.3 → 33
  assert.equal(previewLineTotalKobo(1000, 8_500_000), 8_500_000);
  assert.equal(previewLineTotalKobo(2000, 150_000), 300_000);
  assert.equal(previewLineTotalKobo(1500, 1), 2); // 1.5 → 2
});

test("milliToQuantity is exact", () => {
  assert.equal(milliToQuantity(2500), 2.5);
  assert.equal(milliToQuantity(333), 0.333);
  assert.equal(milliToQuantity(1000), 1);
});

test("spec example: ₦85,000 sale, ₦50,000 paid, ₦15,000 then ₦20,000 repaid", () => {
  const total = parseNairaToKobo("85,000")!;
  const paid = parseNairaToKobo("50,000")!;
  assert.equal(total - paid, 3_500_000);
  const afterFirst = total - paid - parseNairaToKobo("15,000")!;
  assert.equal(afterFirst, 2_000_000);
  assert.equal(afterFirst - parseNairaToKobo("20,000")!, 0);
});

test("formatKobo and koboToInput", () => {
  assert.equal(formatKobo(8_500_000).replace(/\s/g, ""), "₦85,000.00");
  assert.equal(formatKobo(115_007).replace(/\s/g, ""), "₦1,150.07");
  assert.equal(formatKobo(5).replace(/\s/g, ""), "₦0.05");
  assert.equal(koboToInput(8_500_000), "85000");
  assert.equal(koboToInput(115_007), "1150.07");
  assert.throws(() => formatKobo(1.5));
});
