import { type Signal, useSignal } from "@preact/signals";
import { useEffect, useMemo, useRef } from "preact/hooks";
import {
  canvasHeight,
  cellAt,
  DB_RANGE,
  draw,
  drawHover,
  drawTrace,
  frameAt,
  geometry,
  type Layer,
  readPalette,
  regions,
  stftBin,
} from "../components/burst-draw";
import {
  drawConstellation,
  drawConstellationHover,
  extent,
} from "../components/constellation-draw";
import {
  bitsByCell,
  cellsOf,
  codedBit,
  codewordBytes,
  pointBit,
  type Trace,
  tracedBits,
} from "../components/trace";
import * as engine from "../engine";
import type { BurstData, BurstMeta, LevelInfo, Role } from "../messages";

const LAYERS: { value: Layer; label: string }[] = [
  { value: "roles", label: "roles" },
  { value: "magnitude", label: "cell magnitude" },
  { value: "spectrogram", label: "spectrogram" },
];

const ROLE_NAMES: Record<Role, string> = {
  leader: "leader",
  "preamble-a": "preamble A",
  "preamble-a-empty": "preamble A, empty carrier",
  "preamble-b": "preamble B",
  pilot: "pilot",
  header: "header",
  payload: "payload",
};

/// A cell under the pointer, and the spectrogram frame drawn there, if any.
type Cell = { symbol: number; carrier: number; frame?: number };

