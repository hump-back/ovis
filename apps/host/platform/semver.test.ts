import { describe, expect, it } from "bun:test";
import { compareReleaseTriples, isReleaseTriple, laterOvisVersion, tripleAtLeast } from "./semver.ts";

describe("platform semver helpers", () => {
  it("validates and orders strict release triples", () => {
    expect(isReleaseTriple("0.3.10")).toBe(true);
    expect(isReleaseTriple("v0.3.10")).toBe(false);
    expect(isReleaseTriple("0.3.10-rc.1")).toBe(false);
    expect(isReleaseTriple("0.3")).toBe(false);
    expect(compareReleaseTriples("0.3.10", "0.3.9")).toBe(1);
    expect(compareReleaseTriples("0.3.9", "0.3.9")).toBe(0);
    expect(compareReleaseTriples("0.3.9", "1.0.0")).toBe(-1);
    expect(compareReleaseTriples("0.3.9", "main")).toBeNull();
    expect(tripleAtLeast("0.163.0", "0.157.0")).toBe(true);
    expect(tripleAtLeast("0.157.0", "0.157.0")).toBe(true);
    expect(tripleAtLeast("0.156.9", "0.157.0")).toBe(false);
    expect(tripleAtLeast("devel", "0.157.0")).toBe(false);
  });

  it("compares Ovis releases and betas strictly", () => {
    expect(laterOvisVersion("0.5.17", "0.5.17-beta.1")).toBe(true);
    expect(laterOvisVersion("0.5.17-beta.1", "0.5.17")).toBe(false);
    expect(laterOvisVersion("0.5.17-beta.10", "0.5.17-beta.2")).toBe(true);
    expect(laterOvisVersion("0.5.17-beta.2", "0.5.17-beta.10")).toBe(false);
    expect(laterOvisVersion("0.5.17", "0.5.17")).toBe(false);
    expect(laterOvisVersion("0.5.18-beta.1", "0.5.17")).toBe(true);
    expect(laterOvisVersion("0.5.17-rc.1", "0.5.16")).toBe(false);
    expect(laterOvisVersion("v0.5.18", "0.5.17")).toBe(false);
  });
});
