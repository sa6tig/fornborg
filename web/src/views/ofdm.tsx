import { type Signal, useSignal } from "@preact/signals";
import { useEffect, useMemo, useRef } from "preact/hooks";
import { canvasHeight, cellAt, DB_RANGE, draw, drawHover, drawTrace, frameAt, geometry, type Layer, readPalette, regions, stftBin } from "../components/burst-draw";
import { drawConstellation, drawConstellationHover, extent } from "../components/constellation-draw";
import { bitsByCell, cellsOf, codedBit, codewordBytes, pointBit, type Trace, tracedBits } from "../components/trace";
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
  const traced = useMemo(() => (b && trace.value ? cellsOf(b, tracedBits(b.meta, trace.value)) : []), [b, trace.value]);

  return (
    <>
      <p class="intro">
        One vardeFM burst as the transmitter sends it, laid out like an audio waterfall frozen in time:
        frequency runs across and time runs down. Each row is one OFDM symbol and each column one
        subcarrier. The page builds the burst from a fixed English text and measures the audio it would key up with.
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
            <output>
              {ncw} of {max}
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
          <Grid data={b} layer={layer.value} showLeader={showLeader.value} hover={hover} traced={traced} />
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
  return trace.codeword < m.payload.codewords && (trace.kind === "codeword" || trace.byte < m.payload.infoBits / 8);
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
    const same = at && h && at.symbol === h.symbol && at.carrier === h.carrier && at.frame === h.frame;
    if (!same) hover.value = at;
  };

  return (
    <div class="burst-grid" style={{ height: `${canvasHeight(data.meta, showLeader)}px` }}>
      <canvas ref={canvas} aria-label="Burst grid: subcarriers across, OFDM symbols down" />
      <canvas ref={traceLayer} class="burst-layer" />
      <canvas ref={overlay} class="burst-overlay" onMouseMove={move} onMouseLeave={() => (hover.value = undefined)} />
    </div>
  );
}

