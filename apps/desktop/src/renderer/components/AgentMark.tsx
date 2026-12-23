import { useEffect, useId, useRef } from "react";

/**
 * Promi's living mark: three soft colour blobs that drift around one another. Each state is a set
 * of target parameters (colours, orbit, speed, pulse, ripple, shake); the mark eases its current
 * parameters toward the target every frame, so changing `state` always glides, never jumps.
 *
 *   <AgentMark state="thinking" size={28} />
 */
export const AGENT_MARK_STATES = [
  "idle", "connecting", "thinking", "working", "responding", "listening", "waiting", "done", "error", "offline",
] as const;
export type AgentMarkState = (typeof AGENT_MARK_STATES)[number];

type Rgb = readonly [number, number, number];
interface Params {
  /** The base colour, then the two that swirl inside it. */
  colors: readonly [Rgb, Rgb, Rgb];
  /** How far blobs drift from the centre, in viewBox units (0–50). */
  orbit: number;
  /** Orbit speed, radians per second. */
  speed: number;
  /** Blob radius multiplier. */
  size: number;
  /** Breathing: scale amplitude and frequency (Hz). */
  pulse: number;
  pulseHz: number;
  /** Ripple ring strength (0–1) and how often a ring leaves (Hz). */
  ring: number;
  ringHz: number;
  /** Side-to-side shake amplitude in viewBox units. */
  shake: number;
  /** Overall opacity. */
  opacity: number;
}

/** Promi coral: fixed rather than the theme accent, so the mark looks the same in both themes. */
const CORAL: Rgb = [240, 128, 60];
const AMBER: Rgb = [240, 180, 92];
const VIOLET: Rgb = [138, 108, 255];
const SKY: Rgb = [94, 176, 255];
const MINT: Rgb = [72, 196, 140];
const ROSE: Rgb = [236, 86, 96];
const SLATE: Rgb = [140, 148, 160];

const STATES: Record<AgentMarkState, Params> = {
  // At rest: a slow, lazy drift.
  idle: { colors: [CORAL, AMBER, VIOLET], orbit: 5, speed: 0.6, size: 1, pulse: 0.03, pulseHz: 0.25, ring: 0, ringHz: 0.5, shake: 0, opacity: 1 },
  // Opening or reconnecting: gathered in, breathing.
  connecting: { colors: [CORAL, AMBER, SKY], orbit: 3, speed: 1.4, size: 0.9, pulse: 0.09, pulseHz: 0.7, ring: 0, ringHz: 0.5, shake: 0, opacity: 0.9 },
  // Reasoning: a tight, quick swirl that leans violet.
  thinking: { colors: [VIOLET, CORAL, SKY], orbit: 7, speed: 3.2, size: 0.92, pulse: 0.04, pulseHz: 0.6, ring: 0, ringHz: 0.5, shake: 0, opacity: 1 },
  // Using tools: wide and energetic.
  working: { colors: [CORAL, AMBER, SKY], orbit: 11, speed: 4.4, size: 0.86, pulse: 0.05, pulseHz: 1.1, ring: 0, ringHz: 0.5, shake: 0, opacity: 1 },
  // Writing a reply: a steady beat, like speech.
  responding: { colors: [CORAL, VIOLET, AMBER], orbit: 6, speed: 1.8, size: 1.02, pulse: 0.1, pulseHz: 1.6, ring: 0, ringHz: 0.5, shake: 0, opacity: 1 },
  // Hearing the user: calm centre, rings flowing out.
  listening: { colors: [SKY, CORAL, MINT], orbit: 3, speed: 0.9, size: 0.94, pulse: 0.05, pulseHz: 0.9, ring: 1, ringHz: 0.9, shake: 0, opacity: 1 },
  // Needs the user: warm, with a slow beckoning ring.
  waiting: { colors: [AMBER, CORAL, AMBER], orbit: 4, speed: 0.8, size: 1, pulse: 0.07, pulseHz: 0.5, ring: 0.7, ringHz: 0.4, shake: 0, opacity: 1 },
  // Finished: settles together, a fresh green glow.
  done: { colors: [MINT, SKY, MINT], orbit: 2, speed: 0.5, size: 1.04, pulse: 0.02, pulseHz: 0.3, ring: 0, ringHz: 0.5, shake: 0, opacity: 1 },
  // Something went wrong: red, with a short shiver.
  error: { colors: [ROSE, CORAL, ROSE], orbit: 3, speed: 0.7, size: 0.96, pulse: 0.03, pulseHz: 0.4, ring: 0, ringHz: 0.5, shake: 2.2, opacity: 1 },
  // Not connected: grey and nearly still.
  offline: { colors: [SLATE, SLATE, SLATE], orbit: 2, speed: 0.15, size: 0.9, pulse: 0, pulseHz: 0.2, ring: 0, ringHz: 0.5, shake: 0, opacity: 0.55 },
};

