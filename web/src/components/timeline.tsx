import type { ReadonlySignal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import type { JsEvent, Stations } from "../messages";
import { draw, height } from "./timeline-draw";

/// The burst timeline of a session. `now`: simulated time, seconds. It is read here, not
/// by the view, so that its updates at the sound's pace redraw only the timeline.
export function Timeline({
  events,
  now,
  stations,
}: {
  events: JsEvent[];
  now: ReadonlySignal<number>;
  stations: Stations;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const t = now.value;
  useEffect(() => {
    if (svg.current) draw(svg.current, events, t, stations);
  }, [events, t, stations]);
  return (
    <svg
      ref={svg}
      class="timeline"
      width="100%"
      height={height(stations.order.length)}
      font-size="12"
    />
  );
}
