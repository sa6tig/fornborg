import { signal } from "@preact/signals";
import { describe, expect, it } from "vitest";
import { type Controls, loadDefaults, toConfig } from "./controls";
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
    const clean: ScenarioDefaults = {
      mode: "narrow",
      seed: 1,
      cnrDb: 20,
      fading: null,
      detector: "sc",
    };
    loadDefaults(c, clean);

    expect(read(c)).toEqual(clean);
  });

  it("passes every control into the session config", () => {
    const fastCar: ScenarioDefaults = {
      mode: "wide",
      seed: 3,
      cnrDb: 14,
      fading: "rayleigh:40",
      detector: "mf",
    };
    const c: Controls = {
      mode: signal(fastCar.mode),
      seed: signal(fastCar.seed),
      cnrDb: signal(fastCar.cnrDb),
      fading: signal<string | null>(fastCar.fading),
      detector: signal<ScenarioDefaults["detector"]>(fastCar.detector),
    };

    expect(toConfig(c, "fast-car", 2, true)).toEqual({
      ...fastCar,
      scenario: "fast-car",
      speed: 2,
      sound: true,
    });
  });
});
