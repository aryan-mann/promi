import { HUGGING_FACE_KEY } from "@promi/protocol";
import type { PrivateCredentialSlots } from "./private-slots.js";
import { reflected } from "./secret-reflection.js";
import type { CredentialVault, VaultBoundUse } from "./store.js";

/** Compiled manifests only. Each bundle has its own approval; sharing a Vault entry
 * never confers access on the next model. Git blobs use /raw, LFS files /resolve. */
interface Bundle {
  slot: string;
  title: string;
  repository: string;
  revision: string;
  files: readonly { path: string; bytes: number; raw?: boolean }[];
}

const storageHosts = new Set([
  "cas-bridge.xethub.hf.co", "us.aws.cdn.hf.co", "eu.aws.cdn.hf.co",
  "cdn-lfs.huggingface.co", "cdn-lfs.hf.co", "cdn-lfs-us-1.hf.co", "cdn-lfs-eu-1.hf.co",
]);

class DownloadError extends Error {}
const failed = () => new DownloadError("Could not download the model from Hugging Face. Check your connection and try again.");

/** Signed locations never leave this module. Follow one storage hop only, with fresh headers. */
async function fetchFile(network: typeof fetch, endpoint: string, use: VaultBoundUse, signal: AbortSignal) {
  const options = { method: "GET", redirect: "manual", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal } as const;
  let response = await use.withSecret(value => {
    if (!/^hf_[a-zA-Z0-9_-]{8,500}$/u.test(value.trim())) return undefined;
    return network(endpoint, { ...options, headers: { Authorization: `Bearer ${value.trim()}` } });
  });
  if (!response) throw new DownloadError("Choose a Hugging Face access token from your Vault.");
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    throw new DownloadError("Hugging Face denied access. Accept the model terms on the same account and check that your key can read gated models.");
  }
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location || location.length > 16384) throw failed();
    const url = new URL(location);
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash || !storageHosts.has(url.hostname)
      || await use.withSecret(value => reflected(location, value.trim()))) throw failed();
    use.assertCurrent();
    response = await network(url, options);
  }
  if (response.status !== 200 || response.redirected || !response.body) {
    await response.body?.cancel(); throw failed();
  }
  return response.body;
}

/** Separate binary transport: no relaxation of VaultStreamingHttp's JSON/SSE or redirect rules.
 * The installer must verify the pinned digests before writing or using any file. */
export function huggingFaceDownload(slots: PrivateCredentialSlots, vault: CredentialVault, bundle: Bundle, network: typeof fetch = fetch) {
  const files = bundle.files.map(file => {
    const endpoint = `https://huggingface.co/${bundle.repository}/${file.raw ? "raw" : "resolve"}/${bundle.revision}/${file.path}`;
    if (!/^[\w.-]+\/[\w.-]+$/u.test(bundle.repository) || !/^[a-f0-9]{40}$/u.test(bundle.revision)
      || !/^[\w./-]+$/u.test(file.path) || new URL(endpoint).href !== endpoint) throw failed();
    return { endpoint, bytes: file.bytes };
  });
  slots.define({ slot: bundle.slot, title: bundle.title, source: "Hugging Face", supported: true,
    keyHints: [HUGGING_FACE_KEY, "HF_TOKEN", "huggingface.token"],
    targets: files.map(({ endpoint }) => ({ endpoint, header: "Authorization", prefix: "Bearer ", methods: ["GET"] })),
  });
  return async (expected: { context: string; configRevision: number }, abort: AbortSignal, progress: (bytes: number) => void) => {
    const timeout = AbortSignal.timeout(180_000);
    const uses: VaultBoundUse[] = [];
    try {
      const signal = AbortSignal.any([abort, timeout, slots.signal(bundle.slot)]);
      const slot = await slots.metadata(bundle.slot);
      if (slot.status !== "ready" || !slot.reference || slot.context !== expected.context || slot.configRevision !== expected.configRevision) {
        throw new DownloadError("Unlock the Vault and check the selected Hugging Face key.");
      }
      // Capture all approvals before the first request. Hold them across every file and CDN hop.
      for (const file of files) {
        const target = slot.targets.find(item => item.endpoint === file.endpoint);
        if (!target) throw failed();
        uses.push(await vault.acquireBoundUse(target.consumer, slot.reference, { signal }));
      }
      const lifetime = AbortSignal.any([signal, ...uses.map(use => use.signal)]);
      const data = Buffer.alloc(files.reduce((size, file) => size + file.bytes, 0));
      let offset = 0;
      for (const [index, file] of files.entries()) {
        lifetime.throwIfAborted();
        const stream = await fetchFile(network, file.endpoint, uses[index]!, lifetime);
        const end = offset + file.bytes;
        const reader = stream.getReader();
        try {
          for (;;) {
            const part = await reader.read();
            lifetime.throwIfAborted();
            if (part.done) break;
            if (offset + part.value.length > end) throw failed();
            data.set(part.value, offset); offset += part.value.length; progress(offset);
          }
          if (offset !== end) throw failed();
        } finally { await reader.cancel().catch(() => {}); }
      }
      await Promise.all(uses.map(use => use.assertFresh()));
      lifetime.throwIfAborted();
      return data;
    } catch (error) {
      if (error instanceof DownloadError) throw error;
      if (abort.aborted) throw new DownloadError("Download cancelled.");
      if (timeout.aborted) throw new DownloadError("Download timed out. Try again.");
      if (uses.some(use => use.signal.aborted)) throw new DownloadError("Vault access changed. Check your key and try again.");
      throw failed(); // Never return upstream messages, headers or signed URLs.
    } finally { for (const use of uses) use.dispose(); }
  };
}
