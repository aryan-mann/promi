# Model Selector

Settings → Models → **Model Selector** contains the optional ranked switcher. **Providers & models** is a separate page in the same group. It is off by default. Add model-and-effort pairs, then arrange them in your own order by dragging or using the move buttons. Put the strongest pair at the top: it is the slider’s full/right end, and the bottom pair is the left end. The same model can appear at different supported effort levels. A model without effort uses Off.

The list is not a quality ranking or a recommendation. Never fill it with inferred rankings. Use the user’s explicit choices and order. Discover the current setting and its mutation schema through `settings` (`kind: "search"`, then `"describe"`).

The toggle and list belong to the shared Promi profile, so devices connected to that profile see the same configuration. Each chat keeps its own selected model and effort. Editing, reordering or enabling the list never changes a chat’s selected pair.

The composer keeps its existing small model pill. Clicking the model name opens the selector popover; when the selected pair is in the list and available, the popover shows its model and effort above a stepped slider. Moving it selects the model and effort together after release; keyboard changes select one pair at a time. Model controls are disabled while a response or other blocking work is running. Selecting a pair does not send a message. The animated gradient and glow become more energetic toward full/right as a decorative cue for the user’s order, not an inferred quality score. Reduced-motion preferences keep the gradient static; disabled controls pause animation.

While the slider applies, the popup shows only the slider; its down toggle reveals the existing Model and Effort controls. If the chat uses a custom pair, the list is empty, or its pair is unavailable, the popup shows that state and the normal controls instead. Available preset rows offer an explicit way back to a ranked pair; Promi never chooses a nearest preset. Unavailable entries remain visible for repair, and their slider stops keep their places. A one-entry list displays its single fixed stop.

Turning the selector off restores the compact picker. Model fields elsewhere, such as automations and compaction, are unchanged.
