// ALL UNRUN. Test-only exports of actual factories, no stand-in Owner/lock/codec.
export { createAppPaths } from "@promi/config";
export { claimNativeProfile } from "../src/core/prompts/profile.js";
export { acquireProfileLock } from "../src/core/lifecycle/profile-lock.js";
export { openNativeVaultConversion } from "../src/core/models/storage.js";
export { CredentialVault, parseVaultEnvelope } from "../src/core/vault/store.js";
export { NativeVault } from "../src/core/vault/vault.js";
export { WorkerVaultCodec } from "../src/core/vault/codec.js";
export { readNativeAdmission, NATIVE_V1_IDENTITY, VAULT_CONVERSION_FENCE } from "../src/core/chats/admission.js";
export { ProductConfigStore } from "../src/core/config/store.js";
