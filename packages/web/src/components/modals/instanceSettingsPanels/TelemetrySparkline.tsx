/**
 * A small inline-SVG line chart for the Server tab's monitoring section. No
 * charting library: the shape is one polyline over a fixed 100x30 box that the
 * browser stretches to the container. `role="img"` plus a descriptive
 * `ariaLabel` is what assistive technology gets, since the line itself carries
 * no text.
 */

const WIDTH = 100;
const HEIGHT = 30;

export interface TelemetrySparklineProps {
  /** Readings, oldest first. */
  values: readonly number[];
  /** Value that sits at the top of the chart; readings above it are clamped. */
  ceiling: number;
  ariaLabel: string;
  /** Tailwind text color class; the line takes `currentColor`. */
  colorClass: string;
}

/** Points of the polyline, `x,y` pairs. Fewer than two readings draw nothing. */
export function sparklinePoints(values: readonly number[], ceiling: number): string {
  if (values.length < 2 || !(ceiling > 0)) return '';
  const step = WIDTH / (values.length - 1);
  return values
    .map((value, index) => {
      const ratio = Math.min(1, Math.max(0, value / ceiling));
      const x = Math.round(index * step * 100) / 100;
      const y = Math.round((HEIGHT - ratio * HEIGHT) * 100) / 100;
      return `${x},${y}`;
    })
    .join(' ');
}

export function TelemetrySparkline({ values, ceiling, ariaLabel, colorClass }: TelemetrySparklineProps) {
  const points = sparklinePoints(values, ceiling);
  return (
    <svg
      role="img"
      aria-label={ariaLabel}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="none"
      className={`w-full h-10 rounded bg-white/[0.03] ${colorClass}`}
    >
      <line x1="0" y1={HEIGHT - 0.5} x2={WIDTH} y2={HEIGHT - 0.5} stroke="currentColor" strokeOpacity="0.2" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      {points !== '' && (
        <polyline
          points={points}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      )}
    </svg>
  );
}
