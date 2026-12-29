# Walk a difficult interaction

Choose a real task, a starting state and a way to recognize success. “Find the invoice that failed, correct the address and send it once” is more revealing than “review the billing page.” Use synthetic data and safe test actions. Stop before any real commitment you aren’t authorized to make.

## First pass: follow the person

Start where they would actually arrive, including a deep link or a return visit. Before each choice, predict the result from what’s visible. Then compare with what happens. Watch for facts you had to remember from a previous screen, controls that look available but aren’t, and steps you understood only because you know the code.

For the invoice, could you tell two customers with the same name apart? Does correcting this invoice change the saved customer address too? After sending, can you tell whether another click would send a duplicate? A clean screenshot can hide all three problems.

## Second pass: change one condition

Pick the paths that could cause the most harm or explain the reported symptom. For a formal accessibility review, use the applicable accessibility standard and platform guidance; this walkthrough alone doesn’t establish conformance.

### Keyboard and assistive technology

- Put the pointer aside. Follow the tab order in both directions. Does focus stay visible above sticky bars? Can you operate composite controls with their expected keys, dismiss them and continue at a sensible point?
- Open a dialog from a row, then remove that row. With the original trigger gone, where should focus return? Try the next useful row or the list heading, not an arbitrary location at the top of the page.
- Inspect names, roles, values and states in the accessibility tree when available. Do repeated “Edit” controls identify the right object? Are validation errors associated with their fields? Does the person learn that an asynchronous save finished without focus being stolen? Check for duplicate announcements from decorative copies.
- Check contrast in context, including selected, focused and error states. Remove color as a cue. Check meaningful media for an equivalent way to obtain the information.

### Constrained space and input

- Try a narrow viewport, enlarged text or zoom, then open the software keyboard. Can someone still see the field, the relevant context and a way out? Inspect the width just before a layout changes, not only the smallest and largest screens.
- Use touch without hover. Check the edges of targets and neighboring actions. Try scrolling from inside a draggable region. Confirm an alternative to precise gestures.
- Put awkward but plausible values through the real data path: two long names differing at the end, a missing image, a single result, a long localized action. Look for dangling punctuation, hidden distinctions and actions pushed offscreen.

### Explain the state before judging the words

Imagine a document library with no visible documents. What got the person here?

| Situation | What helps |
| --- | --- |
| They just opened a new account. | Offer a way to create or import their first document. |
| A search found nothing. | Keep the query visible and make it easy to change or clear. |
| A filter excludes everything. | Show the active filter and let them remove it. |
| They don’t have permission. | Explain the restriction and how to request access, if possible. |
| The library couldn’t load. | Say what failed and offer a recovery action that works. |
| The request is still running. | Show progress without briefly claiming the library is empty. |

### Time, interruption and recovery

- Delay a response, then change the query or leave and come back. Can an older result replace the new one? Does an empty state flash incorrectly? Can you accidentally act on stale data?
- Interrupt a partially completed task. Try cancel, Back and reopen. Which edits should survive? What would someone expect to have been discarded?
- In a safe fixture, simulate a rejected change and an uncertain outcome separately. A lost response doesn’t prove a send failed. Check whether the person can confirm status without repeating a consequential action.

## Report and recheck

Lead with the most consequential moment. Say what you did, what happened, who it affects and what change would help. Separate a repeatable defect from a design preference. Prioritize loss of work, mistaken commitments and blocked access over cosmetic friction.

> At 200% zoom, the sticky footer covers the first invalid field after submission. Keyboard users land on an error they can’t see. Scroll the field into the unobscured area and check again with a two-line error.

Replay that exact path after the fix and check the neighboring state most likely to regress. State which input methods, devices or assistive technologies you actually exercised. Don’t present a code review as a hands-on test.
