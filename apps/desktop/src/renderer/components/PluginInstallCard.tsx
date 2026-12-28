import type { AppInteraction } from "@promi/protocol";
import { CircleAlert, CircleCheck, Clock3, LoaderCircle, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { CardFaces } from "./CardFaces.js";
import { TerminalText } from "./TerminalText.js";
import { Button } from "./ui/button.js";
import "./plugin-install.css";

const icons = { review: ShieldCheck, pending: LoaderCircle, deferred: Clock3, ready: CircleCheck, error: CircleAlert };

export function PluginInstallCard({ title, phase, details, children, actions }: {
  title: string;
  phase: keyof typeof icons;
  details: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const Icon = icons[phase];
  return <section className="plugin-install" data-semantic-id="plugin-install" data-phase={phase} aria-label={title}>
    <CardFaces label={title} details={details}>
      <div className="plugin-install-heading"><Icon aria-hidden="true" /><strong>{title}</strong></div>
      <div className="plugin-install-message" role={phase === "error" ? "alert" : "status"}>{children}</div>
      {actions ? <div className="plugin-install-actions">{actions}</div> : null}
    </CardFaces>
  </section>;
}

type Confirmation = Extract<AppInteraction, { kind: "confirm" }>;

// Generic confirmations have no plugin discriminator. Recognize only existing host presentations;
// never use their JSON to dispatch an operation or replace the host's wording or consequences.
export function pluginInstallConfirmation(interaction: Confirmation, submitting: boolean, respond: (confirmed: boolean) => void, failed = false) {
  const { title, message, details } = interaction;
  if (interaction.lifecycle || !message || details?.format !== "json" || details.content.length > 16_384) return null;
  let value: unknown;
  try { value = JSON.parse(details.content); } catch { return null; }
  if (!value || typeof value !== "object" || !("plugin" in value) || typeof value.plugin !== "string" || !value.plugin) return null;
  const load = title === "Load this plugin's code?" && details.label === "Exact code"
    && "action" in value && value.action === "activate" && "copy" in value && typeof value.copy === "string"
    && "digest" in value && typeof value.digest === "string";
  const enable = title.startsWith("Turn on ") && details.label === "Change" && "preference" in value && value.preference === "enabled"
    && "source" in value && typeof value.source === "string";
  const consent = title === "Allow this plugin's code?" && details.label === "Exact source"
    && "root" in value && typeof value.root === "string" && "digest" in value && typeof value.digest === "string";
  if (!load && !enable && !consent) return null;
  return <PluginInstallCard key={interaction.id} title={title} phase={submitting ? "pending" : failed ? "error" : "review"}
    details={<><strong>{details.label}</strong><pre>{details.content}</pre></>}
    actions={<>
      <Button type="button" size="sm" variant="ghost" disabled={submitting} onClick={() => respond(false)}>Cancel</Button>
      <Button type="button" size="sm" disabled={submitting} onClick={() => respond(true)}>
        {interaction.confirmLabel ?? (load ? "Install" : enable ? "Turn on" : "Allow code")}
      </Button>
    </>}>
    <TerminalText value={message} />
    {failed ? <span>Couldn’t confirm the response. Check Plugins before trying again.</span> : null}
  </PluginInstallCard>;
}
