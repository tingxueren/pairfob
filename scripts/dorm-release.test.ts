import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("Dorm release binds exactly three assets to their contents and refuses preview signing", () => {
  const root = mkdtempSync(join(tmpdir(), "pairfob-dorm-"));
  const script = join(import.meta.dir, "../deploy/dorm/release-files.sh");
  const commit = "a".repeat(40);
  const built = "20261228T000000Z";
  const release = `preview.1.0.0.${built}.${commit.slice(0, 12)}`;
  const directory = join(root, release);
  const targets = ["darwin-arm64", "linux-amd64", "linux-arm64"];
  try {
    for (const target of targets) {
      mkdirSync(join(directory, target), { recursive: true });
      writeFileSync(join(directory, target, "pairfob"), target);
    }
    for (const name of ["LICENSE", "NOTICE", "RELEASE_ID"]) writeFileSync(join(directory, name), release);
    const manifest = join(directory, "manifest.json");
    writeFileSync(manifest, JSON.stringify({ product: "pairfob", version: "1.0.0", release_id: release, built_at: built, commit }));
    execFileSync("bash", [script, "pack", directory]);
    execFileSync("bash", [script, "verify", directory]);
    const assets = JSON.parse(readFileSync(manifest, "utf8")).assets;
    expect(Object.keys(assets).sort()).toEqual(targets);
    for (const target of targets) {
      const path = `${target}/pairfob`;
      expect(assets[target]).toEqual({ path, sha256: new Bun.CryptoHasher("sha256").update(target).digest("hex") });
      expect(readFileSync(join(directory, `${path}.sha256`), "utf8")).toBe(`${assets[target].sha256}  pairfob\n`);
    }
    const signing = join(import.meta.dir, "../deploy/dorm/sign-release.sh");
    expect(spawnSync("bash", [signing, "sign", release]).stderr.toString()).toContain("不是正式 release ID");
    writeFileSync(join(directory, targets[0], "pairfob"), "changed");
    expect(spawnSync("bash", [script, "verify", directory]).status).not.toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
