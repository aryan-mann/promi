import { expect, it } from "vitest";
import type { SpeechOutput } from "@promi/protocol";
import { browserVoiceChoiceNotice, firstSpeechSetup, firstSpeechVoice } from "./speech-setup.js";

const offer: SpeechOutput = {
  plugin: "example-voice", pluginName: "Example voice", id: "voice", label: "Local speech",
  setup: { title: "Download local voice?", description: "Requires a download.", confirmLabel: "Download and use", setting: "local", settingTitle: "Local speech" },
};
const active: SpeechOutput = { plugin: "another-voice", pluginName: "Another voice", id: "voice", label: "Voice" };

it("never treats a setup offer as a usable voice or displaces an existing voice", () => {
  expect(firstSpeechVoice([offer])).toBeUndefined();
  expect(firstSpeechSetup([offer])).toBe(offer);
  expect(firstSpeechVoice([offer, active])).toBe(active);
  expect(firstSpeechSetup([offer, active])).toBeUndefined();
  expect(firstSpeechSetup([])).toBeUndefined();
});

it("directs declined users to the contributing plugin's setting without hardcoded provider names", () => {
  expect(browserVoiceChoiceNotice(offer)).toBe("Using browser voice. You can change this later in Settings → Plugins → Example voice → Local speech.");
});


it("does not point users at a hidden settings toggle", () => {
  expect(browserVoiceChoiceNotice({ ...offer, setup: { ...offer.setup!, settingHidden: true } })).toBe(
    "Using browser voice. Ask Promi if you want to switch to local voice later.",
  );
});
