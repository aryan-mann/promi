import {
  DEFAULT_DICTATION_SETTINGS,
  dictationSettingsSchema,
  dictationSettingsUpdateSchema,
  type DictationSettings,
} from "@promi/protocol";
import { z } from "zod";

import { defineConfig } from "../registry.js";

const storedSchema = dictationSettingsSchema;
const updateSchema = dictationSettingsUpdateSchema;

/**
 * Dictation in the composer: the language people speak and the names it should spell right. The
 * transcription itself comes from a plugin; these settings are passed to whichever one is on.
 */
export const dictationConfig = defineConfig({
  key: "core.dictation",
  toolAccess: "update",
  appUpdate: ({ dictation }) => dictation && { operation: "set", input: dictation },
  title: "Dictation",
  description:
    "Language and vocabulary for dictating messages with the composer's microphone, used by Voice's transcription service (Settings → Voice). Guide: promi://configs/dictation.md",
  keywords: ["dictation", "dictate", "voice", "speech", "microphone", "mic", "transcribe", "transcription", "language", "vocabulary", "words", "names"],
  schemaVersion: 1,
  storedSchema,
  defaultValue: DEFAULT_DICTATION_SETTINGS,
  reads: {
    get: {
      description: "Read the dictation language and vocabulary",
      inputSchema: z.object({}).strict(),
      outputSchema: storedSchema,
      run: ({ value }) => value,
    },
  },
  mutations: {
    set: {
      description:
        "Set the dictation language (ISO 639-1 code such as \"en\") and/or replace the vocabulary: words or names to spell right, each with optional soundsLike forms it is misheard as",
      inputSchema: updateSchema,
      prepare: ({ value }, input) => {
        const next = nextDictationSettings(storedSchema.parse(value), updateSchema.parse(input));
        return {
          value: next,
          confirmation: {
            title: "Change dictation settings?",
            message: `Dictate in ${languageName(next.language)}${next.vocabulary.length > 0 ? `, spelling ${vocabularySummary(next)}` : ""}.`,
            severity: "normal",
          },
        };
      },
    },
  },
});

export function nextDictationSettings(
  current: DictationSettings,
  update: z.infer<typeof updateSchema>,
): DictationSettings {
  const vocabulary = update.vocabulary ?? current.vocabulary;
  const seen = new Set<string>();
  // One entry per spelling: later duplicates add nothing and would only confuse a transcriber.
  const unique = vocabulary.filter((hint) => {
    const key = hint.text.toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return storedSchema.parse({ language: update.language ?? current.language, vocabulary: unique });
}

function languageName(code: string): string {
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code; }
  catch { return code; }
}

function vocabularySummary(settings: DictationSettings): string {
  const names = settings.vocabulary.slice(0, 5).map((hint) => hint.text).join(", ");
  return settings.vocabulary.length > 5 ? `${names} and ${String(settings.vocabulary.length - 5)} more` : names;
}
