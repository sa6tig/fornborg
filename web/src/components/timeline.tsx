import { useEffect, useRef } from "preact/hooks";
import type { JsEvent } from "../messages";
import { draw } from "./timeline-draw";

/// The burst timeline of a session. `now`: simulated time, seconds.
export function Timeline({ events, now }: { events: JsEvent[]; now: number }) {
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (svg.current) draw(svg.current, events, now);
  }, [events, now]);
  return <svg ref={svg} class="timeline" width="100%" height="140" font-size="12" font-family="system-ui, sans-serif" />;
}
