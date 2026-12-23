import { dirname, join } from "node:path";
import { readNativeAdmission, type NativeAdmission } from "../chats/admission.js";
import { CredentialVault, type CredentialVaultOptions } from "./store.js";
import { VaultError } from "./errors.js";

/** Production native owner. Admission is not a caller-supplied optional vaultId or sidecar. */
export class NativeVault extends CredentialVault {
  private readonly root: string;
  private readonly admission: NativeAdmission;
  constructor(options: Omit<CredentialVaultOptions, "codec">) {
    const root = dirname(options.path);
    if (options.path !== join(root, "credentials.age.json")) throw new VaultError("UNSAFE_PATH");
    const admission = readNativeAdmission(root);
    super(options);
    this.root = root;
    this.admission = admission;
  }
  protected override assertFileAdmission(vaultId: string | undefined): void {
    try {
      const current = readNativeAdmission(this.root);
      if (current.stamp !== this.admission.stamp || (current.version === 2 && vaultId !== current.vaultId)) {
        throw new VaultError("CORRUPT");
      }
    } catch { throw new VaultError("CORRUPT"); }
  }
}
