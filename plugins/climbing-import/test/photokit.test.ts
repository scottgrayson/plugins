import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  buildHelperArgv,
  explainHelperExit,
  HELPER_EXIT,
  outputExtension,
  PhotoKitFetchBackend,
  purposeToMode,
  writeMockHelperScript,
  type SpawnRunner,
} from "../lib/fetch/photokit.js";

describe("purposeToMode / argv", () => {
  it("practice → video720 (never original)", () => {
    assert.equal(purposeToMode("practice"), "video720");
    assert.notEqual(purposeToMode("practice"), "original");
  });

  it("meter_read and downscale → image", () => {
    assert.equal(purposeToMode("meter_read"), "image");
    assert.equal(purposeToMode("downscale"), "image");
  });

  it("mid_frame → video720 then frame ext", () => {
    assert.equal(purposeToMode("mid_frame"), "video720");
    assert.equal(outputExtension("video720", "mid_frame"), ".frame.jpg");
    assert.equal(outputExtension("video720", "practice"), ".720.mp4");
    assert.equal(outputExtension("image", "meter_read"), ".jpg");
  });

  it("buildHelperArgv for compiled binary uses --mode video720", () => {
    const { bin, argv } = buildHelperArgv({
      uuid: "abc",
      outPath: "/tmp/abc.720.mp4",
      mode: "video720",
      helperBin: "/opt/helpers/photokit-fetch",
    });
    assert.equal(bin, "/opt/helpers/photokit-fetch");
    assert.deepEqual(argv, [
      "--uuid",
      "abc",
      "--out",
      "/tmp/abc.720.mp4",
      "--mode",
      "video720",
    ]);
    assert.ok(!argv.includes("original"));
    assert.ok(!argv.includes("--purpose"));
  });

  it("buildHelperArgv for image includes --max", () => {
    const { argv } = buildHelperArgv({
      uuid: "m1",
      outPath: "/tmp/m1.jpg",
      mode: "image",
      maxPx: 1536,
      helperBin: "/opt/helpers/photokit-fetch",
    });
    assert.ok(argv.includes("--mode"));
    assert.ok(argv.includes("image"));
    assert.ok(argv.includes("--max"));
    assert.ok(argv.includes("1536"));
  });

  it("buildHelperArgv for .swift source prefixes swift", () => {
    const { bin, argv } = buildHelperArgv({
      uuid: "x",
      outPath: "/tmp/x.jpg",
      mode: "image",
      helperBin: "/repo/helpers/photokit-fetch.swift",
    });
    assert.equal(bin, "swift");
    assert.equal(argv[0], "/repo/helpers/photokit-fetch.swift");
  });

  it("explainHelperExit covers documented codes", () => {
    assert.match(explainHelperExit(HELPER_EXIT.usage), /usage/);
    assert.match(explainHelperExit(HELPER_EXIT.photosAccess), /Photos access/);
    assert.match(explainHelperExit(HELPER_EXIT.notFound), /not found/);
    assert.match(explainHelperExit(HELPER_EXIT.timeout), /timed out/);
    assert.equal(explainHelperExit(0), "ok");
  });
});

describe("PhotoKitFetchBackend with mocked binary", () => {
  it("dryPlan returns planned paths by purpose", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pk-dry-"));
    const backend = new PhotoKitFetchBackend({
      dryPlan: true,
      downloadDir: dir,
      helperBin: join(dir, "photokit-fetch"),
    });
    const practice = await backend.fetchOriginal({
      uuid: "v1",
      purpose: "practice",
    });
    assert.equal(practice.path, join(dir, "v1.720.mp4"));
    assert.equal(practice.mode, "video720");

    const meter = await backend.fetchOriginal({
      uuid: "p1",
      purpose: "meter_read",
    });
    assert.equal(meter.path, join(dir, "p1.jpg"));
    assert.equal(meter.mode, "image");

    const mid = await backend.fetchOriginal({
      uuid: "s1",
      purpose: "mid_frame",
    });
    assert.equal(mid.path, join(dir, "s1.frame.jpg"));
    assert.equal(mid.mode, "mid_frame");
  });

  it("maps exit codes 2/3/4/5 and never writes placeholders", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pk-exit-"));
    for (const code of [
      HELPER_EXIT.usage,
      HELPER_EXIT.photosAccess,
      HELPER_EXIT.notFound,
      HELPER_EXIT.timeout,
    ]) {
      const helper = join(dir, `helper-${code}`);
      writeMockHelperScript(helper, { exitCode: code, writeOut: false });
      const backend = new PhotoKitFetchBackend({
        downloadDir: dir,
        helperBin: helper,
      });
      const result = await backend.fetchOriginal({
        uuid: `u${code}`,
        purpose: "meter_read",
      });
      assert.equal(result.path, null);
      assert.equal(result.exitCode, code);
      assert.ok(result.detail);
      assert.equal(existsSync(join(dir, `u${code}.jpg`)), false);
    }
  });

  it("success path uses mock binary output (no empty stub)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pk-ok-"));
    const helper = join(dir, "photokit-fetch");
    writeMockHelperScript(helper, {
      exitCode: 0,
      writeOut: true,
      stdout: '{"uuid":"ok1","mode":"video720","bytes":4,"seconds":0.1}',
    });
    const backend = new PhotoKitFetchBackend({
      downloadDir: dir,
      helperBin: helper,
    });
    const result = await backend.fetchOriginal({
      uuid: "ok1",
      purpose: "practice",
    });
    assert.equal(result.path, join(dir, "ok1.720.mp4"));
    assert.equal(result.exitCode, 0);
    assert.equal(readFileSync(result.path!, "utf8"), "mock");
  });

  it("mid_frame extracts JPEG then deletes 720p proxy", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pk-mid-"));
    const helper = join(dir, "photokit-fetch");
    writeMockHelperScript(helper, { exitCode: 0, writeOut: true });

    const runner: SpawnRunner = async (bin, argv) => {
      if (bin === helper || bin.endsWith("photokit-fetch")) {
        // Delegate to real mock script via default path — call through spawn by writing out.
        const outIdx = argv.indexOf("--out");
        const out = outIdx >= 0 ? argv[outIdx + 1] : "";
        if (out) writeFileSync(out, "proxy-mp4");
        return {
          code: 0,
          stdout: '{"uuid":"s1","mode":"video720","bytes":8,"seconds":0.2}',
          stderr: "",
        };
      }
      if (bin === "ffprobe") {
        return { code: 0, stdout: "10.0\n", stderr: "" };
      }
      if (bin === "ffmpeg") {
        const out = argv[argv.length - 1];
        writeFileSync(out, "frame-jpeg");
        // Ensure we sought mid (duration/2 = 5).
        const ssIdx = argv.indexOf("-ss");
        assert.ok(ssIdx >= 0);
        assert.equal(argv[ssIdx + 1], "5");
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 127, stdout: "", stderr: `unknown ${bin}` };
    };

    const backend = new PhotoKitFetchBackend({
      downloadDir: dir,
      helperBin: helper,
      runner,
      ffmpegBin: "ffmpeg",
      ffprobeBin: "ffprobe",
    });
    const result = await backend.fetchOriginal({
      uuid: "s1",
      purpose: "mid_frame",
    });
    assert.equal(result.path, join(dir, "s1.frame.jpg"));
    assert.equal(readFileSync(result.path!, "utf8"), "frame-jpeg");
    assert.equal(existsSync(join(dir, "s1.720.mp4")), false);
    // cleanup
    try {
      unlinkSync(result.path!);
    } catch {
      /* ignore */
    }
  });
});
