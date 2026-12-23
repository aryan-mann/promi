import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TailscaleSharingStatus, TailscaleSharingUpdate } from "@promi/protocol";
import { useState } from "react";
import { saveTailscaleSharing, tailscaleSharingOptions } from "../tailscale-sharing.js";
import { useSettingsDraft } from "./SettingsDraftGuard.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.js";
import { Input } from "./ui/input.js";
import { Switch } from "./ui/switch.js";
import { RotateCw } from "lucide-react";
import { SettingsDisclosure, SettingsIconButton, SettingsRow, SettingsTextField } from "./SettingsSection.js";

export function TailscaleSharingSettings() {
  const query = useQuery(tailscaleSharingOptions());
  if (query.data?.supported === false || (!query.data && !query.error)) return null;
  if (!query.data) return <SettingsRow title="Remote access"
    status={<span role={query.error ? "alert" : "status"}>{query.error ? "Couldn't check remote access." : "Checking…"}</span>}
    info={query.error ? `Details: ${query.error.message}` : undefined}
    control={query.error ? <SettingsIconButton label="Try again" icon={RotateCw} onClick={() => void query.refetch()} /> : null} />;
  return <SettingsDisclosure title="Remote access" summary="Reach this Promi from your own devices with Tailscale">
    {query.error ? <p role="alert">{query.error.message}</p> : null}
    <SharingEditor saved={query.data} />
  </SettingsDisclosure>;
}

function SharingEditor({ saved }: { saved: TailscaleSharingStatus }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<TailscaleSharingUpdate>();
  const [review, setReview] = useState<TailscaleSharingUpdate>();
  const values = draft ?? { revision: saved.revision, enabled: saved.enabled, allowedLogin: saved.allowedLogin };
  const dirty = values.enabled !== saved.enabled || values.allowedLogin !== saved.allowedLogin;
  useSettingsDraft(dirty);
  const save = useMutation({
    mutationFn: saveTailscaleSharing, retry: false,
    onSuccess: (next) => {
      queryClient.setQueryData(tailscaleSharingOptions().queryKey, next);
      setDraft(undefined); setReview(undefined);
    },
    onError: () => { void queryClient.invalidateQueries({ queryKey: tailscaleSharingOptions().queryKey }); },
  });
  const change = (patch: Partial<TailscaleSharingUpdate>) => {
    save.reset(); setDraft({ ...values, ...patch });
  };
  const invalid = values.allowedLogin !== "" && !/^[^\\s@]+@[^\\s@]+$/.test(values.allowedLogin);
  const stateLabel = saved.state === "on" ? "On" : saved.state === "error" ? "Needs attention" : "Off";
  return <div data-semantic-id="tailscale-sharing-setting">
    <SettingsRow title="Remote access" htmlFor="tailscale-sharing-enabled"
      info="Shares this running Promi with your own devices through Tailscale Serve. Local access stays available, Promi login is always required, and public access through Funnel is never enabled."
      status={<>
        <span role="status">{saved.message ?? stateLabel}</span>
        {save.error ? <p role="alert" className="settings-result error">{save.error.message} Check the current status before retrying.</p> : null}
      </>}
      control={<>
        <SettingsIconButton label="Refresh status" icon={RotateCw} disabled={save.isPending} onClick={() => {
          setDraft(undefined); save.reset(); void queryClient.invalidateQueries({ queryKey: tailscaleSharingOptions().queryKey });
        }} />
        <Switch id="tailscale-sharing-enabled" checked={values.enabled} disabled={save.isPending || review !== undefined}
          onCheckedChange={(enabled) => { change({ enabled }); setReview({ ...values, enabled }); }} />
      </>} />
    {saved.state === "on" && saved.origin ? <SettingsRow title="Address" status={<a href={saved.origin} target="_blank" rel="noreferrer">{saved.origin}</a>} /> : null}
    <SettingsRow title="Allowed email" description={values.allowedLogin ? undefined : "Empty means this server's verified owner."}
      info="Leave blank to use this server's verified Tailscale owner, or enter that owner's exact email. Other or unidentified Tailscale users are blocked."
      status={invalid ? <p role="alert" className="settings-result error">Use the exact email shown by your Tailscale account.</p> : null}
      control={<SettingsTextField key={saved.allowedLogin} value={saved.allowedLogin} label="Allowed Tailscale email" placeholder="owner@example.com"
        saveLabel="Review change" disabled={save.isPending || review !== undefined}
        onSave={(allowedLogin) => {
          if (allowedLogin !== "" && !/^[^\\s@]+@[^\\s@]+$/.test(allowedLogin)) { change({ allowedLogin }); return; }
          change({ allowedLogin }); setReview({ ...values, allowedLogin });
        }} />} />
    <Dialog open={review !== undefined} onOpenChange={(open) => { if (!open && !save.isPending) { setReview(undefined); setDraft(undefined); } }}>
      <DialogContent data-semantic-id="tailscale-sharing-confirmation">
        <DialogTitle>{review?.enabled ? "Enable private remote access?" : "Turn off remote access?"}</DialogTitle>
        <DialogDescription>
          {review?.enabled
            ? "Promi will configure its Tailscale Serve route. Only the selected Tailscale account can reach Promi’s login. Tailscale must already be connected with HTTPS set up. Your work will not restart."
            : "Remote connections will close. Local access and work Promi already accepted will keep running. Only Promi’s own Serve route will be removed."}
        </DialogDescription>
        {review?.enabled ? <p>Allowed account: {review.allowedLogin || "Verified owner of this server"}</p> : null}
        {save.error ? <p role="alert">{save.error.message} Close this review and refresh status before retrying.</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={save.isPending} onClick={() => { setReview(undefined); setDraft(undefined); }}>Cancel</Button>
          <Button type="button" disabled={save.isPending || save.isError} onClick={() => { if (review) save.mutate(review); }}>
            {save.isPending ? "Applying…" : "Apply changes"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  </div>;
}
