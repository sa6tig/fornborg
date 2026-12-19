import { LINKS } from "../links";

/// What fornborg is, who made it and the vardeFM it runs.
export function About() {
  return (
    <div class="about">
      <p>
        <strong>FORNBORG:</strong> a hill with steep sides and limited access, used as a refuge
      </p>
      <p>
        fornborg runs vardeFM in the browser. Two stations, A and B, run in a Web Worker over
        vardeFM's simulated FM channel, compiled to WebAssembly. The page draws each burst and plays
        the channel as sound.
      </p>
      <p>
        vardeFM is an open-source, cross-platform high-speed data modem for FM radios, written in
        Rust.
      </p>

      <h2>Credits</h2>
      <ul>
        <li>
          fornborg by SA6TIG:{" "}
          <a href={LINKS.fornborg} target="_blank" rel="noreferrer">
            github.com/sa6tig/fornborg
          </a>
        </li>
        <li>
          vardeFM by LB1DK:{" "}
          <a href={LINKS.vardeFM} target="_blank" rel="noreferrer">
            github.com/notepid/vardeFM
          </a>
        </li>
        <li>
          <a href={LINKS.video} target="_blank" rel="noreferrer">Video: vardeFM explained</a> (YouTube)
        </li>
      </ul>

      <h2>License</h2>
      <p>
        © 2026 SA6TIG and the fornborg contributors. fornborg is licensed under MIT OR Apache-2.0,
        at your option.
      </p>
    </div>
  );
}
