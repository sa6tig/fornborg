import { type Signal, useSignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { canvasHeight, cellAt, DB_RANGE, draw, drawHover, frameAt, geometry, type Layer, readPalette, regions } from "../components/burst-draw";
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
        <Inspect data={b} at={hover.value} layer={layer.value} showLeader={showLeader.value} />
        {b ? (
          <Grid data={b} layer={layer.value} showLeader={showLeader.value} hover={hover} />
        ) : (
          <div class="burst-empty">{error.value ? "" : "Building the modem..."}</div>
        )}
        <figcaption>
          <Legend layer={layer.value} />
          <p class="status">
            {error.value
              ? `error: ${error.value}`
              : b
                ? status(b.meta, builds.value, b.ms, busy.value)
                : "Building the modem for the first burst of this mode..."}
          </p>
        </figcaption>
      </figure>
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

/// The canvas grid and its hover overlay. Redraws on a new burst, a new layer, a resize
/// and a change of colour scheme, whose colours it reads from `style.css`.
function Grid({ data, layer, showLeader, hover }: { data: BurstData; layer: Layer; showLeader: boolean; hover: Signal<Cell | undefined> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const scheme = useSignal(0);

  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: light)");
    const changed = () => scheme.value++;
    media.addEventListener("change", changed);
    const resize = new ResizeObserver(changed);
    if (canvas.current) resize.observe(canvas.current);
    return () => {
      media.removeEventListener("change", changed);
      resize.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!canvas.current) return;
    draw(canvas.current, data, layer, showLeader, readPalette(canvas.current, data.meta.roles));
  }, [data, layer, showLeader, scheme.value]);

  useEffect(() => {
    if (!overlay.current) return;
    drawHover(overlay.current, data.meta, showLeader, readPalette(overlay.current, data.meta.roles), hover.value);
  }, [data, showLeader, hover.value, scheme.value]);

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
      <canvas ref={overlay} class="burst-overlay" onMouseMove={move} onMouseLeave={() => (hover.value = undefined)} />
    </div>
  );
}

/// The measured values of the cell under the pointer; in the spectrogram, also the level of the pixel there.
function Inspect({ data, at, layer, showLeader }: { data: BurstData | undefined; at: Cell | undefined; layer: Layer; showLeader: boolean }) {
  if (!data || !at) return <p class="inspect">Point at a cell to inspect it.</p>;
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
      : `spectrogram ${data.stftDb[f * m.stft.bins + m.firstBin + at.carrier].toFixed(1)} dB at ` +
        `${((f * m.stft.hop + m.stft.window / 2) / m.fsHz).toFixed(3)} s (cell ${cell})`;
  return (
    <p class="inspect">
      <b>{ROLE_NAMES[role]}</b>: symbol {at.symbol}
      {within}
      {leader}; carrier {at.carrier} at {hz.toFixed(0)} Hz; {level}
    </p>
  );
}

function Legend({ layer }: { layer: Layer }) {
  if (layer !== "roles") {
    return (
      <p class="legend">
        <span class="cmap">measured level, {DB_TEXT}; lowest colour at or below</span>
        {layer === "spectrogram" ? <small>Hann window of one symbol body, hop a quarter of it</small> : null}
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
          Before coding, the data bits are scrambled, so a long run of equal bytes does not give a repeating
          pattern on air. After coding they are interleaved over the whole payload, so a fade or a click that
          hits a few neighbouring cells spreads its damage over many codewords' bits, which the LDPC decoder
          can repair. The cell magnitude view shows the levels. In narrow mode, BPSK and QPSK cells along one
          subcarrier all measure alike, while 16QAM and 64QAM cells vary with the point they carry. Wide mode
          sends its three most robust levels loud enough to clip, and the clipping spreads their cells too,
          most on the weak low subcarriers.
        </p>
      </section>
    </div>
  );
}