/// The measured values of the cell under the pointer; in the spectrogram, also the
/// level that the frame under the pointer reads at the carrier's centre. A header or payload cell also shows the point it sends,
/// the point read back, and where each of its bits comes from.
function Inspect({ data, at: hover, layer, showLeader }: { data: BurstData | undefined; at: Signal<Cell | undefined>; layer: Layer; showLeader: boolean }) {
  const byCell = useMemo(() => data && bitsByCell(data), [data]);
  const at = hover.value;
  if (!data || !at || !byCell) return <div class="inspect">Point at a cell to inspect it.</div>;
  const m = data.meta;
  const i = at.symbol * m.numCarriers + at.carrier;
  const role = m.roles[data.roles[i]];
  const part = regions(m).find((r) => at.symbol >= r.from && at.symbol < r.to);
  const within = part && part.to - part.from > 1 ? `, ${at.symbol - part.from + 1} of ${part.to - part.from} in the ${part.label}` : "";
  const leader = showLeader || at.symbol >= m.leaderSymbols ? "" : " (leader collapsed; its first symbol)";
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
const point = (xy: Float32Array, cell: number) => `I ${signed(xy[2 * cell])}, Q ${signed(xy[2 * cell + 1])}`;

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
        sends bits {coded.map((c) => c.sent).join("")} as {point(data.ideal, cell)}; read back as {point(data.equalised, cell)}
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
    pick(el.dataset.byte === undefined ? { kind: "codeword", codeword } : { kind: "byte", codeword, byte: Number(el.dataset.byte) });
  };
  const text = m.payload.dataBytes;
  const all = useMemo(() => Array.from({ length: m.payload.codewords }, (_, j) => codewordBytes(data, j)), [data]);
  return (
    <section class="card trace">
      <h2>Trace</h2>
      <p class="hint">
        Pick a byte of the text to light up the cells that send its 8 bits, a codeword to light up all{" "}
        {m.payload.codeBits} of its coded bits, or the header for its {m.header.codeBits}. Pick it again to clear.
      </p>
      <p>
        <button type="button" class="trace-pick" aria-pressed={t?.kind === "header"} onClick={() => pick({ kind: "header" })}>
          header: {m.header.infoBits} bits coded to {m.header.codeBits}
        </button>
      </p>
      <div class="codewords" onClick={click}>
        {all.map((bytes, j) => {
          const on = (b?: number) => t?.kind !== "header" && t?.codeword === j && (b === undefined ? t.kind === "codeword" : t.kind === "byte" && t.byte === b);
          return (
            <p key={j}>
              <button type="button" class="trace-pick" data-cw={j} aria-pressed={on()}>
                codeword {j}
              </button>{" "}
              {bytes.map((v, b) => (
                <button key={b} type="button" class={b < text ? "byte" : "byte crc"} data-cw={j} data-byte={b} aria-pressed={on(b)} title={`codeword ${j}, byte ${b}`}>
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
const char = (v: number) => (v === 32 ? "\u00a0" : v > 32 && v < 127 ? String.fromCharCode(v) : "·");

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
        {name}: {c.infoBits} scrambled information bits, then {c.codeBits - c.infoBits} parity bits, sent on {cells} cells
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
        {crc ? " (CRC)" : v === 32 ? " (a space)" : ` "${char(v)}"`}: 0x{v.toString(16).padStart(2, "0")}, its bits sent on {cells} cells.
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
      {Array.from({ length: bps }, (_, i) => (i === mark ? <b key={i}><u>{pointBit(bits, bps, i)}</u></b> : pointBit(bits, bps, i)))}
    </>
  );
}

/// Every payload cell's point read back from the clean audio, over the points the level
/// sends, with the hovered cell's ring on a canvas of its own. Redraws on a new burst
/// or trace, a resize and a change of colour scheme.
function Constellation({ data, traced, hover }: { data: BurstData; traced: number[]; hover: Signal<Cell | undefined> }) {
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
        <canvas ref={canvas} aria-label="Constellation: received payload points over the ideal grid" />
        <canvas ref={overlay} class="burst-layer" />
      </div>
      <figcaption>
        {data.meta.levelName}: each payload cell's point as a receiver reads it back from this clean burst (dots), over
        the points the level sends (crosses). I across, Q up. Traced cells are drawn larger and outlined; the cell
        under the pointer is ringed. The spread comes from the transmitter's clipping and low-pass, directly and through
        the channel estimate the receiver takes from preamble B.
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
            Hann window of one symbol body, hop 1/{stft.window / stft.hop} of it, {Math.round(meta.binHz / stft.binHz)} bins per carrier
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

/// What the parts of the burst are for.
function Explainer() {
  return (
    <div class="explainer">
      <section>
        <h2>The grid</h2>
        <p>
          vardeFM is OFDM: many subcarriers side by side, each carrying one value per symbol. One symbol is a
          short stretch of sound made of a cyclic prefix and a body.
          The page takes the FFT of each body in the transmitted audio and reads how strong each subcarrier
          is. Narrow mode keeps its subcarriers within any radio's microphone input; wide mode spreads them
          wider, tilted up towards the top, for a radio's flat data port.
        </p>
      </section>
      <section>
        <h2>Leader and preambles</h2>
        <p>
          A burst opens with a leader of filler symbols that covers the radio's key-up, collapsed here by
          default. Preamble A fills only every other subcarrier, those that complete an even number of
          cycles per body, so the body's second half copies its first; the Schmidl-Cox detector finds a
          burst by that copy, which needs no knowledge of the channel. Preamble B fills every subcarrier
          with known values, which fixes the timing and gives the receiver its first measurement of the
          channel.
        </p>
      </section>
      <section>
        <h2>Pilots</h2>
        <p>
          In every symbol after the preambles, the same subcarriers carry pilots: known values. They sit on fixed carriers, which shows as vertical columns. The
          receiver compares them with what it expected and so follows the channel's gain, phase and timing
          as they drift through the burst.
        </p>
      </section>
      <section>
        <h2>Header and payload</h2>
        <p>
          The header names the burst's kind, speed level and codeword count. It is LDPC coded and
          sent as BPSK, the most robust way, so a receiver can read it before it knows the level. The
          payload follows at the chosen level: from BPSK, one bit per subcarrier, to 64QAM, six. Every
          codeword has the same number of coded bits; a faster level packs it into fewer symbols, and the burst grows by
          that many symbols per codeword.
        </p>
        <p>
          The cell magnitude view shows the levels. In narrow mode, BPSK and QPSK cells along one subcarrier
          all measure alike, while 16QAM and 64QAM cells vary with the point they carry. Wide mode sends its
          three most robust levels loud enough to clip, and the clipping spreads their cells too, most on the
          weak low subcarriers. The constellation shows the same spread as points that leave their crosses.
        </p>
      </section>
      <section>
        <h2>Scrambling, coding and interleaving</h2>
        <p>
          Each payload codeword starts as a slice of the text plus a CRC-32 of that slice, so the receiver can
          tell a codeword it decoded right from one it did not. These information bits are first scrambled:
          XORed with a fixed pseudo-random sequence, a different one for each codeword, so a long run of equal
          bytes does not give a repeating pattern on air.
        </p>
        <p>
          LDPC coding then adds parity bits until the codeword is 2400 bits long. The code is systematic: the
          codeword is the scrambled information bits, unchanged, followed by the parity bits. Each parity bit
          is a sum of many information bits, which lets the decoder repair bits that arrive wrong. A faster
          level keeps more information bits and fewer parity bits, from half the codeword at rate 1/2 to five
          sixths at rate 5/6. The header is coded the same way, 96 bits to 400, with its own code.
        </p>
        <p>
          Last, an interleaver shuffles the coded bits of all the burst's codewords together and deals them
          out over every payload cell, a point's bits first, then the next carrier, then the next symbol. A
          fade or a click that hits a few neighbouring cells so damages a few bits of many codewords, which
          the decoder can repair, instead of many bits of one. At 16QAM and 64QAM one point often carries
          bits of several codewords. The header has its own interleaver over its 400 bits.
        </p>
      </section>
      <section>
        <h2>What the trace shows</h2>
        <p>
          Picking a byte lights up the cells that send its 8 bits. Because the code is systematic, a byte's
          bits are sent as they are after scrambling, so the table shows each bit before scrambling, the
          scramble bit, and the bit on air, with the cell and the bit of its point that carries it. Hover a
          cell to see the same for every bit of its point. A byte's 8 bits land far apart in the burst: that
          is the interleaver at work.
        </p>
        <p>
          Parity bits belong to no single byte, so they are not traced byte by byte. Picking a whole codeword
          lights up all 2400 of its coded bits, parity included; picking the header lights up its 400, which
          fill every header cell.
        </p>
      </section>
    </div>
  );
}