/** Seconds for parameters to cover ~63% of the way to a new state. */
const EASE_SECONDS = 0.35;
/** Shake only rattles for a moment after entering a state, then settles. */
const SHAKE_SECONDS = 0.6;

interface Live {
  colors: [number, number, number][];
  orbit: number; speed: number; size: number; pulse: number; pulseHz: number; ring: number; ringHz: number; shake: number; opacity: number;
  phase: number; pulsePhase: number; ringPhase: number; shakeAge: number;
}

interface Mark {
  state: AgentMarkState;
  target: Params;
  live: Live;
  draw(live: Live): void;
}

const STEADY_STATES: ReadonlySet<AgentMarkState> = new Set(["idle", "done", "offline"]);
const SCALAR_EPSILON = 0.005;
const COLOR_EPSILON = 0.5;

function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

function hasConverged(mark: Mark): boolean {
  if (!STEADY_STATES.has(mark.state)) return false;
  for (const key of SCALARS) {
    if (Math.abs(mark.target[key] - mark.live[key]) > SCALAR_EPSILON) return false;
  }
  for (let index = 0; index < mark.live.colors.length; index += 1) {
    const current = mark.live.colors[index];
    const to = targetColor(mark, index);
    if (!current) continue;
    for (let channel = 0; channel < 3; channel += 1) {
      if (Math.abs((to[channel] ?? 0) - (current[channel] ?? 0)) > COLOR_EPSILON) return false;
    }
  }
  return true;
}

function needsAnimation(): boolean {
  for (const mark of marks) {
    if (!hasConverged(mark)) return true;
  }
  return false;
}

/** One frame loop for every mark on the page. */
const marks = new Set<Mark>();
let frame = 0;
let last = 0;
let visibilityBound = false;

function stopLoop() {
  if (frame) {
    cancelAnimationFrame(frame);
    frame = 0;
  }
  last = 0;
}

function wake() {
  if (frame || isDocumentHidden() || !needsAnimation()) return;
  frame = requestAnimationFrame(tick);
}

function handleVisibilityChange() {
  if (isDocumentHidden()) stopLoop();
  else wake();
}

function bindVisibility() {
  if (visibilityBound || typeof document === "undefined") return;
  document.addEventListener("visibilitychange", handleVisibilityChange);
  visibilityBound = true;
}

function unbindVisibility() {
  if (!visibilityBound || typeof document === "undefined") return;
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  visibilityBound = false;
}

function tick(now: number) {
  frame = 0;
  if (isDocumentHidden()) {
    last = 0;
    return;
  }
  const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
  last = now;
  let keepTicking = false;
  for (const mark of marks) {
    if (hasConverged(mark)) continue;
    step(mark, dt);
    if (hasConverged(mark)) {
      snap(mark);
      mark.draw(mark.live);
    } else {
      keepTicking = true;
    }
  }
  if (keepTicking && !isDocumentHidden()) {
    frame = requestAnimationFrame(tick);
  } else {
    last = 0;
  }
}

function start(mark: Mark) {
  marks.add(mark);
  bindVisibility();
  wake();
}

