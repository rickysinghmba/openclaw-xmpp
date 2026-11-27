// Lightweight artifact OpenClaw reads for `openclaw secrets audit` and runtime
// SecretRef collection without loading the channel runtime.
export { channelSecrets, collectRuntimeConfigAssignments, secretTargetRegistryEntries } from "./secret-contract.js";
