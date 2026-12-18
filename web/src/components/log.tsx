/// A plain text log, one line per entry.
export function Log({ lines }: { lines: string[] }) {
  return <pre class="log">{lines.join("\n")}</pre>;
}