/// One synthesized burst laid open, like an audio waterfall frozen in time.
export function Ofdm() {
  const mode = useSignal("narrow");
  const level = useSignal(0);
  const ncw = useSignal(1);
  const layer = useSignal<Layer>("roles");
  const showLeader = useSignal(false);
  const data = useSignal<BurstData | undefined>(undefined);
  const error = useSignal<string | undefined>(undefined);
  const busy = useSignal(false);
  /// Milliseconds each mode's modem took to build, once it has.
  const builds = useSignal<Record<string, number>>({});
  /// The level table of each mode answered so far, to bound the codeword picker.
  const levels = useSignal<Record<string, LevelInfo[]>>({});
  const hover = useSignal<Cell | undefined>(undefined);
  const trace = useSignal<Trace | undefined>(undefined);
  /// At most one request is in flight; a change meanwhile asks again, for the latest values, when it returns.
  const inFlight = useRef(false);
  const again = useRef(false);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const ask = () => {
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    again.current = false;
    busy.value = true;
    error.value = undefined;
    const request = { mode: mode.value, level: level.value, ncw: ncw.value };
    const done = () => {
      inFlight.current = false;
      if (!live.current) return;
      if (again.current) ask();
      else busy.value = false;
    };
    engine.burst(request).then(
      (b) => {
        if (live.current) {
          if (b.buildMs > 0) builds.value = { ...builds.value, [b.meta.mode]: b.buildMs };
          levels.value = { ...levels.value, [b.meta.mode]: b.meta.levels };
          data.value = b;
          hover.value = undefined;
          if (!traceFits(trace.value, b.meta)) trace.value = undefined;
        }
        done();
      },
      (err: unknown) => {
        if (live.current) error.value = err instanceof Error ? err.message : String(err);
        done();
      },
    );
  };

  useEffect(ask, [mode.value, level.value, ncw.value]);

  /// The codeword picker's top for `m` at `l`; unknown until the mode has answered once.
  const maxNcw = (m: string, l: number) => levels.value[m]?.[l]?.maxNcw;

  const pickMode = (m: string) => {
    const max = maxNcw(m, level.value);
    ncw.value = max === undefined ? 1 : Math.min(ncw.value, max);
    mode.value = m;
  };

  const pickLevel = (l: number) => {
    ncw.value = Math.min(ncw.value, maxNcw(mode.value, l) ?? 1);
    level.value = l;
  };

  /// Level names are the same in every mode, so a mode not yet answered borrows another's.
  const table = levels.value[mode.value] ?? Object.values(levels.value).at(0);
  const max = maxNcw(mode.value, level.value) ?? ncw.value;
  const b = data.value;
  const traced = useMemo(
    () => (b && trace.value ? cellsOf(b, tracedBits(b.meta, trace.value)) : []),
    [b, trace.value],
  );

  return (
    <>
      <p class="intro">
        One vardeFM burst, built from a fixed English text, laid out as the transmitter sends it.
        Frequency runs across, time runs down. Each row is one OFDM symbol, each column one
        subcarrier, and each cell is one subcarrier in one symbol. The sections below follow how the
        burst is built, from the text out to the radio. vardeFM's{" "}
        <a href="https://github.com/notepid/vardeFM/blob/master/docs/PROTOCOL.md">
          protocol specification
        </a>{" "}
        gives the exact layout of every part.
      </p>
      <div class="controls">
        <label>
          Mode
          <select value={mode} onChange={(e) => pickMode(e.currentTarget.value)}>
            <option value="narrow">narrow</option>
            <option value="wide">wide</option>
          </select>
        </label>
        <label>
          Speed level
          <select value={level} onChange={(e) => pickLevel(Number(e.currentTarget.value))}>
            {(table ?? []).map((l, i) => (
              <option key={i} value={i}>
                {i}: {l.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Codewords
          <span class="range">
            <input
              type="range"
              min="1"
              max={max}
              step="1"
              value={ncw}
              disabled={max <= 1}
              onInput={(e) => (ncw.value = Number(e.currentTarget.value))}
            />
            {/* Figure spaces, as wide as a digit, pad the count to max's digits so the label
                keeps its width while the slider steps. */}
            <output>
              {String(ncw.value).padStart(String(max).length, "\u2007")} of {max}
            </output>
          </span>
        </label>
        <div class="field" role="radiogroup" aria-labelledby="layer-label">
          <span id="layer-label">Show</span>
          <span class="check">
            {LAYERS.map((l) => (
              <label key={l.value}>
                <input
                  type="radio"
                  name="layer"
                  value={l.value}
                  checked={layer.value === l.value}
                  onChange={() => (layer.value = l.value)}
                />
                {l.label}
              </label>
            ))}
          </span>
        </div>
        <div class="field">
          <span>Leader</span>
          <span class="check">
            <label>
              <input
                type="checkbox"
                checked={showLeader}
                onChange={(e) => (showLeader.value = e.currentTarget.checked)}
              />
              to scale
            </label>
          </span>
        </div>
      </div>
      <figure class="card burst">
        <Inspect data={b} at={hover} layer={layer.value} showLeader={showLeader.value} />
        {b ? (
          <Grid
            data={b}
            layer={layer.value}
            showLeader={showLeader.value}
            hover={hover}
            traced={traced}
          />
        ) : (
          <div class="burst-empty">{error.value ? "" : "Building the modem..."}</div>
        )}
        <figcaption>
          <Legend layer={layer.value} meta={b?.meta} />
          <p class="status">
            {error.value
              ? `error: ${error.value}`
              : b
                ? status(b.meta, builds.value, b.ms, busy.value)
                : "Building the modem for the first burst of this mode..."}
          </p>
        </figcaption>
      </figure>
      {b ? (
        <div class="burst-detail">
          <TracePicker data={b} trace={trace} />
          <Constellation data={b} traced={traced} hover={hover} />
        </div>
      ) : null}
      <Explainer />
    </>
  );
}

function status(m: BurstMeta, builds: Record<string, number>, ms: number, busy: boolean) {
  const symbols = m.leaderSymbols + 2 + m.headerSymbols + m.payloadSymbols;
  const built = builds[m.mode];
  return (
    `${m.mode}, level ${m.level} (${m.levelName}), ${m.ncw} codeword${m.ncw > 1 ? "s" : ""}: ` +
    `${symbols} symbols × ${m.numCarriers} carriers, ${(m.samples / m.fsHz).toFixed(2)} s. ` +
    (built === undefined ? "" : `Modem built in ${built.toFixed(0)} ms on first use; `) +
    `burst measured in ${ms.toFixed(0)} ms.${busy ? " Updating..." : ""}`
  );
}

/// Whether `trace` still names bits of a burst laid out as `m`.
function traceFits(trace: Trace | undefined, m: BurstMeta): boolean {
  if (!trace || trace.kind === "header") return true;
  return (
    trace.codeword < m.payload.codewords &&
    (trace.kind === "codeword" || trace.byte < m.payload.infoBits / 8)
  );
}

/// The canvas palette, read again on a resize of `el` and on a change of colour
/// scheme, so a drawing that depends on it redraws on both.
function usePalette(el: { current: Element | null }) {
  const scheme = useSignal(0);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: light)");
    const changed = () => scheme.value++;
    media.addEventListener("change", changed);
    const resize = new ResizeObserver(changed);
    if (el.current) resize.observe(el.current);
    return () => {
      media.removeEventListener("change", changed);
      resize.disconnect();
    };
  }, []);
  return useMemo(readPalette, [scheme.value]);
}

/// The canvas grid, with the traced cells and the hovered cell each on a canvas of
/// their own above it, so a move of the pointer redraws only its outline. Redraws on
/// a new burst, a new layer, a resize and a change of colour scheme, whose colours it
/// reads from `style.css`.
function Grid({
  data,
  layer,
  showLeader,
  hover,
  traced,
}: {
  data: BurstData;
  layer: Layer;
  showLeader: boolean;
  hover: Signal<Cell | undefined>;
  traced: number[];
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const traceLayer = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const pal = usePalette(canvas);

  useEffect(() => {
    if (canvas.current) draw(canvas.current, data, layer, showLeader, pal);
  }, [data, layer, showLeader, pal]);

  useEffect(() => {
    if (traceLayer.current) drawTrace(traceLayer.current, data.meta, showLeader, pal, traced);
  }, [data, showLeader, traced, pal]);

  useEffect(() => {
    if (overlay.current) drawHover(overlay.current, data.meta, showLeader, pal, hover.value);
  }, [data, showLeader, hover.value, pal]);

  const move = (e: MouseEvent) => {
    const el = e.currentTarget as HTMLCanvasElement;
    const r = el.getBoundingClientRect();
    const g = geometry(data.meta, el.clientWidth, el.clientHeight, showLeader);
    const y = e.clientY - r.top;
    const cell = cellAt(g, data.meta, e.clientX - r.left, y);
    const at = cell && { ...cell, frame: frameAt(g, data.meta, y) };
    const h = hover.value;
    const same =
      at && h && at.symbol === h.symbol && at.carrier === h.carrier && at.frame === h.frame;
    if (!same) hover.value = at;
  };

  return (
    <div class="burst-grid" style={{ height: `${canvasHeight(data.meta, showLeader)}px` }}>
      <canvas ref={canvas} aria-label="Burst grid: subcarriers across, OFDM symbols down" />
      <canvas ref={traceLayer} class="burst-layer" />
      <canvas
        ref={overlay}
        class="burst-overlay"
        onMouseMove={move}
        onMouseLeave={() => (hover.value = undefined)}
      />
    </div>
  );
}

/// The measured values of the cell under the pointer; in the spectrogram, also the
/// level that the frame under the pointer reads at the carrier's centre. A header or payload cell also shows the point it sends,
/// the point read back, and where each of its bits comes from.
function Inspect({
  data,
  at: hover,
  layer,
  showLeader,
}: {
  data: BurstData | undefined;
  at: Signal<Cell | undefined>;
  layer: Layer;
  showLeader: boolean;
}) {
  const byCell = useMemo(() => data && bitsByCell(data), [data]);
  const at = hover.value;
  if (!data || !at || !byCell) return <div class="inspect">Point at a cell to inspect it.</div>;
  const m = data.meta;
  const i = at.symbol * m.numCarriers + at.carrier;
  const role = m.roles[data.roles[i]];
  const part = regions(m).find((r) => at.symbol >= r.from && at.symbol < r.to);
  const within =
    part && part.to - part.from > 1
      ? `, ${at.symbol - part.from + 1} of ${part.to - part.from} in the ${part.label}`
      : "";
  const leader =
    showLeader || at.symbol >= m.leaderSymbols ? "" : " (leader collapsed; its first symbol)";
  const hz = (m.firstBin + at.carrier) * m.binHz;
  const cell = `${data.magnitudeDb[i].toFixed(1)} dB`;
  const f = layer === "spectrogram" ? at.frame : undefined;
  const level =
    f === undefined
      ? `measured ${cell}`
      : `spectrogram ${data.stftDb[f * m.stft.bins + stftBin(m, at.carrier)].toFixed(1)} dB at ` +
        `${((f * m.stft.hop + m.stft.window / 2) / m.fsHz).toFixed(3)} s (cell ${cell})`;
  const sends = role === "header" || role === "payload";
  return (
    <div class="inspect">
      <p>
        <b>{ROLE_NAMES[role]}</b>: symbol {at.symbol}
        {within}
        {leader}; carrier {at.carrier} at {hz.toFixed(0)} Hz; {level}
      </p>
      {sends ? <CellBits data={data} cell={i} byCell={byCell} /> : null}
    </div>
  );
}

/// `v` to 3 decimals with its sign; a value that rounds to zero reads +0.000.
const signed = (v: number) => {
  const s = Math.abs(v).toFixed(3);
  return `${v < 0 && Number(s) !== 0 ? "−" : "+"}${s}`;
};
const point = (xy: Float32Array, cell: number) =>
  `I ${signed(xy[2 * cell])}, Q ${signed(xy[2 * cell + 1])}`;

/// The point a header or payload cell sends and each of its bits: which codeword's
/// coded bit it is and, for an information bit, the scramble step that made it.
function CellBits({ data, cell, byCell }: { data: BurstData; cell: number; byCell: Int32Array }) {
  const bits = [0, 1, 2, 3, 4, 5, 6, 7].map((b) => byCell[cell * 8 + b]).filter((g) => g >= 0);
  const coded = bits.map((g) => codedBit(data, g));
  const bps = (coded[0]?.part === "header" ? data.meta.header : data.meta.payload).bitsPerPoint;
  const perAxis = bps === 1 ? 1 : bps / 2;
  return (
    <>
      <p>
        sends bits {coded.map((c) => c.sent).join("")} as {point(data.ideal, cell)}; read back as{" "}
        {point(data.equalised, cell)}
      </p>
      <ul class="cell-bits">
        {coded.map((c) => {
          const axis = c.bit < perAxis ? "I" : "Q";
          const of = c.part === "header" ? "header codeword" : `payload codeword ${c.codeword}`;
          const byte = Math.floor(c.index / 8);
          const crc = c.part === "payload" && byte >= data.meta.payload.dataBytes;
          const what =
            c.data === undefined
              ? `parity bit ${c.index}: sent ${c.sent}`
              : `byte ${byte}${crc ? " (CRC)" : ""}, bit ${c.index % 8}: data ${c.data} ⊕ scramble ${c.scramble} = sent ${c.sent}`;
          return (
            <li key={c.bit}>
              bit {c.bit} ({axis}): {of}, {what}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/// Picks what to trace: the header, a payload codeword, or one byte of the text that
/// fills the codewords, CRC bytes included. Shows the scramble step of a traced byte's bits.
function TracePicker({ data, trace }: { data: BurstData; trace: Signal<Trace | undefined> }) {
  const m = data.meta;
  const t = trace.value;
  const pick = (next: Trace) => {
    const same = t && JSON.stringify(t) === JSON.stringify(next);
    trace.value = same ? undefined : next;
  };
  // One handler for every byte and codeword button, which name themselves in data attributes.
  const click = (e: MouseEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-cw]");
    if (!el) return;
    const codeword = Number(el.dataset.cw);
    pick(
      el.dataset.byte === undefined
        ? { kind: "codeword", codeword }
        : { kind: "byte", codeword, byte: Number(el.dataset.byte) },
    );
  };
  const text = m.payload.dataBytes;
  const all = useMemo(
    () => Array.from({ length: m.payload.codewords }, (_, j) => codewordBytes(data, j)),
    [data],
  );
  return (
    <section class="card trace">
      <h2>Trace</h2>
      <p class="hint">
        Pick a byte of the text to light up the cells that send its 8 bits, a codeword to light up
        all {m.payload.codeBits} of its coded bits, or the header for its {m.header.codeBits}. Pick
        it again to clear.
      </p>
      <p>
        <button
          type="button"
          class="trace-pick"
          aria-pressed={t?.kind === "header"}
          onClick={() => pick({ kind: "header" })}
        >
          header: {m.header.infoBits} bits coded to {m.header.codeBits}
        </button>
      </p>
      <div class="codewords" onClick={click}>
        {all.map((bytes, j) => {
          const on = (b?: number) =>
            t?.kind !== "header" &&
            t?.codeword === j &&
            (b === undefined ? t.kind === "codeword" : t.kind === "byte" && t.byte === b);
          return (
            <p key={j}>
              <button type="button" class="trace-pick" data-cw={j} aria-pressed={on()}>
                codeword {j}
              </button>{" "}
              {bytes.map((v, b) => (
                <button
                  key={b}
                  type="button"
                  class={b < text ? "byte" : "byte crc"}
                  data-cw={j}
                  data-byte={b}
                  aria-pressed={on(b)}
                  title={`codeword ${j}, byte ${b}`}
                >
                  {b < text ? char(v) : v.toString(16).padStart(2, "0")}
                </button>
              ))}
            </p>
          );
        })}
      </div>
      <TraceDetail data={data} trace={t} />
    </section>
  );
}

/// A text byte as it reads; a space as a visible gap of the same width, anything not printable as a dot.
const char = (v: number) =>
  v === 32 ? "\u00a0" : v > 32 && v < 127 ? String.fromCharCode(v) : "·";

function TraceDetail({ data, trace }: { data: BurstData; trace: Trace | undefined }) {
  if (!trace) return null;
  const m = data.meta;
  const bits = tracedBits(m, trace);
  const cells = cellsOf(data, bits).length;
  if (trace.kind !== "byte") {
    const c = trace.kind === "header" ? m.header : m.payload;
    const name = trace.kind === "header" ? "The header's codeword" : `Codeword ${trace.codeword}`;
    return (
      <p>
        {name}: {c.infoBits} scrambled information bits, then {c.codeBits - c.infoBits} parity bits,
        sent on {cells} cells
        {c.bitsPerPoint > 1 ? `, which also carry other codewords' bits` : ""}.
      </p>
    );
  }
  const coded = bits.map((g) => codedBit(data, g));
  const nc = m.numCarriers;
  const v = codewordBytes(data, trace.codeword)[trace.byte];
  const crc = trace.byte >= m.payload.dataBytes;
  return (
    <>
      <p>
        Codeword {trace.codeword}, byte {trace.byte}
        {crc ? " (CRC)" : v === 32 ? " (a space)" : ` "${char(v)}"`}: 0x
        {v.toString(16).padStart(2, "0")}, its bits sent on {cells} cells.
      </p>
      <table class="trace-bits">
        <thead>
          <tr>
            <th>bit</th>
            <th>data</th>
            <th>⊕ scramble</th>
            <th>= sent</th>
            <th>symbol</th>
            <th>carrier</th>
            <th>point's bits</th>
          </tr>
        </thead>
        <tbody>
          {coded.map((c, i) => (
            <tr key={i}>
              <td>{i}</td>
              <td>{c.data}</td>
              <td>{c.scramble}</td>
              <td>{c.sent}</td>
              <td>{Math.floor(c.cell / nc)}</td>
              <td>{c.cell % nc}</td>
              <td>
                <PointBits bits={data.cellBits[c.cell]} bps={m.payload.bitsPerPoint} mark={c.bit} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

/// A point's `bps` bits, first first, the one at `mark` underlined and bold.
function PointBits({ bits, bps, mark }: { bits: number; bps: number; mark: number }) {
  return (
    <>
      {Array.from({ length: bps }, (_, i) =>
        i === mark ? (
          <b key={i}>
            <u>{pointBit(bits, bps, i)}</u>
          </b>
        ) : (
          pointBit(bits, bps, i)
        ),
      )}
    </>
  );
}

/// Every payload cell's point read back from the clean audio, over the points the level
/// sends, with the hovered cell's ring on a canvas of its own. Redraws on a new burst
/// or trace, a resize and a change of colour scheme.
function Constellation({
  data,
  traced,
  hover,
}: {
  data: BurstData;
  traced: number[];
  hover: Signal<Cell | undefined>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const pal = usePalette(canvas);
  const payloadRole = data.meta.roles.indexOf("payload");
  const cells = useMemo(() => {
    const out: number[] = [];
    data.roles.forEach((r, i) => r === payloadRole && out.push(i));
    return out;
  }, [data]);
  const e = useMemo(() => extent([data.ideal, data.equalised], cells), [data, cells]);
  const marked = useMemo(() => traced.filter((c) => data.roles[c] === payloadRole), [data, traced]);
  const h = hover.value;
  const cell = h && h.symbol * data.meta.numCarriers + h.carrier;
  const shown = cell !== undefined && data.roles[cell] === payloadRole ? cell : undefined;
  useEffect(() => {
    if (canvas.current) drawConstellation(canvas.current, data, cells, marked, e, pal);
  }, [data, cells, marked, e, pal]);
  useEffect(() => {
    if (overlay.current) drawConstellationHover(overlay.current, data, shown, e, pal);
  }, [data, shown, e, pal]);
  return (
    <figure class="card constellation">
      <div class="constellation-plot">
        <canvas
          ref={canvas}
          aria-label="Constellation: received payload points over the ideal grid"
        />
        <canvas ref={overlay} class="burst-layer" />
      </div>
      <figcaption>
        {data.meta.levelName}: each payload cell's point as a receiver reads it back from this clean
        burst (dots), over the points the level sends (crosses). I across, Q up. Traced cells are
        drawn larger and outlined; the cell under the pointer is ringed. The spread comes from the
        transmitter's clipping and low-pass, directly and through the channel estimate the receiver
        takes from preamble B.
      </figcaption>
    </figure>
  );
}

function Legend({ layer, meta }: { layer: Layer; meta: BurstMeta | undefined }) {
  if (layer !== "roles") {
    const stft = meta?.stft;
    return (
      <p class="legend">
        <span class="cmap">measured level, {DB_TEXT}; lowest colour at or below</span>
        {layer === "spectrogram" && meta && stft ? (
          <small>
            Hann window of one symbol body, hop 1/{stft.window / stft.hop} of it,{" "}
            {Math.round(meta.binHz / stft.binHz)} bins per carrier
          </small>
        ) : null}
      </p>
    );
  }
  return (
    <p class="legend">
      <span class="role-leader">leader (hatched the other way, dashed outline)</span>
      <span class="role-preamble-a">preamble A (every other carrier empty)</span>
      <span class="role-preamble-b">preamble B</span>
      <span class="role-pilot">pilot</span>
      <span class="role-header">header (hatched)</span>
      <span class="role-payload">payload</span>
    </p>
  );
}

const DB_TEXT = `${DB_RANGE[0]} dB to +${DB_RANGE[1]} dB`;

/// How the burst is built, in the order the transmitter builds it.
function Explainer() {
  return (
    <div class="explainer">
      <section>
        <h2>Text into codewords</h2>
        <p>
          The payload is cut into codewords. The speed level decides how many codewords fit in one
          burst and how many bits each cell carries. Each codeword takes a slice of the payload plus
          a CRC-32 of it, so the receiver can tell whether it decoded the codeword correctly. Slice
          and CRC are the information bits. They are scrambled: XORed with a fixed pseudo-random
          sequence, so a long run of equal bytes does not give a repeating pattern on air. Parity
          bits then fill the codeword up to 2400 bits.
        </p>
      </section>
      <section>
        <h2>LDPC coding</h2>
        <p>
          Forward error correction lets the decoder repair bits that arrive wrong. vardeFM uses
          irregular repeat-accumulate (IRA) LDPC codes: one per code rate, four in all, and one for
          the header. Each parity check ties a few information bits to the parity bits, and every
          information bit sits in several checks, so a wrong bit is outvoted by the checks it is in.
          The receiver decodes iteratively (layered offset min-sum). The code is systematic: the
          codeword is the scrambled information bits, unchanged, followed by the parity bits; the
          interleaver then mixes them. Each speed level pairs a constellation with a code rate, from
          1/2 to 5/6; a higher rate keeps more information bits and fewer parity bits.
        </p>
      </section>
      <section>
        <h2>Bits to points</h2>
        <p>
          Each cell, one subcarrier in one OFDM symbol (one square of the grid above), carries one
          constellation point. Only header and payload cells carry data; the others send known or
          filler points. An interleaver shuffles the coded bits of all the burst's codewords
          together and deals them out over the payload cells: a point's bits first, then the next
          carrier, then the next symbol. A fade or a click that hits neighbouring cells so damages a
          few bits of many codewords, which the decoder can repair, instead of many bits of one.
          Each cell's bits pick its point: BPSK carries 1 bit, QPSK 2, 16QAM 4 and 64QAM 6. At 16QAM
          and 64QAM one point often carries bits of several codewords. Every codeword has the same
          2400 bits, so a denser level needs fewer symbols per codeword.
        </p>
      </section>
      <section>
        <h2>Points to sound</h2>
        <p>
          Each symbol is the inverse FFT of its row of cells. In every symbol after the preambles,
          some carriers send pilots instead of data: known points on fixed carriers, which show as
          vertical columns. The receiver tracks the pilots to follow the channel's gain, phase and
          timing as they drift.
        </p>
      </section>
      <section>
        <h2>Header</h2>
        <p>
          A receiver must know the speed level and the number of codewords before it can read the
          payload. The header carries them, and the burst's kind: 96 bits, LDPC coded to 400 with
          its own code and interleaver, and sent as BPSK so it is the most robust part of the burst.
          The 96 bits are 80 bits of fields and a CRC-16. A burst that only acknowledges needs no
          payload: its header carries a bitmap of which codewords of the peer's last burst decoded,
          which is why a burst holds at most 24 codewords.
        </p>
      </section>
      <section>
        <h2>Preambles</h2>
        <p>
          Two preamble symbols come before the header. Preamble A repeats itself exactly halfway
          through, which the receiver detects (Schmidl-Cox) before it knows anything about the
          channel. Preamble B fills every subcarrier with known points; it fixes the timing and
          gives the receiver its first channel estimate.
        </p>
      </section>
      <section>
        <h2>Leader</h2>
        <p>
          A leader of filler symbols opens the burst and covers the radio's key-up. It is collapsed
          to one row by default; "to scale" shows its full length.
        </p>
      </section>
      <section>
        <h2>What the views show</h2>
        <p>
          Roles colours each cell by its part of the burst. On air, each symbol starts with a cyclic
          prefix, a copy of its last stretch that absorbs echoes, followed by the body, the inverse
          FFT itself. Cell magnitude is the FFT of each symbol body in the transmitted audio, one
          value per cell. In narrow mode, BPSK and QPSK cells along one subcarrier measure alike,
          while 16QAM and 64QAM cells vary with their point. Wide mode drives its three most robust
          levels into clipping, which spreads their cells too, most on the weak low subcarriers.
          Spectrogram uses a sliding Hann window instead of one FFT per body. The constellation
          shows each payload cell's point as read back from this clean burst.
        </p>
        <p>
          Trace lights up the cells that send one byte's 8 bits, a whole codeword, or the header.
          Because the code is systematic, a byte's bits go on air as they are after scrambling; the
          table shows each bit before and after, and the cell and point bit that carry it. A byte's
          8 bits land far apart in the burst: that is the interleaver at work. Hover a cell to see
          the same for every bit of its point. Parity bits belong to no byte, so only a whole
          codeword shows them.
        </p>
      </section>
    </div>
  );
}
