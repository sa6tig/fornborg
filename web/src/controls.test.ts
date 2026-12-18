import { signal } from "@preact/signals";
import { describe, expect, it } from "vitest";
import { type Controls, loadDefaults } from "./controls";
import type { ScenarioDefaults } from "./messages";

const read = (c: Controls): ScenarioDefaults => ({
  mode: c.mode.value,
  seed: c.seed.value,
  cnrDb: c.cnrDb.value,
  fading: c.fading.value,
  detector: c.detector.value,
});

describe("controls", () => {
  it("loads every default over what the controls held, a fading included", () => {
    const c: Controls = {
      mode: signal("wide"),
      seed: signal(7),
      cnrDb: signal(13),
      fading: signal<string | null>("rayleigh:20"),
      detector: signal<ScenarioDefaults["detector"]>("mf"),
    };
    const clean: ScenarioDefaults = { mode: "narrow", seed: 1, cnrDb: 20, fading: null, detector: "sc" };
    loadDefaults(c, clean);

    expect(read(c)).toEqual(clean);
    // Every field of the defaults is a control, so none is left unset.
    expect(Object.keys(c).sort()).toEqual(Object.keys(clean).sort());
  });
});
