# Motion and gestures

Choose the behavior before tuning a curve. Revisit the failure checks with the working interaction. If removing the animation makes the task easier and nothing becomes less clear, keep the simpler version.

## Decide what should stay continuous

Follow one object through the change. Where is it before, during and after? What should stay still so the person keeps their bearings?

- **A menu opening from a button:** set the origin from the final placement. A menu that flips above its trigger should open from its bottom edge. A subtle change in scale and opacity is usually enough; preserve the target’s usable area.
- **A list changing under a filter:** keep the filter and current focus steady. If the data is new, moving every row from its old position may falsely imply that they’re the same records. Keep movement for items whose identity really persists.
- **A sequence explaining a process:** reveal in causal order when one step explains the next. Otherwise move the group together. Avoid making a parent panel and every child perform an entrance. The last item should be usable even if someone gets there early.

Respond to input immediately. Let entrances start promptly and settle; let travel between two stable positions accelerate and decelerate. A deliberate hold can take time, but release should cancel promptly. Keep progress tied to the underlying work; don’t imply a percentage you don’t know.

## Tune the response

Reuse the product’s motion conventions. For small transitions, 100–250 ms is a starting point. A tooltip needs a short delay to avoid accidental activation, but once the first is open, let people skim neighboring controls without waiting again. A centered dialog has no trigger edge to grow from. Let a group enter together unless the sequence explains something.

## Follow the hand

For a draggable sheet, remember where the person grabbed it. A small move should neither snap the handle to the pointer nor steal an ordinary scroll. Respect the scrollable content until the gesture belongs to the sheet. Keep the active pointer as it leaves the handle; ignore unrelated touches.

While held, track the hand directly. Apply resistance beyond a meaningful boundary, not throughout the drag. On release, consider position, recent velocity and direction together. A quick flick and a slow inspection can end at the same coordinate with different intent. If someone changes direction just before release, the whole-drag average can send the sheet the wrong way.

Let a new grab take over at the current visible position. Handle cancellation, loss of capture and interruption without leaving scrolling locked or accidentally firing the control underneath. Provide an ordinary control and keyboard path for the same outcome.

## Diagnose what feels off

| Try this | Watch for | First change to try |
| --- | --- | --- |
| Open, close and reopen before it settles. | Jump to the start, flicker, late removal. | Retarget from the current value. Cancel stale completion callbacks. |
| Press Escape during entry, then Tab. | Lost focus or an invisible focus stop. | Restore focus appropriately and retire closed content from interaction, not just sight. |
| Switch between adjacent triggers. | A trail of delayed previews. | Cancel old timers; share the delay across the group. |
| Let an image or count arrive late. | A button moves beneath the pointer. | Reserve the final space or stabilize the changing label before animating anything. |
| Repeat under load. | Dropped frames, lag behind the hand. | Measure layout, paint and scripting. Prefer local transforms and opacity for motion that doesn’t need reflow. |
| Turn on reduced motion. | An invisible wait, or a state change that disappears. | Remove the travel and its delay. Keep a direct cue for the new state. |

Use the project’s existing tools. A transition that can change target is often enough for a reversible state. A spring can preserve velocity when momentum matters. One-shot sequences can use keyframes. Specify which properties change; animating everything makes unrelated layout changes harder to diagnose.

Watch once at normal speed, then slow it down to locate the discontinuity. Judge the fix at normal speed. For gestures, distinguish what a pointer simulation demonstrated from what you felt on a touch device.
