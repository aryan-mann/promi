import { threadRingSegments, threadStateSummary, type ThreadState } from "../project-thread-state.js";

const RADIUS = 9;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
// Dash lengths exclude the rounded caps; leave room for both caps and visible space.
const GAP = 3.65;
type OrchestratorState = Exclude<ThreadState, "hidden">;
const ORCHESTRATOR_LABEL: Record<OrchestratorState, string> = {
  idle: "Project chat idle",
  working: "Project chat running",
  attention: "Project chat needs you",
};

/** Project tile: soft thread segments around a kite for the project chat itself. */
export function ProjectThreadRing({ states, orchestrator }: { states: readonly ThreadState[]; orchestrator: OrchestratorState }) {
  const segments = threadRingSegments(states);
  const gap = segments.length > 1 ? GAP : 0;
  const summary = [ORCHESTRATOR_LABEL[orchestrator], states.length > 0 ? threadStateSummary(states) : "no threads"].join(" · ");
  return (
    <span className="project-thread-ring" role="img" aria-label={summary} title={summary} data-semantic-id="project-thread-ring">
      <svg viewBox="0 0 22 22" aria-hidden="true">
        {segments.length === 0 ? <circle className="project-thread-ring-track" cx="11" cy="11" r={RADIUS} /> : null}
        <g transform="rotate(-90 11 11)">
          {segments.map((segment, index) => {
            const length = Math.max(0.5, segment.length * CIRCUMFERENCE - gap);
            return <circle key={index} cx="11" cy="11" r={RADIUS} data-state={segment.state}
              strokeDasharray={`${length} ${CIRCUMFERENCE - length}`}
              strokeDashoffset={-(segment.start * CIRCUMFERENCE + gap / 2)} />;
          })}
        </g>
        <g transform="translate(11 11) scale(.68) translate(-18 -18)">
          <path className="project-thread-ring-orchestrator" data-state={orchestrator}
            d="M18.5 11.8c.8 2.9 2.4 4.3 5.8 5.6.4.2.3.8-.1 1-3.1.8-4.8 2.2-6.1 5.2-.2.5-.9.4-1.1-.1-.9-2.8-2.4-4.4-5.1-5.4-.5-.2-.5-.9 0-1.1 3.3-1 4.6-2.5 5.6-5.3.2-.5.8-.4 1 .1Z" />
        </g>
      </svg>
    </span>
  );
}
