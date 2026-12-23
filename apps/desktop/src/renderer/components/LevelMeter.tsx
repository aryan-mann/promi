const METER_BARS = [0.55, 0.85, 1, 0.75, 0.5];

/** Five bars that follow a sound level from 0 to 1: the microphone while dictating, a reply while voice mode speaks. */
export function LevelMeter({ level, className }: { level: number; className?: string }) {
  return (
    <span className={className ? `composer-action-meter ${className}` : "composer-action-meter"} aria-hidden="true">
      {METER_BARS.map((weight, index) => (
        <span
          key={index}
          style={{ transform: `scaleY(${String(0.15 + 0.85 * Math.min(1, level * weight * 1.4))})` }}
        />
      ))}
    </span>
  );
}
