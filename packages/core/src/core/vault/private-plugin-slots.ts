import { NativePluginPrivateCredentials, type PluginPrivateOpen, type PluginPrivateOperation } from './plugin-private.js';
import { takePrivateSlotSourceProof, type PrivateSlotOperation, type PrivateSlotScope } from './private-slots.js';
import type { PrivateSourceProof } from './private-publication-proof.js';

const issued = new WeakMap<PrivateSlotOperation, PluginPrivateOperation>();
const publications = new WeakMap<PrivateSlotOperation, { proof: PrivateSourceProof; take(): void }>();

/** Host-private issuer, not a proof registration API. Calls the ACTUAL implementation on
 * the genuine owner, whose WeakMap selection and source/Vault captures cannot be shaped.
 * Existing model/MCP slots retain their original brand and transfer path unchanged. */
export async function openPrivatePluginOperation(owner: NativePluginPrivateCredentials, input: PluginPrivateOpen, scope: PrivateSlotScope): Promise<PluginPrivateOperation> {
  if (!(owner instanceof NativePluginPrivateCredentials)) throw new Error('Original private plugin owner missing');
  const result = await NativePluginPrivateCredentials.prototype.capture.call(owner, input, scope);
  issued.set(result.operation, result.operation);
  if (scope.publication) {
    if (!result.publication) { result.operation.dispose(); throw new Error('Original private plugin source missing'); }
    publications.set(result.operation, { proof: result.publication, take: result.takePublication });
  }
  return result.operation;
}
/** Exact one-shot transfer from the SAME acquisition. No IDs, proof-shaped values,
 * boolean grants or caller-provided registration callback can create a brand. */
export function takeNativePrivateSourceProof(operation: PrivateSlotOperation): PrivateSourceProof {
  const item = publications.get(operation);
  if (!item) return takePrivateSlotSourceProof(operation);
  publications.delete(operation); item.take(); item.proof.assertCurrent(); return item.proof;
}
/** Core's task owner may borrow only this issuer's real optional host-private methods. */
export function issuedPluginOperation(operation: PrivateSlotOperation): PluginPrivateOperation | undefined { return issued.get(operation); }
