/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import pkg from "../package.json";
import tauri from "../src-tauri/tauri.conf.json";
import cargoToml from "../src-tauri/Cargo.toml?raw";
import cargoLock from "../src-tauri/Cargo.lock?raw";

// About and the bundle's Info.plist show the version of tauri.conf.json.
// The other three files carry the same number, or a build cannot be told apart.
describe("version", () => {
  it("is a plain X.Y.Z, without a letter or word suffix", () => {
    expect(tauri.version).toMatch(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  });

  it("is the same in every file that names it", () => {
    expect(pkg.version).toBe(tauri.version);
    expect(cargoToml.match(/^version = "([^"]+)"/m)?.[1]).toBe(tauri.version);
    expect(cargoLock.match(/name = "thalamus-beta"\nversion = "([^"]+)"/)?.[1]).toBe(tauri.version);
  });
});