function stop(mark: Mark) {
  marks.delete(mark);
  if (!marks.size) {
    stopLoop();
    unbindVisibility();
  } else if (!needsAnimation()) {
    stopLoop();
  }
}

const SCALARS = ["orbit", "speed", "size", "pulse", "pulseHz", "ring", "ringHz", "shake", "opacity"] as const;

function targetColor(mark: Mark, index: number): Rgb {
  return mark.target.colors[index] ?? CORAL;
}

function step(mark: Mark, dt: number) {
  const { live } = mark;
  const k = 1 - Math.exp(-dt / EASE_SECONDS);
  for (const key of SCALARS) live[key] += (mark.target[key] - live[key]) * k;
  live.colors.forEach((rgb, index) => {
    const to = targetColor(mark, index);
    for (let channel = 0; channel < 3; channel += 1) rgb[channel] = (rgb[channel] ?? 0) + ((to[channel] ?? 0) - (rgb[channel] ?? 0)) * k;
  });
  live.phase += live.speed * dt;
  live.pulsePhase += live.pulseHz * dt * Math.PI * 2;
  live.ringPhase = (live.ringPhase + live.ringHz * dt) % 1;
  live.shakeAge += dt;
  mark.draw(live);
}

function snap(mark: Mark) {
  const { live } = mark;
  for (const key of SCALARS) live[key] = mark.target[key];
  live.colors.forEach((rgb, index) => { const to = targetColor(mark, index); rgb[0] = to[0]; rgb[1] = to[1]; rgb[2] = to[2]; });
}

const lighten = (color: readonly number[], amount: number) => color.map((channel) => channel + (255 - channel) * amount);
const rgb = ([r, g, b]: readonly number[]) => `rgb(${Math.round(r ?? 0)} ${Math.round(g ?? 0)} ${Math.round(b ?? 0)})`;

