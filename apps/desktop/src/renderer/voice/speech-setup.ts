import { VOICE_OWNER, type SpeechOutput } from "@promi/protocol";

/** Setup offers are never usable voices and must not displace an already selected voice. */
export function firstSpeechVoice(outputs: readonly SpeechOutput[]): SpeechOutput | undefined {
  return outputs.find(output => !output.setup);
}

export function firstSpeechSetup(outputs: readonly SpeechOutput[]): SpeechOutput | undefined {
  return firstSpeechVoice(outputs) ? undefined : outputs.find(output => output.setup);
}

export function changeVoiceChoiceHint(output: SpeechOutput): string {
  if (output.plugin === VOICE_OWNER) return `You can change this later in Settings → Voice → ${output.setup?.settingTitle ?? output.label}.`;
  return output.setup?.settingHidden ? "Ask Promi if you want to switch to local voice later."
    : `You can change this later in Settings → Plugins → ${output.pluginName} → ${output.setup?.settingTitle ?? output.label}.`;
}

export function browserVoiceChoiceNotice(output: SpeechOutput): string {
  return `Using browser voice. ${changeVoiceChoiceHint(output)}`;
}

/** Where a composer action's permission to send can be turned off. */
export function sendAccessPlace(action: { plugin: string; pluginName: string }): string {
  return action.plugin === VOICE_OWNER ? "Settings → Voice → Send right away" : `Settings → Plugins → ${action.pluginName} → Access`;
}
