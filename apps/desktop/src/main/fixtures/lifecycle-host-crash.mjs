import { createLifecycleSupervisor } from "../../../scripts/lifecycle-supervisor.mjs";

await createLifecycleSupervisor({ root: process.argv[2], profileRoot: process.argv[3], repositoryRoot: process.argv[4] });
const error = new Error("Private diagnostics must not enter the persisted failure record.");
error.code = "EPIPE";
throw error;