export function AgentMark({ state = "idle", size = 24, label, className }: {
  state?: AgentMarkState;
  /** Rendered width and height in CSS pixels. */
  size?: number;
  /** Announced to screen readers; without it the mark is decorative. */
  label?: string;
  className?: string;
}) {
  const id = useId().replace(/:/g, "");
  const svgRef = useRef<SVGSVGElement>(null);
  const markRef = useRef<Mark>(undefined);

  // Build the mark once: it owns refs to the SVG nodes and redraws them directly.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const blobs = [...svg.querySelectorAll<SVGCircleElement>("[data-blob]")];
    const stops = [...svg.querySelectorAll<SVGStopElement>("[data-stop]")];
    const ring = svg.querySelector<SVGCircleElement>("[data-ring]");
    const body = svg.querySelector<SVGGElement>("[data-body]");
    const discs = [...svg.querySelectorAll<SVGCircleElement>("[data-disc]")];
    const glow = svg.querySelector<SVGCircleElement>("[data-glow]");
    const target = STATES[state];
    const mark: Mark = {
      state,
      target,
      live: {
        ...target,
        colors: [0, 1, 2].map(() => [0, 0, 0] as [number, number, number]),
        phase: Math.random() * Math.PI * 2, pulsePhase: 0, ringPhase: 0, shakeAge: SHAKE_SECONDS,
      },
      draw(live) {
        const breathe = 1 + live.pulse * Math.sin(live.pulsePhase);
        const shakeFade = Math.max(0, 1 - live.shakeAge / SHAKE_SECONDS);
        const shakeX = live.shake * shakeFade * Math.sin(live.shakeAge * 60);
        body?.setAttribute("transform", `translate(${50 + shakeX} 50) scale(${breathe})`);
        body?.setAttribute("opacity", live.opacity.toFixed(3));
        // The sphere: its size breathes; the two swirl colours orbit inside it at their own rates.
        const radius = 40 * live.size;
        for (const disc of discs) disc.setAttribute("r", radius.toFixed(2));
        glow?.setAttribute("r", (radius * 1.05).toFixed(2));
        glow?.setAttribute("fill", rgb(live.colors[0] ?? [0, 0, 0]));
        blobs.forEach((blob, index) => {
          const angle = live.phase * (1 + index * 0.45) * (index % 2 ? -1 : 1) + index * Math.PI;
          const reach = 10 + live.orbit * 1.4;
          blob.setAttribute("cx", (Math.cos(angle) * reach).toFixed(2));
          blob.setAttribute("cy", (Math.sin(angle * 1.13) * reach).toFixed(2));
          blob.setAttribute("r", (radius * (0.78 - index * 0.12)).toFixed(2));
        });
        stops.forEach((stop) => {
          const color = live.colors[Number(stop.dataset.stop)];
          if (color) stop.setAttribute("stop-color", rgb(stop.dataset.light === undefined ? color : lighten(color, 0.45)));
        });
        if (ring) {
          const t = live.ringPhase;
          ring.setAttribute("r", (30 + t * 18).toFixed(2));
          ring.setAttribute("stroke-opacity", (live.ring * (1 - t) * 0.7).toFixed(3));
          ring.setAttribute("stroke", rgb(live.colors[0] ?? [0, 0, 0]));
        }
      },
    };
    snap(mark);
    mark.draw(mark.live);
    markRef.current = mark;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => { if (reduced.matches) { stop(mark); snap(mark); mark.draw(mark.live); } else start(mark); };
    sync();
    reduced.addEventListener("change", sync);
    return () => { reduced.removeEventListener("change", sync); stop(mark); markRef.current = undefined; };
    // Built once from the first state; later state changes only retarget it below.
  }, []);

  // A new state only changes the target; the frame loop eases toward it.
  useEffect(() => {
    const mark = markRef.current;
    if (!mark || mark.state === state) return;
    mark.state = state;
    mark.target = STATES[state];
    if (mark.target.shake > 0) mark.live.shakeAge = 0;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      snap(mark);
      mark.draw(mark.live);
    } else {
      wake();
    }
  }, [state]);

  return <svg ref={svgRef} className={["agent-mark", className].filter(Boolean).join(" ")} data-semantic-id="agent-mark" data-state={state}
    width={size} height={size} style={{ width: size, height: size, animation: "none" }} viewBox="0 0 100 100" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
    <defs>
      {/* Base: the first colour, lighter at the core. Swirls: the other two, fading out at their edges. */}
      <radialGradient id={`${id}-g0`} cx="40%" cy="38%" r="70%">
        <stop data-stop={0} data-light="" offset="0%" />
        <stop data-stop={0} offset="100%" />
      </radialGradient>
      {[1, 2].map((index) => <radialGradient key={index} id={`${id}-g${index}`}>
        <stop data-stop={index} offset="0%" stopOpacity={0.95} />
        <stop data-stop={index} offset="100%" stopOpacity={0} />
      </radialGradient>)}
      <radialGradient id={`${id}-shine`} cx="34%" cy="28%" r="45%">
        <stop offset="0%" stopColor="white" stopOpacity={0.7} />
        <stop offset="100%" stopColor="white" stopOpacity={0} />
      </radialGradient>
      <clipPath id={`${id}-clip`}><circle data-disc="" r="40" /></clipPath>
      <filter id={`${id}-soft`} x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="5" /></filter>
      <filter id={`${id}-glow`} x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="7" /></filter>
    </defs>
    <circle data-ring="" cx="50" cy="50" r="30" fill="none" strokeWidth="3" strokeOpacity="0" />
    <g data-body="" transform="translate(50 50)" stroke="none">
      <circle data-glow="" r="40" opacity={0.35} filter={`url(#${id}-glow)`} />
      <g clipPath={`url(#${id}-clip)`}>
        <circle data-disc="" r="40" fill={`url(#${id}-g0)`} />
        <g filter={`url(#${id}-soft)`}>
          {[1, 2].map((index) => <circle key={index} data-blob="" r="30" fill={`url(#${id}-g${index})`} />)}
        </g>
        <circle data-disc="" r="40" fill={`url(#${id}-shine)`} />
      </g>
    </g>
  </svg>;
}
