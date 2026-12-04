import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  checkConditionsReading,
  dewPointC,
  round1,
} from "../src/dewpoint.js";

describe("dewPointC Magnus", () => {
  it("20.6C / 36% ≈ 4.9 within 0.3", () => {
    const td = round1(dewPointC(20.6, 36));
    assert.ok(Math.abs(td - 4.9) <= 0.3, `got ${td}`);
  });

  it("16.8C / 40% ≈ 3.1 within 0.3", () => {
    const td = round1(dewPointC(16.8, 40));
    assert.ok(Math.abs(td - 3.1) <= 0.3, `got ${td}`);
  });

  it("11.2C / 51% ≈ 1.4 within 0.3", () => {
    const td = round1(dewPointC(11.2, 51));
    assert.ok(Math.abs(td - 1.4) <= 0.3, `got ${td}`);
  });
});

describe("checkConditionsReading", () => {
  it("passes matching triple", () => {
    const computed = dewPointC(20.6, 36);
    const check = checkConditionsReading({
      air_c: 20.6,
      rh: 36,
      dew_c: round1(computed),
      rock_c: 18,
    });
    assert.equal(check.result, "pass");
  });

  it("rejects misread dew beyond tolerance", () => {
    const check = checkConditionsReading({
      air_c: 20.6,
      rh: 36,
      dew_c: 10.0,
      rock_c: 18,
    });
    assert.equal(check.result, "reject");
  });

  it("rejects implausible rock temp", () => {
    const computed = dewPointC(16.8, 40);
    const check = checkConditionsReading({
      air_c: 16.8,
      rh: 40,
      dew_c: round1(computed),
      rock_c: 120,
    });
    assert.equal(check.result, "reject");
    assert.equal(check.rock_ok, false);
  });
});
