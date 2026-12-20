import { describe, expect, it } from "vitest";
import type { ProbeTrial } from "../messages";
import { CAP } from "../sensitivity";
import {
  COLUMNS,
  draw,
  GAP,
  HEIGHT,
  TILE,
  tileAt,
  tileClass,
  tileTitle,
  WIDTH,
} from "./tiles-draw";

const received: ProbeTrial = { outcome: "received", failed: 0, snrDb: 8.04 };
const missed: ProbeTrial = { outcome: "missed", failed: 0, snrDb: null };
const wrong: ProbeTrial = { outcome: "wrong-header", failed: 0, snrDb: 2 };
const codewords: ProbeTrial = { outcome: "codewords", failed: 2, snrDb: 3.5 };

describe("tiles", () => {
  it("fills rows left to right, then top to bottom", () => {
    expect(tileAt(0)).toEqual({ x: 0, y: 0 });
    expect(tileAt(1)).toEqual({ x: TILE + GAP, y: 0 });
    expect(tileAt(COLUMNS - 1)).toEqual({ x: (COLUMNS - 1) * (TILE + GAP), y: 0 });
    expect(tileAt(COLUMNS)).toEqual({ x: 0, y: TILE + GAP });
  });

  it("has room for every trial up to the cap and no more", () => {
    const lastTile = tileAt(CAP - 1);
    expect(lastTile.x + TILE).toBe(WIDTH);
    expect(lastTile.y + TILE).toBe(HEIGHT);
  });

  it("hatches every lost burst and dashes the outline of a missed one", () => {
    expect(tileClass(received)).toBe("tile received");
    expect(tileClass(wrong)).toBe("tile lost");
    expect(tileClass(codewords)).toBe("tile lost");
    expect(tileClass(missed)).toBe("tile lost missed");
  });

  it("titles each tile with its trial number, from 1, and what became of it", () => {
    expect(tileTitle(0, received)).toBe("trial 1: received, SNR 8.0 dB");
    expect(tileTitle(1, missed)).toBe("trial 2: missed (no burst returned)");
    expect(tileTitle(2, wrong)).toBe("trial 3: lost, wrong header, SNR 2.0 dB");
    expect(tileTitle(3, codewords)).toBe("trial 4: lost, 2 codewords failed, SNR 3.5 dB");
    expect(tileTitle(4, { ...codewords, failed: 1 })).toBe(
      "trial 5: lost, 1 codeword failed, SNR 3.5 dB",
    );
  });

  it("draws one tile per trial, in order, a lost one inset so its outline ends at a received one's edge", () => {
    const svg = fakeSvg();
    draw(svg as unknown as SVGSVGElement, [received, missed, codewords]);

    const tiles = [
      ...svg.innerHTML.matchAll(/<rect class="(tile[^"]*)" x="(\d+)" y="(\d+)" width="(\d+)"/g),
    ];
    expect(tiles.map((m) => m[1])).toEqual(["tile received", "tile lost missed", "tile lost"]);
    // A lost tile's 2-unit outline is centred on its edge and adds 1 unit on each side.
    const outer = tiles.map((m) => {
      const half = m[1] === "tile received" ? 0 : 1;
      return [Number(m[2]) - half, Number(m[4]) + 2 * half];
    });
    expect(outer).toEqual([
      [1, TILE - 2],
      [TILE + GAP + 1, TILE - 2],
      [2 * (TILE + GAP) + 1, TILE - 2],
    ]);
  });

  it("adds only the new trials' tiles, and starts over for another run", () => {
    const svg = fakeSvg();
    const el = svg as unknown as SVGSVGElement;
    const first = { ...received };
    draw(el, [first]);
    draw(el, [first, missed]);
    expect(svg.appended).toBe(1);
    expect(classes(svg.innerHTML)).toEqual(["tile received", "tile lost missed"]);

    // A new run starts from a new first trial, even when it already has as many trials.
    draw(el, [{ ...codewords }, { ...codewords }]);
    expect(svg.appended).toBe(1);
    expect(classes(svg.innerHTML)).toEqual(["tile lost", "tile lost"]);
    draw(el, []);
    expect(classes(svg.innerHTML)).toEqual([]);
  });
});

function fakeSvg() {
  return {
    innerHTML: "",
    appended: 0,
    insertAdjacentHTML(_where: string, html: string) {
      this.appended++;
      this.innerHTML += html;
    },
  };
}

const classes = (html: string) =>
  [...html.matchAll(/<rect class="(tile [^"]*)"/g)].map((m) => m[1]);
