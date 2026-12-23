import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, normalize, parse, relative, resolve, sep } from "node:path";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { acquireProfileLock, assertAcquiredProfileLock } from "@promi/runtime/profile-lock";
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { spawnSync } from "node:child_process";
import "@promi/runtime/models";
import { hostNamed, method, remote } from "@earendil-works/chord";
import { Worker } from "node:worker_threads";
import { lstat, open, unlink } from "node:fs/promises";
/** Shared workspace root used as every regular chat's current working directory. */
var SHARED_WORKSPACE_DIRNAME = ".agents";
/**
* Environment overrides, primarily for development and tests.
*
* These exist so a developer can run a throwaway profile without touching their real one,
* and so tests never depend on the machine's actual home directory.
*/
var ENV_PROFILE_HOME = "PROMI_PROFILE_HOME";
var ENV_SHARED_AGENTS_DIR = "PROMI_SHARED_AGENTS_DIR";
var ENV_RUNTIME_REGISTRY_DIR = "PROMI_RUNTIME_REGISTRY_DIR";
/**
* Path-delimited exclusive list of plugin roots. Each immediate child is an Agent Plugin or a
* collection of them; setting it replaces the standard roots and turns local plugins off.
*/
var ENV_PLUGIN_DIRS = "PROMI_PLUGIN_DIRS";
// ../config/src/paths.ts
/**
* Resolve the profile root, honouring explicit arguments before environment overrides.
*
* An absolute `PROMI_PROFILE_HOME` is treated as the profile root itself rather than a
* home directory, so a developer can point the app at a scratch directory in one step.
*/
function resolveRoot(options) {
	const env = options.env ?? process.env;
	const overrideHome = env[ENV_PROFILE_HOME]?.trim();
	const baseDirName = options.baseDirName ?? (env["PROMI_PROFILE_DIRNAME"]?.trim() || ".promi");
	if (options.home === void 0 && overrideHome) {
		const absolute = isAbsolute(overrideHome) ? overrideHome : resolve(overrideHome);
		return {
			home: absolute,
			root: absolute
		};
	}
	const home = resolve(options.home ?? homedir());
	return {
		home,
		root: join(home, baseDirName)
	};
}
function resolveRuntimeRegistryDirectory(env, profileRoot) {
	const override = env[ENV_RUNTIME_REGISTRY_DIR]?.trim();
	if (!override) return join(profileRoot, "runtime", "instances");
	return resolve(override);
}
function resolveSharedAgentsDirectory(env, home) {
	const override = env[ENV_SHARED_AGENTS_DIR]?.trim();
	if (!override) return join(home, SHARED_WORKSPACE_DIRNAME);
	return resolve(override);
}
/**
* Build the complete set of application paths.
*
* The result is frozen because these values are effectively process-wide configuration:
* a mutated path would silently move state on disk and defeat the isolation guarantee.
*/
function createAppPaths(options = {}) {
	const { home, root } = resolveRoot(options);
	assertTestProfileIsScratch(root);
	const env = options.env ?? process.env;
	const agentDir = join(root, "agent");
	const cacheDir = join(root, "cache");
	const skillsDir = join(root, "skills");
	const startOfChatSkillDir = join(skillsDir, "start-of-chat");
	const taskWorkspaceSkillDir = join(skillsDir, "task-workspace");
	const backgroundProcessesSkillDir = join(skillsDir, "background-processes");
	const promiDevSkillDir = join(skillsDir, "promi-dev");
	const stateDir = join(root, "state");
	const sharedAgentsDir = resolveSharedAgentsDirectory(env, home);
	const workspaceDir = join(sharedAgentsDir, "workspace");
	const tasksDir = join(workspaceDir, "tasks");
	const runtimeInstancesDir = resolveRuntimeRegistryDirectory(env, root);
	const managedPluginsDir = join(root, "plugins");
	const explicitPluginDirs = splitPathList(env[ENV_PLUGIN_DIRS]).map((path) => resolve(path));
	const agentPluginRoots = explicitPluginDirs.length > 0 ? deduplicate(explicitPluginDirs) : Object.freeze([env["PROMI_PROFILE_HOME"]?.trim() ? root : join(home, ".well-known", "promi"), join(managedPluginsDir, "active")]);
	return Object.freeze({
		home,
		root,
		agentDir,
		sessionsDir: join(agentDir, "sessions"),
		piCliSessionsDir: join(home, ".pi", "agent", "sessions"),
		extensionsDir: join(agentDir, "extensions"),
		skillsDir,
		startOfChatSkillDir,
		startOfChatSkillFile: join(startOfChatSkillDir, "SKILL.md"),
		taskWorkspaceSkillDir,
		taskWorkspaceSkillFile: join(taskWorkspaceSkillDir, "SKILL.md"),
		backgroundProcessesSkillDir,
		backgroundProcessesSkillFile: join(backgroundProcessesSkillDir, "SKILL.md"),
		promiDevSkillDir,
		promiDevSkillFile: join(promiDevSkillDir, "SKILL.md"),
		sharedAgentsDir,
		projectsDir: join(sharedAgentsDir, "projects"),
		sharedSkillsDir: join(sharedAgentsDir, "skills"),
		sharedPromptsDir: join(sharedAgentsDir, "prompts"),
		promptsDir: join(agentDir, "prompts"),
		authFile: join(agentDir, "auth.json"),
		vaultFile: join(root, "credentials.age.json"),
		modelsFile: join(agentDir, "models.json"),
		mcpFile: join(agentDir, "mcp-adapter.json"),
		settingsFile: join(agentDir, "settings.json"),
		agentsFile: join(agentDir, "AGENTS.md"),
		workspaceDir,
		artifactsDir: join(sharedAgentsDir, "artifacts"),
		tasksDir,
		taskTemplateFile: join(tasksDir, "template.md"),
		todoFile: join(tasksDir, "todo.md"),
		legacyWorkspaceDir: join(root, "workspace"),
		databaseFile: join(root, "promi.sqlite"),
		nativeConversationsFile: join(root, "conversations.v1.sqlite"),
		nativeRuntimeLockDir: join(root, "native-runtime.lock"),
		nativeModelsCacheFile: join(agentDir, "model-catalogue.v1.json"),
		nativeHistorySnapshotsDir: join(root, "history-snapshots"),
		stateDir,
		reviewsDatabaseFile: join(stateDir, "reviews.sqlite"),
		reviewsBackupDir: join(root, "backups", "reviews"),
		databaseBackupDir: join(root, "backups", "database"),
		coreLockDir: join(root, "core.lock"),
		chatIndexFile: join(root, "chats.json"),
		userInfoFile: join(root, "user-info.md"),
		legacyOnboardingFile: join(root, "onboarding.json"),
		legacyOnboardingSchemaFile: join(root, "onboarding.json.schema"),
		profileResearchFile: join(root, "profile-research.md"),
		preferencesFile: join(root, "preferences.json"),
		configFile: join(root, "config.json"),
		pluginSetupStateFile: join(root, "plugin-setups.json"),
		pwaIdentityDir: join(root, "pwa-identities"),
		agentPluginRoots,
		managedPluginsDir,
		pluginPageApprovalsFile: join(root, "plugin-page-approvals.json"),
		composerSendApprovalsFile: join(root, "composer-send-approvals.json"),
		pluginConfigurationDir: join(root, "plugin-config.d"),
		pluginMaterializationFile: join(root, "plugin-materialization.json"),
		agentPluginMaterializationFile: join(root, "agent-plugin-materialization.json"),
		trustedDirectoriesFile: join(root, "trusted-directories.json"),
		runtimeDir: dirname(runtimeInstancesDir),
		runtimeInstancesDir,
		temporaryToolsDir: join(root, "temporary-tools"),
		logsDir: join(root, "logs"),
		cacheDir,
		providerCacheDir: join(cacheDir, "providers")
	});
}
function assertTestProfileIsScratch(profileRoot) {
	if (process.env.VITEST !== "true") return;
	const temporaryRoot = resolve(tmpdir());
	const pathFromTemporaryRoot = relative(temporaryRoot, profileRoot);
	if (pathFromTemporaryRoot.length > 0 && pathFromTemporaryRoot !== ".." && !pathFromTemporaryRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromTemporaryRoot)) return;
	throw new Error(`Tests must use a scratch Promi profile below ${temporaryRoot}; refused ${profileRoot}`);
}
function splitPathList(value) {
	return (value ?? "").split(delimiter).map((entry) => entry.trim()).filter(Boolean);
}
function deduplicate(paths) {
	return Object.freeze([...new Set(paths)]);
}
// src/vault/errors.ts
/** Deliberately carries no cause, input, path, or upstream diagnostic. */
var VaultError = class extends Error {
	code;
	constructor(code) {
		super(code);
		this.code = code;
		this.name = "VaultError";
	}
};
function safeError(error, fallback) {
	return error instanceof VaultError ? error : new VaultError(fallback);
}
// src/vault/envelope.ts
/** Maintained public ciphertext-envelope contract. No protocol, codec or store imports.
* The encrypted payload/key-capsule schemas remain private to CredentialVault.
*/
var uuid$5 = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
var fields$1 = /* @__PURE__ */ new Set([
	"version",
	"vaultId",
	"revision",
	"epoch",
	"keyCapsule",
	"dataCapsule",
	"hardwareCapsule"
]);
function object$2(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function integer$2(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER - 1;
}
function capsule(value, maximum) {
	if (typeof value !== "string" || value.length === 0) return false;
	if (value.length <= maximum) return true;
	if (value.length > maximum * 2) return false;
	let points = 0;
	for (const _point of value) if (++points > maximum) return false;
	return true;
}
/** Full value validation for both publication and disk reads. The caller selects the
* existing sanitized failure code at the publication boundary, not a weaker schema.
* Like the old strict object schema: inherited enumerable extras reject, symbols and
* nonenumerable extras are ignored, and an explicitly present optional undefined stays.
*/
function parseVaultEnvelopeValue(value, failure = "CORRUPT") {
	if (!object$2(value)) throw new VaultError(failure);
	const { version, vaultId, revision, epoch, keyCapsule, dataCapsule, hardwareCapsule } = value;
	if (version !== 1 || typeof vaultId !== "string" || !uuid$5.test(vaultId) || !integer$2(revision) || !integer$2(epoch) || !capsule(keyCapsule, 16384) || !capsule(dataCapsule, 12582912) || hardwareCapsule !== void 0 && !capsule(hardwareCapsule, 16384)) throw new VaultError(failure);
	for (const key in value) if (!fields$1.has(key)) throw new VaultError(failure);
	return {
		version,
		vaultId,
		revision,
		epoch,
		keyCapsule,
		dataCapsule,
		..."hardwareCapsule" in value ? { hardwareCapsule } : {}
	};
}
/** Preserve the old envelope(text) version precedence, including arrays with no
* version (CORRUPT), present null/string/object versions (UNSUPPORTED_VERSION),
* duplicate JSON keys (last wins), and JSON.parse's number/string semantics.
*/
function parseVaultEnvelope(text) {
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		throw new VaultError("CORRUPT");
	}
	if (typeof value === "object" && value !== null && "version" in value && value.version !== 1) throw new VaultError("UNSUPPORTED_VERSION");
	return parseVaultEnvelopeValue(value);
}
// src/native-admission.ts
/** Mandatory native profile admission. The primary marker remains at its original fixed path. */
var NATIVE_V1_IDENTITY = "{\"format\":\"promi-native-sqlite\",\"version\":1}\n";
var VAULT_CONVERSION_FENCE = "native-vault-conversion.pending";
var refusal = () => /* @__PURE__ */ new Error("Native profile identity is invalid or conversion incomplete; no store was opened");
var missing$1 = (e) => typeof e === "object" && e !== null && "code" in e && e.code === "ENOENT";
var uuid$4 = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
function nativeV2Identity(vaultId) {
	if (!uuid$4.test(vaultId)) throw refusal();
	return JSON.stringify({
		format: "promi-native-sqlite",
		version: 2,
		vaultId
	}) + "\n";
}
/** Descriptor + path identity and ctime catch replacement, including byte-identical ABA.
* Not isolation against an actively malicious same-UID writer. */
function nativeAdmissionLeaf(path, limit) {
	if (!process.getuid || !isAbsolute(path) || resolve(path) !== path) throw refusal();
	for (let p = dirname(path);; p = dirname(p)) {
		const s = lstatSync(p);
		if (!s.isDirectory() || s.isSymbolicLink() || realpathSync(p) !== p) throw refusal();
		if (p === dirname(path) && (s.uid !== process.getuid() || (s.mode & 63) !== 0)) throw refusal();
		if (dirname(p) === p) break;
	}
	let fd;
	try {
		fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	} catch (e) {
		if (missing$1(e)) return void 0;
		throw refusal();
	}
	try {
		const before = fstatSync(fd, { bigint: true });
		const stamp = (s) => [
			s.dev,
			s.ino,
			s.size,
			s.mtimeNs,
			s.ctimeNs
		].join(":");
		if (!before.isFile() || before.nlink !== 1n || before.uid !== BigInt(process.getuid()) || (before.mode & 63n) !== 0n || before.size > BigInt(limit)) throw refusal();
		const bytes = Buffer.alloc(Number(before.size) + 1);
		let n = 0;
		while (n < bytes.length) {
			const count = readSync(fd, bytes, n, bytes.length - n, n);
			if (!count) break;
			n += count;
		}
		const after = fstatSync(fd, { bigint: true }), leaf = lstatSync(path, { bigint: true });
		if (n !== Number(before.size) || leaf.isSymbolicLink() || stamp(before) !== stamp(after) || stamp(after) !== stamp(leaf)) throw refusal();
		const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, n));
		return {
			text,
			stamp: stamp(after) + ":" + text
		};
	} catch {
		throw refusal();
	} finally {
		closeSync(fd);
	}
}
function fence(root, name) {
	try {
		lstatSync(join(root, name));
	} catch (e) {
		if (missing$1(e)) return;
		throw refusal();
	}
	throw refusal();
}
function readNativeAdmission(root, offlineCopy = false) {
	const offline = offlineCopy ? nativeAdmissionLeaf(join(root, "offline-migration.pending"), 4096) : void 0;
	if (offlineCopy && !offline?.text) throw refusal();
	if (!offlineCopy) fence(root, "offline-migration.pending");
	fence(root, VAULT_CONVERSION_FENCE);
	const leaf = nativeAdmissionLeaf(join(root, "native-profile.v1.json"), 4096);
	if (!leaf) throw refusal();
	if (leaf.text === "{\"format\":\"promi-native-sqlite\",\"version\":1}\n") return {
		version: 1,
		stamp: leaf.stamp + (offline ? ":offline:" + offline.stamp : "")
	};
	if (offlineCopy) throw refusal();
	let value;
	try {
		value = JSON.parse(leaf.text);
	} catch {
		throw refusal();
	}
	if (typeof value !== "object" || value === null || !("vaultId" in value) || typeof value.vaultId !== "string" || leaf.text !== nativeV2Identity(value.vaultId)) throw refusal();
	const vault = nativeAdmissionLeaf(join(root, "credentials.age.json"), 16777216);
	if (!vault || parseVaultEnvelope(vault.text).vaultId !== value.vaultId) throw refusal();
	return {
		version: 2,
		vaultId: value.vaultId,
		stamp: leaf.stamp
	};
}
// src/native-profile.ts
var identity = "{\"format\":\"promi-native-sqlite\",\"version\":1}\n";
var refused = () => /* @__PURE__ */ new Error("Unsafe native profile path; no store was opened");
function absent$1(error) {
	return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
function statIfPresent(path) {
	try {
		return lstatSync(path);
	} catch (error) {
		if (absent$1(error)) return void 0;
		throw error;
	}
}
/** Path-based checks, not descriptor-relative traversal or isolation from malicious same-UID
* replacement. Validate the ENTIRE existing chain before creating any missing component.
* Root-owned sticky temporary parents are supported for real scratch profiles. */
function checkDirectoryChain(path, privateRoot) {
	if (!process.getuid || !isAbsolute(path) || resolve(path) !== path) throw refused();
	const chain = [];
	for (let cursor = path;; cursor = dirname(cursor)) {
		chain.unshift(cursor);
		if (dirname(cursor) === cursor) break;
	}
	for (const entry of chain) {
		const stat = statIfPresent(entry);
		if (!stat) continue;
		if (!stat.isDirectory() || stat.isSymbolicLink()) throw refused();
		if (entry === privateRoot) {
			if (stat.uid !== process.getuid() || (stat.mode & 18) !== 0) throw refused();
		} else {
			if (stat.uid !== 0 && stat.uid !== process.getuid()) throw refused();
			if ((stat.mode & 18) !== 0 && !(stat.uid === 0 && (stat.mode & 512) !== 0)) throw refused();
		}
		if (realpathSync(entry) !== entry) throw refused();
	}
}
function createDirectoryChain(path, privateRoot) {
	checkDirectoryChain(path, privateRoot);
	if (!statIfPresent(path)) {
		const parent = dirname(path);
		if (parent !== path) createDirectoryChain(parent, privateRoot);
		mkdirSync(path, { mode: 448 });
	}
	checkDirectoryChain(path, privateRoot);
}
/** Strict format admission, not launcher-lifetime admission. No shared/required directory
* or root chmod before this succeeds. Launchers must use acquireNativeLauncherProfile
* before writing metadata; a released format claim alone does not serialize writers. */
function claimNativeProfile(paths) {
	if (paths.coreLockDir !== join(paths.root, "core.lock")) throw refused();
	checkDirectoryChain(paths.root, paths.root);
	validateNativeLockPath(paths.coreLockDir, paths.root);
	createDirectoryChain(paths.root, paths.root);
	const lock = acquireCheckedNativeLock(paths.coreLockDir, paths.root);
	try {
		assertNativeProfile(paths);
		return lock;
	} catch (error) {
		try {
			lock.release();
		} catch {}
		throw error;
	}
}
/** Validate canonical paths and bounded, private, single-link owner files BEFORE the
* actual runtime primitive's path-based owner read (including its release read).
* Same-UID replacement between checks and primitive calls is not solved by Node paths. */
function validateNativeLockPath(path, root) {
	checkDirectoryChain(path, root);
	const directory = statIfPresent(path);
	if (!directory) return;
	if (directory.uid !== process.getuid() || (directory.mode & 63) !== 0) throw refused();
	const ownerPath = join(path, "owner.json");
	const owner = statIfPresent(ownerPath);
	if (!owner || !owner.isFile() || owner.isSymbolicLink() || owner.uid !== process.getuid() || owner.nlink !== 1 || (owner.mode & 63) !== 0 || owner.size > 4096) throw refused();
	const reader = openSync(ownerPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const stat = fstatSync(reader);
		if (!stat.isFile() || stat.dev !== owner.dev || stat.ino !== owner.ino || stat.uid !== process.getuid() || stat.nlink !== 1 || (stat.mode & 63) !== 0 || stat.size > 4096) throw refused();
		const value = JSON.parse(readFileSync(reader, "utf8"));
		if (!value || value.version !== 1 || !Number.isSafeInteger(value.pid) || value.pid < 1 || typeof value.token !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(value.token) || typeof value.acquiredAt !== "string" || value.acquiredAt.length > 128) throw refused();
	} catch {
		throw refused();
	} finally {
		closeSync(reader);
	}
}
function acquireCheckedNativeLock(path, root) {
	validateNativeLockPath(path, root);
	const lock = acquireProfileLock(path);
	const assertCurrent = lock.assertCurrent.bind(lock);
	const release = lock.release.bind(lock);
	let released = false, lost = false;
	const assertNativeHeld = () => {
		if (lost || released) throw refused();
		try {
			assertCurrent();
			validateNativeLockPath(path, root);
		} catch (error) {
			lost = true;
			throw error;
		}
	};
	lock.assertCurrent = assertNativeHeld;
	lock.release = () => {
		if (released) return;
		assertNativeHeld();
		try {
			release();
			released = true;
		} catch (error) {
			lost = true;
			throw error;
		}
	};
	return lock;
}
/** Call ONLY after acquiring the actual profile lock and BEFORE opening/migrating stores.
* This is a profile-format marker, never conversation truth or an execution grant.
* Unmarked means empty, not merely SQL-less. Unknown files and even empty legacy directories
* refuse: no auth/config/cache/trust/plugin/password/account state is implicitly adopted. */
function assertNativeProfile(paths) {
	checkDirectoryChain(paths.root, paths.root);
	const assertPrivateRoot = () => {
		const root = statIfPresent(paths.root);
		if (!root || !root.isDirectory() || root.uid !== process.getuid() || (root.mode & 63) !== 0) throw new Error("Native profile directory must be private; no store was opened");
	};
	if (statIfPresent(join(paths.root, "offline-migration.pending")) || statIfPresent(join(paths.root, "native-vault-conversion.pending"))) throw new Error("Offline migration is incomplete; no store was opened");
	const marker = join(paths.root, "native-profile.v1.json");
	let reader;
	try {
		reader = openSync(marker, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	} catch (error) {
		if (!absent$1(error)) throw new Error("Native profile identity is unreadable; no store was opened");
	}
	if (reader !== void 0) {
		try {
			const stat = fstatSync(reader);
			if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || stat.size > 4096 || (stat.mode & 63) !== 0) throw new Error("Native profile identity is invalid; no store was opened");
		} finally {
			closeSync(reader);
		}
		assertPrivateRoot();
		readNativeAdmission(paths.root);
		if (statIfPresent(join(paths.root, "chats.json"))) throw new Error("Legacy chat index present. Use a fresh profile for native v1; legacy files were not imported.");
		return;
	}
	if (readdirSync(paths.root).some((name) => name !== "core.lock")) throw new Error("Existing unmarked profile requires explicit migration. Use a fresh native profile; no store was opened");
	assertPrivateRoot();
	const writer = openSync(marker, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 384);
	try {
		writeFileSync(writer, identity);
		fsyncSync(writer);
	} finally {
		closeSync(writer);
	}
	const directory = openSync(paths.root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
	try {
		fsyncSync(directory);
	} finally {
		closeSync(directory);
	}
}
// ../../apps/desktop/scripts/password-auth.mjs
var COOKIE_AGE_MS = 864e5;
var FAILURE_WINDOW_MS = 3e5;
var MAX_FAILURES = 5;
var SCRYPT_OPTIONS = {
	N: 32768,
	r: 8,
	p: 1,
	maxmem: 67108864
};
function derive(password, salt) {
	return scryptSync(password, salt, 32, SCRYPT_OPTIONS);
}
var PasswordGate = class {
	#verifier;
	#sessions = /* @__PURE__ */ new Map();
	#failures = /* @__PURE__ */ new Map();
	constructor(verifier) {
		this.#verifier = verifier;
	}
	get enabled() {
		return Boolean(this.#verifier);
	}
	authenticate(password, address = "local") {
		if (!this.#verifier) return void 0;
		const now = Date.now();
		const attempts = (this.#failures.get(address) ?? []).filter((at) => now - at < FAILURE_WINDOW_MS);
		if (attempts.length >= MAX_FAILURES) {
			this.#failures.set(address, attempts);
			return;
		}
		if (!(typeof password === "string" && Buffer.byteLength(password) <= 1024 && timingSafeEqual(derive(password, Buffer.from(this.#verifier.salt, "hex")), Buffer.from(this.#verifier.hash, "hex")))) {
			attempts.push(now);
			this.#failures.set(address, attempts);
			return;
		}
		this.#failures.delete(address);
		for (const [key, expiresAt] of this.#sessions) if (expiresAt <= now) this.#sessions.delete(key);
		if (this.#sessions.size >= 100) this.#sessions.delete(this.#sessions.keys().next().value);
		const token = randomBytes(32).toString("base64url");
		this.#sessions.set(token, now + COOKIE_AGE_MS);
		return token;
	}
	authorized(token) {
		if (!this.#verifier) return true;
		if (!token || typeof token !== "string") return false;
		const expiry = this.#sessions.get(token);
		if (!expiry) return false;
		if (expiry > Date.now()) return true;
		this.#sessions.delete(token);
		return false;
	}
	/** Keep an upgraded connection within the lifetime of its original login. */
	protectSocket(token, socket, disconnect) {
		if (!this.enabled) return;
		let timer;
		const cleanup = () => {
			clearTimeout(timer);
			socket.off("data", check);
			socket.off("close", cleanup);
		};
		const check = () => {
			if (!this.authorized(token)) {
				cleanup();
				disconnect();
				return;
			}
			clearTimeout(timer);
			timer = setTimeout(check, Math.max(1, this.#sessions.get(token) - Date.now()));
			timer.unref();
		};
		socket.prependListener("data", check);
		socket.once("close", cleanup);
		check();
	}
};
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/util.js
function getEnumValues(entries) {
	const numericValues = Object.values(entries).filter((v) => typeof v === "number");
	return Object.entries(entries).filter(([k, _]) => numericValues.indexOf(+k) === -1).map(([_, v]) => v);
}
function joinValues(array, separator = "|") {
	return array.map((val) => stringifyPrimitive(val)).join(separator);
}
function jsonStringifyReplacer(_, value) {
	if (typeof value === "bigint") return value.toString();
	return value;
}
var Cached = class {
	constructor(getter) {
		this._getter = getter;
		this._value = void 0;
	}
	get value() {
		const getter = this._getter;
		if (getter !== void 0) {
			this._value = getter();
			this._getter = void 0;
		}
		return this._value;
	}
};
function cached(getter) {
	return new Cached(getter);
}
function nullish(input) {
	return input === null || input === void 0;
}
function cleanRegex(source) {
	const start = source.startsWith("^") ? 1 : 0;
	const end = source.endsWith("$") ? source.length - 1 : source.length;
	return source.slice(start, end);
}
function floatSafeRemainder(val, step) {
	const ratio = val / step;
	const roundedRatio = Math.round(ratio);
	const tolerance = 4 * Number.EPSILON * Math.max(Math.abs(ratio), 1);
	if (Math.abs(ratio - roundedRatio) < tolerance) return 0;
	return ratio - roundedRatio;
}
var EVALUATING = /* @__PURE__*/ Symbol("evaluating");
function defineLazy(object, key, getter) {
	let value = void 0;
	Object.defineProperty(object, key, {
		get() {
			if (value === EVALUATING) return;
			if (value === void 0) {
				value = EVALUATING;
				value = getter();
			}
			return value;
		},
		set(v) {
			Object.defineProperty(object, key, { value: v });
		},
		configurable: true
	});
}
function assignProp(target, prop, value) {
	Object.defineProperty(target, prop, {
		value,
		writable: true,
		enumerable: true,
		configurable: true
	});
}
/**
* Whichever object a def's `shape` currently answers from: the one the caller passed until the first read, the frozen copy after it.
*
* Its keys and descriptors read without invoking anything, which is what lets a discriminated union check its discriminator, and the cycle walk read a shape, without resolving a getter that references the schema being constructed. A def that answers `shape` from an accessor of its own has none.
*/
function rawShape(def) {
	const desc = Object.getOwnPropertyDescriptor(def, "shape");
	return desc?.get ? desc.get.raw : desc?.value;
}
function sourceShape(schema) {
	return rawShape(schema._zod.def) ?? schema._zod.def.shape;
}
function deferProp(target, key, getter) {
	Object.defineProperty(target, key, {
		get() {
			const value = getter();
			assignProp(this, key, value);
			return value;
		},
		enumerable: true,
		configurable: true
	});
}
function putProp(target, key, value) {
	if (key in target) assignProp(target, key, value);
	else target[key] = value;
}
/**
* Copies `keys` of `source`'s shape onto `target`, each value passed through `wrap`.
*
* A key the source has resolved is copied through now, so the derived shape states it outright and nothing has to resolve it to learn what it holds. A key the source still defers stays deferred, and reads back through the source's own `shape`, so it resolves once and both shapes get that one schema.
*/
function mirrorShape(target, source, keys, wrap) {
	const raw = sourceShape(source);
	for (const key of keys) {
		const desc = Object.getOwnPropertyDescriptor(raw, key);
		if (!desc.enumerable) continue;
		if (desc.get) deferProp(target, key, () => {
			const value = source._zod.def.shape[key];
			return wrap ? wrap(value, key) : value;
		});
		else putProp(target, key, wrap ? wrap(desc.value, key) : desc.value);
	}
}
function mirrorProps(target, source) {
	for (const key of Reflect.ownKeys(source)) {
		const desc = Object.getOwnPropertyDescriptor(source, key);
		if (!desc.enumerable) continue;
		if (desc.get) deferProp(target, key, () => source[key]);
		else putProp(target, key, desc.value);
	}
}
function mergeDefs(...defs) {
	const mergedDescriptors = {};
	for (const def of defs) {
		const descriptors = Object.getOwnPropertyDescriptors(def);
		Object.assign(mergedDescriptors, descriptors);
	}
	return Object.defineProperties({}, mergedDescriptors);
}
function esc(str) {
	return JSON.stringify(str);
}
function slugify(input) {
	return input.toLowerCase().trim().replace(/[^\w\s-]/g, "").replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "");
}
var captureStackTrace = "captureStackTrace" in Error ? Error.captureStackTrace : (..._args) => {};
function isObject(data) {
	return typeof data === "object" && data !== null && !Array.isArray(data);
}
var allowsEval = /* @__PURE__*/ cached(() => {
	if (globalConfig.jitless) return false;
	if (typeof navigator !== "undefined" && navigator?.userAgent?.includes("Cloudflare")) return false;
	try {
		new Function("");
		return true;
	} catch (_) {
		return false;
	}
});
function isPlainObject(o) {
	if (isObject(o) === false) return false;
	const ctor = o.constructor;
	if (ctor === void 0) return true;
	if (typeof ctor !== "function") return true;
	const prot = ctor.prototype;
	if (isObject(prot) === false) return false;
	if (Object.prototype.hasOwnProperty.call(prot, "isPrototypeOf") === false) return false;
	return true;
}
function shallowClone(o) {
	if (isPlainObject(o)) return { ...o };
	if (Array.isArray(o)) return [...o];
	if (o instanceof Map) return new Map(o);
	if (o instanceof Set) return new Set(o);
	return o;
}
var propertyKeyTypes = /* @__PURE__*/ new Set([
	"string",
	"number",
	"symbol"
]);
function escapeRegex(str) {
	return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function clone(inst, def, params) {
	const cl = new inst._zod.constr(def ?? inst._zod.def);
	if (!def || params?.parent) cl._zod.parent = inst;
	return cl;
}
function normalizeParams(_params) {
	const params = _params;
	if (!params) return {};
	if (typeof params === "string") return { error: () => params };
	if (params?.message !== void 0) {
		if (params?.error !== void 0) throw new Error("Cannot specify both `message` and `error` params");
		params.error = params.message;
	}
	delete params.message;
	if (typeof params.error === "string") return {
		...params,
		error: () => params.error
	};
	return params;
}
function stringifyPrimitive(value) {
	if (typeof value === "bigint") return value.toString() + "n";
	if (typeof value === "string") return `"${value}"`;
	return `${value}`;
}
function optionalKeys(shape) {
	return Object.keys(shape).filter((k) => {
		return shape[k]._zod.optin !== void 0 && shape[k]._zod.optout === "optional";
	});
}
var NUMBER_FORMAT_RANGES = /*@__PURE__*/ (() => ({
	safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
	int32: [-2147483648, 2147483647],
	uint32: [0, 4294967295],
	float32: [-34028234663852886e22, 34028234663852886e22],
	float64: [-Number.MAX_VALUE, Number.MAX_VALUE]
}))();
var BIGINT_FORMAT_RANGES = {
	int64: [/* @__PURE__*/ BigInt("-9223372036854775808"), /* @__PURE__*/ BigInt("9223372036854775807")],
	uint64: [/* @__PURE__*/ BigInt(0), /* @__PURE__*/ BigInt("18446744073709551615")]
};
function pick(schema, mask) {
	const currDef = schema._zod.def;
	const checks = currDef.checks;
	if (checks && checks.length > 0) throw new Error(".pick() cannot be used on object schemas containing refinements");
	const newShape = {};
	mirrorShape(newShape, schema, maskedKeys(schema, mask));
	return clone(schema, mergeDefs(currDef, {
		shape: newShape,
		checks: []
	}));
}
function maskedKeys(schema, mask) {
	const raw = sourceShape(schema);
	const keys = [];
	for (const key of Reflect.ownKeys(mask)) {
		if (!Object.getOwnPropertyDescriptor(raw, key)?.enumerable) throw new Error(`Unrecognized key: "${String(key)}"`);
		if (mask[key]) keys.push(key);
	}
	return keys;
}
function omit(schema, mask) {
	const currDef = schema._zod.def;
	const checks = currDef.checks;
	if (checks && checks.length > 0) throw new Error(".omit() cannot be used on object schemas containing refinements");
	const omitted = new Set(maskedKeys(schema, mask));
	const newShape = {};
	mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)).filter((key) => !omitted.has(key)));
	return clone(schema, mergeDefs(currDef, {
		shape: newShape,
		checks: []
	}));
}
function extend(schema, shape) {
	if (!isPlainObject(shape)) throw new Error("Invalid input to extend: expected a plain object");
	const checks = schema._zod.def.checks;
	if (checks && checks.length > 0) {
		const existingShape = sourceShape(schema);
		for (const key of Reflect.ownKeys(shape)) if (Object.getOwnPropertyDescriptor(existingShape, key) !== void 0) throw new Error("Cannot overwrite keys on object schemas containing refinements. Use `.safeExtend()` instead.");
	}
	return clone(schema, mergeDefs(schema._zod.def, { shape: extended(schema, shape) }));
}
function extended(schema, shape) {
	const newShape = {};
	mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)));
	mirrorProps(newShape, shape);
	return newShape;
}
function safeExtend(schema, shape) {
	if (!isPlainObject(shape)) throw new Error("Invalid input to safeExtend: expected a plain object");
	return clone(schema, mergeDefs(schema._zod.def, { shape: extended(schema, shape) }));
}
function merge(a, b) {
	if (!b?._zod?.def) throw new Error("Invalid input to merge: expected an object schema. To merge a plain shape, use `.extend()`.");
	if (a._zod.def.checks?.length) throw new Error(".merge() cannot be used on object schemas containing refinements. Use .safeExtend() instead.");
	const newShape = {};
	mirrorShape(newShape, a, Reflect.ownKeys(sourceShape(a)));
	mirrorShape(newShape, b, Reflect.ownKeys(sourceShape(b)));
	return clone(a, mergeDefs(a._zod.def, {
		shape: newShape,
		get catchall() {
			return b._zod.def.catchall;
		},
		checks: b._zod.def.checks ?? []
	}));
}
function partial(Class, schema, mask, name = "partial") {
	const checks = schema._zod.def.checks;
	if (checks && checks.length > 0) throw new Error(`.${name}() cannot be used on object schemas containing refinements`);
	const selected = mask ? new Set(maskedKeys(schema, mask)) : void 0;
	const newShape = {};
	mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)), Class && ((value, key) => selected && !selected.has(key) ? value : new Class({
		type: "optional",
		innerType: value
	})));
	return clone(schema, mergeDefs(schema._zod.def, {
		shape: newShape,
		checks: []
	}));
}
function required(Class, schema, mask) {
	const selected = mask ? new Set(maskedKeys(schema, mask)) : void 0;
	const newShape = {};
	mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)), (value, key) => selected && !selected.has(key) ? value : new Class({
		type: "nonoptional",
		innerType: value
	}));
	return clone(schema, mergeDefs(schema._zod.def, { shape: newShape }));
}
function aborted(x, startIndex = 0) {
	if (x.aborted === true) return true;
	for (let i = startIndex; i < x.issues.length; i++) if (x.issues[i]?.continue !== true) return true;
	return false;
}
function explicitlyAborted(x, startIndex = 0) {
	if (x.aborted === true) return true;
	for (let i = startIndex; i < x.issues.length; i++) if (x.issues[i]?.continue === false) return true;
	return false;
}
function prefixIssues(path, issues) {
	return issues.map((iss) => {
		var _a;
		(_a = iss).path ?? (_a.path = []);
		iss.path.unshift(path);
		return iss;
	});
}
function unwrapMessage(message) {
	return typeof message === "string" ? message : message?.message;
}
/** The leading size checks of `defChecks` that set an upper bound, each paired with it. */
function sizeCaps(defChecks) {
	const caps = [];
	for (const ch of defChecks ?? []) {
		const d = ch._zod.def;
		if (!/_(length|size)$|_equals$/.test(d.check)) break;
		const max = d.maximum ?? d.length ?? d.size;
		if (max >= 0) caps.push([max, ch]);
	}
	return caps;
}
function attachSchema(issues, start, inst) {
	var _a;
	for (let i = start; i < issues.length; i++) (_a = issues[i]).schema ?? (_a.schema = inst);
}
function finalizeIssue(iss, ctx, config) {
	var _a;
	const traits = iss.inst?._zod?.traits;
	if (traits?.has("$ZodType")) {
		if (traits.has("$ZodCheck")) (_a = iss).schema ?? (_a.schema = iss.inst);
		else iss.schema = iss.inst;
	}
	const schemaError = iss.schema !== iss.inst ? iss.schema?._zod.def?.error : void 0;
	const message = iss.message ? iss.message : unwrapMessage(iss.inst?._zod.def?.error?.(iss)) ?? unwrapMessage(schemaError?.(iss)) ?? unwrapMessage(ctx?.error?.(iss)) ?? unwrapMessage(config.customError?.(iss)) ?? unwrapMessage(config.localeError?.(iss)) ?? "Invalid input";
	const full = {};
	for (const k of Object.keys(iss)) {
		if (k === "inst" || k === "schema" || k === "continue" || k === "input" || k === "__proto__") continue;
		full[k] = iss[k];
	}
	full.path ?? (full.path = []);
	full.message = message;
	if (ctx?.reportInput) full.input = iss.input;
	return full;
}
var highSurrogate = /[\uD800-\uDBFF]/;
function codePointLength(str) {
	const units = str.length;
	if (!highSurrogate.test(str)) return units;
	let count = units;
	for (let i = 0; i < units - 1; i++) if ((str.charCodeAt(i) & 64512) === 55296 && (str.charCodeAt(i + 1) & 64512) === 56320) {
		count--;
		i++;
	}
	return count;
}
function getLengthableOrigin(input) {
	if (Array.isArray(input)) return "array";
	if (typeof input === "string") return "string";
	return "unknown";
}
function parsedType(data) {
	const t = typeof data;
	switch (t) {
		case "number": return Number.isNaN(data) ? "nan" : "number";
		case "object": {
			if (data === null) return "null";
			if (Array.isArray(data)) return "array";
			const obj = data;
			if (obj && Object.getPrototypeOf(obj) !== Object.prototype && "constructor" in obj && obj.constructor) return obj.constructor.name;
		}
	}
	return t;
}
function issue(...args) {
	const [iss, input, inst] = args;
	if (typeof iss === "string") return {
		message: iss,
		code: "custom",
		input,
		inst
	};
	return { ...iss };
}
/**
* Installs a trait's members on its prototype. Each value builds that member for the instance on first read; the built value shadows the accessor as an own property, so a detached `const { parse } = schema` keeps working.
*
* Call this from a `proto` initializer, which runs once per prototype — never per instance.
*/
function members(proto, table) {
	for (const key in table) {
		const desc = Object.getOwnPropertyDescriptor(table, key);
		if (desc.get) Object.defineProperty(proto, key, {
			...desc,
			enumerable: false
		});
		else defineBound(proto, key, desc.value);
	}
}
/** Shadows a prototype member with an own value, so a getter that builds from the instance runs once. */
function own(inst, key, value, enumerable = true) {
	Object.defineProperty(inst, key, {
		configurable: true,
		writable: true,
		enumerable,
		value
	});
	return value;
}
/** Like {@link own}, for a member that was never an own data property and has to stay out of `Object.keys`. */
function hide(inst, key, value) {
	return own(inst, key, value, false);
}
/** Adds members a table derives from the instance: each builds on first read and shadows as own data, and assignment shadows the same way, as when these were own properties. */
/* @__NO_SIDE_EFFECTS__ */
function derived(computes, table) {
	for (const key in computes) {
		const compute = computes[key];
		Object.defineProperty(table, key, {
			configurable: true,
			enumerable: true,
			get() {
				return own(this, key, compute(this));
			},
			set(value) {
				own(this, key, value);
			}
		});
	}
	return table;
}
function defineBound(proto, key, fn) {
	Object.defineProperty(proto, key, {
		configurable: true,
		get() {
			return this == null ? fn : own(this, key, fn.bind(this));
		},
		set(value) {
			own(this, key, value);
		}
	});
}
/** Returns the prototype to install on, or `undefined` if this group is already installed on it. */
function claim(inst, sentinel) {
	const proto = Object.getPrototypeOf(inst);
	return sentinel in proto ? void 0 : proto;
}
var installing;
var broke = false;
var breaker = {
	configurable: true,
	get() {
		broke = true;
	}
};
/**
* Installs a lazily-derived internal on the `_zod` prototype of `inst`'s
* constructor, computed from the internals object itself and cached there on
* first read. One accessor per constructor rather than one per instance.
*/
function defineLazyInternal(inst, key, compute) {
	const proto = Object.getPrototypeOf(inst._zod);
	if (key in proto && installing !== inst._zod) {
		installing = void 0;
		return;
	}
	installing = inst._zod;
	Object.defineProperty(proto, key, {
		configurable: true,
		get() {
			Object.defineProperty(this, key, breaker);
			const outer = broke;
			broke = false;
			try {
				const value = compute(this);
				if (broke) delete this[key];
				else Object.defineProperty(this, key, {
					configurable: true,
					writable: true,
					value
				});
				broke = broke || outer;
				return value;
			} catch (err) {
				delete this[key];
				broke = broke || outer;
				throw err;
			}
		},
		set(value) {
			Object.defineProperty(this, key, {
				configurable: true,
				writable: true,
				value
			});
		}
	});
}
/**
* Installs `key` on `inst`'s prototype, computed by `make` on first read and cached there as an own
* data property. One accessor per constructor rather than one per instance, because an own accessor
* puts every instance after the first into v8 dictionary mode. The key doubles as the sentinel.
*/
function installLazyProp(inst, key, make, enumerable) {
	const proto = claim(inst, key);
	if (!proto) return;
	Object.defineProperty(proto, key, {
		configurable: true,
		get() {
			const desc = {
				configurable: true,
				writable: true,
				enumerable,
				value: void 0
			};
			Object.defineProperty(this, key, desc);
			desc.value = make(this);
			Object.defineProperty(this, key, desc);
			return desc.value;
		},
		set(value) {
			Object.defineProperty(this, key, {
				configurable: true,
				writable: true,
				enumerable,
				value
			});
		}
	});
}
/** Marks the thunk `_catch` synthesises for a constant catch value. `Function.length` cannot tell that thunk from a user callback — rest and defaulted parameters both report arity 0 — and a user callback reads `ctx.error`, whose issues only finalize correctly against the caller's per-parse error map. Provenance can say what arity cannot. A plain string key rather than `Symbol.for`, whose call at module scope no bundler can prove pure — the same shape that anchored `urlCanParse` into every build. */
var CONSTANT_CATCH = "~constantCatch";
/** Wraps a constant catch value in a thunk tagged with {@link CONSTANT_CATCH}. */
function constantCatch(value) {
	const fn = () => value;
	fn[CONSTANT_CATCH] = true;
	return fn;
}
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/core.js
var _a$1;
var _zodDesc = {
	value: void 0,
	enumerable: false
};
var _E = "captureStackTrace" in Error ? Error : null;
function newError(Definition) {
	const E = _E;
	if (E) {
		const saved = E.stackTraceLimit;
		if (typeof saved === "number") {
			try {
				E.stackTraceLimit = 0;
			} catch {
				_E = null;
				return new Definition();
			}
			try {
				return new Definition();
			} finally {
				E.stackTraceLimit = saved;
			}
		}
	}
	return new Definition();
}
/* @__NO_SIDE_EFFECTS__ */
function $constructor(name, initializer, proto, params) {
	const zodProto = {};
	function Internals(def) {
		this.def = def;
		this.constr = _;
		this.traits = /* @__PURE__ */ new Set();
	}
	Internals.prototype = zodProto;
	const protoMembers = proto;
	const initialized = protoMembers && /* @__PURE__ */ new WeakSet();
	function init(inst, def) {
		if (!inst._zod) {
			_zodDesc.value = new Internals(def);
			try {
				Object.defineProperty(inst, "_zod", _zodDesc);
			} finally {
				_zodDesc.value = void 0;
			}
		} else if (inst._zod.traits.has(name)) return;
		inst._zod.traits.add(name);
		initializer(inst, def);
		if (initialized) {
			const own = Object.getPrototypeOf(inst);
			const ctorProto = inst._zod.constr.prototype;
			let up = own;
			while (up && up !== ctorProto) up = Object.getPrototypeOf(up);
			const target = up ?? own;
			if (!initialized.has(target)) {
				initialized.add(target);
				members(target, protoMembers);
			}
		}
		const proto = _.prototype;
		for (const k in proto) {
			if (!Object.prototype.hasOwnProperty.call(proto, k)) continue;
			if (!(k in inst)) inst[k] = proto[k].bind(inst);
		}
	}
	const Parent = params?.Parent ?? Object;
	class Definition extends Parent {}
	Object.defineProperty(Definition, "name", { value: name });
	function _(def) {
		const inst = params?.Parent ? newError(Definition) : this;
		init(inst, def);
		const deferred = inst._zod.deferred;
		if (deferred) {
			for (const fn of deferred) fn();
			inst._zod.deferred = void 0;
		}
		const pp = globalThis.__zod_globalConfig?.postProcessor;
		if (pp) pp(inst);
		return inst;
	}
	Object.defineProperty(_, "init", { value: init });
	Object.defineProperty(_, Symbol.hasInstance, { value: (inst) => {
		if (params?.Parent && inst instanceof params.Parent) return true;
		return inst?._zod?.traits?.has(name);
	} });
	Object.defineProperty(_, "name", { value: name });
	return _;
}
var $ZodAsyncError = class extends Error {
	constructor() {
		super(`Encountered Promise during synchronous parse. Use .parseAsync() instead.`);
	}
};
var $ZodEncodeError = class extends Error {
	constructor(name) {
		super(`Encountered unidirectional transform during encode: ${name}`);
		this.name = "ZodEncodeError";
	}
};
(_a$1 = globalThis).__zod_globalConfig ?? (_a$1.__zod_globalConfig = {});
var globalConfig = globalThis.__zod_globalConfig;
function config(newConfig) {
	if (newConfig) Object.assign(globalConfig, newConfig);
	return globalConfig;
}
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/errors.js
function _getMessage() {
	const internals = this._zod;
	internals.message ?? (internals.message = JSON.stringify(internals.def, jsonStringifyReplacer, 2));
	return internals.message;
}
function _setMessage(value) {
	this._zod.message = value;
}
var _messageDesc = {
	get: _getMessage,
	set: _setMessage,
	enumerable: true,
	configurable: true
};
var _issuesDesc = {
	value: void 0,
	enumerable: false
};
var _installedToString = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]);
var initializer$1 = (inst, def) => {
	inst.name = "$ZodError";
	_issuesDesc.value = def;
	Object.defineProperty(inst, "issues", _issuesDesc);
	_issuesDesc.value = void 0;
	Object.defineProperty(inst, "message", _messageDesc);
	const proto = Object.getPrototypeOf(inst);
	if (!_installedToString.has(proto)) {
		_installedToString.add(proto);
		Object.defineProperty(proto, "toString", {
			configurable: true,
			enumerable: false,
			get() {
				const value = () => this.message;
				Object.defineProperty(this, "toString", {
					value,
					configurable: true,
					writable: true
				});
				return value;
			},
			set(value) {
				Object.defineProperty(this, "toString", {
					value,
					configurable: true,
					writable: true
				});
			}
		});
	}
};
var $ZodError = /* @__PURE__ */ $constructor("$ZodError", initializer$1);
/** Get-or-create `obj[key]` as an own data property. A path segment naming an inherited member
* ("toString", "constructor") would otherwise read through to the prototype, and assigning
* "__proto__" would hit the setter instead of creating a key. */
function node(obj, key, make) {
	if (!Object.prototype.hasOwnProperty.call(obj, key)) {
		if (key === "__proto__") Object.defineProperty(obj, key, {
			value: make(),
			writable: true,
			enumerable: true,
			configurable: true
		});
		else obj[key] = make();
	}
	return obj[key];
}
function flattenError(error, mapper = (issue) => issue.message) {
	const fieldErrors = {};
	const formErrors = [];
	for (const sub of error.issues) if (sub.path.length > 0) node(fieldErrors, sub.path[0], () => []).push(mapper(sub));
	else formErrors.push(mapper(sub));
	return {
		formErrors,
		fieldErrors
	};
}
function formatError(error, mapper = (issue) => issue.message) {
	const fieldErrors = { _errors: [] };
	const processError = (error, path = []) => {
		for (const issue of error.issues) if (issue.code === "invalid_union" && issue.errors.length) issue.errors.map((issues) => processError({ issues }, [...path, ...issue.path]));
		else if (issue.code === "invalid_key") processError({ issues: issue.issues }, [...path, ...issue.path]);
		else if (issue.code === "invalid_element") processError({ issues: issue.issues }, [...path, ...issue.path]);
		else {
			const fullpath = [...path, ...issue.path];
			if (fullpath.length === 0) fieldErrors._errors.push(mapper(issue));
			else {
				let curr = fieldErrors;
				let i = 0;
				while (i < fullpath.length) {
					const el = fullpath[i];
					const terminal = i === fullpath.length - 1;
					if (el === "_errors") {
						if (terminal) curr._errors.push(mapper(issue));
						i++;
						continue;
					}
					if (!Object.prototype.hasOwnProperty.call(curr, el)) Object.defineProperty(curr, el, {
						value: { _errors: [] },
						enumerable: true,
						writable: true,
						configurable: true
					});
					const node = curr[el];
					if (terminal) node._errors.push(mapper(issue));
					curr = node;
					i++;
				}
			}
		}
	};
	processError(error);
	return fieldErrors;
}
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/parse.js
function finalizeParams(callee, params) {
	return {
		callee: params?.callee ?? callee,
		Err: params?.Err
	};
}
var _parse = (_Err) => {
	const fn = (schema, value, _ctx, _params) => {
		const ctx = _ctx ? {
			..._ctx,
			async: false
		} : { async: false };
		const result = schema._zod.run({
			value,
			issues: []
		}, ctx);
		if (result instanceof Promise) throw new $ZodAsyncError();
		if (result.issues.length) {
			const e = new ((_params?.Err) ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
			captureStackTrace(e, _params?.callee ?? fn);
			throw e;
		}
		return result.value;
	};
	return fn;
};
var _parseAsync = (_Err) => {
	const fn = async (schema, value, _ctx, params) => {
		const ctx = _ctx ? {
			..._ctx,
			async: true
		} : { async: true };
		let result = schema._zod.run({
			value,
			issues: []
		}, ctx);
		if (result instanceof Promise) result = await result;
		if (result.issues.length) {
			const e = new ((params?.Err) ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
			captureStackTrace(e, params?.callee ?? fn);
			throw e;
		}
		return result.value;
	};
	return fn;
};
var _safeParse = (_Err) => (schema, value, _ctx) => {
	const ctx = _ctx ? {
		..._ctx,
		async: false
	} : { async: false };
	const result = schema._zod.run({
		value,
		issues: []
	}, ctx);
	if (result instanceof Promise) throw new $ZodAsyncError();
	return result.issues.length ? failure(_Err, result.issues, ctx) : {
		success: true,
		data: result.value
	};
};
function failure(Err, issues, ctx) {
	let error;
	return {
		success: false,
		get error() {
			if (!error) {
				error = new Err(issues.map((iss) => finalizeIssue(iss, ctx, config())));
				issues = void 0;
				ctx = void 0;
			}
			return error;
		},
		set error(e) {
			error = e;
			issues = void 0;
			ctx = void 0;
		}
	};
}
var _safeParseAsync = (_Err) => async (schema, value, _ctx) => {
	const ctx = _ctx ? {
		..._ctx,
		async: true
	} : { async: true };
	let result = schema._zod.run({
		value,
		issues: []
	}, ctx);
	if (result instanceof Promise) result = await result;
	return result.issues.length ? failure(_Err, result.issues, ctx) : {
		success: true,
		data: result.value
	};
};
var COMPILE_INVALID = /* @__PURE__ */ Symbol.for("zod.compile.invalid");
var COMPILE_FALLBACK = /* @__PURE__ */ Symbol.for("zod.compile.fallback");
var validate = ((schema, value, _ctx) => {
	const validator = schema._zod.bag.validator;
	if (validator !== void 0) {
		if (validator(value) !== COMPILE_INVALID) return true;
		if (validator.definite === true && _ctx === void 0) return false;
	}
	return validateFallback(schema, value, _ctx);
});
function validateFallback(schema, value, _ctx) {
	const ctx = _ctx ? {
		..._ctx,
		async: false,
		abortEarly: true
	} : {
		async: false,
		abortEarly: true
	};
	const fallbackRun = schema._zod.bag.fallbackRun;
	let result;
	if (fallbackRun) {
		ctx[COMPILE_FALLBACK] = true;
		result = fallbackRun({
			value,
			issues: []
		}, ctx);
	} else result = schema._zod.run({
		value,
		issues: []
	}, ctx);
	if (result instanceof Promise) throw new $ZodAsyncError();
	return result.issues.length === 0;
}
var validateAsync$1 = async (schema, value, _ctx) => {
	const ctx = _ctx ? {
		..._ctx,
		async: true,
		abortEarly: true
	} : {
		async: true,
		abortEarly: true
	};
	let result = schema._zod.run({
		value,
		issues: []
	}, ctx);
	if (result instanceof Promise) result = await result;
	return result.issues.length === 0;
};
var _encode = (_Err) => {
	const parse = _parse(_Err);
	const fn = (schema, value, _ctx, _params) => {
		const ctx = _ctx ? {
			..._ctx,
			direction: "backward"
		} : { direction: "backward" };
		return parse(schema, value, ctx, finalizeParams(fn, _params));
	};
	return fn;
};
var _decode = (_Err) => {
	const parse = _parse(_Err);
	const fn = (schema, value, _ctx, _params) => {
		return parse(schema, value, _ctx, finalizeParams(fn, _params));
	};
	return fn;
};
var _encodeAsync = (_Err) => {
	const parseAsync = _parseAsync(_Err);
	const fn = async (schema, value, _ctx, _params) => {
		const ctx = _ctx ? {
			..._ctx,
			direction: "backward"
		} : { direction: "backward" };
		return await parseAsync(schema, value, ctx, finalizeParams(fn, _params));
	};
	return fn;
};
var _decodeAsync = (_Err) => {
	const parseAsync = _parseAsync(_Err);
	const fn = async (schema, value, _ctx, _params) => {
		return await parseAsync(schema, value, _ctx, finalizeParams(fn, _params));
	};
	return fn;
};
var _safeEncode = (_Err) => (schema, value, _ctx) => {
	const ctx = _ctx ? {
		..._ctx,
		direction: "backward"
	} : { direction: "backward" };
	return _safeParse(_Err)(schema, value, ctx);
};
var _safeDecode = (_Err) => (schema, value, _ctx) => {
	return _safeParse(_Err)(schema, value, _ctx);
};
var _safeEncodeAsync = (_Err) => async (schema, value, _ctx) => {
	const ctx = _ctx ? {
		..._ctx,
		direction: "backward"
	} : { direction: "backward" };
	return _safeParseAsync(_Err)(schema, value, ctx);
};
var _safeDecodeAsync = (_Err) => async (schema, value, _ctx) => {
	return _safeParseAsync(_Err)(schema, value, _ctx);
};
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/regexes.js
/**
* @deprecated CUID v1 is deprecated by its authors due to information leakage
* (timestamps embedded in the id). Use {@link cuid2} instead.
* See https://github.com/paralleldrive/cuid.
*/
var cuid = /^[cC][0-9a-z]{6,}$/;
var cuid2 = /^[0-9a-z]+$/;
var ulid = /^[0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25}$/;
var xid = /^[0-9a-vA-V]{20}$/;
var ksuid = /^[A-Za-z0-9]{27}$/;
var nanoid = /^[a-zA-Z0-9_-]{21}$/;
function nanoidOfLength(length) {
	return new RegExp(`^[a-zA-Z0-9_-]{${length}}$`);
}
/** ISO 8601-1 duration regex. Does not support the 8601-2 extensions like negative durations or fractional/negative components. */
var duration$1 = /^P(?:(\d+W)|(?!.*W)(?=\d|T\d)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+([.,]\d+)?S)?)?)$/;
/** A regex for any UUID-like identifier: 8-4-4-4-12 hex pattern */
var guid = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
/** Returns a regex for validating an RFC 9562/4122 UUID.
*
* @param version Optionally specify a version 1-8. If no version is specified, all versions are supported. */
var uuid$3 = (version) => {
	if (!version) return /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
	return new RegExp(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-${version}[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$`);
};
/** Practical email validation */
var email = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
var _emoji$1 = `^(?=[\\s\\S]*[\\p{Extended_Pictographic}\\p{Regional_Indicator}\\u20E3])[\\p{Extended_Pictographic}\\p{Emoji_Component}]+$`;
function emoji() {
	return new RegExp(_emoji$1, "u");
}
var ipv4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
var ipv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$/;
var cidrv4 = /^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/([0-9]|[1-2][0-9]|3[0-2])$/;
var cidrv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
var base64 = /^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$/;
var base64url = /^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-]{2,3})?$/;
var httpProtocol = /^https?$/;
var e164 = /^\+[1-9]\d{6,14}$/;
var dateSource = `(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))`;
/** Anchors a pattern source. The interpolation lives here rather than at the call site because
* esbuild will not drop a `@__PURE__` call whose own argument interpolates a variable, but it
* will drop `anchor(dateSource)`. Keeping it inline pinned `date` into every bundle. */
function anchor(source) {
	return new RegExp(`^${source}$`);
}
var date = /*@__PURE__*/ anchor(dateSource);
function timeSource(args) {
	const hhmm = `(?:[01]\\d|2[0-3]):[0-5]\\d`;
	return typeof args.precision === "number" ? args.precision === -1 ? `${hhmm}` : args.precision === 0 ? `${hhmm}:[0-5]\\d` : `${hhmm}:[0-5]\\d\\.\\d{${args.precision}}` : args.seconds ? `${hhmm}:[0-5]\\d(?:\\.\\d+)?` : `${hhmm}(?::[0-5]\\d(?:\\.\\d+)?)?`;
}
function time(args) {
	return new RegExp(`^${timeSource(args)}$`);
}
function datetime(args) {
	const opts = ["Z"];
	if (args.offset) opts.push(`([+-](?:[01]\\d|2[0-3]):[0-5]\\d)`);
	const qualified = `${timeSource({
		precision: args.precision,
		seconds: true
	})}(?:${opts.join("|")})`;
	const timeRegex = args.local ? `${qualified}|${timeSource({ precision: args.precision })}` : qualified;
	return new RegExp(`^${dateSource}T(?:${timeRegex})$`);
}
var anyString = /^[\s\S]{0,}$/;
var integer$1 = /^-?\d+$/;
var number$1 = /^-?\d+(?:\.\d+)?$/;
var boolean$1 = /^(?:true|false)$/i;
var _null$2 = /^null$/i;
var lowercase = /^[^A-Z]*$/;
var uppercase = /^[^a-z]*$/;
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/checks.js
var $ZodCheck = /*@__PURE__*/ $constructor("$ZodCheck", (inst, def) => {
	var _a;
	inst._zod ?? (inst._zod = {});
	inst._zod.def = def;
	(_a = inst._zod).onattach ?? (_a.onattach = []);
});
/** Default `when` for length-based checks: run only on non-nullish values with a `length`. */
var _whenHasLength = (payload) => {
	const val = payload.value;
	return !nullish(val) && val.length !== void 0;
};
var numericOriginMap = {
	number: "number",
	bigint: "bigint",
	object: "date"
};
var $ZodCheckLessThan = /*@__PURE__*/ $constructor("$ZodCheckLessThan", (inst, def) => {
	$ZodCheck.init(inst, def);
	const origin = numericOriginMap[typeof def.value];
	inst._zod.check = (payload) => {
		if (def.inclusive ? payload.value <= def.value : payload.value < def.value) return;
		payload.issues.push({
			origin: numericOriginMap[typeof payload.value] ?? origin,
			code: "too_big",
			maximum: typeof def.value === "object" ? def.value.getTime() : def.value,
			input: payload.value,
			inclusive: def.inclusive,
			inst,
			continue: !def.abort
		});
	};
});
var $ZodCheckGreaterThan = /*@__PURE__*/ $constructor("$ZodCheckGreaterThan", (inst, def) => {
	$ZodCheck.init(inst, def);
	const origin = numericOriginMap[typeof def.value];
	inst._zod.check = (payload) => {
		if (def.inclusive ? payload.value >= def.value : payload.value > def.value) return;
		payload.issues.push({
			origin: numericOriginMap[typeof payload.value] ?? origin,
			code: "too_small",
			minimum: typeof def.value === "object" ? def.value.getTime() : def.value,
			input: payload.value,
			inclusive: def.inclusive,
			inst,
			continue: !def.abort
		});
	};
});
var $ZodCheckMultipleOf = /*@__PURE__*/ $constructor("$ZodCheckMultipleOf", (inst, def) => {
	$ZodCheck.init(inst, def);
	inst._zod.check = (payload) => {
		if (typeof payload.value !== typeof def.value) throw new Error("Cannot mix number and bigint in multiple_of check.");
		if (typeof payload.value === "bigint" ? def.value !== BigInt(0) && payload.value % def.value === BigInt(0) : floatSafeRemainder(payload.value, def.value) === 0) return;
		payload.issues.push({
			origin: typeof payload.value,
			code: "not_multiple_of",
			divisor: def.value,
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
var $ZodCheckNumberFormat = /*@__PURE__*/ $constructor("$ZodCheckNumberFormat", (inst, def) => {
	$ZodCheck.init(inst, def);
	def.format = def.format || "float64";
	const isInt = def.format?.includes("int");
	const origin = isInt ? "int" : "number";
	const [minimum, maximum] = NUMBER_FORMAT_RANGES[def.format];
	inst._zod.check = (payload) => {
		const input = payload.value;
		if (isInt) {
			if (!Number.isInteger(input)) {
				payload.issues.push({
					expected: origin,
					format: def.format,
					code: "invalid_type",
					continue: false,
					input,
					inst
				});
				return;
			}
			if (!Number.isSafeInteger(input)) {
				if (input > 0) payload.issues.push({
					input,
					code: "too_big",
					maximum: Number.MAX_SAFE_INTEGER,
					note: "Integers must be within the safe integer range.",
					inst,
					origin,
					inclusive: true,
					continue: !def.abort
				});
				else payload.issues.push({
					input,
					code: "too_small",
					minimum: Number.MIN_SAFE_INTEGER,
					note: "Integers must be within the safe integer range.",
					inst,
					origin,
					inclusive: true,
					continue: !def.abort
				});
				return;
			}
		}
		if (input < minimum) payload.issues.push({
			origin: "number",
			input,
			code: "too_small",
			minimum,
			inclusive: true,
			inst,
			continue: !def.abort
		});
		if (input > maximum) payload.issues.push({
			origin: "number",
			input,
			code: "too_big",
			maximum,
			inclusive: true,
			inst,
			continue: !def.abort
		});
	};
});
var $ZodCheckMaxLength = /*@__PURE__*/ $constructor("$ZodCheckMaxLength", (inst, def) => {
	var _a;
	$ZodCheck.init(inst, def);
	(_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
	inst._zod.check = (payload) => {
		const input = payload.value;
		const units = input.length;
		if ((typeof input === "string" && units > def.maximum ? codePointLength(input) : units) <= def.maximum) return;
		const origin = getLengthableOrigin(input);
		payload.issues.push({
			origin,
			code: "too_big",
			maximum: def.maximum,
			inclusive: true,
			input,
			inst,
			continue: !def.abort
		});
	};
});
var $ZodCheckMinLength = /*@__PURE__*/ $constructor("$ZodCheckMinLength", (inst, def) => {
	var _a;
	$ZodCheck.init(inst, def);
	(_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
	inst._zod.check = (payload) => {
		const input = payload.value;
		const units = input.length;
		if ((typeof input === "string" && units >= def.minimum && units < def.minimum * 2 ? codePointLength(input) : units) >= def.minimum) return;
		const origin = getLengthableOrigin(input);
		payload.issues.push({
			origin,
			code: "too_small",
			minimum: def.minimum,
			inclusive: true,
			input,
			inst,
			continue: !def.abort
		});
	};
});
var $ZodCheckLengthEquals = /*@__PURE__*/ $constructor("$ZodCheckLengthEquals", (inst, def) => {
	var _a;
	$ZodCheck.init(inst, def);
	(_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
	inst._zod.check = (payload) => {
		const input = payload.value;
		const units = input.length;
		const length = typeof input === "string" && units >= def.length && units <= def.length * 2 ? codePointLength(input) : units;
		if (length === def.length) return;
		const origin = getLengthableOrigin(input);
		const tooBig = length > def.length;
		payload.issues.push({
			origin,
			...tooBig ? {
				code: "too_big",
				maximum: def.length
			} : {
				code: "too_small",
				minimum: def.length
			},
			inclusive: true,
			exact: true,
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
var $ZodCheckStringFormat = /*@__PURE__*/ $constructor("$ZodCheckStringFormat", (inst, def) => {
	var _a, _b;
	$ZodCheck.init(inst, def);
	if (def.pattern) (_a = inst._zod).check ?? (_a.check = (payload) => {
		def.pattern.lastIndex = 0;
		if (def.pattern.test(payload.value)) return;
		payload.issues.push({
			origin: "string",
			code: "invalid_format",
			format: def.format,
			input: payload.value,
			...def.pattern ? { pattern: def.pattern.toString() } : {},
			inst,
			continue: !def.abort
		});
	});
	else (_b = inst._zod).check ?? (_b.check = () => {});
});
var $ZodCheckRegex = /*@__PURE__*/ $constructor("$ZodCheckRegex", (inst, def) => {
	$ZodCheckStringFormat.init(inst, def);
	inst._zod.check = (payload) => {
		def.pattern.lastIndex = 0;
		if (def.pattern.test(payload.value)) return;
		payload.issues.push({
			origin: "string",
			code: "invalid_format",
			format: "regex",
			input: payload.value,
			pattern: def.pattern.toString(),
			inst,
			continue: !def.abort
		});
	};
});
var $ZodCheckLowerCase = /*@__PURE__*/ $constructor("$ZodCheckLowerCase", (inst, def) => {
	def.pattern ?? (def.pattern = lowercase);
	$ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckUpperCase = /*@__PURE__*/ $constructor("$ZodCheckUpperCase", (inst, def) => {
	def.pattern ?? (def.pattern = uppercase);
	$ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckIncludes = /*@__PURE__*/ $constructor("$ZodCheckIncludes", (inst, def) => {
	$ZodCheck.init(inst, def);
	const escapedRegex = escapeRegex(def.includes);
	def.pattern = new RegExp(typeof def.position === "number" ? `^.{${def.position},}${escapedRegex}` : escapedRegex);
	inst._zod.check = (payload) => {
		if (payload.value.includes(def.includes, def.position)) return;
		payload.issues.push({
			origin: "string",
			code: "invalid_format",
			format: "includes",
			includes: def.includes,
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
var $ZodCheckStartsWith = /*@__PURE__*/ $constructor("$ZodCheckStartsWith", (inst, def) => {
	$ZodCheck.init(inst, def);
	const pattern = new RegExp(`^${escapeRegex(def.prefix)}.*`);
	def.pattern ?? (def.pattern = pattern);
	inst._zod.check = (payload) => {
		if (payload.value.startsWith(def.prefix)) return;
		payload.issues.push({
			origin: "string",
			code: "invalid_format",
			format: "starts_with",
			prefix: def.prefix,
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
var $ZodCheckEndsWith = /*@__PURE__*/ $constructor("$ZodCheckEndsWith", (inst, def) => {
	$ZodCheck.init(inst, def);
	const pattern = new RegExp(`.*${escapeRegex(def.suffix)}$`);
	def.pattern ?? (def.pattern = pattern);
	inst._zod.check = (payload) => {
		if (payload.value.endsWith(def.suffix)) return;
		payload.issues.push({
			origin: "string",
			code: "invalid_format",
			format: "ends_with",
			suffix: def.suffix,
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
var $ZodCheckOverwrite = /*@__PURE__*/ $constructor("$ZodCheckOverwrite", (inst, def) => {
	$ZodCheck.init(inst, def);
	inst._zod.check = (payload) => {
		payload.value = def.tx(payload.value);
	};
});
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/doc.js
var Doc = class {
	constructor(args = [], closed = {}) {
		this.content = [];
		this.indent = 0;
		this.args = args;
		this.closed = closed;
	}
	indented(fn) {
		this.indent += 1;
		try {
			fn(this);
		} finally {
			this.indent -= 1;
		}
	}
	write(arg) {
		if (typeof arg === "function") {
			arg(this, { execution: "sync" });
			arg(this, { execution: "async" });
			return;
		}
		const lines = arg.split("\n").filter((x) => x);
		const minIndent = Math.min(...lines.map((x) => x.length - x.trimStart().length));
		const dedented = lines.map((x) => x.slice(minIndent)).map((x) => " ".repeat(this.indent * 2) + x);
		for (const line of dedented) this.content.push(line);
	}
	compile() {
		const F = Function;
		const content = this?.content ?? [``];
		return new F(...Object.keys(this.closed), `return function (${this.args.join(", ")}) {\n${content.join("\n")}\n};`)(...Object.values(this.closed));
	}
};
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/versions.js
var version = {
	major: 4,
	minor: 6,
	patch: 7
};
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/schemas.js
var $ZodType = /*@__PURE__*/ $constructor("$ZodType", (inst, def) => {
	var _a;
	inst ?? (inst = {});
	inst._zod.def = def;
	inst._zod.bag = inst._zod.bag || {};
	inst._zod.version = version;
	const defChecks = inst._zod.def.checks;
	const checks = inst._zod.traits.has("$ZodCheck") ? [inst, ...defChecks ?? []] : defChecks?.length ? [...defChecks] : [];
	for (const ch of checks) for (const fn of ch._zod.onattach) fn(inst);
	if (checks.length === 0) {
		(_a = inst._zod).deferred ?? (_a.deferred = []);
		inst._zod.deferred?.push(() => {
			inst._zod.run = inst._zod.parse;
		});
	} else {
		const runChecks = (payload, checks, ctx) => {
			if (payload.memo) return payload;
			let isAborted = aborted(payload);
			let asyncResult;
			for (const ch of checks) {
				if (ch._zod.def.when) {
					if (explicitlyAborted(payload)) continue;
					if (!ch._zod.def.when(payload)) continue;
				} else if (isAborted) continue;
				const currLen = payload.issues.length;
				const _ = ch._zod.check(payload);
				if (_ instanceof Promise && ctx?.async === false) throw new $ZodAsyncError();
				if (asyncResult || _ instanceof Promise) asyncResult = (asyncResult ?? Promise.resolve()).then(async () => {
					await _;
					if (payload.issues.length === currLen) return;
					attachSchema(payload.issues, currLen, inst);
					if (!isAborted) isAborted = aborted(payload, currLen);
				});
				else {
					if (payload.issues.length === currLen) continue;
					attachSchema(payload.issues, currLen, inst);
					if (!isAborted) isAborted = aborted(payload, currLen);
				}
			}
			if (asyncResult) return asyncResult.then(() => {
				return payload;
			});
			return payload;
		};
		const handleCanaryResult = (canary, payload, ctx) => {
			if (aborted(canary)) {
				canary.aborted = true;
				return canary;
			}
			const checkResult = runChecks(payload, checks, ctx);
			if (checkResult instanceof Promise) {
				if (ctx.async === false) throw new $ZodAsyncError();
				return checkResult.then((checkResult) => inst._zod.parse(checkResult, ctx));
			}
			return inst._zod.parse(checkResult, ctx);
		};
		inst._zod.run = (payload, ctx) => {
			if (ctx.skipChecks) return inst._zod.parse(payload, ctx);
			if (ctx.direction === "backward") {
				const canary = inst._zod.parse({
					value: payload.value,
					issues: []
				}, {
					...ctx,
					skipChecks: true
				});
				if (canary instanceof Promise) return canary.then((canary) => {
					return handleCanaryResult(canary, payload, ctx);
				});
				return handleCanaryResult(canary, payload, ctx);
			}
			const result = inst._zod.parse(payload, ctx);
			if (result instanceof Promise) {
				if (ctx.async === false) throw new $ZodAsyncError();
				return result.then((result) => runChecks(result, checks, ctx));
			}
			return runChecks(result, checks, ctx);
		};
	}
}, {
	get "~standard"() {
		return hide(this, "~standard", standardProps(this));
	},
	set "~standard"(value) {
		own(this, "~standard", value);
	}
});
/** The Standard Schema surface for `inst`. Shared so wrappers can extend it without forcing it. */
var toStandardResult = (r, ctx) => r.issues.length ? { issues: r.issues.map((iss) => finalizeIssue(iss, ctx, config())) } : { value: r.value };
async function validateAsync(inst, value) {
	const ctx = { async: true };
	return toStandardResult(await inst._zod.run({
		value,
		issues: []
	}, ctx), ctx);
}
function standardProps(inst) {
	return {
		validate: (value) => {
			const ctx = { async: false };
			try {
				const r = inst._zod.run({
					value,
					issues: []
				}, ctx);
				if (!(r instanceof Promise)) return toStandardResult(r, ctx);
			} catch (_) {}
			return validateAsync(inst, value);
		},
		vendor: "zod",
		version: 1
	};
}
var $ZodString = /*@__PURE__*/ $constructor("$ZodString", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.pattern = def.pattern ?? anyString;
	inst._zod.parse = (payload, _) => {
		if (def.coerce) try {
			payload.value = String(payload.value);
		} catch (_) {}
		if (typeof payload.value === "string") return payload;
		payload.issues.push({
			expected: "string",
			code: "invalid_type",
			input: payload.value,
			inst
		});
		return payload;
	};
});
var $ZodStringFormat = /*@__PURE__*/ $constructor("$ZodStringFormat", (inst, def) => {
	$ZodCheckStringFormat.init(inst, def);
	$ZodString.init(inst, def);
});
var $ZodGUID = /*@__PURE__*/ $constructor("$ZodGUID", (inst, def) => {
	def.pattern ?? (def.pattern = guid);
	$ZodStringFormat.init(inst, def);
});
var $ZodUUID = /*@__PURE__*/ $constructor("$ZodUUID", (inst, def) => {
	if (def.version) {
		const v = {
			v1: 1,
			v2: 2,
			v3: 3,
			v4: 4,
			v5: 5,
			v6: 6,
			v7: 7,
			v8: 8
		}[def.version];
		if (v === void 0) throw new Error(`Invalid UUID version: "${def.version}"`);
		def.pattern ?? (def.pattern = uuid$3(v));
	} else def.pattern ?? (def.pattern = uuid$3());
	$ZodStringFormat.init(inst, def);
});
var $ZodEmail = /*@__PURE__*/ $constructor("$ZodEmail", (inst, def) => {
	def.pattern ?? (def.pattern = email);
	$ZodStringFormat.init(inst, def);
});
function canParseURL(input) {
	try {
		if (typeof URL !== "undefined" && typeof URL.canParse === "function") return URL.canParse(input);
		new URL(input);
		return true;
	} catch {
		return false;
	}
}
function validateURL(trimmed, def) {
	if (!("normalize" in def) && !("hostname" in def) && !("protocol" in def)) return canParseURL(trimmed) || 2;
	return parseURLObject(trimmed, def);
}
/** Parses a URL while preserving the non-normalizing HTTP guard. */
function parseURLObject(trimmed, def) {
	if (!def.normalize && def.protocol?.source === httpProtocol.source && !/^https?:\/\//i.test(trimmed)) return 1;
	try {
		if (typeof URL !== "undefined") {
			const URLStatic = URL;
			if (typeof URLStatic.parse === "function") return URLStatic.parse(trimmed) ?? 2;
		}
		return new URL(trimmed);
	} catch {
		return 2;
	}
}
var asciiTabOrNewline = /[\t\n\r]/g;
/** The URL parser deletes every ASCII tab, LF and CR from its input before it parses, so `new URL("https://exa\nmple.com")` reports on `example.com`. Applying the same deletion to the returned value closes the half of that divergence which can move the host; the parser's other rewrite, stripping C0 controls at the edges, cannot. */
function stripTabAndNewline(value) {
	return value.replace(asciiTabOrNewline, "");
}
function urlHostnameOk(url, hostname) {
	hostname.lastIndex = 0;
	return hostname.test(url.hostname);
}
function urlProtocolOk(url, protocol) {
	protocol.lastIndex = 0;
	return protocol.test(url.protocol.endsWith(":") ? url.protocol.slice(0, -1) : url.protocol);
}
var $ZodURL = /*@__PURE__*/ $constructor("$ZodURL", (inst, def) => {
	$ZodStringFormat.init(inst, def);
	inst._zod.check = (payload) => {
		try {
			const trimmed = payload.value.trim();
			const url = validateURL(trimmed, def);
			if (url === 1) {
				payload.issues.push({
					code: "invalid_format",
					format: "url",
					note: "Invalid URL format",
					input: payload.value,
					inst,
					continue: !def.abort
				});
				return;
			}
			if (url === 2) {
				payload.issues.push({
					code: "invalid_format",
					format: "url",
					input: payload.value,
					inst,
					continue: !def.abort
				});
				return;
			}
			if (url === true) {
				payload.value = stripTabAndNewline(trimmed);
				return;
			}
			if (def.hostname && !urlHostnameOk(url, def.hostname)) payload.issues.push({
				code: "invalid_format",
				format: "url",
				note: "Invalid hostname",
				pattern: def.hostname.source,
				input: payload.value,
				inst,
				continue: !def.abort
			});
			if (def.protocol && !urlProtocolOk(url, def.protocol)) payload.issues.push({
				code: "invalid_format",
				format: "url",
				note: "Invalid protocol",
				pattern: def.protocol.source,
				input: payload.value,
				inst,
				continue: !def.abort
			});
			payload.value = def.normalize ? url.href : stripTabAndNewline(trimmed);
			return;
		} catch (_) {
			payload.issues.push({
				code: "invalid_format",
				format: "url",
				input: payload.value,
				inst,
				continue: !def.abort
			});
		}
	};
});
var $ZodEmoji = /*@__PURE__*/ $constructor("$ZodEmoji", (inst, def) => {
	def.pattern ?? (def.pattern = emoji());
	$ZodStringFormat.init(inst, def);
});
var $ZodNanoID = /*@__PURE__*/ $constructor("$ZodNanoID", (inst, def) => {
	if (def.length !== void 0 && (!Number.isInteger(def.length) || def.length < 1)) throw new Error(`Invalid nanoid length: ${def.length}`);
	def.pattern ?? (def.pattern = def.length === void 0 ? nanoid : nanoidOfLength(def.length));
	$ZodStringFormat.init(inst, def);
});
/**
* @deprecated CUID v1 is deprecated by its authors due to information leakage
* (timestamps embedded in the id). Use {@link $ZodCUID2} instead.
* See https://github.com/paralleldrive/cuid.
*/
var $ZodCUID = /*@__PURE__*/ $constructor("$ZodCUID", (inst, def) => {
	def.pattern ?? (def.pattern = cuid);
	$ZodStringFormat.init(inst, def);
});
var $ZodCUID2 = /*@__PURE__*/ $constructor("$ZodCUID2", (inst, def) => {
	def.pattern ?? (def.pattern = cuid2);
	$ZodStringFormat.init(inst, def);
});
var $ZodULID = /*@__PURE__*/ $constructor("$ZodULID", (inst, def) => {
	def.pattern ?? (def.pattern = ulid);
	$ZodStringFormat.init(inst, def);
});
var $ZodXID = /*@__PURE__*/ $constructor("$ZodXID", (inst, def) => {
	def.pattern ?? (def.pattern = xid);
	$ZodStringFormat.init(inst, def);
});
var $ZodKSUID = /*@__PURE__*/ $constructor("$ZodKSUID", (inst, def) => {
	def.pattern ?? (def.pattern = ksuid);
	$ZodStringFormat.init(inst, def);
});
var $ZodISODateTime = /*@__PURE__*/ $constructor("$ZodISODateTime", (inst, def) => {
	def.pattern ?? (def.pattern = datetime(def));
	$ZodStringFormat.init(inst, def);
});
var $ZodISODate = /*@__PURE__*/ $constructor("$ZodISODate", (inst, def) => {
	def.pattern ?? (def.pattern = date);
	$ZodStringFormat.init(inst, def);
});
var $ZodISOTime = /*@__PURE__*/ $constructor("$ZodISOTime", (inst, def) => {
	def.pattern ?? (def.pattern = time(def));
	$ZodStringFormat.init(inst, def);
});
var $ZodISODuration = /*@__PURE__*/ $constructor("$ZodISODuration", (inst, def) => {
	def.pattern ?? (def.pattern = duration$1);
	$ZodStringFormat.init(inst, def);
});
var $ZodIPv4 = /*@__PURE__*/ $constructor("$ZodIPv4", (inst, def) => {
	def.pattern ?? (def.pattern = ipv4);
	$ZodStringFormat.init(inst, def);
});
/** An IPv6 address is written with hex digits, colons and dots, and nothing else. The guard is what makes the check below an IPv6 check: `new URL("http://[...]")` parses an authority, not an address, so `@` and `\` re-delimit it and `"::@1\\"` validates against the host `0.0.0.1`. The URL parser also deletes ASCII tab, LF and CR rather than failing, which is how `"::1\n"` validated as `::1`. */
var ipv6Alphabet = /^[0-9a-fA-F:.]+$/;
function isValidIPv6(value) {
	if (!ipv6Alphabet.test(value)) return false;
	return canParseURL(`http://[${value}]`);
}
var $ZodIPv6 = /*@__PURE__*/ $constructor("$ZodIPv6", (inst, def) => {
	def.pattern ?? (def.pattern = ipv6);
	$ZodStringFormat.init(inst, def);
	inst._zod.check = (payload) => {
		if (!isValidIPv6(payload.value)) payload.issues.push({
			code: "invalid_format",
			format: "ipv6",
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
var $ZodCIDRv4 = /*@__PURE__*/ $constructor("$ZodCIDRv4", (inst, def) => {
	def.pattern ?? (def.pattern = cidrv4);
	$ZodStringFormat.init(inst, def);
});
function isValidCIDRv6(value) {
	const parts = value.split("/");
	if (parts.length !== 2) return false;
	const [address, prefix] = parts;
	if (!prefix) return false;
	const prefixNum = Number(prefix);
	if (`${prefixNum}` !== prefix) return false;
	if (prefixNum < 0 || prefixNum > 128) return false;
	return isValidIPv6(address);
}
var $ZodCIDRv6 = /*@__PURE__*/ $constructor("$ZodCIDRv6", (inst, def) => {
	def.pattern ?? (def.pattern = cidrv6);
	$ZodStringFormat.init(inst, def);
	inst._zod.check = (payload) => {
		if (!isValidCIDRv6(payload.value)) payload.issues.push({
			code: "invalid_format",
			format: "cidrv6",
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
function isValidBase64(data) {
	if (data === "") return true;
	if (/\s/.test(data)) return false;
	if (data.length % 4 !== 0) return false;
	try {
		atob(data);
		return true;
	} catch {
		return false;
	}
}
var base64Charset = /^[0-9a-zA-Z+/]*={0,2}$/;
var $ZodBase64 = /*@__PURE__*/ $constructor("$ZodBase64", (inst, def) => {
	def.pattern ?? (def.pattern = base64Charset);
	$ZodStringFormat.init(inst, def);
	inst._zod.check = (payload) => {
		if (isValidBase64(payload.value)) return;
		payload.issues.push({
			code: "invalid_format",
			format: "base64",
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
var base64urlCharset = /^[A-Za-z0-9_-]*$/;
function isValidBase64URL(data) {
	if (!base64urlCharset.test(data)) return false;
	const base64 = data.replace(/[-_]/g, (c) => c === "-" ? "+" : "/");
	return isValidBase64(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
}
var $ZodBase64URL = /*@__PURE__*/ $constructor("$ZodBase64URL", (inst, def) => {
	def.pattern ?? (def.pattern = base64urlCharset);
	$ZodStringFormat.init(inst, def);
	inst._zod.check = (payload) => {
		if (isValidBase64URL(payload.value)) return;
		payload.issues.push({
			code: "invalid_format",
			format: "base64url",
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
var $ZodE164 = /*@__PURE__*/ $constructor("$ZodE164", (inst, def) => {
	def.pattern ?? (def.pattern = e164);
	$ZodStringFormat.init(inst, def);
});
function isValidJWT(token, algorithm = null) {
	try {
		const tokensParts = token.split(".");
		if (tokensParts.length !== 3) return false;
		const [header] = tokensParts;
		if (!header) return false;
		const parsedHeader = JSON.parse(atob(header));
		if ("typ" in parsedHeader && parsedHeader?.typ !== "JWT") return false;
		if (!parsedHeader.alg) return false;
		if (algorithm && (!("alg" in parsedHeader) || parsedHeader.alg !== algorithm)) return false;
		return true;
	} catch {
		return false;
	}
}
var $ZodJWT = /*@__PURE__*/ $constructor("$ZodJWT", (inst, def) => {
	$ZodStringFormat.init(inst, def);
	inst._zod.check = (payload) => {
		if (isValidJWT(payload.value, def.alg)) return;
		payload.issues.push({
			code: "invalid_format",
			format: "jwt",
			input: payload.value,
			inst,
			continue: !def.abort
		});
	};
});
var $ZodNumber = /*@__PURE__*/ $constructor("$ZodNumber", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.pattern = number$1;
	inst._zod.parse = (payload, _ctx) => {
		if (def.coerce) try {
			payload.value = Number(payload.value);
		} catch (_) {}
		const input = payload.value;
		if (typeof input === "number" && !Number.isNaN(input) && Number.isFinite(input)) return payload;
		const received = typeof input === "number" ? Number.isNaN(input) ? "NaN" : !Number.isFinite(input) ? String(input) : void 0 : void 0;
		payload.issues.push({
			expected: "number",
			code: "invalid_type",
			input,
			inst,
			...received ? { received } : {}
		});
		return payload;
	};
});
var $ZodNumberFormat = /*@__PURE__*/ $constructor("$ZodNumberFormat", (inst, def) => {
	$ZodCheckNumberFormat.init(inst, def);
	$ZodNumber.init(inst, def);
});
var $ZodBoolean = /*@__PURE__*/ $constructor("$ZodBoolean", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.pattern = boolean$1;
	inst._zod.parse = (payload, _ctx) => {
		if (def.coerce) try {
			payload.value = Boolean(payload.value);
		} catch (_) {}
		const input = payload.value;
		if (typeof input === "boolean") return payload;
		payload.issues.push({
			expected: "boolean",
			code: "invalid_type",
			input,
			inst
		});
		return payload;
	};
});
var $ZodNull = /*@__PURE__*/ $constructor("$ZodNull", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.pattern = _null$2;
	inst._zod.values = /* @__PURE__ */ new Set([null]);
	inst._zod.parse = (payload, _ctx) => {
		const input = payload.value;
		if (input === null) return payload;
		payload.issues.push({
			expected: "null",
			code: "invalid_type",
			input,
			inst
		});
		return payload;
	};
});
var $ZodUnknown = /*@__PURE__*/ $constructor("$ZodUnknown", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.parse = (payload) => payload;
});
var $ZodNever = /*@__PURE__*/ $constructor("$ZodNever", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.parse = (payload, _ctx) => {
		payload.issues.push({
			expected: "never",
			code: "invalid_type",
			input: payload.value,
			inst
		});
		return payload;
	};
});
function capSize(inst, size) {
	const caps = sizeCaps(inst._zod.def.checks);
	if (!caps.length) return;
	const cap = Math.min(...caps.map((c) => c[0]));
	const parse = inst._zod.parse;
	inst._zod.parse = (payload, ctx) => {
		const n = size(payload.value);
		if (n > cap && !ctx?.skipChecks && ctx?.direction !== "backward") {
			for (const [max, ch] of sizeCaps(inst._zod.def.checks)) if (n > max && ch._zod.def.when(payload)) {
				const start = payload.issues.length;
				ch._zod.check(payload);
				payload.issues[start].continue = false;
				attachSchema(payload.issues, start, inst);
				return payload;
			}
		}
		return parse(payload, ctx);
	};
}
var arraySize = (input) => Array.isArray(input) ? input.length : -1;
function handleArrayResult(result, final, index) {
	if (result.issues.length) final.issues.push(...prefixIssues(index, result.issues));
	final.value[index] = result.value;
}
var $ZodArray = /*@__PURE__*/ $constructor("$ZodArray", (inst, def) => {
	$ZodType.init(inst, def);
	const memo = globalConfig.memoizer;
	memo?.attach(inst);
	inst._zod.parse = (payload, ctx) => {
		const input = payload.value;
		if (!Array.isArray(input)) {
			payload.issues.push({
				expected: "array",
				code: "invalid_type",
				input,
				inst
			});
			return payload;
		}
		payload.value = memo ? memo.alloc(inst, payload, Array(input.length), ctx) : Array(input.length);
		const proms = [];
		const abortEarly = ctx?.abortEarly;
		for (let i = 0; i < input.length; i++) {
			const item = input[i];
			const result = def.element._zod.run({
				value: item,
				issues: []
			}, ctx);
			if (result instanceof Promise) proms.push(result.then((result) => handleArrayResult(result, payload, i)));
			else {
				handleArrayResult(result, payload, i);
				if (abortEarly && result.issues.length !== 0 && aborted(result)) break;
			}
		}
		if (proms.length) return Promise.all(proms).then(() => payload);
		return payload;
	};
	capSize(inst, arraySize);
});
function handlePropertyResult(result, final, key, input, optin, optout) {
	const isPresent = key in input;
	const isOptionalOut = optout === "optional";
	if (!isPresent && isOptionalOut && optin === "optional") return;
	if (result.issues.length) {
		if (optin !== void 0 && isOptionalOut && !isPresent) return;
		final.issues.push(...prefixIssues(key, result.issues));
	}
	if (!isPresent && optin === void 0) {
		if (!result.issues.length) final.issues.push({
			code: "invalid_type",
			expected: "nonoptional",
			input: void 0,
			path: [key]
		});
		return;
	}
	if (result.value === void 0) {
		if (isPresent || optin === "defaulted" && !isOptionalOut) final.value[key] = void 0;
	} else final.value[key] = result.value;
}
var NO_SYMBOL_KEYS = [];
function normalizeDef(def) {
	const keys = Object.keys(def.shape);
	const ownSymbols = Object.getOwnPropertySymbols(def.shape);
	const symbolKeys = ownSymbols.length ? ownSymbols : NO_SYMBOL_KEYS;
	const allKeys = symbolKeys.length ? [...keys, ...symbolKeys] : keys;
	for (const k of allKeys) if (!def.shape?.[k]?._zod?.traits?.has("$ZodType")) throw new Error(`Invalid element at key "${String(k)}": expected a Zod schema`);
	const okeys = optionalKeys(def.shape);
	return {
		...def,
		allKeys,
		symbolKeys,
		keySet: new Set(keys),
		numKeys: keys.length,
		optionalKeys: new Set(okeys)
	};
}
function handleCatchall(proms, input, payload, ctx, def, inst, abortEarly) {
	const unrecognized = [];
	const keySet = def.keySet;
	const _catchall = def.catchall._zod;
	const t = _catchall.def.type;
	const optin = _catchall.optin;
	const optout = _catchall.optout;
	let seen = 0;
	for (const key in input) {
		if (abortEarly && payload.issues.length !== seen) {
			if (aborted(payload, seen)) break;
			seen = payload.issues.length;
		}
		if (keySet.has(key)) continue;
		if (key === "__proto__") {
			if (t === "never") unrecognized.push(key);
			continue;
		}
		if (t === "never") {
			unrecognized.push(key);
			continue;
		}
		const r = _catchall.run({
			value: input[key],
			issues: []
		}, ctx);
		if (r instanceof Promise) proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, optin, optout)));
		else handlePropertyResult(r, payload, key, input, optin, optout);
	}
	if (unrecognized.length) payload.issues.push({
		code: "unrecognized_keys",
		keys: unrecognized,
		input,
		inst,
		continue: true
	});
	if (!proms.length) return payload;
	return Promise.all(proms).then(() => {
		return payload;
	});
}
var $ZodObject = /*@__PURE__*/ $constructor("$ZodObject", (inst, def) => {
	$ZodType.init(inst, def);
	const desc = Object.getOwnPropertyDescriptor(def, "shape");
	const sh = desc?.get ? desc.get.raw : def.shape ?? {};
	if (sh) {
		const get = () => {
			const newSh = { ...sh };
			Object.defineProperty(def, "shape", { value: newSh });
			get.raw = newSh;
			return newSh;
		};
		get.raw = sh;
		Object.defineProperty(def, "shape", { get });
	}
	const _normalized = cached(() => normalizeDef(def));
	defineLazyInternal(inst, "propValues", (zod) => {
		const shape = zod.def.shape;
		const propValues = {};
		for (const key in shape) {
			const field = shape[key]._zod;
			if (field.values) {
				if (!Object.prototype.hasOwnProperty.call(propValues, key)) assignProp(propValues, key, /* @__PURE__ */ new Set());
				for (const v of field.values) propValues[key].add(v);
				if (field.optin !== void 0) propValues[key].add(void 0);
			}
		}
		return propValues;
	});
	const isObject$1 = isObject;
	const catchall = def.catchall;
	let value;
	const memo = globalConfig.memoizer;
	memo?.attach(inst);
	inst._zod.parse = (payload, ctx) => {
		value ?? (value = _normalized.value);
		const input = payload.value;
		if (!isObject$1(input)) {
			payload.issues.push({
				expected: "object",
				code: "invalid_type",
				input,
				inst
			});
			return payload;
		}
		payload.value = memo ? memo.alloc(inst, payload, {}, ctx) : {};
		const proms = [];
		const shape = value.shape;
		const abortEarly = ctx?.abortEarly;
		let seen = payload.issues.length;
		for (const key of value.allKeys) {
			if (abortEarly && payload.issues.length !== seen) {
				if (aborted(payload, seen)) break;
				seen = payload.issues.length;
			}
			if (key === "__proto__") continue;
			const el = shape[key];
			const optin = el._zod.optin;
			const optout = el._zod.optout;
			const r = el._zod.run({
				value: input[key],
				issues: []
			}, ctx);
			if (r instanceof Promise) proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, optin, optout)));
			else handlePropertyResult(r, payload, key, input, optin, optout);
		}
		if (!catchall) return proms.length ? Promise.all(proms).then(() => payload) : payload;
		return handleCatchall(proms, input, payload, ctx, _normalized.value, inst, abortEarly === true);
	};
});
var $ZodObjectJIT = /*@__PURE__*/ $constructor("$ZodObjectJIT", (inst, def) => {
	$ZodObject.init(inst, def);
	const superParse = inst._zod.parse;
	const _normalized = cached(() => normalizeDef(def));
	const memo = globalConfig.memoizer;
	const generateFastpass = (shape) => {
		const normalized = _normalized.value;
		const syms = normalized.symbolKeys;
		const doc = new Doc(["payload", "ctx"], {
			shape,
			inst,
			memo,
			syms
		});
		const parseStr = (k) => `shape[${k}]._zod.run({ value: input[${k}], issues: [] }, ctx)`;
		const prefixStr = (id, k) => `
          let ${id}_ab = false;
          for (let i = 0; i < ${id}.issues.length; i++) {
            const iss = ${id}.issues[i];
            iss.path = iss.path ? [${k}, ...iss.path] : [${k}];
            payload.issues.push(iss);
            if (iss.continue !== true) ${id}_ab = true;
          }
          if (${id}_ab && ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }`;
		doc.write(`const input = payload.value;`);
		const ids = Object.create(null);
		let counter = 0;
		for (const key of normalized.allKeys) ids[key] = `key_${counter++}`;
		doc.write(memo ? `const newResult = memo.alloc(inst, payload, {}, ctx);` : `const newResult = {};`);
		for (const key of normalized.allKeys) {
			if (key === "__proto__") continue;
			const id = ids[key];
			const k = typeof key === "symbol" ? `syms[${syms.indexOf(key)}]` : esc(key);
			const isPresent = `${k} in input`;
			const schema = shape[key];
			const optin = schema?._zod?.optin;
			const isOptionalIn = optin !== void 0;
			const isOptionalOut = schema?._zod?.optout === "optional";
			doc.write(`const ${id} = ${parseStr(k)};`);
			if (isOptionalIn && isOptionalOut) {
				const assign = optin === "optional" ? `${id}_present` : `${id}.value !== undefined || ${id}_present`;
				doc.write(`
        const ${id}_present = ${isPresent};
        if (!${id}.issues.length || ${id}_present) {
          if (${id}.issues.length) {${prefixStr(id, k)}
          }

          if (${assign}) {
            newResult[${k}] = ${id}.value;
          }
        }

      `);
			} else if (!isOptionalIn) doc.write(`
        const ${id}_present = ${isPresent};
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
        if (!${id}_present && !${id}.issues.length) {
          payload.issues.push({
            code: "invalid_type",
            expected: "nonoptional",
            input: undefined,
            path: [${k}]
          });
          if (ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }
        }

        if (${id}_present) {
          newResult[${k}] = ${id}.value;
        }

      `);
			else {
				doc.write(`
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
      `);
				if (optin === "defaulted") doc.write(`newResult[${k}] = ${id}.value;`);
				else doc.write(`
        if (${id}.value !== undefined || ${isPresent}) {
          newResult[${k}] = ${id}.value;
        }
      `);
			}
		}
		doc.write(`payload.value = newResult;`);
		doc.write(`return payload;`);
		return doc.compile();
	};
	let fastpass;
	const isObject$2 = isObject;
	const jit = !globalConfig.jitless;
	const fastEnabled = jit && allowsEval.value;
	const catchall = def.catchall;
	let value;
	inst._zod.parse = (payload, ctx) => {
		value ?? (value = _normalized.value);
		const input = payload.value;
		if (!isObject$2(input)) {
			payload.issues.push({
				expected: "object",
				code: "invalid_type",
				input,
				inst
			});
			return payload;
		}
		if (jit && fastEnabled && ctx?.async === false && ctx.jitless !== true) {
			if (!fastpass) fastpass = generateFastpass(def.shape);
			payload = fastpass(payload, ctx);
			if (!catchall) return payload;
			return handleCatchall([], input, payload, ctx, value, inst, ctx?.abortEarly === true);
		}
		return superParse(payload, ctx);
	};
});
function handleUnionResults(results, final, inst, ctx) {
	for (const result of results) if (result.issues.length === 0) {
		final.value = result.value;
		return final;
	}
	const nonaborted = results.filter((r) => !aborted(r));
	if (nonaborted.length === 1) {
		final.value = nonaborted[0].value;
		return nonaborted[0];
	}
	final.issues.push({
		code: "invalid_union",
		input: final.value,
		inst,
		errors: results.map((result) => result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
	});
	return final;
}
var $ZodUnion = /*@__PURE__*/ $constructor("$ZodUnion", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "optin", (zod) => zod.def.options.some((o) => o._zod.optin === "defaulted") ? "defaulted" : zod.def.options.some((o) => o._zod.optin !== void 0) ? "optional" : void 0);
	defineLazyInternal(inst, "optout", (zod) => zod.def.options.some((o) => o._zod.optout === "optional") ? "optional" : void 0);
	defineLazyInternal(inst, "values", (zod) => {
		if (zod.def.options.every((o) => o._zod.values)) return new Set(zod.def.options.flatMap((option) => Array.from(option._zod.values)));
	});
	defineLazyInternal(inst, "pattern", (zod) => {
		if (zod.def.options.every((o) => o._zod.pattern)) {
			const patterns = zod.def.options.map((o) => o._zod.pattern);
			return new RegExp(`^(${patterns.map((p) => cleanRegex(p.source)).join("|")})$`);
		}
	});
	const first = def.options.length === 1 ? def.options[0]._zod.run : null;
	inst._zod.parse = (payload, ctx) => {
		if (first) return first(payload, ctx);
		let async = false;
		const results = [];
		for (const option of def.options) {
			const result = option._zod.run({
				value: payload.value,
				issues: []
			}, ctx);
			if (result instanceof Promise) {
				results.push(result);
				async = true;
			} else {
				if (result.issues.length === 0) return result;
				results.push(result);
			}
		}
		if (!async) return handleUnionResults(results, payload, inst, ctx);
		return Promise.all(results).then((results) => {
			return handleUnionResults(results, payload, inst, ctx);
		});
	};
});
function discriminatorMap(def) {
	const map = /* @__PURE__ */ new Map();
	for (const option of def.options) {
		const values = option._zod.propValues?.[def.discriminator];
		if (!values || values.size === 0) throw new Error(`Invalid discriminated union option at index "${def.options.indexOf(option)}"`);
		for (const value of values) if (map.has(value)) {
			if (value !== void 0) throw new Error(`Duplicate discriminator value "${String(value)}"`);
			map.set(value, null);
		} else map.set(value, option);
	}
	return map;
}
var $ZodDiscriminatedUnion = /*@__PURE__*/ $constructor("$ZodDiscriminatedUnion", (inst, def) => {
	def.inclusive = false;
	$ZodUnion.init(inst, def);
	const _super = inst._zod.parse;
	defineLazyInternal(inst, "propValues", (zod) => {
		const propValues = {};
		let undefinedCount = 0;
		for (const option of zod.def.options) {
			const pv = option._zod.propValues;
			if (!pv || Object.keys(pv).length === 0) throw new Error(`Invalid discriminated union option at index "${zod.def.options.indexOf(option)}"`);
			if (pv[zod.def.discriminator]?.has(void 0)) undefinedCount++;
			for (const [k, v] of Object.entries(pv)) {
				if (!Object.prototype.hasOwnProperty.call(propValues, k)) assignProp(propValues, k, /* @__PURE__ */ new Set());
				for (const val of v) propValues[k].add(val);
			}
		}
		if (!zod.def.unionFallback && undefinedCount > 1) propValues[zod.def.discriminator]?.delete(void 0);
		return propValues;
	});
	def.options.forEach((option, i) => {
		const propShape = rawShape(option._zod.def);
		if (propShape && !Object.prototype.hasOwnProperty.call(propShape, def.discriminator)) throw new Error(`Invalid discriminated union option at index "${i}"`);
	});
	const disc = cached(() => discriminatorMap(def));
	inst._zod.parse = (payload, ctx) => {
		const input = payload.value;
		if (!isObject(input)) {
			payload.issues.push({
				code: "invalid_type",
				expected: "object",
				input,
				inst
			});
			return payload;
		}
		const value = input?.[def.discriminator];
		const opt = disc.value.get(value);
		if (opt && (value !== void 0 || ctx.direction !== "backward")) return opt._zod.run(payload, ctx);
		if (def.unionFallback || ctx.direction === "backward") return _super(payload, ctx);
		payload.issues.push({
			code: "invalid_union",
			errors: [],
			note: "No matching discriminator",
			discriminator: def.discriminator,
			options: Array.from(disc.value.keys()).filter((value) => disc.value.get(value) !== null),
			input,
			path: [def.discriminator],
			inst
		});
		return payload;
	};
});
var $ZodIntersection = /*@__PURE__*/ $constructor("$ZodIntersection", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.parse = (payload, ctx) => {
		const input = payload.value;
		const left = def.left._zod.run({
			value: input,
			issues: []
		}, ctx);
		const right = def.right._zod.run({
			value: input,
			issues: []
		}, ctx);
		if (left instanceof Promise || right instanceof Promise) return Promise.all([left, right]).then(([left, right]) => {
			return handleIntersectionResults(payload, left, right);
		});
		return handleIntersectionResults(payload, left, right);
	};
});
function mergeValues(a, b) {
	if (a === b) return {
		valid: true,
		data: a
	};
	if (a instanceof Date && b instanceof Date && +a === +b) return {
		valid: true,
		data: a
	};
	if (isPlainObject(a) && isPlainObject(b)) {
		const bKeys = Object.keys(b);
		const sharedKeys = Object.keys(a).filter((key) => bKeys.indexOf(key) !== -1);
		const newObj = {
			...a,
			...b
		};
		if (Object.prototype.hasOwnProperty.call(newObj, "__proto__")) delete newObj.__proto__;
		for (const key of sharedKeys) {
			if (key === "__proto__") continue;
			const sharedValue = mergeValues(a[key], b[key]);
			if (!sharedValue.valid) return {
				valid: false,
				mergeErrorPath: [key, ...sharedValue.mergeErrorPath]
			};
			newObj[key] = sharedValue.data;
		}
		return {
			valid: true,
			data: newObj
		};
	}
	if (Array.isArray(a) && Array.isArray(b)) {
		if (a.length !== b.length) return {
			valid: false,
			mergeErrorPath: []
		};
		const newArray = [];
		for (let index = 0; index < a.length; index++) {
			const itemA = a[index];
			const itemB = b[index];
			const sharedValue = mergeValues(itemA, itemB);
			if (!sharedValue.valid) return {
				valid: false,
				mergeErrorPath: [index, ...sharedValue.mergeErrorPath]
			};
			newArray.push(sharedValue.data);
		}
		return {
			valid: true,
			data: newArray
		};
	}
	return {
		valid: false,
		mergeErrorPath: []
	};
}
function handleIntersectionResults(result, left, right) {
	const unrecKeys = /* @__PURE__ */ new Map();
	let unrecIssue;
	const keyIssues = /* @__PURE__ */ new Map();
	const collect = (iss, side) => {
		let keys;
		if (iss.code === "unrecognized_keys" && !iss.path?.length) {
			unrecIssue ?? (unrecIssue = iss);
			keys = iss.keys;
		} else if (iss.code === "invalid_key" && iss.origin === "record" && iss.path?.length === 1) {
			const k = String(iss.path[0]);
			if (!keyIssues.has(k)) keyIssues.set(k, iss);
			keys = [k];
		} else return false;
		for (const k of keys) {
			if (!unrecKeys.has(k)) unrecKeys.set(k, {});
			unrecKeys.get(k)[side] = true;
		}
		return true;
	};
	for (const iss of left.issues) if (!collect(iss, "l")) result.issues.push(iss);
	for (const iss of right.issues) if (!collect(iss, "r")) result.issues.push(iss);
	const bothKeys = [...unrecKeys].filter(([, f]) => f.l && f.r).map(([k]) => k);
	if (bothKeys.length) {
		const aggregated = unrecIssue ? bothKeys.filter((k) => unrecIssue.keys.includes(k)) : [];
		if (aggregated.length) result.issues.push({
			...unrecIssue,
			keys: aggregated
		});
		for (const k of bothKeys) if (!aggregated.includes(k) && keyIssues.has(k)) result.issues.push(keyIssues.get(k));
	}
	const merged = mergeValues(left.value, right.value);
	if (!merged.valid) {
		if (aborted(result)) return result;
		throw new Error(`Unmergable intersection. Error path: ${JSON.stringify(merged.mergeErrorPath)}`);
	}
	result.value = merged.data;
	return result;
}
var $ZodRecord = /*@__PURE__*/ $constructor("$ZodRecord", (inst, def) => {
	$ZodType.init(inst, def);
	const memo = globalConfig.memoizer;
	memo?.attach(inst);
	inst._zod.parse = (payload, ctx) => {
		const input = payload.value;
		if (!isPlainObject(input)) {
			payload.issues.push({
				expected: "record",
				code: "invalid_type",
				input,
				inst
			});
			return payload;
		}
		const proms = [];
		const values = def.keyType._zod.values;
		if (values && !def.partial) {
			payload.value = memo ? memo.alloc(inst, payload, {}, ctx) : {};
			const recordKeys = /* @__PURE__ */ new Set();
			for (const key of values) if (typeof key === "string" || typeof key === "number" || typeof key === "symbol") {
				recordKeys.add(typeof key === "number" ? key.toString() : key);
				if (key === "__proto__") continue;
				const keyResult = def.keyType._zod.run({
					value: key,
					issues: []
				}, ctx);
				if (keyResult instanceof Promise) throw new Error("Async schemas not supported in object keys currently");
				if (keyResult.issues.length) {
					payload.issues.push({
						code: "invalid_key",
						origin: "record",
						issues: keyResult.issues.map((iss) => finalizeIssue(iss, ctx, config())),
						input: key,
						path: [key],
						inst
					});
					continue;
				}
				const outKey = keyResult.value;
				if (outKey === "__proto__") continue;
				const result = def.valueType._zod.run({
					value: input[key],
					issues: []
				}, ctx);
				if (result instanceof Promise) proms.push(result.then((result) => {
					if (result.issues.length) payload.issues.push(...prefixIssues(key, result.issues));
					payload.value[outKey] = result.value;
				}));
				else {
					if (result.issues.length) payload.issues.push(...prefixIssues(key, result.issues));
					payload.value[outKey] = result.value;
				}
			}
			let unrecognized;
			for (const key in input) if (!recordKeys.has(key)) {
				if (def.mode === "loose") {
					if (key === "__proto__") continue;
					payload.value[key] = input[key];
				} else {
					unrecognized = unrecognized ?? [];
					unrecognized.push(key);
				}
			}
			if (unrecognized && unrecognized.length > 0) payload.issues.push({
				code: "unrecognized_keys",
				input,
				inst,
				keys: unrecognized,
				continue: true
			});
		} else {
			payload.value = memo ? memo.alloc(inst, payload, {}, ctx) : {};
			let unrecognized;
			for (const key of Reflect.ownKeys(input)) {
				if (key === "__proto__") continue;
				if (!Object.prototype.propertyIsEnumerable.call(input, key)) continue;
				let keyResult = def.keyType._zod.run({
					value: key,
					issues: []
				}, ctx);
				if (keyResult instanceof Promise) throw new Error("Async schemas not supported in object keys currently");
				if (typeof key === "string" && number$1.test(key) && keyResult.issues.length) {
					const retryResult = def.keyType._zod.run({
						value: Number(key),
						issues: []
					}, ctx);
					if (retryResult instanceof Promise) throw new Error("Async schemas not supported in object keys currently");
					if (retryResult.issues.length === 0) keyResult = retryResult;
				}
				if (keyResult.issues.length) {
					if (def.mode === "loose") payload.value[key] = input[key];
					else if (values) {
						unrecognized = unrecognized ?? [];
						unrecognized.push(key);
					} else payload.issues.push({
						code: "invalid_key",
						origin: "record",
						issues: keyResult.issues.map((iss) => finalizeIssue(iss, ctx, config())),
						input: key,
						path: [key],
						inst
					});
					continue;
				}
				const outKey = keyResult.value;
				if (outKey === "__proto__") continue;
				const result = def.valueType._zod.run({
					value: input[key],
					issues: []
				}, ctx);
				if (result instanceof Promise) proms.push(result.then((result) => {
					if (result.issues.length) payload.issues.push(...prefixIssues(key, result.issues));
					payload.value[outKey] = result.value;
				}));
				else {
					if (result.issues.length) payload.issues.push(...prefixIssues(key, result.issues));
					payload.value[outKey] = result.value;
				}
			}
			if (unrecognized && unrecognized.length > 0) payload.issues.push({
				code: "unrecognized_keys",
				input,
				inst,
				keys: unrecognized,
				continue: true
			});
		}
		if (proms.length) return Promise.all(proms).then(() => payload);
		return payload;
	};
});
var $ZodEnum = /*@__PURE__*/ $constructor("$ZodEnum", (inst, def) => {
	$ZodType.init(inst, def);
	const values = getEnumValues(def.entries);
	const valuesSet = new Set(values);
	inst._zod.values = valuesSet;
	defineLazyInternal(inst, "pattern", (zod) => {
		const patternValues = getEnumValues(zod.def.entries).filter((k) => propertyKeyTypes.has(typeof k));
		return new RegExp(patternValues.length ? `^(${patternValues.map((o) => escapeRegex(o.toString())).join("|")})$` : "^[^\\s\\S]$");
	});
	inst._zod.parse = (payload, _ctx) => {
		const input = payload.value;
		if (valuesSet.has(input)) return payload;
		payload.issues.push({
			code: "invalid_value",
			values,
			input,
			inst
		});
		return payload;
	};
});
var $ZodLiteral = /*@__PURE__*/ $constructor("$ZodLiteral", (inst, def) => {
	$ZodType.init(inst, def);
	const values = new Set(def.values);
	inst._zod.values = values;
	defineLazyInternal(inst, "pattern", (zod) => {
		const vals = zod.def.values;
		return new RegExp(vals.length ? `^(${vals.map((o) => typeof o === "string" ? escapeRegex(o) : o ? escapeRegex(o.toString()) : String(o)).join("|")})$` : "^[^\\s\\S]$");
	});
	inst._zod.parse = (payload, _ctx) => {
		const input = payload.value;
		if (values.has(input)) return payload;
		payload.issues.push({
			code: "invalid_value",
			values: def.values,
			input,
			inst
		});
		return payload;
	};
});
var $ZodTransform = /*@__PURE__*/ $constructor("$ZodTransform", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.optin = "optional";
	globalConfig.memoizer?.guard(inst);
	inst._zod.parse = (payload, ctx) => {
		if (ctx.direction === "backward") throw new $ZodEncodeError(inst.constructor.name);
		const _out = def.transform(payload.value, payload);
		if (ctx.async) return (_out instanceof Promise ? _out : Promise.resolve(_out)).then((output) => {
			payload.value = output;
			return payload;
		});
		if (_out instanceof Promise) throw new $ZodAsyncError();
		payload.value = _out;
		return payload;
	};
});
function handleOptionalResult(payload, result) {
	payload.value = result.issues.length ? void 0 : result.value;
	return payload;
}
var $ZodOptional = /*@__PURE__*/ $constructor("$ZodOptional", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
	inst._zod.optout = "optional";
	defineLazyInternal(inst, "values", (zod) => {
		const values = zod.def.innerType._zod.values;
		return values ? /* @__PURE__ */ new Set([...values, void 0]) : void 0;
	});
	defineLazyInternal(inst, "pattern", (zod) => {
		const pattern = zod.def.innerType._zod.pattern;
		return pattern ? new RegExp(`^(${cleanRegex(pattern.source)})?$`) : void 0;
	});
	inst._zod.parse = (payload, ctx) => {
		if (payload.value === void 0) {
			if (def.innerType._zod.optin !== "defaulted") return payload;
			const result = def.innerType._zod.run({
				value: payload.value,
				issues: []
			}, ctx);
			if (result instanceof Promise) return result.then((result) => handleOptionalResult(payload, result));
			return handleOptionalResult(payload, result);
		}
		return def.innerType._zod.run(payload, ctx);
	};
});
var $ZodExactOptional = /*@__PURE__*/ $constructor("$ZodExactOptional", (inst, def) => {
	$ZodOptional.init(inst, def);
	defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
	defineLazyInternal(inst, "pattern", (zod) => zod.def.innerType._zod.pattern);
	inst._zod.parse = (payload, ctx) => {
		return def.innerType._zod.run(payload, ctx);
	};
});
var $ZodNullable = /*@__PURE__*/ $constructor("$ZodNullable", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin);
	defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
	defineLazyInternal(inst, "pattern", (zod) => {
		const pattern = zod.def.innerType._zod.pattern;
		return pattern ? new RegExp(`^(${cleanRegex(pattern.source)}|null)$`) : void 0;
	});
	defineLazyInternal(inst, "values", (zod) => {
		return zod.def.innerType._zod.values ? /* @__PURE__ */ new Set([...zod.def.innerType._zod.values, null]) : void 0;
	});
	inst._zod.parse = (payload, ctx) => {
		if (payload.value === null) return payload;
		return def.innerType._zod.run(payload, ctx);
	};
});
var $ZodDefault = /*@__PURE__*/ $constructor("$ZodDefault", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.optin = "defaulted";
	defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
	inst._zod.parse = (payload, ctx) => {
		if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
		if (payload.value === void 0) {
			payload.value = def.defaultValue;
			/**
			* $ZodDefault returns the default value immediately in forward direction.
			* It doesn't pass the default value into the validator ("prefault"). There's no reason to pass the default value through validation. The validity of the default is enforced by TypeScript statically. Otherwise, it's the responsibility of the user to ensure the default is valid. In the case of pipes with divergent in/out types, you can specify the default on the `in` schema of your ZodPipe to set a "prefault" for the pipe.   */
			return payload;
		}
		const result = def.innerType._zod.run(payload, ctx);
		if (result instanceof Promise) return result.then((result) => handleDefaultResult(result, def));
		return handleDefaultResult(result, def);
	};
});
function handleDefaultResult(payload, def) {
	if (payload.value === void 0) payload.value = def.defaultValue;
	return payload;
}
var $ZodPrefault = /*@__PURE__*/ $constructor("$ZodPrefault", (inst, def) => {
	$ZodType.init(inst, def);
	inst._zod.optin = "defaulted";
	defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
	inst._zod.parse = (payload, ctx) => {
		if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
		if (payload.value === void 0) payload.value = def.defaultValue;
		return def.innerType._zod.run(payload, ctx);
	};
});
var $ZodNonOptional = /*@__PURE__*/ $constructor("$ZodNonOptional", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "values", (zod) => {
		const v = zod.def.innerType._zod.values;
		return v ? new Set([...v].filter((x) => x !== void 0)) : void 0;
	});
	inst._zod.parse = (payload, ctx) => {
		const result = def.innerType._zod.run(payload, ctx);
		if (result instanceof Promise) return result.then((result) => handleNonOptionalResult(result, inst));
		return handleNonOptionalResult(result, inst);
	};
});
function handleNonOptionalResult(payload, inst) {
	if (!payload.issues.length && payload.value === void 0) payload.issues.push({
		code: "invalid_type",
		expected: "nonoptional",
		input: payload.value,
		inst
	});
	return payload;
}
function handleCatchResult(payload, result, def, ctx) {
	if (!result.issues.length) {
		payload.value = result.value;
		if (result.memo) payload.memo = true;
		return payload;
	}
	payload.value = def.catchValue({
		...result,
		value: payload.value,
		error: { issues: result.issues.map((iss) => finalizeIssue(iss, ctx, config())) },
		input: payload.value
	});
	return payload;
}
var $ZodCatch = /*@__PURE__*/ $constructor("$ZodCatch", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
	defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
	defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
	inst._zod.parse = (payload, ctx) => {
		if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
		const result = def.innerType._zod.run({
			value: payload.value,
			issues: []
		}, ctx);
		if (result instanceof Promise) return result.then((result) => handleCatchResult(payload, result, def, ctx));
		return handleCatchResult(payload, result, def, ctx);
	};
});
var $ZodPipe = /*@__PURE__*/ $constructor("$ZodPipe", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "values", (zod) => zod.def.in._zod.values);
	defineLazyInternal(inst, "optin", (zod) => zod.def.in._zod.optin);
	defineLazyInternal(inst, "optout", (zod) => zod.def.out._zod.optout);
	defineLazyInternal(inst, "propValues", (zod) => zod.def.in._zod.propValues);
	inst._zod.parse = (payload, ctx) => {
		if (ctx.direction === "backward") {
			const right = def.out._zod.run(payload, ctx);
			if (right instanceof Promise) return right.then((right) => handlePipeResult(right, def.in, ctx));
			return handlePipeResult(right, def.in, ctx);
		}
		const left = def.in._zod.run(payload, ctx);
		if (left instanceof Promise) return left.then((left) => handlePipeResult(left, def.out, ctx));
		return handlePipeResult(left, def.out, ctx);
	};
});
function handlePipeResult(left, next, ctx) {
	if (left.issues.some((iss) => iss.code !== "unrecognized_keys")) {
		left.aborted = true;
		return left;
	}
	return next._zod.run({
		value: left.value,
		issues: left.issues
	}, ctx);
}
var $ZodReadonly = /*@__PURE__*/ $constructor("$ZodReadonly", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazyInternal(inst, "propValues", (zod) => zod.def.innerType._zod.propValues);
	defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
	defineLazyInternal(inst, "optin", (zod) => zod.def.innerType?._zod?.optin);
	defineLazyInternal(inst, "optout", (zod) => zod.def.innerType?._zod?.optout);
	inst._zod.parse = (payload, ctx) => {
		if (ctx.direction === "backward") return def.innerType._zod.run(payload, ctx);
		const result = def.innerType._zod.run(payload, ctx);
		if (result instanceof Promise) return result.then(handleReadonlyResult);
		return handleReadonlyResult(result);
	};
});
function handleReadonlyResult(payload) {
	if (!payload.memo) payload.value = Object.freeze(payload.value);
	return payload;
}
var $ZodLazy = /*@__PURE__*/ $constructor("$ZodLazy", (inst, def) => {
	$ZodType.init(inst, def);
	defineLazy(inst._zod, "innerType", () => {
		const d = def;
		if (!d._cachedInner) d._cachedInner = def.getter();
		return d._cachedInner;
	});
	defineLazyInternal(inst, "pattern", (zod) => zod.innerType?._zod?.pattern);
	defineLazyInternal(inst, "propValues", (zod) => zod.innerType?._zod?.propValues);
	defineLazyInternal(inst, "optin", (zod) => zod.innerType?._zod?.optin ?? void 0);
	defineLazyInternal(inst, "optout", (zod) => zod.innerType?._zod?.optout ?? void 0);
	inst._zod.parse = (payload, ctx) => {
		return inst._zod.innerType._zod.run(payload, ctx);
	};
});
var $ZodCustom = /*@__PURE__*/ $constructor("$ZodCustom", (inst, def) => {
	$ZodCheck.init(inst, def);
	$ZodType.init(inst, def);
	inst._zod.parse = (payload, _) => {
		return payload;
	};
	inst._zod.check = (payload) => {
		const input = payload.value;
		const r = def.fn(input);
		if (r instanceof Promise) return r.then((r) => handleRefineResult(r, payload, input, inst));
		handleRefineResult(r, payload, input, inst);
	};
});
function handleRefineResult(result, payload, input, inst) {
	if (!result) {
		const _iss = {
			code: "custom",
			input,
			inst,
			path: [...inst._zod.def.path ?? []],
			continue: !inst._zod.def.abort
		};
		if (inst._zod.def.params) _iss.params = inst._zod.def.params;
		payload.issues.push(issue(_iss));
	}
}
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/memoizer.js
var $ZodCyclicError = class extends Error {
	constructor() {
		super(`Cannot parse a reference cycle that closes through a transform`);
		this.name = "ZodCyclicError";
	}
};
/** Keyed off the context object every schema in one parse call already shares. */
var STATE = "~memo";
var NO_ISSUES = [];
function isRef(value) {
	return value !== null && typeof value === "object";
}
function cloneIssues(issues) {
	return issues.map((iss) => iss.path ? {
		...iss,
		path: iss.path.slice()
	} : { ...iss });
}
var recursive = /*@__PURE__*/ new WeakMap();
/** What the walk established, in order of certainty: ordered so the strongest answer among children wins. */
var NONE = 0;
var ASSUMED = 1;
var PROVEN = 2;
/** Whether this schema's subtree contains a cycle, so one parse can re-enter it. */
function isRecursive(inst, stack, resolve) {
	const cached = recursive.get(inst);
	if (cached !== void 0) return cached ? PROVEN : NONE;
	if (stack.has(inst)) return PROVEN;
	stack.add(inst);
	let result = NONE;
	const check = (child) => {
		if (result !== PROVEN && child?._zod) {
			const answer = isRecursive(child, stack, resolve);
			if (answer > result) result = answer;
		}
	};
	const shape = (sh, spread) => {
		let answer = NONE;
		for (const key of Reflect.ownKeys(sh)) {
			const desc = Object.getOwnPropertyDescriptor(sh, key);
			if (spread && !desc.enumerable) continue;
			const child = desc.get ? ASSUMED : desc.value?._zod ? isRecursive(desc.value, stack, resolve) : NONE;
			if (child > answer) answer = child;
		}
		return answer;
	};
	const merge = (answer) => {
		if (answer > result) result = answer;
	};
	const def = inst._zod.def;
	switch (def.type) {
		case "object": {
			const raw = rawShape(def);
			merge(raw ? shape(raw, true) : ASSUMED);
			check(def.catchall);
			break;
		}
		case "array":
			check(def.element);
			break;
		case "tuple":
			for (const el of def.items) check(el);
			check(def.rest);
			break;
		case "record":
		case "map":
			check(def.keyType);
			check(def.valueType);
			break;
		case "set":
			check(def.valueType);
			break;
		case "union":
			for (const el of def.options) check(el);
			break;
		case "intersection":
			check(def.left);
			check(def.right);
			break;
		case "optional":
		case "nullable":
		case "default":
		case "prefault":
		case "catch":
		case "readonly":
		case "nonoptional":
		case "promise":
		case "success":
			check(def.innerType);
			break;
		case "pipe":
			check(def.in);
			check(def.out);
			break;
		case "function":
			check(def.input);
			check(def.output);
			break;
		case "lazy": {
			const inner = def._cachedInner ?? (resolve ? inst._zod.innerType : void 0);
			merge(inner ? isRecursive(inner, stack, false) : ASSUMED);
			break;
		}
		case "template_literal":
		case "string":
		case "number":
		case "int":
		case "boolean":
		case "bigint":
		case "symbol":
		case "undefined":
		case "null":
		case "void":
		case "never":
		case "any":
		case "unknown":
		case "date":
		case "nan":
		case "enum":
		case "literal":
		case "file":
		case "transform":
		case "custom": break;
		default: for (const key in def) {
			const desc = Object.getOwnPropertyDescriptor(def, key);
			if (!desc || desc.get) continue;
			const value = desc.value;
			if (!value || typeof value !== "object") continue;
			if (value._zod) check(value);
			else if (Array.isArray(value)) for (const el of value) check(el);
		}
	}
	stack.delete(inst);
	return settle(inst, result);
}
/** An assumed answer must not outlive the resolution that settles it, so only a certain one is cached. */
function settle(inst, answer) {
	if (answer !== ASSUMED) recursive.set(inst, answer === PROVEN);
	return answer;
}
function bucketFor(state, inst) {
	let bucket = state.buckets.get(inst);
	if (!bucket) {
		bucket = /* @__PURE__ */ new WeakMap();
		state.buckets.set(inst, bucket);
	}
	return bucket;
}
var handoff;
var open$1 = [];
var memo = {
	alloc(_inst, payload, empty) {
		const bucket = handoff;
		if (!bucket) return empty;
		handoff = void 0;
		const entry = {
			value: empty,
			issues: null
		};
		bucket.set(payload.value, entry);
		open$1.push(entry);
		return empty;
	},
	guard(inst) {
		var _a;
		(_a = inst._zod).deferred ?? (_a.deferred = []);
		inst._zod.deferred.push(() => {
			const base = inst._zod.parse;
			const wrapped = (payload, ctx) => {
				if (ctx.direction !== "backward" && isBackEdge(ctx, payload.value)) throw new $ZodCyclicError();
				return base(payload, ctx);
			};
			inst._zod.parse = wrapped;
			if (inst._zod.run === base) inst._zod.run = wrapped;
		});
	},
	attach(inst) {
		var _a;
		let isRecursiveInst;
		let rechecked = false;
		let lastCtx;
		let lastBucket;
		(_a = inst._zod).deferred ?? (_a.deferred = []);
		inst._zod.deferred.push(() => {
			const base = inst._zod.parse;
			const wrapped = (payload, ctx) => {
				if (isRecursiveInst === void 0) {
					const walked = isRecursive(inst, /* @__PURE__ */ new Set(), false);
					if (walked === NONE) {
						inst._zod.parse = base;
						if (inst._zod.run === wrapped) inst._zod.run = base;
						return base(payload, ctx);
					}
					if (walked === PROVEN || rechecked) isRecursiveInst = true;
					else rechecked = true;
				}
				const input = payload.value;
				if (!isRef(input)) return base(payload, ctx);
				let state = ctx[STATE];
				if (!state) {
					state = {
						buckets: /* @__PURE__ */ new WeakMap(),
						backEdges: void 0
					};
					ctx[STATE] = state;
				}
				let bucket;
				if (lastCtx === ctx) bucket = lastBucket;
				else {
					bucket = bucketFor(state, inst);
					lastCtx = ctx;
					lastBucket = bucket;
				}
				const hit = bucket.get(input);
				if (hit) {
					payload.value = hit.value;
					if (hit.issues) {
						if (hit.issues.length) payload.issues.push(...cloneIssues(hit.issues));
					} else {
						payload.memo = true;
						state.backEdges ?? (state.backEdges = /* @__PURE__ */ new WeakSet());
						state.backEdges.add(hit.value);
					}
					return payload;
				}
				handoff = bucket;
				const depth = open$1.length;
				const result = base(payload, ctx);
				handoff = void 0;
				const entry = open$1.length > depth ? open$1.pop() : void 0;
				if (result instanceof Promise) return result.then((r) => {
					if (entry) entry.issues = r.issues.length ? cloneIssues(r.issues) : NO_ISSUES;
					return r;
				});
				if (entry) entry.issues = result.issues.length ? cloneIssues(result.issues) : NO_ISSUES;
				return result;
			};
			inst._zod.parse = wrapped;
			if (inst._zod.run === base) inst._zod.run = wrapped;
		});
	}
};
/** The memoizer that gives containers cycle support. `zod` installs it by default; `zod/mini` opts in with `config({ memoizer: memoizer() })`. */
function memoizer() {
	return memo;
}
/** Whether this value is a node a back-edge resolved to before it finished. */
function isBackEdge(ctx, value) {
	const backEdges = ctx[STATE]?.backEdges;
	return backEdges !== void 0 && isRef(value) && backEdges.has(value);
}
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/locales/en.js
var error = () => {
	const Sizable = {
		string: {
			unit: "characters",
			verb: "to have"
		},
		file: {
			unit: "bytes",
			verb: "to have"
		},
		array: {
			unit: "items",
			verb: "to have"
		},
		set: {
			unit: "items",
			verb: "to have"
		},
		map: {
			unit: "entries",
			verb: "to have"
		}
	};
	function getSizing(origin) {
		return Sizable[origin] ?? null;
	}
	const FormatDictionary = {
		regex: "input",
		email: "email address",
		url: "URL",
		emoji: "emoji",
		uuid: "UUID",
		uuidv4: "UUIDv4",
		uuidv6: "UUIDv6",
		nanoid: "nanoid",
		guid: "GUID",
		cuid: "cuid",
		cuid2: "cuid2",
		ulid: "ULID",
		xid: "XID",
		ksuid: "KSUID",
		datetime: "ISO datetime",
		date: "ISO date",
		time: "ISO time",
		duration: "ISO duration",
		ipv4: "IPv4 address",
		ipv6: "IPv6 address",
		mac: "MAC address",
		cidrv4: "IPv4 range",
		cidrv6: "IPv6 range",
		base64: "base64-encoded string",
		base64url: "base64url-encoded string",
		json_string: "JSON string",
		e164: "E.164 number",
		currency_code: "currency code",
		credit_card: "credit card number",
		iban: "IBAN",
		jwt: "JWT",
		template_literal: "input"
	};
	const TypeDictionary = { nan: "NaN" };
	function getTypeName(type, input) {
		if (type === "number" && typeof input === "number" && !Number.isFinite(input)) return String(input);
		return TypeDictionary[type] ?? type;
	}
	return (issue) => {
		switch (issue.code) {
			case "invalid_type": return `Invalid input: expected ${getTypeName(issue.expected)}, received ${getTypeName(parsedType(issue.input), issue.input)}`;
			case "invalid_value":
				if (issue.values.length === 1) return `Invalid input: expected ${stringifyPrimitive(issue.values[0])}`;
				return `Invalid option: expected one of ${joinValues(issue.values, "|")}`;
			case "too_big": {
				const adj = issue.exact ? "exactly " : issue.inclusive ? "<=" : "<";
				const sizing = getSizing(issue.origin);
				if (sizing) return `Too big: expected ${issue.origin ?? "value"} to have ${adj}${issue.maximum.toString()} ${sizing.unit ?? "elements"}`;
				return `Too big: expected ${issue.origin ?? "value"} to be ${adj}${issue.maximum.toString()}`;
			}
			case "too_small": {
				const adj = issue.exact ? "exactly " : issue.inclusive ? ">=" : ">";
				const sizing = getSizing(issue.origin);
				if (sizing) return `Too small: expected ${issue.origin} to have ${adj}${issue.minimum.toString()} ${sizing.unit}`;
				return `Too small: expected ${issue.origin} to be ${adj}${issue.minimum.toString()}`;
			}
			case "invalid_format": {
				const _issue = issue;
				if (_issue.format === "starts_with") return `Invalid string: must start with "${_issue.prefix}"`;
				if (_issue.format === "ends_with") return `Invalid string: must end with "${_issue.suffix}"`;
				if (_issue.format === "includes") return `Invalid string: must include "${_issue.includes}"`;
				if (_issue.format === "regex") return `Invalid string: must match pattern ${_issue.pattern}`;
				return `Invalid ${FormatDictionary[_issue.format] ?? issue.format}`;
			}
			case "not_multiple_of": return `Invalid number: must be a multiple of ${issue.divisor}`;
			case "unrecognized_keys": return `Unrecognized key${issue.keys.length > 1 ? "s" : ""}: ${joinValues(issue.keys, ", ")}`;
			case "invalid_key": return `Invalid key in ${issue.origin}`;
			case "invalid_union":
				if (issue.options && Array.isArray(issue.options) && issue.options.length > 0) return `Invalid discriminator value. Expected ${issue.options.map((o) => `'${o}'`).join(" | ")}`;
				if (issue.inclusive === false) return "Invalid input: more than one option matched";
				return "Invalid input";
			case "invalid_element": return `Invalid value in ${issue.origin}`;
			default: return `Invalid input`;
		}
	};
};
function en_default() {
	return { localeError: error() };
}
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/registries.js
var _a;
var $ZodRegistry = class {
	constructor() {
		this._map = /* @__PURE__ */ new WeakMap();
		this._idmap = /* @__PURE__ */ new Map();
	}
	add(schema, ..._meta) {
		const meta = _meta[0];
		this._map.set(schema, meta);
		if (meta && typeof meta === "object" && "id" in meta) this._idmap.set(meta.id, schema);
		return this;
	}
	clear() {
		this._map = /* @__PURE__ */ new WeakMap();
		this._idmap = /* @__PURE__ */ new Map();
		return this;
	}
	remove(schema) {
		const meta = this._map.get(schema);
		if (meta && typeof meta === "object" && "id" in meta) this._idmap.delete(meta.id);
		this._map.delete(schema);
		return this;
	}
	get(schema) {
		const p = schema._zod.parent;
		if (p) {
			const pm = { ...this.get(p) ?? {} };
			delete pm.id;
			const f = {
				...pm,
				...this._map.get(schema)
			};
			return Object.keys(f).length ? f : void 0;
		}
		return this._map.get(schema);
	}
	has(schema) {
		return this._map.has(schema);
	}
};
function registry() {
	return new $ZodRegistry();
}
(_a = globalThis).__zod_globalRegistry ?? (_a.__zod_globalRegistry = registry());
var globalRegistry = globalThis.__zod_globalRegistry;
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/api.js
function snapshotChecks(def) {
	if (def.checks) def.checks = [...def.checks];
	return def;
}
// @__NO_SIDE_EFFECTS__
function _string(Class, params) {
	return new Class(snapshotChecks({
		type: "string",
		...normalizeParams(params)
	}));
}
// @__NO_SIDE_EFFECTS__
function _email(Class, params) {
	return new Class({
		type: "string",
		format: "email",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _guid(Class, params) {
	return new Class({
		type: "string",
		format: "guid",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _uuid(Class, params) {
	return new Class({
		type: "string",
		format: "uuid",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _uuidv4(Class, params) {
	return new Class({
		type: "string",
		format: "uuid",
		check: "string_format",
		abort: false,
		version: "v4",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _uuidv6(Class, params) {
	return new Class({
		type: "string",
		format: "uuid",
		check: "string_format",
		abort: false,
		version: "v6",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _uuidv7(Class, params) {
	return new Class({
		type: "string",
		format: "uuid",
		check: "string_format",
		abort: false,
		version: "v7",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _url(Class, params) {
	return new Class({
		type: "string",
		format: "url",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _emoji(Class, params) {
	return new Class({
		type: "string",
		format: "emoji",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _nanoid(Class, params) {
	return new Class({
		type: "string",
		format: "nanoid",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
/**
* @deprecated CUID v1 is deprecated by its authors due to information leakage
* (timestamps embedded in the id). Use {@link _cuid2} instead.
* See https://github.com/paralleldrive/cuid.
*/
// @__NO_SIDE_EFFECTS__
function _cuid(Class, params) {
	return new Class({
		type: "string",
		format: "cuid",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _cuid2(Class, params) {
	return new Class({
		type: "string",
		format: "cuid2",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _ulid(Class, params) {
	return new Class({
		type: "string",
		format: "ulid",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _xid(Class, params) {
	return new Class({
		type: "string",
		format: "xid",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _ksuid(Class, params) {
	return new Class({
		type: "string",
		format: "ksuid",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _ipv4(Class, params) {
	return new Class({
		type: "string",
		format: "ipv4",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _ipv6(Class, params) {
	return new Class({
		type: "string",
		format: "ipv6",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _cidrv4(Class, params) {
	return new Class({
		type: "string",
		format: "cidrv4",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _cidrv6(Class, params) {
	return new Class({
		type: "string",
		format: "cidrv6",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _base64(Class, params) {
	return new Class({
		type: "string",
		format: "base64",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _base64url(Class, params) {
	return new Class({
		type: "string",
		format: "base64url",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _e164(Class, params) {
	return new Class({
		type: "string",
		format: "e164",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _jwt(Class, params) {
	return new Class({
		type: "string",
		format: "jwt",
		check: "string_format",
		abort: false,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _isoDateTime(Class, params) {
	return new Class({
		type: "string",
		format: "datetime",
		check: "string_format",
		offset: false,
		local: false,
		precision: null,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _isoDate(Class, params) {
	return new Class({
		type: "string",
		format: "date",
		check: "string_format",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _isoTime(Class, params) {
	return new Class({
		type: "string",
		format: "time",
		check: "string_format",
		precision: null,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _isoDuration(Class, params) {
	return new Class({
		type: "string",
		format: "duration",
		check: "string_format",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _number(Class, params) {
	return new Class(snapshotChecks({
		type: "number",
		checks: [],
		...normalizeParams(params)
	}));
}
// @__NO_SIDE_EFFECTS__
function _int(Class, params) {
	return new Class({
		type: "number",
		check: "number_format",
		abort: false,
		format: "safeint",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _boolean(Class, params) {
	return new Class({
		type: "boolean",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _null$1(Class, params) {
	return new Class({
		type: "null",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _unknown(Class) {
	return new Class({ type: "unknown" });
}
// @__NO_SIDE_EFFECTS__
function _never(Class, params) {
	return new Class({
		type: "never",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _lt(value, params) {
	return new $ZodCheckLessThan({
		check: "less_than",
		...normalizeParams(params),
		value,
		inclusive: false
	});
}
// @__NO_SIDE_EFFECTS__
function _lte(value, params) {
	return new $ZodCheckLessThan({
		check: "less_than",
		...normalizeParams(params),
		value,
		inclusive: true
	});
}
// @__NO_SIDE_EFFECTS__
function _gt(value, params) {
	return new $ZodCheckGreaterThan({
		check: "greater_than",
		...normalizeParams(params),
		value,
		inclusive: false
	});
}
// @__NO_SIDE_EFFECTS__
function _gte(value, params) {
	return new $ZodCheckGreaterThan({
		check: "greater_than",
		...normalizeParams(params),
		value,
		inclusive: true
	});
}
// @__NO_SIDE_EFFECTS__
function _multipleOf(value, params) {
	return new $ZodCheckMultipleOf({
		check: "multiple_of",
		...normalizeParams(params),
		value
	});
}
// @__NO_SIDE_EFFECTS__
function _maxLength(maximum, params) {
	return new $ZodCheckMaxLength({
		check: "max_length",
		...normalizeParams(params),
		maximum
	});
}
// @__NO_SIDE_EFFECTS__
function _minLength(minimum, params) {
	return new $ZodCheckMinLength({
		check: "min_length",
		...normalizeParams(params),
		minimum
	});
}
// @__NO_SIDE_EFFECTS__
function _length(length, params) {
	return new $ZodCheckLengthEquals({
		check: "length_equals",
		...normalizeParams(params),
		length
	});
}
// @__NO_SIDE_EFFECTS__
function _regex(pattern, params) {
	return new $ZodCheckRegex({
		check: "string_format",
		format: "regex",
		...normalizeParams(params),
		pattern
	});
}
// @__NO_SIDE_EFFECTS__
function _lowercase(params) {
	return new $ZodCheckLowerCase({
		check: "string_format",
		format: "lowercase",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _uppercase(params) {
	return new $ZodCheckUpperCase({
		check: "string_format",
		format: "uppercase",
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _includes(includes, params) {
	return new $ZodCheckIncludes({
		check: "string_format",
		format: "includes",
		...normalizeParams(params),
		includes
	});
}
// @__NO_SIDE_EFFECTS__
function _startsWith(prefix, params) {
	return new $ZodCheckStartsWith({
		check: "string_format",
		format: "starts_with",
		...normalizeParams(params),
		prefix
	});
}
// @__NO_SIDE_EFFECTS__
function _endsWith(suffix, params) {
	return new $ZodCheckEndsWith({
		check: "string_format",
		format: "ends_with",
		...normalizeParams(params),
		suffix
	});
}
// @__NO_SIDE_EFFECTS__
function _overwrite(tx) {
	return new $ZodCheckOverwrite({
		check: "overwrite",
		tx
	});
}
// @__NO_SIDE_EFFECTS__
function _normalize(form) {
	return /* @__PURE__ */ _overwrite((input) => input.normalize(form));
}
// @__NO_SIDE_EFFECTS__
function _trim() {
	return /* @__PURE__ */ _overwrite((input) => input.trim());
}
// @__NO_SIDE_EFFECTS__
function _toLowerCase() {
	return /* @__PURE__ */ _overwrite((input) => input.toLowerCase());
}
// @__NO_SIDE_EFFECTS__
function _toUpperCase() {
	return /* @__PURE__ */ _overwrite((input) => input.toUpperCase());
}
// @__NO_SIDE_EFFECTS__
function _slugify() {
	return /* @__PURE__ */ _overwrite((input) => slugify(input));
}
// @__NO_SIDE_EFFECTS__
function _array(Class, element, params) {
	return new Class({
		type: "array",
		element,
		...normalizeParams(params)
	});
}
// @__NO_SIDE_EFFECTS__
function _custom(Class, fn, _params) {
	const norm = normalizeParams(_params);
	norm.abort ?? (norm.abort = true);
	return new Class({
		type: "custom",
		check: "custom",
		fn,
		...norm
	});
}
// @__NO_SIDE_EFFECTS__
function _refine(Class, fn, _params) {
	return new Class({
		type: "custom",
		check: "custom",
		fn,
		...normalizeParams(_params)
	});
}
// @__NO_SIDE_EFFECTS__
function _superRefine(fn, params) {
	const ch = /* @__PURE__ */ _check((payload) => {
		payload.addIssue = (issue$2) => {
			if (typeof issue$2 === "string") payload.issues.push(issue(issue$2, payload.value, ch._zod.def));
			else {
				const _issue = issue$2;
				if (_issue.fatal) _issue.continue = false;
				_issue.code ?? (_issue.code = "custom");
				if (!("input" in _issue)) _issue.input = payload.value;
				_issue.inst ?? (_issue.inst = ch);
				_issue.continue ?? (_issue.continue = !ch._zod.def.abort);
				payload.issues.push(issue(_issue));
			}
		};
		return fn(payload.value, payload);
	}, params);
	return ch;
}
// @__NO_SIDE_EFFECTS__
function _check(fn, params) {
	const ch = new $ZodCheck({
		check: "custom",
		...normalizeParams(params)
	});
	ch._zod.check = fn;
	return ch;
}
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/to-json-schema.js
function assignProps(target, ...sources) {
	for (const source of sources) for (const key of Reflect.ownKeys(source)) if (Object.prototype.propertyIsEnumerable.call(source, key)) assignProp(target, key, source[key]);
	return target;
}
function initializeContext(params) {
	let target = params?.target ?? "draft-2020-12";
	if (target === "draft-4") target = "draft-04";
	if (target === "draft-7") target = "draft-07";
	return {
		processors: params.processors ?? {},
		metadataRegistry: params?.metadata ?? globalRegistry,
		target,
		unrepresentable: params?.unrepresentable ?? "throw",
		override: params?.override ?? (() => {}),
		io: params?.io ?? "output",
		counter: 0,
		seen: /* @__PURE__ */ new Map(),
		sharedDefsExtractedFor: void 0,
		sharedEmitDoneFor: void 0,
		cycles: params?.cycles ?? "ref",
		reused: params?.reused ?? "inline",
		intersections: [],
		deferred: [],
		external: params?.external ?? void 0
	};
}
/**
* Applies the `unrepresentable` setting at a site that has no JSON Schema equivalent. Throws
* `message` unless the setting (or the handler's return value) says otherwise. Returns `true` if a
* custom JSON Schema was written into `json`, in which case the caller must not write its own.
*/
function handleUnrepresentable(schema, ctx, json, params, message) {
	const result = typeof ctx.unrepresentable === "function" ? ctx.unrepresentable({
		zodSchema: schema,
		path: params.path,
		message
	}) : ctx.unrepresentable;
	if (result === "any") return false;
	if (result === void 0 || result === "throw") throw new Error(message);
	Object.assign(json, result);
	return true;
}
function processSchema(schema, ctx, _params = {
	path: [],
	schemaPath: []
}) {
	var _a;
	const def = schema._zod.def;
	const seen = ctx.seen.get(schema);
	if (seen) {
		seen.count++;
		if (_params.schemaPath.includes(schema)) seen.cycle = _params.path;
		return seen.schema;
	}
	const result = {
		schema: {},
		count: 1,
		cycle: void 0,
		path: _params.path
	};
	ctx.seen.set(schema, result);
	ctx.sharedDefsExtractedFor = void 0;
	ctx.sharedEmitDoneFor = void 0;
	const overrideSchema = schema._zod.toJSONSchema?.();
	if (overrideSchema) result.schema = overrideSchema;
	else {
		const params = {
			..._params,
			schemaPath: [..._params.schemaPath, schema],
			path: _params.path
		};
		if (schema._zod.processJSONSchema) schema._zod.processJSONSchema(ctx, result.schema, params);
		else {
			const _json = result.schema;
			const processor = ctx.processors[def.type];
			if (!processor) throw new Error(`[toJSONSchema]: Non-representable type encountered: ${def.type}`);
			processor(schema, ctx, _json, params);
		}
		const parent = schema._zod.parent;
		if (parent) {
			if (!result.ref) result.ref = parent;
			processSchema(parent, ctx, params);
			ctx.seen.get(parent).isParent = true;
		}
	}
	const meta = ctx.metadataRegistry.get(schema);
	if (meta) assignProps(result.schema, meta);
	if (ctx.io === "input" && isTransforming(schema)) {
		delete result.schema.examples;
		delete result.schema.default;
	}
	if (ctx.io === "input" && "_prefault" in result.schema) (_a = result.schema).default ?? (_a.default = result.schema._prefault);
	delete result.schema._prefault;
	return ctx.seen.get(schema).schema;
}
function encodeJSONPointerSegment(segment) {
	return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}
function extractDefs(ctx, schema) {
	const root = ctx.seen.get(schema);
	if (!root) throw new Error("Unprocessed schema. This is a bug in Zod.");
	if (ctx.external && ctx.sharedDefsExtractedFor === ctx.external) return;
	const idToSchema = /* @__PURE__ */ new Map();
	for (const entry of ctx.seen.entries()) {
		const id = ctx.metadataRegistry.get(entry[0])?.id;
		if (id) {
			const existing = idToSchema.get(id);
			if (existing && existing !== entry[0]) throw new Error(`Duplicate schema id "${id}" detected during JSON Schema conversion. Two different schemas cannot share the same id when converted together.`);
			idToSchema.set(id, entry[0]);
		}
	}
	const makeURI = (entry) => {
		const defsSegment = ctx.target === "draft-2020-12" ? "$defs" : "definitions";
		if (ctx.external) {
			const externalId = ctx.external.registry.get(entry[0])?.id;
			const uriGenerator = ctx.external.uri ?? ((id) => id);
			if (externalId) return { ref: uriGenerator(externalId) };
			const id = entry[1].defId ?? entry[1].schema.id ?? `schema${ctx.counter++}`;
			entry[1].defId = id;
			return {
				defId: id,
				ref: `${uriGenerator("__shared")}#/${defsSegment}/${encodeJSONPointerSegment(id)}`
			};
		}
		const uriPrefix = `#`;
		const defUriPrefix = `${uriPrefix}/${defsSegment}/`;
		if (entry[1] === root && !entry[1].schema.id) return { ref: uriPrefix };
		const defId = entry[1].schema.id ?? `__schema${ctx.counter++}`;
		return {
			defId,
			ref: defUriPrefix + encodeJSONPointerSegment(defId)
		};
	};
	const extractToDef = (entry) => {
		if (entry[1].schema.$ref) return;
		const seen = entry[1];
		const { ref, defId } = makeURI(entry);
		seen.def = { ...seen.schema };
		if (defId) seen.defId = defId;
		const schema = seen.schema;
		for (const key in schema) delete schema[key];
		schema.$ref = ref;
	};
	if (ctx.cycles === "throw") for (const entry of ctx.seen.entries()) {
		const seen = entry[1];
		if (seen.cycle) throw new Error(`Cycle detected: #/${seen.cycle?.join("/")}/<root>

Set the \`cycles\` parameter to \`"ref"\` to resolve cyclical schemas with defs.`);
	}
	for (const entry of ctx.seen.entries()) {
		const seen = entry[1];
		if (schema === entry[0]) {
			extractToDef(entry);
			continue;
		}
		if (ctx.external) {
			const ext = ctx.external.registry.get(entry[0])?.id;
			if (schema !== entry[0] && ext) {
				extractToDef(entry);
				continue;
			}
		}
		if (ctx.metadataRegistry.get(entry[0])?.id) {
			extractToDef(entry);
			continue;
		}
		if (seen.cycle) {
			extractToDef(entry);
			continue;
		}
		if (seen.count > 1) {
			if (ctx.reused === "ref") extractToDef(entry);
		}
	}
	if (ctx.external) ctx.sharedDefsExtractedFor = ctx.external;
}
/** Rewrites `anyOf: [{type: "a"}, {type: "b"}]` to `type: ["a", "b"]`, which every JSON Schema draft treats as equivalent and most consumers render far better for the nullable case. Only branches that are a bare type assertion qualify — anything carrying a constraint, `$ref`, `const` or metadata is left alone. Runs after `flattenRef`, so a branch an override decorated or `$defs` extraction turned into a `$ref` is no longer bare and correctly stays in `anyOf`. `oneOf` is excluded: `integer` and `number` overlap, so "exactly one" and "at least one" are not the same there. OpenAPI 3.0 is excluded: its `type` must be a single string. */
function compactTypeUnion(schema) {
	const options = schema.anyOf;
	if (!Array.isArray(options) || options.length === 0 || schema.type !== void 0) return;
	const types = [];
	for (const option of options) {
		if (!option || typeof option !== "object") return;
		compactTypeUnion(option);
		const keys = Object.keys(option);
		if (keys.length !== 1 || keys[0] !== "type") return;
		const type = option.type;
		for (const member of Array.isArray(type) ? type : [type]) {
			if (typeof member !== "string") return;
			if (!types.includes(member)) types.push(member);
		}
	}
	delete schema.anyOf;
	schema.type = types.length === 1 ? types[0] : types;
}
/** Keywords `foldIntersection` knows how to combine. Anything else — `$ref`, `patternProperties`,
* an annotation like `description` — makes a member unfoldable, so a constraint this does not
* understand leaves the `allOf` alone instead of being silently dropped or misattributed. */
var FOLDABLE_KEYS = /* @__PURE__ */ new Set([
	"type",
	"properties",
	"required",
	"additionalProperties"
]);
var UNION_KEYS = ["oneOf", "anyOf"];
/** A member's constraint on a key it does not declare itself. A `catchall` states one; `false`, an absent `additionalProperties`, and the empty schema a loose object emits state nothing. */
function undeclaredConstraint(member) {
	const extra = member.additionalProperties;
	if (extra === void 0 || extra === false || typeof extra !== "object" || extra === null) return null;
	return Object.keys(extra).length ? extra : null;
}
/** Combines object members into the single object they describe together, or returns `null` if any of them carries a keyword outside {@link FOLDABLE_KEYS}. */
function foldObjects(members) {
	const objects = [];
	for (const member of members) {
		if (typeof member !== "object" || member.type !== "object") return null;
		for (const key in member) if (!FOLDABLE_KEYS.has(key)) return null;
		objects.push(member);
	}
	const properties = {};
	const required = /* @__PURE__ */ new Set();
	for (const object of objects) {
		for (const key in object.properties) {
			if (Object.prototype.hasOwnProperty.call(properties, key)) continue;
			const parts = [];
			for (const other of objects) {
				const part = other.properties?.[key] ?? undeclaredConstraint(other);
				if (part === null || part === void 0) continue;
				if (!parts.some((seen) => JSON.stringify(seen) === JSON.stringify(part))) parts.push(part);
			}
			assignProp(properties, key, parts.length === 1 ? parts[0] : foldObjects(parts) ?? { allOf: parts });
		}
		for (const key of object.required ?? []) required.add(key);
	}
	const folded = {
		type: "object",
		properties
	};
	if (required.size) folded.required = [...required];
	if (objects.every((object) => object.additionalProperties === false)) folded.additionalProperties = false;
	else {
		const constraints = [];
		for (const object of objects) {
			const constraint = undeclaredConstraint(object);
			if (constraint && !constraints.some((seen) => JSON.stringify(seen) === JSON.stringify(constraint))) constraints.push(constraint);
		}
		if (constraints.length === 1) folded.additionalProperties = constraints[0];
		else if (constraints.length > 1) folded.additionalProperties = { allOf: constraints };
	}
	return folded;
}
/** `additionalProperties` in an `allOf` member sees only that member's own `properties`, so two
* closed object members reject each other's keys and the schema validates nothing. Zod's parser
* pools the key sets instead — `handleIntersectionResults` reports a key as unrecognized only when
* *every* side rejects it — so the emitted schema has to pool them too, and folding the members
* into one object is the encoding that says so on every target.
*
* This runs from `finalize`, after `extractDefs`, which is what keeps it clear of the `$ref`
* machinery: a member extracted into `$defs` is already a `$ref` by now and declines to fold, so it
* keeps its reference and its own closedness rather than being inlined as a stale copy. */
function foldIntersection(json) {
	const allOf = json.allOf;
	if (!Array.isArray(allOf) || allOf.length < 2) return;
	for (const key of FOLDABLE_KEYS) if (key in json) return;
	const unions = allOf.filter((m) => UNION_KEYS.some((k) => Array.isArray(m[k])));
	let folded = null;
	if (!unions.length) folded = foldObjects(allOf);
	else {
		const union = unions[0];
		const keyword = UNION_KEYS.find((k) => Array.isArray(union[k]));
		if (Object.keys(union).length !== 1) return;
		const rest = allOf.filter((m) => m !== union);
		const branches = union[keyword].map((branch) => foldObjects([...rest, branch]));
		if (branches.some((b) => !b)) return;
		folded = { [keyword]: branches };
	}
	if (!folded) return;
	delete json.allOf;
	assignProps(json, folded);
}
function finalize(ctx, schema) {
	const root = ctx.seen.get(schema);
	if (!root) throw new Error("Unprocessed schema. This is a bug in Zod.");
	const flattenRef = (zodSchema) => {
		const seen = ctx.seen.get(zodSchema);
		if (seen.ref === null) return;
		const schema = seen.def ?? seen.schema;
		const _cached = { ...schema };
		const ref = seen.ref;
		seen.ref = null;
		if (ref) {
			flattenRef(ref);
			const refSeen = ctx.seen.get(ref);
			const refSchema = refSeen.schema;
			if (refSchema.$ref && (ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0")) {
				schema.allOf = schema.allOf ?? [];
				schema.allOf.push(refSchema);
			} else assignProps(schema, refSchema);
			assignProps(schema, _cached);
			if (zodSchema._zod.parent === ref) for (const key in schema) {
				if (key === "$ref" || key === "allOf") continue;
				if (!(key in _cached)) delete schema[key];
			}
			if (refSchema.$ref && refSeen.def) for (const key in schema) {
				if (key === "$ref" || key === "allOf") continue;
				if (key in refSeen.def && JSON.stringify(schema[key]) === JSON.stringify(refSeen.def[key])) delete schema[key];
			}
		}
		const parent = zodSchema._zod.parent;
		if (parent && parent !== ref) {
			flattenRef(parent);
			const parentSeen = ctx.seen.get(parent);
			if (parentSeen?.schema.$ref) {
				schema.$ref = parentSeen.schema.$ref;
				if (parentSeen.def) for (const key in schema) {
					if (key === "$ref" || key === "allOf") continue;
					if (key in parentSeen.def && JSON.stringify(schema[key]) === JSON.stringify(parentSeen.def[key])) delete schema[key];
				}
			}
		}
		ctx.override({
			zodSchema,
			jsonSchema: schema,
			path: seen.path ?? []
		});
	};
	if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) {
		for (const entry of [...ctx.seen.entries()].reverse()) flattenRef(entry[0]);
		if (ctx.target !== "openapi-3.0") for (const entry of ctx.seen.entries()) compactTypeUnion(entry[1].def ?? entry[1].schema);
		for (const rewrite of ctx.deferred) rewrite();
		if (ctx.intersections.length) {
			const carriers = /* @__PURE__ */ new Map();
			for (const seen of ctx.seen.values()) for (const json of [seen.schema, seen.def]) {
				const allOf = json?.allOf;
				if (!Array.isArray(allOf)) continue;
				const existing = carriers.get(allOf);
				if (existing) existing.push(json);
				else carriers.set(allOf, [json]);
			}
			for (const allOf of ctx.intersections) for (const json of carriers.get(allOf) ?? []) foldIntersection(json);
		}
	}
	const result = {};
	if (ctx.target === "draft-2020-12") result.$schema = "https://json-schema.org/draft/2020-12/schema";
	else if (ctx.target === "draft-07") result.$schema = "http://json-schema.org/draft-07/schema#";
	else if (ctx.target === "draft-04") result.$schema = "http://json-schema.org/draft-04/schema#";
	else if (ctx.target === "openapi-3.0") {}
	if (ctx.external?.uri) {
		const id = ctx.external.registry.get(schema)?.id;
		if (!id) throw new Error("Schema is missing an `id` property");
		result.$id = ctx.external.uri(id);
	}
	assignProps(result, root.defId ? root.schema : root.def ?? root.schema);
	const rootMetaId = ctx.metadataRegistry.get(schema)?.id;
	if (rootMetaId !== void 0 && result.id === rootMetaId) delete result.id;
	const defs = ctx.external?.defs ?? {};
	if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) for (const entry of ctx.seen.entries()) {
		const seen = entry[1];
		if (seen.def && seen.defId) {
			if (seen.def.id === seen.defId) delete seen.def.id;
			assignProp(defs, seen.defId, seen.def);
		}
	}
	if (ctx.external) ctx.sharedEmitDoneFor = ctx.external;
	if (ctx.external) {} else if (Object.keys(defs).length > 0) {
		if (ctx.target === "draft-2020-12") result.$defs = defs;
		else result.definitions = defs;
	}
	try {
		const finalized = JSON.parse(JSON.stringify(result));
		Object.defineProperty(finalized, "~standard", {
			value: {
				...schema["~standard"],
				jsonSchema: {
					input: createStandardJSONSchemaMethod(schema, "input", ctx.processors),
					output: createStandardJSONSchemaMethod(schema, "output", ctx.processors)
				}
			},
			enumerable: false,
			writable: false
		});
		return finalized;
	} catch (_err) {
		throw new Error("Error converting schema to JSON.");
	}
}
function isTransforming(_schema, _ctx) {
	const ctx = _ctx ?? { seen: /* @__PURE__ */ new Set() };
	if (ctx.seen.has(_schema)) return false;
	ctx.seen.add(_schema);
	const def = _schema._zod.def;
	if (def.type === "transform") return true;
	if (def.type === "array") return isTransforming(def.element, ctx);
	if (def.type === "set") return isTransforming(def.valueType, ctx);
	if (def.type === "lazy") return isTransforming(def.getter(), ctx);
	if (def.type === "promise" || def.type === "optional" || def.type === "nonoptional" || def.type === "nullable" || def.type === "readonly" || def.type === "default" || def.type === "prefault" || def.type === "catch") return isTransforming(def.innerType, ctx);
	if (def.type === "intersection") return isTransforming(def.left, ctx) || isTransforming(def.right, ctx);
	if (def.type === "record" || def.type === "map") return isTransforming(def.keyType, ctx) || isTransforming(def.valueType, ctx);
	if (def.type === "pipe") {
		if (_schema._zod.traits.has("$ZodCodec")) return true;
		return isTransforming(def.in, ctx) || isTransforming(def.out, ctx);
	}
	if (def.type === "object") {
		for (const key in def.shape) if (isTransforming(def.shape[key], ctx)) return true;
		return false;
	}
	if (def.type === "union") {
		for (const option of def.options) if (isTransforming(option, ctx)) return true;
		return false;
	}
	if (def.type === "tuple") {
		for (const item of def.items) if (isTransforming(item, ctx)) return true;
		if (def.rest && isTransforming(def.rest, ctx)) return true;
		return false;
	}
	return false;
}
/**
* Creates a toJSONSchema method for a schema instance.
* This encapsulates the logic of initializing context, processing, extracting defs, and finalizing.
*/
var createToJSONSchemaMethod = (schema, processors = {}) => (params) => {
	const ctx = initializeContext({
		...params,
		processors
	});
	processSchema(schema, ctx);
	extractDefs(ctx, schema);
	return finalize(ctx, schema);
};
var createStandardJSONSchemaMethod = (schema, io, processors = {}) => (params) => {
	const { libraryOptions, target } = params ?? {};
	const ctx = initializeContext({
		...libraryOptions ?? {},
		target,
		io,
		processors
	});
	processSchema(schema, ctx);
	extractDefs(ctx, schema);
	return finalize(ctx, schema);
};
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/core/json-schema-processors.js
var narrowMin = (agg, key, value) => {
	if (agg[key] === void 0 || value > agg[key]) agg[key] = value;
};
var narrowMax = (agg, key, value) => {
	if (agg[key] === void 0 || value < agg[key]) agg[key] = value;
};
var narrowBoth = (agg, value) => {
	narrowMin(agg, "minimum", value);
	narrowMax(agg, "maximum", value);
};
var addDivisor = (agg, value) => {
	agg.multipleOf ?? (agg.multipleOf = []);
	if (!agg.multipleOf.includes(value)) agg.multipleOf.push(value);
};
var addPattern = (agg, pattern) => {
	agg.patterns ?? (agg.patterns = /* @__PURE__ */ new Set());
	agg.patterns.add(pattern);
};
var intersectMime = (agg, mime) => {
	agg.mime = agg.mime ? agg.mime.filter((m) => mime.includes(m)) : [...mime];
};
var setFormat = (agg, format) => {
	agg.format = format;
	if (format.includes("int")) agg.isInt = true;
};
var minContributor = (agg, def) => narrowMin(agg, "minimum", def.minimum);
var maxContributor = (agg, def) => narrowMax(agg, "maximum", def.maximum);
var formatContributor = (ranges) => (agg, def) => {
	setFormat(agg, def.format);
	const [minimum, maximum] = ranges[def.format];
	narrowMin(agg, "minimum", minimum);
	narrowMax(agg, "maximum", maximum);
};
var contributors = {
	greater_than: (agg, def) => narrowMin(agg, def.inclusive ? "minimum" : "exclusiveMinimum", def.value),
	less_than: (agg, def) => narrowMax(agg, def.inclusive ? "maximum" : "exclusiveMaximum", def.value),
	multiple_of: (agg, def) => addDivisor(agg, def.value),
	number_format: formatContributor(NUMBER_FORMAT_RANGES),
	bigint_format: formatContributor(BIGINT_FORMAT_RANGES),
	min_length: minContributor,
	max_length: maxContributor,
	length_equals: (agg, def) => narrowBoth(agg, def.length),
	min_size: minContributor,
	max_size: maxContributor,
	size_equals: (agg, def) => narrowBoth(agg, def.size),
	string_format: (agg, def) => {
		setFormat(agg, def.format);
		if (def.pattern) addPattern(agg, def.pattern);
		if (def.format === "base64" || def.format === "base64url") agg.contentEncoding = def.format;
		if (def.local || def.precision === -1) agg.laxFormat = true;
	},
	mime_type: (agg, def) => intersectMime(agg, def.mime)
};
function aggregateChecks(schema) {
	const agg = {};
	const def = schema._zod.def;
	const list = schema._zod.traits.has("$ZodCheck") ? [schema, ...def.checks ?? []] : def.checks ?? [];
	for (const ch of list) contributors[ch._zod.def.check]?.(agg, ch._zod.def);
	const bag = schema._zod.bag;
	if (bag.minimum !== void 0) narrowMin(agg, "minimum", bag.minimum);
	if (bag.exclusiveMinimum !== void 0) narrowMin(agg, "exclusiveMinimum", bag.exclusiveMinimum);
	if (bag.maximum !== void 0) narrowMax(agg, "maximum", bag.maximum);
	if (bag.exclusiveMaximum !== void 0) narrowMax(agg, "exclusiveMaximum", bag.exclusiveMaximum);
	if (bag.multipleOf !== void 0) addDivisor(agg, bag.multipleOf);
	if (bag.format !== void 0) {
		agg.format ?? (agg.format = bag.format);
		if (bag.format.includes("int")) agg.isInt = true;
	}
	if (bag.mime) intersectMime(agg, bag.mime);
	for (const pattern of bag.patterns ?? []) addPattern(agg, pattern);
	return agg;
}
var formatMap = {
	guid: "uuid",
	url: "uri",
	datetime: "date-time",
	json_string: "json-string",
	regex: ""
};
var exactPatterns = /* @__PURE__ */ new Map([[base64Charset, base64], [base64urlCharset, base64url]]);
var exactPattern = (p) => exactPatterns.get(p) ?? p;
var stringProcessor = (schema, ctx, _json, _params) => {
	const json = _json;
	json.type = "string";
	const { minimum, maximum, format, patterns, contentEncoding, laxFormat } = aggregateChecks(schema);
	if (typeof minimum === "number") json.minLength = minimum;
	if (typeof maximum === "number") json.maxLength = maximum;
	if (format) {
		json.format = formatMap[format] ?? format;
		if (json.format === "") delete json.format;
		if (format === "time" || laxFormat) delete json.format;
	}
	if (contentEncoding) json.contentEncoding = contentEncoding;
	if (patterns && patterns.size > 0) {
		const patternList = [...patterns].map(exactPattern);
		if (patternList.length === 1) json.pattern = patternList[0].source;
		else if (patternList.length > 1) json.allOf = [...patternList.map((regex) => ({
			...ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0" ? { type: "string" } : {},
			pattern: regex.source
		}))];
	}
};
var numberProcessor = (schema, ctx, _json, params) => {
	const json = _json;
	const { minimum, maximum, multipleOf, exclusiveMaximum, exclusiveMinimum, isInt } = aggregateChecks(schema);
	json.type = isInt ? "integer" : "number";
	const exMin = typeof exclusiveMinimum === "number" && exclusiveMinimum >= (minimum ?? Number.NEGATIVE_INFINITY);
	const exMax = typeof exclusiveMaximum === "number" && exclusiveMaximum <= (maximum ?? Number.POSITIVE_INFINITY);
	const legacy = ctx.target === "draft-04" || ctx.target === "openapi-3.0";
	if (exMin) {
		if (legacy) {
			json.minimum = exclusiveMinimum;
			json.exclusiveMinimum = true;
		} else json.exclusiveMinimum = exclusiveMinimum;
	} else if (typeof minimum === "number") json.minimum = minimum;
	if (exMax) {
		if (legacy) {
			json.maximum = exclusiveMaximum;
			json.exclusiveMaximum = true;
		} else json.exclusiveMaximum = exclusiveMaximum;
	} else if (typeof maximum === "number") json.maximum = maximum;
	if (multipleOf) {
		const divisors = /* @__PURE__ */ new Set();
		for (const divisor of multipleOf) if (Number.isFinite(divisor) && divisor !== 0) divisors.add(Math.abs(divisor));
		else handleUnrepresentable(schema, ctx, json, params, `A multipleOf divisor of ${divisor} cannot be represented in JSON Schema`);
		const [first, ...rest] = divisors;
		if (first !== void 0) json.multipleOf = first;
		if (rest.length) json.allOf = [...json.allOf ?? [], ...rest.map((m) => ({ multipleOf: m }))];
	}
};
var booleanProcessor = (_schema, _ctx, json, _params) => {
	json.type = "boolean";
};
var bigintProcessor = (schema, ctx, json, params) => {
	handleUnrepresentable(schema, ctx, json, params, "BigInt cannot be represented in JSON Schema");
};
var symbolProcessor = (schema, ctx, json, params) => {
	handleUnrepresentable(schema, ctx, json, params, "Symbols cannot be represented in JSON Schema");
};
var nullProcessor = (_schema, ctx, json, _params) => {
	if (ctx.target === "openapi-3.0") {
		json.type = "string";
		json.nullable = true;
		json.enum = [null];
	} else json.type = "null";
};
var undefinedProcessor = (schema, ctx, json, params) => {
	handleUnrepresentable(schema, ctx, json, params, "Undefined cannot be represented in JSON Schema");
};
var voidProcessor = (schema, ctx, json, params) => {
	handleUnrepresentable(schema, ctx, json, params, "Void cannot be represented in JSON Schema");
};
var neverProcessor = (_schema, _ctx, json, _params) => {
	json.not = {};
};
var anyProcessor = (_schema, _ctx, _json, _params) => {};
var unknownProcessor = (_schema, _ctx, _json, _params) => {};
var dateProcessor = (schema, ctx, json, params) => {
	handleUnrepresentable(schema, ctx, json, params, "Date cannot be represented in JSON Schema");
};
var enumProcessor = (schema, _ctx, json, _params) => {
	const def = schema._zod.def;
	const values = getEnumValues(def.entries);
	if (values.length === 0) {
		json.not = {};
		return;
	}
	if (values.every((v) => typeof v === "number")) json.type = "number";
	if (values.every((v) => typeof v === "string")) json.type = "string";
	json.enum = values;
};
var literalProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	if (def.values.length === 0) {
		json.not = {};
		return;
	}
	const vals = [];
	for (const val of def.values) if (val === void 0) {
		if (handleUnrepresentable(schema, ctx, json, params, "Literal `undefined` cannot be represented in JSON Schema")) return;
	} else if (typeof val === "bigint") {
		if (handleUnrepresentable(schema, ctx, json, params, "BigInt literals cannot be represented in JSON Schema")) return;
		vals.push(Number(val));
	} else vals.push(val);
	if (vals.length === 0) {} else if (vals.length === 1) {
		const val = vals[0];
		json.type = val === null ? "null" : typeof val;
		if (ctx.target === "draft-04" || ctx.target === "openapi-3.0") json.enum = [val];
		else json.const = val;
	} else {
		if (vals.every((v) => typeof v === "number")) json.type = "number";
		if (vals.every((v) => typeof v === "string")) json.type = "string";
		if (vals.every((v) => typeof v === "boolean")) json.type = "boolean";
		if (vals.every((v) => v === null)) json.type = "null";
		json.enum = vals;
	}
};
var nanProcessor = (schema, ctx, json, params) => {
	handleUnrepresentable(schema, ctx, json, params, "NaN cannot be represented in JSON Schema");
};
var templateLiteralProcessor = (schema, _ctx, json, _params) => {
	const _json = json;
	const pattern = schema._zod.pattern;
	if (!pattern) throw new Error("Pattern not found in template literal");
	_json.type = "string";
	_json.pattern = pattern.source;
};
var fileProcessor = (schema, _ctx, json, _params) => {
	const _json = json;
	_json.type = "string";
	_json.format = "binary";
	_json.contentEncoding = "binary";
	const { minimum, maximum, mime } = aggregateChecks(schema);
	if (minimum !== void 0) _json.minLength = minimum;
	if (maximum !== void 0) _json.maxLength = maximum;
	if (!mime) return;
	if (mime.length === 0) _json.not = {};
	else if (mime.length === 1) _json.contentMediaType = mime[0];
	else _json.anyOf = mime.map((m) => ({ contentMediaType: m }));
};
var successProcessor = (_schema, _ctx, json, _params) => {
	json.type = "boolean";
};
var customProcessor = (schema, ctx, json, params) => {
	handleUnrepresentable(schema, ctx, json, params, "Custom types cannot be represented in JSON Schema");
};
var functionProcessor = (schema, ctx, json, params) => {
	handleUnrepresentable(schema, ctx, json, params, "Function types cannot be represented in JSON Schema");
};
var transformProcessor = (schema, ctx, json, params) => {
	handleUnrepresentable(schema, ctx, json, params, "Transforms cannot be represented in JSON Schema");
};
var mapProcessor = (schema, ctx, json, params) => {
	handleUnrepresentable(schema, ctx, json, params, "Map cannot be represented in JSON Schema");
};
var setProcessor = (schema, ctx, json, params) => {
	handleUnrepresentable(schema, ctx, json, params, "Set cannot be represented in JSON Schema");
};
var arrayProcessor = (schema, ctx, _json, params) => {
	const json = _json;
	const def = schema._zod.def;
	const { minimum, maximum } = aggregateChecks(schema);
	if (typeof minimum === "number") json.minItems = minimum;
	if (typeof maximum === "number") json.maxItems = maximum;
	json.type = "array";
	json.items = processSchema(def.element, ctx, {
		...params,
		path: [...params.path, "items"]
	});
};
function inputOptin(schema) {
	const def = schema._zod.def;
	if (def.type === "pipe" && def.in._zod.traits.has("$ZodTransform")) return inputOptin(def.out);
	if (def.type === "catch") return inputOptin(def.innerType);
	return schema._zod.optin;
}
var objectProcessor = (schema, ctx, _json, params) => {
	const json = _json;
	const def = schema._zod.def;
	const shape = def.shape;
	if (Object.getOwnPropertySymbols(shape).length && handleUnrepresentable(schema, ctx, json, params, "Symbol keys cannot be represented in JSON Schema")) return;
	json.type = "object";
	json.properties = {};
	for (const key in shape) assignProp(json.properties, key, processSchema(shape[key], ctx, {
		...params,
		path: [
			...params.path,
			"properties",
			key
		]
	}));
	const requiredKeys = [];
	for (const key of Object.keys(shape)) {
		const field = def.shape[key];
		if (ctx.io === "input" ? inputOptin(field) === void 0 : field._zod.optout === void 0) requiredKeys.push(key);
	}
	if (requiredKeys.length > 0) json.required = requiredKeys;
	if (def.catchall?._zod.def.type === "never") json.additionalProperties = false;
	else if (!def.catchall) {
		if (ctx.io === "output") json.additionalProperties = false;
	} else if (def.catchall) json.additionalProperties = processSchema(def.catchall, ctx, {
		...params,
		path: [...params.path, "additionalProperties"]
	});
};
var unionProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	const isExclusive = def.inclusive === false;
	const options = def.options.map((x, i) => processSchema(x, ctx, {
		...params,
		path: [
			...params.path,
			isExclusive ? "oneOf" : "anyOf",
			i
		]
	}));
	if (isExclusive) json.oneOf = options;
	else json.anyOf = options;
};
var intersectionProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	const a = processSchema(def.left, ctx, {
		...params,
		path: [
			...params.path,
			"allOf",
			0
		]
	});
	const b = processSchema(def.right, ctx, {
		...params,
		path: [
			...params.path,
			"allOf",
			1
		]
	});
	const isSimpleIntersection = (val) => "allOf" in val && Object.keys(val).length === 1;
	const allOf = [...isSimpleIntersection(a) ? a.allOf : [a], ...isSimpleIntersection(b) ? b.allOf : [b]];
	json.allOf = allOf;
	ctx.intersections.push(allOf);
};
var tupleProcessor = (schema, ctx, _json, params) => {
	const json = _json;
	const def = schema._zod.def;
	json.type = "array";
	const prefixPath = ctx.target === "draft-2020-12" ? "prefixItems" : "items";
	const restPath = ctx.target === "draft-2020-12" ? "items" : ctx.target === "openapi-3.0" ? "items" : "additionalItems";
	const prefixItems = def.items.map((x, i) => processSchema(x, ctx, {
		...params,
		path: [
			...params.path,
			prefixPath,
			i
		]
	}));
	const rest = def.rest ? processSchema(def.rest, ctx, {
		...params,
		path: [
			...params.path,
			restPath,
			...ctx.target === "openapi-3.0" ? [def.items.length] : []
		]
	}) : null;
	let minItems = def.items.length;
	while (minItems > 0) {
		const item = def.items[minItems - 1];
		if (!(ctx.io === "input" ? inputOptin(item) !== void 0 : item._zod.optout === "optional")) break;
		minItems--;
	}
	const maxItems = def.items.length;
	const isClosed = !def.rest;
	if (ctx.target === "draft-2020-12") {
		json.prefixItems = prefixItems;
		if (isClosed) json.items = false;
		else if (rest) json.items = rest;
		if (minItems > 0) json.minItems = minItems;
		if (isClosed) json.maxItems = maxItems;
	} else if (ctx.target === "openapi-3.0") {
		json.items = { anyOf: prefixItems };
		if (rest) json.items.anyOf.push(rest);
		if (minItems > 0) json.minItems = minItems;
		if (isClosed) json.maxItems = maxItems;
	} else {
		json.items = prefixItems;
		if (isClosed) json.additionalItems = false;
		else if (rest) json.additionalItems = rest;
		if (minItems > 0) json.minItems = minItems;
		if (isClosed) json.maxItems = maxItems;
	}
	const { minimum, maximum } = aggregateChecks(schema);
	if (typeof minimum === "number") json.minItems = minimum;
	if (typeof maximum === "number") json.maxItems = maximum;
};
/** JSON object keys are always strings, so a numeric record key schema is re-expressed over the
* numeric-string form the record parser matches. Deferred to `finalize`, after the flatten: a key
* behind a wrapper only carries its own `type` before then, and a union key only has its branches.
*
* A numeric bound cannot apply to a property name, so `minimum` and its siblings are dropped rather
* than carried over: keeping them beside `type: "string"` reproduces the match-nothing schema this
* exists to fix. A key that carries one therefore emits wider than the record parses — `z.record(z.number().min(5), V)`
* accepts `"3"` — which is the deliberate trade, since throwing on it would reject an ordinary schema
* outright. */
function stringifyKeyNames(bySchema, json, visited) {
	if (json.$ref) {
		if (visited.has(json)) return json;
		visited.add(json);
		const def = bySchema.get(json)?.def;
		if (!def) return json;
		const inlined = stringifyKeyNames(bySchema, def, visited);
		return inlined === def ? json : inlined;
	}
	for (const keyword of ["anyOf", "oneOf"]) {
		const branches = json[keyword];
		if (!Array.isArray(branches)) continue;
		const mapped = branches.map((branch) => stringifyKeyNames(bySchema, branch, visited));
		if (mapped.some((branch, i) => branch !== branches[i])) json = {
			...json,
			[keyword]: mapped
		};
	}
	const types = Array.isArray(json.type) ? json.type : [json.type];
	const numericType = !types.includes("string") && types.some((t) => t === "number" || t === "integer");
	const values = json.enum ?? (json.const !== void 0 ? [json.const] : void 0);
	if (!numericType && !values?.some((v) => typeof v === "number")) return json;
	const { minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf, format, id, ...rest } = json;
	if (rest.enum) rest.enum = rest.enum.map((v) => typeof v === "number" ? String(v) : v);
	else if (typeof rest.const === "number") rest.const = String(rest.const);
	if (!numericType) return rest;
	rest.type = "string";
	if (!values) rest.pattern = (types.includes("number") ? number$1 : integer$1).source;
	return rest;
}
/** Every record of one conversion, so the carriers are found in a single pass rather than once per record. */
var pendingRecords = /* @__PURE__ */ new WeakMap();
function rewriteKeyNames(ctx) {
	const bySchema = /* @__PURE__ */ new Map();
	for (const entry of ctx.seen.values()) if (entry.def && !bySchema.has(entry.schema)) bySchema.set(entry.schema, entry);
	const rewrites = /* @__PURE__ */ new Map();
	for (const record of pendingRecords.get(ctx) ?? []) {
		const seen = ctx.seen.get(record);
		const names = (seen?.def ?? seen?.schema)?.propertyNames;
		if (!names || names === true || rewrites.has(names)) continue;
		const rewritten = stringifyKeyNames(bySchema, names, /* @__PURE__ */ new Set());
		if (rewritten !== names) rewrites.set(names, rewritten);
	}
	if (!rewrites.size) return;
	for (const entry of ctx.seen.values()) for (const carrier of [entry.schema, entry.def]) {
		const rewritten = carrier && rewrites.get(carrier.propertyNames);
		if (rewritten) carrier.propertyNames = rewritten;
	}
}
var recordProcessor = (schema, ctx, _json, params) => {
	const json = _json;
	const def = schema._zod.def;
	json.type = "object";
	const keyType = def.keyType;
	const patterns = aggregateChecks(keyType).patterns;
	if (def.mode === "loose" && patterns && patterns.size > 0) {
		const valueSchema = processSchema(def.valueType, ctx, {
			...params,
			path: [
				...params.path,
				"patternProperties",
				"*"
			]
		});
		json.patternProperties = {};
		for (const pattern of patterns) assignProp(json.patternProperties, exactPattern(pattern).source, valueSchema);
	} else {
		if (ctx.target === "draft-07" || ctx.target === "draft-2020-12") {
			json.propertyNames = processSchema(def.keyType, ctx, {
				...params,
				path: [...params.path, "propertyNames"]
			});
			let pending = pendingRecords.get(ctx);
			if (!pending) {
				pending = [];
				pendingRecords.set(ctx, pending);
				ctx.deferred.push(() => rewriteKeyNames(ctx));
			}
			pending.push(schema);
		}
		json.additionalProperties = processSchema(def.valueType, ctx, {
			...params,
			path: [...params.path, "additionalProperties"]
		});
	}
	const keyValues = keyType._zod.values;
	const omittableOnInput = ctx.io === "input" && inputOptin(def.valueType) !== void 0;
	if (keyValues && !def.partial && !omittableOnInput) {
		const validKeyValues = [...keyValues].filter((v) => typeof v === "string" || typeof v === "number");
		if (validKeyValues.length > 0) json.required = validKeyValues.map(String);
	}
};
var nullableProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	const inner = processSchema(def.innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	if (ctx.target === "openapi-3.0") {
		seen.ref = def.innerType;
		json.nullable = true;
	} else json.anyOf = [inner, { type: "null" }];
};
var nonoptionalProcessor = (schema, ctx, _json, params) => {
	const def = schema._zod.def;
	processSchema(def.innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = def.innerType;
};
/** Round-trips a default value through JSON so the emitted schema is guaranteed to be valid JSON.
* A BigInt has no reliable encoding, so it goes through `unrepresentable` like any other
* unrepresentable value. Returns a sentinel when the caller must not write a default of its own. */
var UNREPRESENTABLE_DEFAULT = Symbol();
function serializeDefaultValue(value, schema, ctx, json, params) {
	let unrepresentable = false;
	const serialized = JSON.stringify(value, (_, val) => {
		if (typeof val !== "bigint") return val;
		unrepresentable = true;
		return null;
	});
	if (!unrepresentable) return JSON.parse(serialized);
	handleUnrepresentable(schema, ctx, json, params, "BigInt defaults cannot be represented in JSON Schema");
	return UNREPRESENTABLE_DEFAULT;
}
var defaultProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	processSchema(def.innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = def.innerType;
	const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
	if (value !== UNREPRESENTABLE_DEFAULT) json.default = value;
};
var prefaultProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	processSchema(def.innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = def.innerType;
	if (ctx.io !== "input") return;
	const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
	if (value !== UNREPRESENTABLE_DEFAULT) json._prefault = value;
};
var catchProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	processSchema(def.innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = def.innerType;
	let catchValue;
	try {
		catchValue = def.catchValue(void 0);
	} catch {
		handleUnrepresentable(schema, ctx, json, params, "Dynamic catch values are not supported in JSON Schema");
		return;
	}
	json.default = catchValue;
};
var pipeProcessor = (schema, ctx, _json, params) => {
	const def = schema._zod.def;
	const inIsTransform = def.in._zod.traits.has("$ZodTransform");
	const innerType = ctx.io === "input" ? inIsTransform ? def.out : def.in : def.out;
	processSchema(innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = innerType;
};
var readonlyProcessor = (schema, ctx, json, params) => {
	const def = schema._zod.def;
	processSchema(def.innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = def.innerType;
	json.readOnly = true;
};
var promiseProcessor = (schema, ctx, _json, params) => {
	const def = schema._zod.def;
	processSchema(def.innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = def.innerType;
};
var optionalProcessor = (schema, ctx, _json, params) => {
	const def = schema._zod.def;
	processSchema(def.innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = def.innerType;
};
var lazyProcessor = (schema, ctx, _json, params) => {
	const innerType = schema._zod.innerType;
	processSchema(innerType, ctx, params);
	const seen = ctx.seen.get(schema);
	seen.ref = innerType;
};
var allProcessors = {
	string: stringProcessor,
	number: numberProcessor,
	boolean: booleanProcessor,
	bigint: bigintProcessor,
	symbol: symbolProcessor,
	null: nullProcessor,
	undefined: undefinedProcessor,
	void: voidProcessor,
	never: neverProcessor,
	any: anyProcessor,
	unknown: unknownProcessor,
	date: dateProcessor,
	enum: enumProcessor,
	literal: literalProcessor,
	nan: nanProcessor,
	template_literal: templateLiteralProcessor,
	file: fileProcessor,
	success: successProcessor,
	custom: customProcessor,
	function: functionProcessor,
	transform: transformProcessor,
	map: mapProcessor,
	set: setProcessor,
	array: arrayProcessor,
	object: objectProcessor,
	union: unionProcessor,
	intersection: intersectionProcessor,
	tuple: tupleProcessor,
	record: recordProcessor,
	nullable: nullableProcessor,
	nonoptional: nonoptionalProcessor,
	default: defaultProcessor,
	prefault: prefaultProcessor,
	catch: catchProcessor,
	pipe: pipeProcessor,
	readonly: readonlyProcessor,
	promise: promiseProcessor,
	optional: optionalProcessor,
	lazy: lazyProcessor
};
function toJSONSchema(input, params) {
	if ("_idmap" in input) {
		const registry = input;
		const ctx = initializeContext({
			...params,
			processors: allProcessors
		});
		const defs = {};
		for (const entry of registry._idmap.entries()) {
			const [_, schema] = entry;
			processSchema(schema, ctx);
		}
		const schemas = {};
		ctx.external = {
			registry,
			uri: params?.uri,
			defs
		};
		for (const entry of registry._idmap.entries()) {
			const [key, schema] = entry;
			extractDefs(ctx, schema);
			assignProp(schemas, key, finalize(ctx, schema));
		}
		if (Object.keys(defs).length > 0) schemas.__shared = { [ctx.target === "draft-2020-12" ? "$defs" : "definitions"]: defs };
		return { schemas };
	}
	const ctx = initializeContext({
		...params,
		processors: allProcessors
	});
	processSchema(input, ctx);
	extractDefs(ctx, input);
	return finalize(ctx, input);
}
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/classic/errors.js
var _installedErrorProtos = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]);
function _lazyMethod(proto, key, make) {
	Object.defineProperty(proto, key, {
		configurable: true,
		enumerable: false,
		get() {
			const value = make(this);
			Object.defineProperty(this, key, {
				value,
				configurable: true,
				writable: true
			});
			return value;
		},
		set(value) {
			Object.defineProperty(this, key, {
				value,
				configurable: true,
				writable: true
			});
		}
	});
}
var initializer = (inst, issues) => {
	$ZodError.init(inst, issues);
	inst.name = "ZodError";
	const proto = Object.getPrototypeOf(inst);
	if (_installedErrorProtos.has(proto)) return;
	_installedErrorProtos.add(proto);
	_lazyMethod(proto, "format", (self) => (mapper) => formatError(self, mapper));
	_lazyMethod(proto, "flatten", (self) => (mapper) => flattenError(self, mapper));
	_lazyMethod(proto, "addIssue", (self) => (issue) => {
		self.issues.push(issue);
		self.message = JSON.stringify(self.issues, jsonStringifyReplacer, 2);
	});
	_lazyMethod(proto, "addIssues", (self) => (issues) => {
		self.issues.push(...issues);
		self.message = JSON.stringify(self.issues, jsonStringifyReplacer, 2);
	});
	Object.defineProperty(proto, "isEmpty", {
		configurable: true,
		enumerable: false,
		get() {
			return this.issues.length === 0;
		}
	});
};
var ZodRealError = /*@__PURE__*/ $constructor("ZodError", initializer, void 0, { Parent: Error });
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/classic/parse.js
var parse$2 = /* @__PURE__ */ _parse(ZodRealError);
var parseAsync = /* @__PURE__ */ _parseAsync(ZodRealError);
var safeParse = /* @__PURE__ */ _safeParse(ZodRealError);
var safeParseAsync = /* @__PURE__ */ _safeParseAsync(ZodRealError);
var encode = /* @__PURE__ */ _encode(ZodRealError);
var decode = /* @__PURE__ */ _decode(ZodRealError);
var encodeAsync = /* @__PURE__ */ _encodeAsync(ZodRealError);
var decodeAsync = /* @__PURE__ */ _decodeAsync(ZodRealError);
var safeEncode = /* @__PURE__ */ _safeEncode(ZodRealError);
var safeDecode = /* @__PURE__ */ _safeDecode(ZodRealError);
var safeEncodeAsync = /* @__PURE__ */ _safeEncodeAsync(ZodRealError);
var safeDecodeAsync = /* @__PURE__ */ _safeDecodeAsync(ZodRealError);
// ../../node_modules/.pnpm/zod@4.6.7/node_modules/zod/v4/classic/schemas.js
function _ensureDefaultLocale() {
	if (!globalConfig.localeError) config(en_default());
}
function _ensureDefaultMemoizer() {
	if (!globalConfig.memoizer) config({ memoizer: memoizer() });
}
var ZodType = /*@__PURE__*/ $constructor("ZodType", (inst, def) => {
	_ensureDefaultLocale();
	$ZodType.init(inst, def);
	inst.def = def;
	inst.type = def.type;
	return inst;
}, {
	check(...chks) {
		const def = this.def;
		return this.clone(mergeDefs(def, { checks: [...def.checks ?? [], ...chks.map((ch) => typeof ch === "function" ? { _zod: {
			check: ch,
			def: { check: "custom" },
			onattach: []
		} } : ch)] }), { parent: true });
	},
	with(...chks) {
		return this.check(...chks);
	},
	clone(def, params) {
		return clone(this, def, params);
	},
	brand() {
		return this;
	},
	register(reg, meta) {
		reg.add(this, meta);
		return this;
	},
	refine(check, params) {
		return this.check(refine(check, params));
	},
	superRefine(refinement, params) {
		return this.check(superRefine(refinement, params));
	},
	overwrite(fn) {
		return this.check(/* @__PURE__ */ _overwrite(fn));
	},
	optional() {
		return optional(this);
	},
	exactOptional() {
		return exactOptional(this);
	},
	nullable() {
		return nullable(this);
	},
	nullish() {
		return optional(nullable(this));
	},
	nonoptional(params) {
		return nonoptional(this, params);
	},
	array() {
		return array(this);
	},
	or(arg) {
		return union([this, arg]);
	},
	and(arg) {
		return intersection(this, arg);
	},
	transform(tx) {
		return pipe(this, transform(tx));
	},
	default(d) {
		return _default(this, d);
	},
	prefault(d) {
		return prefault(this, d);
	},
	catch(params) {
		return _catch(this, params);
	},
	pipe(target) {
		return pipe(this, target);
	},
	readonly() {
		return readonly(this);
	},
	describe(description) {
		const cl = this.clone();
		globalRegistry.add(cl, { description });
		return cl;
	},
	meta(...args) {
		if (args.length === 0) return globalRegistry.get(this);
		const cl = this.clone();
		globalRegistry.add(cl, args[0]);
		return cl;
	},
	isOptional() {
		return this.safeParse(void 0).success;
	},
	isNullable() {
		return this.safeParse(null).success;
	},
	apply(fn, ...args) {
		return args.length === 0 ? fn(this) : fn(this, ...args);
	},
	get "~standard"() {
		return hide(this, "~standard", {
			...standardProps(this),
			jsonSchema: {
				input: createStandardJSONSchemaMethod(this, "input"),
				output: createStandardJSONSchemaMethod(this, "output")
			}
		});
	},
	set "~standard"(value) {
		own(this, "~standard", value);
	},
	parse: function _parse(data, params) {
		return parse$2(this, data, params, { callee: _parse });
	},
	parseAsync: async function _parseAsync(data, params) {
		return await parseAsync(this, data, params, { callee: _parseAsync });
	},
	safeParse(data, params) {
		return safeParse(this, data, params);
	},
	async safeParseAsync(data, params) {
		return safeParseAsync(this, data, params);
	},
	get spa() {
		return this?.safeParseAsync;
	},
	set spa(value) {
		own(this, "spa", value);
	},
	validate(data, params) {
		return validate(this, data, params);
	},
	validateAsync(data, params) {
		return validateAsync$1(this, data, params);
	},
	encode: function _encode(data, params) {
		return encode(this, data, params, { callee: _encode });
	},
	decode: function _decode(data, params) {
		return decode(this, data, params, { callee: _decode });
	},
	encodeAsync: async function _encodeAsync(data, params) {
		return await encodeAsync(this, data, params, { callee: _encodeAsync });
	},
	decodeAsync: async function _decodeAsync(data, params) {
		return await decodeAsync(this, data, params, { callee: _decodeAsync });
	},
	safeEncode(data, params) {
		return safeEncode(this, data, params);
	},
	safeDecode(data, params) {
		return safeDecode(this, data, params);
	},
	async safeEncodeAsync(data, params) {
		return safeEncodeAsync(this, data, params);
	},
	async safeDecodeAsync(data, params) {
		return safeDecodeAsync(this, data, params);
	},
	toJSONSchema(params) {
		return createToJSONSchemaMethod(this, {})(params);
	},
	get description() {
		return globalRegistry.get(this)?.description;
	},
	get _def() {
		return this._zod.def;
	}
});
/** @internal */
var _ZodString = /*@__PURE__*/ $constructor("_ZodString", (inst, def) => {
	$ZodString.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => stringProcessor(inst, ctx, json, params);
}, /*@__PURE__*/ derived({
	format: (inst) => aggregateChecks(inst).format ?? null,
	minLength: (inst) => aggregateChecks(inst).minimum ?? null,
	maxLength: (inst) => aggregateChecks(inst).maximum ?? null
}, {
	regex(...args) {
		return this.check(/* @__PURE__ */ _regex(...args));
	},
	includes(...args) {
		return this.check(/* @__PURE__ */ _includes(...args));
	},
	startsWith(...args) {
		return this.check(/* @__PURE__ */ _startsWith(...args));
	},
	endsWith(...args) {
		return this.check(/* @__PURE__ */ _endsWith(...args));
	},
	min(...args) {
		return this.check(/* @__PURE__ */ _minLength(...args));
	},
	max(...args) {
		return this.check(/* @__PURE__ */ _maxLength(...args));
	},
	length(...args) {
		return this.check(/* @__PURE__ */ _length(...args));
	},
	nonempty(...args) {
		return this.check(/* @__PURE__ */ _minLength(1, ...args));
	},
	lowercase(params) {
		return this.check(/* @__PURE__ */ _lowercase(params));
	},
	uppercase(params) {
		return this.check(/* @__PURE__ */ _uppercase(params));
	},
	trim() {
		return this.check(/* @__PURE__ */ _trim());
	},
	normalize(...args) {
		return this.check(/* @__PURE__ */ _normalize(...args));
	},
	toLowerCase() {
		return this.check(/* @__PURE__ */ _toLowerCase());
	},
	toUpperCase() {
		return this.check(/* @__PURE__ */ _toUpperCase());
	},
	slugify() {
		return this.check(/* @__PURE__ */ _slugify());
	}
}));
var ZodString = /*@__PURE__*/ $constructor("ZodString", (inst, def) => {
	$ZodString.init(inst, def);
	_ZodString.init(inst, def);
}, {
	email(params) {
		return this.check(/* @__PURE__ */ _email(ZodEmail, params));
	},
	url(params) {
		return this.check(/* @__PURE__ */ _url(ZodURL, params));
	},
	jwt(params) {
		return this.check(/* @__PURE__ */ _jwt(ZodJWT, params));
	},
	emoji(params) {
		return this.check(/* @__PURE__ */ _emoji(ZodEmoji, params));
	},
	guid(params) {
		return this.check(/* @__PURE__ */ _guid(ZodGUID, params));
	},
	uuid(params) {
		return this.check(/* @__PURE__ */ _uuid(ZodUUID, params));
	},
	uuidv4(params) {
		return this.check(/* @__PURE__ */ _uuidv4(ZodUUID, params));
	},
	uuidv6(params) {
		return this.check(/* @__PURE__ */ _uuidv6(ZodUUID, params));
	},
	uuidv7(params) {
		return this.check(/* @__PURE__ */ _uuidv7(ZodUUID, params));
	},
	nanoid(params) {
		return this.check(/* @__PURE__ */ _nanoid(ZodNanoID, params));
	},
	cuid(params) {
		return this.check(/* @__PURE__ */ _cuid(ZodCUID, params));
	},
	cuid2(params) {
		return this.check(/* @__PURE__ */ _cuid2(ZodCUID2, params));
	},
	ulid(params) {
		return this.check(/* @__PURE__ */ _ulid(ZodULID, params));
	},
	base64(params) {
		return this.check(/* @__PURE__ */ _base64(ZodBase64, params));
	},
	base64url(params) {
		return this.check(/* @__PURE__ */ _base64url(ZodBase64URL, params));
	},
	xid(params) {
		return this.check(/* @__PURE__ */ _xid(ZodXID, params));
	},
	ksuid(params) {
		return this.check(/* @__PURE__ */ _ksuid(ZodKSUID, params));
	},
	ipv4(params) {
		return this.check(/* @__PURE__ */ _ipv4(ZodIPv4, params));
	},
	ipv6(params) {
		return this.check(/* @__PURE__ */ _ipv6(ZodIPv6, params));
	},
	cidrv4(params) {
		return this.check(/* @__PURE__ */ _cidrv4(ZodCIDRv4, params));
	},
	cidrv6(params) {
		return this.check(/* @__PURE__ */ _cidrv6(ZodCIDRv6, params));
	},
	e164(params) {
		return this.check(/* @__PURE__ */ _e164(ZodE164, params));
	},
	datetime(params) {
		return this.check(/* @__PURE__ */ _isoDateTime(ZodISODateTime, params));
	},
	date(params) {
		return this.check(/* @__PURE__ */ _isoDate(ZodISODate, params));
	},
	time(params) {
		return this.check(/* @__PURE__ */ _isoTime(ZodISOTime, params));
	},
	duration(params) {
		return this.check(/* @__PURE__ */ _isoDuration(ZodISODuration, params));
	}
});
function string(params) {
	return /* @__PURE__ */ _string(ZodString, params);
}
var ZodStringFormat = /*@__PURE__*/ $constructor("ZodStringFormat", (inst, def) => {
	$ZodStringFormat.init(inst, def);
	_ZodString.init(inst, def);
});
var ZodISODateTime = /*@__PURE__*/ $constructor("ZodISODateTime", (inst, def) => {
	$ZodISODateTime.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodISODate = /*@__PURE__*/ $constructor("ZodISODate", (inst, def) => {
	$ZodISODate.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodISOTime = /*@__PURE__*/ $constructor("ZodISOTime", (inst, def) => {
	$ZodISOTime.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodISODuration = /*@__PURE__*/ $constructor("ZodISODuration", (inst, def) => {
	$ZodISODuration.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodEmail = /*@__PURE__*/ $constructor("ZodEmail", (inst, def) => {
	$ZodEmail.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodGUID = /*@__PURE__*/ $constructor("ZodGUID", (inst, def) => {
	$ZodGUID.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodUUID = /*@__PURE__*/ $constructor("ZodUUID", (inst, def) => {
	$ZodUUID.init(inst, def);
	ZodStringFormat.init(inst, def);
});
function uuid$2(params) {
	return /* @__PURE__ */ _uuid(ZodUUID, params);
}
var ZodURL = /*@__PURE__*/ $constructor("ZodURL", (inst, def) => {
	$ZodURL.init(inst, def);
	ZodStringFormat.init(inst, def);
});
function url(params) {
	return /* @__PURE__ */ _url(ZodURL, params);
}
var ZodEmoji = /*@__PURE__*/ $constructor("ZodEmoji", (inst, def) => {
	$ZodEmoji.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodNanoID = /*@__PURE__*/ $constructor("ZodNanoID", (inst, def) => {
	$ZodNanoID.init(inst, def);
	ZodStringFormat.init(inst, def);
});
/**
* @deprecated CUID v1 is deprecated by its authors due to information leakage
* (timestamps embedded in the id). Use {@link ZodCUID2} instead.
* See https://github.com/paralleldrive/cuid.
*/
var ZodCUID = /*@__PURE__*/ $constructor("ZodCUID", (inst, def) => {
	$ZodCUID.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodCUID2 = /*@__PURE__*/ $constructor("ZodCUID2", (inst, def) => {
	$ZodCUID2.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodULID = /*@__PURE__*/ $constructor("ZodULID", (inst, def) => {
	$ZodULID.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodXID = /*@__PURE__*/ $constructor("ZodXID", (inst, def) => {
	$ZodXID.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodKSUID = /*@__PURE__*/ $constructor("ZodKSUID", (inst, def) => {
	$ZodKSUID.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodIPv4 = /*@__PURE__*/ $constructor("ZodIPv4", (inst, def) => {
	$ZodIPv4.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodIPv6 = /*@__PURE__*/ $constructor("ZodIPv6", (inst, def) => {
	$ZodIPv6.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodCIDRv4 = /*@__PURE__*/ $constructor("ZodCIDRv4", (inst, def) => {
	$ZodCIDRv4.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodCIDRv6 = /*@__PURE__*/ $constructor("ZodCIDRv6", (inst, def) => {
	$ZodCIDRv6.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodBase64 = /*@__PURE__*/ $constructor("ZodBase64", (inst, def) => {
	$ZodBase64.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodBase64URL = /*@__PURE__*/ $constructor("ZodBase64URL", (inst, def) => {
	$ZodBase64URL.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodE164 = /*@__PURE__*/ $constructor("ZodE164", (inst, def) => {
	$ZodE164.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodJWT = /*@__PURE__*/ $constructor("ZodJWT", (inst, def) => {
	$ZodJWT.init(inst, def);
	ZodStringFormat.init(inst, def);
});
var ZodNumber = /*@__PURE__*/ $constructor("ZodNumber", (inst, def) => {
	$ZodNumber.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => numberProcessor(inst, ctx, json, params);
	inst.isFinite = true;
}, /*@__PURE__*/ derived({
	minValue: (inst) => {
		const { minimum, exclusiveMinimum } = aggregateChecks(inst);
		return Math.max(minimum ?? Number.NEGATIVE_INFINITY, exclusiveMinimum ?? Number.NEGATIVE_INFINITY);
	},
	maxValue: (inst) => {
		const { maximum, exclusiveMaximum } = aggregateChecks(inst);
		return Math.min(maximum ?? Number.POSITIVE_INFINITY, exclusiveMaximum ?? Number.POSITIVE_INFINITY);
	},
	isInt: (inst) => {
		const { isInt, multipleOf } = aggregateChecks(inst);
		return !!isInt || !!multipleOf?.some(Number.isSafeInteger);
	},
	format: (inst) => aggregateChecks(inst).format ?? null
}, {
	gt(value, params) {
		return this.check(/* @__PURE__ */ _gt(value, params));
	},
	gte(value, params) {
		return this.check(/* @__PURE__ */ _gte(value, params));
	},
	min(value, params) {
		return this.check(/* @__PURE__ */ _gte(value, params));
	},
	lt(value, params) {
		return this.check(/* @__PURE__ */ _lt(value, params));
	},
	lte(value, params) {
		return this.check(/* @__PURE__ */ _lte(value, params));
	},
	max(value, params) {
		return this.check(/* @__PURE__ */ _lte(value, params));
	},
	int(params) {
		return this.check(int(params));
	},
	safe(params) {
		return this.check(int(params));
	},
	positive(params) {
		return this.check(/* @__PURE__ */ _gt(0, params));
	},
	nonnegative(params) {
		return this.check(/* @__PURE__ */ _gte(0, params));
	},
	negative(params) {
		return this.check(/* @__PURE__ */ _lt(0, params));
	},
	nonpositive(params) {
		return this.check(/* @__PURE__ */ _lte(0, params));
	},
	multipleOf(value, params) {
		return this.check(/* @__PURE__ */ _multipleOf(value, params));
	},
	step(value, params) {
		return this.check(/* @__PURE__ */ _multipleOf(value, params));
	},
	finite() {
		return this;
	}
}));
function number(params) {
	return /* @__PURE__ */ _number(ZodNumber, params);
}
var ZodNumberFormat = /*@__PURE__*/ $constructor("ZodNumberFormat", (inst, def) => {
	$ZodNumberFormat.init(inst, def);
	ZodNumber.init(inst, def);
});
function int(params) {
	return /* @__PURE__ */ _int(ZodNumberFormat, params);
}
var ZodBoolean = /*@__PURE__*/ $constructor("ZodBoolean", (inst, def) => {
	$ZodBoolean.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => booleanProcessor(inst, ctx, json, params);
});
function boolean(params) {
	return /* @__PURE__ */ _boolean(ZodBoolean, params);
}
var ZodNull = /*@__PURE__*/ $constructor("ZodNull", (inst, def) => {
	$ZodNull.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => nullProcessor(inst, ctx, json, params);
});
function _null(params) {
	return /* @__PURE__ */ _null$1(ZodNull, params);
}
var ZodUnknown = /*@__PURE__*/ $constructor("ZodUnknown", (inst, def) => {
	$ZodUnknown.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => void 0;
});
function unknown() {
	return /* @__PURE__ */ _unknown(ZodUnknown);
}
var ZodNever = /*@__PURE__*/ $constructor("ZodNever", (inst, def) => {
	$ZodNever.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => neverProcessor(inst, ctx, json, params);
});
function never(params) {
	return /* @__PURE__ */ _never(ZodNever, params);
}
var ZodArray = /*@__PURE__*/ $constructor("ZodArray", (inst, def) => {
	_ensureDefaultMemoizer();
	$ZodArray.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => arrayProcessor(inst, ctx, json, params);
	inst.element = def.element;
}, {
	min(n, params) {
		return this.check(/* @__PURE__ */ _minLength(n, params));
	},
	nonempty(params) {
		return this.check(/* @__PURE__ */ _minLength(1, params));
	},
	max(n, params) {
		return this.check(/* @__PURE__ */ _maxLength(n, params));
	},
	length(n, params) {
		return this.check(/* @__PURE__ */ _length(n, params));
	},
	unwrap() {
		return this.element;
	}
});
function array(element, params) {
	return /* @__PURE__ */ _array(ZodArray, element, params);
}
var ZodObject = /*@__PURE__*/ $constructor("ZodObject", (inst, def) => {
	_ensureDefaultMemoizer();
	$ZodObjectJIT.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => objectProcessor(inst, ctx, json, params);
	installLazyProp(inst, "shape", (self) => self._zod.def.shape, false);
}, {
	keyof() {
		return _enum(Object.keys(this._zod.def.shape));
	},
	catchall(catchall) {
		return this.clone(mergeDefs(this._zod.def, { catchall }));
	},
	passthrough() {
		return this.clone(mergeDefs(this._zod.def, { catchall: unknown() }));
	},
	loose() {
		return this.clone(mergeDefs(this._zod.def, { catchall: unknown() }));
	},
	strict() {
		return this.clone(mergeDefs(this._zod.def, { catchall: never() }));
	},
	strip() {
		return this.clone(mergeDefs(this._zod.def, { catchall: void 0 }));
	},
	extend(incoming) {
		return extend(this, incoming);
	},
	safeExtend(incoming) {
		return safeExtend(this, incoming);
	},
	merge(other) {
		return merge(this, other);
	},
	pick(mask) {
		return pick(this, mask);
	},
	omit(mask) {
		return omit(this, mask);
	},
	partial(...args) {
		return partial(ZodOptional, this, args[0]);
	},
	exactPartial(...args) {
		return partial(ZodExactOptional, this, args[0], "exactPartial");
	},
	required(...args) {
		return required(ZodNonOptional, this, args[0]);
	}
});
function object$1(shape, params) {
	return new ZodObject({
		type: "object",
		shape: shape ?? {},
		...normalizeParams(params)
	});
}
var ZodUnion = /*@__PURE__*/ $constructor("ZodUnion", (inst, def) => {
	$ZodUnion.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => unionProcessor(inst, ctx, json, params);
	inst.options = def.options;
});
function union(options, params) {
	return new ZodUnion({
		type: "union",
		options,
		...normalizeParams(params)
	});
}
var ZodDiscriminatedUnion = /*@__PURE__*/ $constructor("ZodDiscriminatedUnion", (inst, def) => {
	ZodUnion.init(inst, def);
	$ZodDiscriminatedUnion.init(inst, def);
});
function discriminatedUnion(discriminator, options, params) {
	return new ZodDiscriminatedUnion({
		type: "union",
		options,
		discriminator,
		...normalizeParams(params)
	});
}
var ZodIntersection = /*@__PURE__*/ $constructor("ZodIntersection", (inst, def) => {
	$ZodIntersection.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => intersectionProcessor(inst, ctx, json, params);
});
function intersection(left, right) {
	return new ZodIntersection({
		type: "intersection",
		left,
		right
	});
}
var ZodRecord = /*@__PURE__*/ $constructor("ZodRecord", (inst, def) => {
	_ensureDefaultMemoizer();
	$ZodRecord.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => recordProcessor(inst, ctx, json, params);
	inst.keyType = def.keyType;
	inst.valueType = def.valueType;
});
function record(keyType, valueType, params) {
	if (!valueType || !valueType._zod) return new ZodRecord({
		type: "record",
		keyType: string(),
		valueType: keyType,
		...normalizeParams(valueType)
	});
	return new ZodRecord({
		type: "record",
		keyType,
		valueType,
		...normalizeParams(params)
	});
}
var ZodEnum = /*@__PURE__*/ $constructor("ZodEnum", (inst, def) => {
	$ZodEnum.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => enumProcessor(inst, ctx, json, params);
	inst.enum = def.entries;
	inst.options = [...inst._zod.values];
	const keys = new Set(Object.keys(def.entries));
	inst.extract = (values, params) => {
		const newEntries = {};
		for (const value of values) if (keys.has(value)) newEntries[value] = def.entries[value];
		else throw new Error(`Key ${value} not found in enum`);
		return new ZodEnum({
			...def,
			checks: [],
			...normalizeParams(params),
			entries: newEntries
		});
	};
	inst.exclude = (values, params) => {
		const newEntries = { ...def.entries };
		for (const value of values) if (keys.has(value)) delete newEntries[value];
		else throw new Error(`Key ${value} not found in enum`);
		return new ZodEnum({
			...def,
			checks: [],
			...normalizeParams(params),
			entries: newEntries
		});
	};
});
function _enum(values, params) {
	return new ZodEnum({
		type: "enum",
		entries: Array.isArray(values) ? Object.fromEntries(values.map((v) => [v, v])) : values,
		...normalizeParams(params)
	});
}
var ZodLiteral = /*@__PURE__*/ $constructor("ZodLiteral", (inst, def) => {
	$ZodLiteral.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => literalProcessor(inst, ctx, json, params);
	inst.values = new Set(def.values);
	Object.defineProperty(inst, "value", { get() {
		if (def.values.length > 1) throw new Error("This schema contains multiple valid literal values. Use `.values` instead.");
		return def.values[0];
	} });
});
function literal(value, params) {
	return new ZodLiteral({
		type: "literal",
		values: Array.isArray(value) ? value : [value],
		...normalizeParams(params)
	});
}
var ZodTransform = /*@__PURE__*/ $constructor("ZodTransform", (inst, def) => {
	_ensureDefaultMemoizer();
	$ZodTransform.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => transformProcessor(inst, ctx, json, params);
	inst._zod.parse = (payload, _ctx) => {
		if (_ctx.direction === "backward") throw new $ZodEncodeError(inst.constructor.name);
		payload.addIssue = (issue$1) => {
			if (typeof issue$1 === "string") payload.issues.push(issue(issue$1, payload.value, def));
			else {
				const _issue = issue$1;
				if (_issue.fatal) _issue.continue = false;
				_issue.code ?? (_issue.code = "custom");
				if (!("input" in _issue)) _issue.input = payload.value;
				_issue.inst ?? (_issue.inst = inst);
				payload.issues.push(issue(_issue));
			}
		};
		const output = def.transform(payload.value, payload);
		if (output instanceof Promise) return output.then((output) => {
			payload.value = output;
			return payload;
		});
		payload.value = output;
		return payload;
	};
});
function transform(fn) {
	return new ZodTransform({
		type: "transform",
		transform: fn
	});
}
var ZodOptional = /*@__PURE__*/ $constructor("ZodOptional", (inst, def) => {
	$ZodOptional.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
});
function optional(innerType) {
	return new ZodOptional({
		type: "optional",
		innerType
	});
}
var ZodExactOptional = /*@__PURE__*/ $constructor("ZodExactOptional", (inst, def) => {
	$ZodExactOptional.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
});
function exactOptional(innerType) {
	return new ZodExactOptional({
		type: "optional",
		innerType
	});
}
var ZodNullable = /*@__PURE__*/ $constructor("ZodNullable", (inst, def) => {
	$ZodNullable.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => nullableProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
});
function nullable(innerType) {
	return new ZodNullable({
		type: "nullable",
		innerType
	});
}
var ZodDefault = /*@__PURE__*/ $constructor("ZodDefault", (inst, def) => {
	$ZodDefault.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => defaultProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
	inst.removeDefault = inst.unwrap;
});
function _default(innerType, defaultValue) {
	return new ZodDefault({
		type: "default",
		innerType,
		get defaultValue() {
			return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
		}
	});
}
var ZodPrefault = /*@__PURE__*/ $constructor("ZodPrefault", (inst, def) => {
	$ZodPrefault.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => prefaultProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
});
function prefault(innerType, defaultValue) {
	return new ZodPrefault({
		type: "prefault",
		innerType,
		get defaultValue() {
			return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
		}
	});
}
var ZodNonOptional = /*@__PURE__*/ $constructor("ZodNonOptional", (inst, def) => {
	$ZodNonOptional.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => nonoptionalProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
});
function nonoptional(innerType, params) {
	return new ZodNonOptional({
		type: "nonoptional",
		innerType,
		...normalizeParams(params)
	});
}
var ZodCatch = /*@__PURE__*/ $constructor("ZodCatch", (inst, def) => {
	$ZodCatch.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => catchProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
	inst.removeCatch = inst.unwrap;
});
function _catch(innerType, catchValue) {
	return new ZodCatch({
		type: "catch",
		innerType,
		catchValue: typeof catchValue === "function" ? catchValue : constantCatch(catchValue)
	});
}
var ZodPipe = /*@__PURE__*/ $constructor("ZodPipe", (inst, def) => {
	$ZodPipe.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => pipeProcessor(inst, ctx, json, params);
	inst.in = def.in;
	inst.out = def.out;
});
function pipe(in_, out) {
	return new ZodPipe({
		type: "pipe",
		in: in_,
		out
	});
}
var ZodReadonly = /*@__PURE__*/ $constructor("ZodReadonly", (inst, def) => {
	$ZodReadonly.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => readonlyProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.innerType;
});
function readonly(innerType) {
	return new ZodReadonly({
		type: "readonly",
		innerType
	});
}
var ZodLazy = /*@__PURE__*/ $constructor("ZodLazy", (inst, def) => {
	$ZodLazy.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => lazyProcessor(inst, ctx, json, params);
	inst.unwrap = () => inst._zod.def.getter();
});
function lazy(getter) {
	return new ZodLazy({
		type: "lazy",
		getter
	});
}
var ZodCustom = /*@__PURE__*/ $constructor("ZodCustom", (inst, def) => {
	$ZodCustom.init(inst, def);
	ZodType.init(inst, def);
	inst._zod.processJSONSchema = (ctx, json, params) => customProcessor(inst, ctx, json, params);
});
function custom(fn, _params) {
	return /* @__PURE__ */ _custom(ZodCustom, fn ?? (() => true), _params);
}
function refine(fn, _params = {}) {
	return /* @__PURE__ */ _refine(ZodCustom, fn, _params);
}
function superRefine(fn, params) {
	return /* @__PURE__ */ _superRefine(fn, params);
}
function json$2(params) {
	const jsonSchema = lazy(() => {
		return union([
			string(params),
			number(),
			boolean(),
			_null(),
			array(jsonSchema),
			record(string(), jsonSchema)
		]);
	});
	return jsonSchema;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/system/memory/metrics.mjs
/** TypeBox instantiation metrics */
var Metrics = {
	assign: 0,
	create: 0,
	clone: 0,
	discard: 0,
	update: 0
};
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/guard/unicode/unicode.mjs
/** Returns the total number of Unicode code points in the string */
function CodePointCount$1(value) {
	let result = 0, index = 0, prev = 0;
	while (index < value.length) {
		const next = value.charCodeAt(index++) >> 10;
		result += +((prev << 8 | next) !== 13879);
		prev = next;
	}
	return result;
}
/** Returns true if the string length in Unicode code points is less than or equal to maxLength */
function IsMaxLength$2(value, maxLength) {
	return value.length <= maxLength || value.length <= maxLength << 1 && CodePointCount$1(value) <= maxLength;
}
/** Returns true if the string length in Unicode code points is greater than or equal to minLength */
function IsMinLength$2(value, minLength) {
	return value.length >= minLength << 1 || value.length >= minLength && CodePointCount$1(value) >= minLength;
}
/** Returns true if this value is an array */
function IsArray$1(value) {
	return Array.isArray(value);
}
/** Returns true if this value is bigint */
function IsBigInt$1(value) {
	return IsEqual(typeof value, "bigint");
}
/** Returns true if this value is a boolean */
function IsBoolean$2(value) {
	return IsEqual(typeof value, "boolean");
}
/** Returns true if this value is a constructor */
function IsConstructor$1(value) {
	if (IsUndefined$1(value) || !IsFunction$1(value)) return false;
	const result = Function.prototype.toString.call(value);
	if (/^class\s/.test(result)) return true;
	if (/\[native code\]/.test(result)) return true;
	return false;
}
/** Returns true if this value is a function */
function IsFunction$1(value) {
	return IsEqual(typeof value, "function");
}
/** Returns true if this value is integer */
function IsInteger$1(value) {
	return Number.isInteger(value);
}
/** Returns true if this value is null */
function IsNull$1(value) {
	return IsEqual(value, null);
}
/** Returns true if this value is number */
function IsNumber$2(value) {
	return Number.isFinite(value);
}
/** Returns true if this value is an object but not an array */
function IsObjectNotArray(value) {
	return IsObject$1(value) && !IsArray$1(value);
}
/** Returns true if this value is an object */
function IsObject$1(value) {
	return IsEqual(typeof value, "object") && !IsNull$1(value);
}
/** Returns true if this value is string */
function IsString$2(value) {
	return IsEqual(typeof value, "string");
}
/** Returns true if this value is symbol */
function IsSymbol$1(value) {
	return IsEqual(typeof value, "symbol");
}
/** Returns true if this value is undefined */
function IsUndefined$1(value) {
	return IsEqual(value, void 0);
}
function IsEqual(left, right) {
	return left === right;
}
function IsGreaterThan(left, right) {
	return left > right;
}
function IsLessThan(left, right) {
	return left < right;
}
function IsLessEqualThan(left, right) {
	return left <= right;
}
function IsGreaterEqualThan(left, right) {
	return left >= right;
}
function IsMultipleOf$1(dividend, divisor) {
	if (IsBigInt$1(dividend) || IsBigInt$1(divisor)) return BigInt(dividend) % BigInt(divisor) === 0n;
	const tolerance = 1e-10;
	if (!IsNumber$2(dividend)) return true;
	if (IsInteger$1(dividend) && 1 / divisor % 1 === 0) return true;
	const mod = dividend % divisor;
	return Math.min(Math.abs(mod), Math.abs(mod - divisor), Math.abs(mod + divisor)) < tolerance;
}
function IsValueLike(value) {
	return IsBigInt$1(value) || IsBoolean$2(value) || IsNull$1(value) || IsNumber$2(value) || IsString$2(value) || IsUndefined$1(value);
}
/** Returns true if the string length in Unicode code points does not exceed maxLength */
function IsMaxLength$1(value, maxLength) {
	return IsMaxLength$2(value, maxLength);
}
/** Returns true if the string length in Unicode code points is at least minLength */
function IsMinLength$1(value, minLength) {
	return IsMinLength$2(value, minLength);
}
/** Returns true if every element from offset satisfies the callback, short-circuiting on the first failure */
function Every(value, offset, callback) {
	return value.every((item, index) => index < offset || callback(item, index));
}
/** Returns true if some element satisfies the callback, short-circuiting on the first success */
function Some(value, callback) {
	return value.some((value, index) => callback(value, index));
}
/** Returns true if some element satisfies the callback, using exhaustive enumeration */
function SomeAll(value, callback) {
	let result = false;
	value.forEach((item, index) => {
		if (callback(item, index)) result = true;
	});
	return result;
}
/** Returns the count of elements that satisfy the callback */
function Counted(value, callback) {
	return value.reduce((result, value, index) => callback(value, index) ? ++result : result, 0);
}
/** Shifts the left-most element from an array and dispatches to the true arm, or the false arm if empty */
function ShiftLeft(array, true_, false_) {
	return IsEqual(array.length, 0) ? false_() : true_(array[0], array.slice(1));
}
/** Returns true if the PropertyKey is Unsafe (ref: prototype-pollution). */
function IsUnsafePropertyKey(key) {
	return IsEqual(key, "__proto__") || IsEqual(key, "constructor") || IsEqual(key, "prototype");
}
/** Returns true if this value has this property key */
function HasPropertyKey(value, key) {
	return IsUnsafePropertyKey(key) ? Object.prototype.hasOwnProperty.call(value, key) : key in value;
}
/** Returns object entries as `[string, Value][]` */
function Entries(value) {
	return Object.entries(value);
}
/** Returns property keys for this object via `Object.getOwnPropertyNames({ ... })` */
function Keys$1(value) {
	return Object.getOwnPropertyNames(value);
}
/** Returns the property keys for this object via `Object.getOwnPropertySymbols({ ... })` */
function Symbols(value) {
	return Object.getOwnPropertySymbols(value);
}
function DeepEqualObject(left, right) {
	if (!IsObject$1(right)) return false;
	const keys = Keys$1(left);
	return IsEqual(keys.length, Keys$1(right).length) && keys.every((key) => IsDeepEqual(left[key], right[key]));
}
function DeepEqualArray(left, right) {
	return IsArray$1(right) && IsEqual(left.length, right.length) && left.every((_, index) => IsDeepEqual(left[index], right[index]));
}
/** Returns true if left and right values are structurally equal */
function IsDeepEqual(left, right) {
	return IsArray$1(left) ? DeepEqualArray(left, right) : IsObject$1(left) ? DeepEqualObject(left, right) : IsEqual(left, right);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/guard/globals.mjs
function IsBoolean$1(value) {
	return value instanceof Boolean;
}
function IsNumber$1(value) {
	return value instanceof Number;
}
function IsString$1(value) {
	return value instanceof String;
}
function IsTypeArray(value) {
	return globalThis.ArrayBuffer.isView(value);
}
/** Returns true if the value is a RegExp */
function IsRegExp(value) {
	return value instanceof globalThis.RegExp;
}
/** Returns true if the value is a Date */
function IsDate$1(value) {
	return value instanceof globalThis.Date;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/system/settings/settings.mjs
var settings = {
	immutableTypes: false,
	maxErrors: 8,
	maxParseErrors: 1,
	maxInstantiationCount: 128,
	useAcceleration: true,
	exactOptionalPropertyTypes: false,
	enumerableKind: false,
	correctiveParse: false,
	unionPrioritySort: true
};
/** Gets current system settings */
function Get$2() {
	return settings;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/system/memory/keys.mjs
/** Returns the own string and symbol keys of the given object. */
function Keys(value) {
	return [...Keys$1(value), ...Symbols(value)];
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/system/memory/finalize.mjs
function Freeze(value, seen) {
	if (seen.has(value)) return;
	seen.add(value);
	for (const key of Keys(value)) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (!descriptor || !("value" in descriptor)) continue;
		if (IsObject$1(descriptor.value)) Freeze(descriptor.value, seen);
	}
	Object.freeze(value);
}
/** Finalizes a type. Will recursively freeze if `immutableTypes` is true, otherwise no action. */
function Finalize(value) {
	if (!Get$2().immutableTypes) return value;
	Freeze(value, /* @__PURE__ */ new WeakSet());
	return value;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/system/memory/create.mjs
function WithEnumerable$1(left, right) {
	return {
		...left,
		...right
	};
}
function WithHidden$1(left, right) {
	for (const key of Object.keys(right)) Object.defineProperty(left, key, {
		configurable: true,
		writable: true,
		enumerable: false,
		value: right[key]
	});
	return left;
}
/** Creates an object with hidden, enumerable, and optional property sets. */
function Create(hidden, enumerable, options = {}) {
	Metrics.create += 1;
	const withEnumerable = WithEnumerable$1(enumerable, options);
	return Finalize(Get$2().enumerableKind ? WithEnumerable$1(withEnumerable, hidden) : WithHidden$1(withEnumerable, hidden));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/system/memory/update.mjs
function WithCurrent(current, hiddenKeys, enumerableKeys, result) {
	for (const key of Keys(current)) {
		if (IsUnsafePropertyKey(key) || hiddenKeys.includes(key) || enumerableKeys.includes(key)) continue;
		const descriptor = Object.getOwnPropertyDescriptor(current, key);
		Object.defineProperty(result, key, descriptor);
	}
}
function WithHidden(hidden, keys, result) {
	const enumerableKind = Get$2().enumerableKind;
	for (const key of keys) {
		if (IsUnsafePropertyKey(key)) continue;
		Object.defineProperty(result, key, {
			configurable: true,
			writable: true,
			enumerable: enumerableKind,
			value: hidden[key]
		});
	}
}
function WithEnumerable(enumerable, keys, result) {
	for (const key of keys) {
		if (IsUnsafePropertyKey(key)) continue;
		Object.defineProperty(result, key, {
			configurable: true,
			enumerable: true,
			writable: true,
			value: enumerable[key]
		});
	}
}
/** Updates an existing type with additional hidden and enumerable properties while preserving property configuration. */
function Update$1(current, hidden, enumerable) {
	Metrics.update += 1;
	const result = {}, hiddenKeys = Keys(hidden), enumerableKeys = Keys(enumerable);
	WithCurrent(current, hiddenKeys, enumerableKeys, result);
	WithHidden(hidden, hiddenKeys, result);
	WithEnumerable(enumerable, enumerableKeys, result);
	return Finalize(result);
}
function IsSchema$1(value) {
	return IsObject$1(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/engine/optional/instantiate_add.mjs
function AddOptionalAction(type, options) {
	return Update$1(type, { "~optional": true }, options);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/array.mjs
/** Creates an Array type. */
function _Array_(items, options) {
	return Create({ "~kind": "Array" }, {
		type: "array",
		items
	}, options);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/ref.mjs
/** Creates a Ref type. */
function Ref$1(ref, options) {
	return Create({ ["~kind"]: "Ref" }, { $ref: ref }, options);
}
/** Creates a Never type. */
function Never(options) {
	return Create({ "~kind": "Never" }, { not: {} }, options);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/action/_add_optional.mjs
/** Applies an AddOptional action to a type. */
function AddOptional(type, options = {}) {
	return AddOptionalAction(type, options);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/_optional.mjs
/** Applies an Optional modifier to the given type. */
function Optional(type) {
	return AddOptional(type);
}
/** Returns true if the given value is TOptional */
function IsOptional(value) {
	return IsSchema$1(value) && HasPropertyKey(value, "~optional");
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/properties.mjs
/** Creates a RequiredArray derived from the given TProperties value. */
function RequiredArray(properties) {
	return Keys$1(properties).filter((key) => !IsOptional(properties[key]));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/object.mjs
/** Creates an Object type. */
function _Object_(properties, options = {}) {
	const requiredKeys = RequiredArray(properties);
	return Create({ "~kind": "Object" }, {
		type: "object",
		...requiredKeys.length > 0 ? { required: requiredKeys } : {},
		properties
	}, options);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/unknown.mjs
/** Creates an Unknown type. */
function Unknown(options) {
	return Create({ ["~kind"]: "Unknown" }, {}, options);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/cyclic.mjs
/** Creates a Cyclic type. */
function Cyclic($defs, $ref, options) {
	const defs = Keys$1($defs).reduce((result, key) => {
		return {
			...result,
			[key]: Update$1($defs[key], {}, { $id: key })
		};
	}, {});
	return Create({ ["~kind"]: "Cyclic" }, {
		$defs: defs,
		$ref
	}, options);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/system/arguments/arguments.mjs
/**
* Match arguments for overloaded functions that use the `...args: unknown[]` pattern. Arguments
* are parsed using argument length only.
*/
function Match$3(args, match) {
	return match[args.length]?.(...args) ?? (() => {
		throw Error("Invalid Arguments");
	})();
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/system/unreachable/unreachable.mjs
/** Used for unreachable logic */
function Unreachable() {
	throw new Error("Unreachable");
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/system/hashing/hash.mjs
function InstanceKeys(value) {
	const propertyKeys = /* @__PURE__ */ new Set();
	let current = value;
	while (current && current !== Object.prototype) {
		for (const key of Reflect.ownKeys(current)) if (key !== "constructor" && typeof key !== "symbol") propertyKeys.add(key);
		current = Object.getPrototypeOf(current);
	}
	return [...propertyKeys];
}
function IsIEEE754(value) {
	return typeof value === "number";
}
var ByteMarker = {
	Array: 0,
	BigInt: 1,
	Boolean: 2,
	Date: 3,
	Constructor: 4,
	Function: 5,
	Null: 6,
	Number: 7,
	Object: 8,
	RegExp: 9,
	String: 10,
	Symbol: 11,
	TypeArray: 12,
	Undefined: 13
};
var A0 = 8997;
var A1 = 33826;
var A2 = 40164;
var A3 = 52210;
var F64 = /* @__PURE__ */ new Float64Array(1);
var F64In = new DataView(F64.buffer);
var F64Out = new Uint8Array(F64.buffer);
function FNV1A64_OP(byte) {
	const L0 = A0 ^ byte;
	const T0 = L0 * 435;
	const T1 = A1 * 435 + (T0 >>> 16);
	const T2 = A2 * 435 + (T1 >>> 16) + (L0 << 8);
	const T3 = A3 * 435 + (T2 >>> 16) + (A1 << 8);
	A0 = T0 & 65535;
	A1 = T1 & 65535;
	A2 = T2 & 65535;
	A3 = T3 & 65535;
}
function FromArray$8(value) {
	FNV1A64_OP(ByteMarker.Array);
	for (const item of value) FromValue$1(item);
}
function FromBigInt$5(value) {
	FNV1A64_OP(ByteMarker.BigInt);
	F64In.setBigInt64(0, value);
	for (const byte of F64Out) FNV1A64_OP(byte);
}
function FromBoolean$5(value) {
	FNV1A64_OP(ByteMarker.Boolean);
	FNV1A64_OP(value ? 1 : 0);
}
function FromConstructor(value) {
	FNV1A64_OP(ByteMarker.Constructor);
	FromValue$1(value.toString());
}
function FromDate(value) {
	FNV1A64_OP(ByteMarker.Date);
	FromValue$1(value.getTime());
}
function FromFunction(value) {
	FNV1A64_OP(ByteMarker.Function);
	FromValue$1(value.toString());
}
function FromNull$1(_value) {
	FNV1A64_OP(ByteMarker.Null);
}
function FromNumber$4(value) {
	FNV1A64_OP(ByteMarker.Number);
	F64In.setFloat64(0, value, true);
	for (const byte of F64Out) FNV1A64_OP(byte);
}
function FromObject$12(value) {
	FNV1A64_OP(ByteMarker.Object);
	for (const key of InstanceKeys(value).sort()) {
		FromValue$1(key);
		FromValue$1(value[key]);
	}
}
function FromRegExp$1(value) {
	FNV1A64_OP(ByteMarker.RegExp);
	FromString$6(value.toString());
}
var encoder = new TextEncoder();
function FromString$6(value) {
	FNV1A64_OP(ByteMarker.String);
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code > 127) {
			for (const byte of encoder.encode(value.slice(i))) FNV1A64_OP(byte);
			return;
		}
		FNV1A64_OP(code);
	}
}
function FromSymbol(value) {
	FNV1A64_OP(ByteMarker.Symbol);
	FromValue$1(value.toString());
}
function FromTypeArray(value) {
	FNV1A64_OP(ByteMarker.TypeArray);
	const buffer = new Uint8Array(value.buffer);
	for (let i = 0; i < buffer.length; i++) FNV1A64_OP(buffer[i]);
}
function FromUndefined$1(_value) {
	return FNV1A64_OP(ByteMarker.Undefined);
}
function FromValue$1(value) {
	return IsTypeArray(value) ? FromTypeArray(value) : IsDate$1(value) ? FromDate(value) : IsRegExp(value) ? FromRegExp$1(value) : IsBoolean$1(value) ? FromBoolean$5(value.valueOf()) : IsString$1(value) ? FromString$6(value.valueOf()) : IsNumber$1(value) ? FromNumber$4(value.valueOf()) : IsIEEE754(value) ? FromNumber$4(value) : IsArray$1(value) ? FromArray$8(value) : IsBoolean$2(value) ? FromBoolean$5(value) : IsBigInt$1(value) ? FromBigInt$5(value) : IsConstructor$1(value) ? FromConstructor(value) : IsNull$1(value) ? FromNull$1(value) : IsObject$1(value) ? FromObject$12(value) : IsString$2(value) ? FromString$6(value) : IsSymbol$1(value) ? FromSymbol(value) : IsUndefined$1(value) ? FromUndefined$1(value) : IsFunction$1(value) ? FromFunction(value) : Unreachable();
}
function Hex(limb) {
	return limb.toString(16).padStart(4, "0");
}
/** Generates a FNV1A-64 non cryptographic hash of the given value */
function Hash(value) {
	A0 = 8997, A1 = 33826, A2 = 40164, A3 = 52210;
	FromValue$1(value);
	return `${Hex(A3)}${Hex(A2)}${Hex(A1)}${Hex(A0)}`;
}
/** Creates a BigInt type. */
function BigInt$1(options) {
	return Create({ "~kind": "BigInt" }, { type: "bigint" }, options);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/boolean.mjs
/** Creates a Boolean type. */
function Boolean$1(options) {
	return Create({ "~kind": "Boolean" }, { type: "boolean" }, options);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/integer.mjs
var IntegerPattern = "-?(?:0|[1-9][0-9]*)";
/** Creates a Integer type. */
function Integer(options) {
	return Create({ "~kind": "Integer" }, { type: "integer" }, options);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/null.mjs
/** Creates a Null type. */
function Null(options) {
	return Create({ "~kind": "Null" }, { type: "null" }, options);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/number.mjs
var NumberPattern = "-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?";
/** Creates a Number type. */
function Number$1(options) {
	return Create({ "~kind": "Number" }, { type: "number" }, options);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/string.mjs
/** Creates a String type. */
function String$1(options) {
	return Create({ "~kind": "String" }, { type: "string" }, options);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/union.mjs
/** Creates a Union type. */
function Union(anyOf, options = {}) {
	return Create({ "~kind": "Union" }, { anyOf }, options);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/json.mjs
/** Creates an arbitrary-depth JSON value type, with recursive static inference. */
function Json() {
	return Update$1(Cyclic({ Json: Union([
		Null(),
		Boolean$1(),
		Number$1(),
		String$1(),
		_Array_(Ref$1("Json")),
		_Object_({}, { additionalProperties: Ref$1("Json") })
	]) }, "Json"), { "~json": true }, {});
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/literal.mjs
var InvalidLiteralValue = class extends Error {
	constructor(value) {
		super(`Invalid Literal value`);
		Object.defineProperty(this, "cause", {
			value: { value },
			writable: false,
			configurable: false,
			enumerable: false
		});
	}
};
function LiteralTypeName(value) {
	return IsBigInt$1(value) ? "bigint" : IsBoolean$2(value) ? "boolean" : IsNumber$2(value) ? "number" : IsString$2(value) ? "string" : (() => {
		throw new InvalidLiteralValue(value);
	})();
}
/** Creates a Literal type. */
function Literal(value, options) {
	return Create({ "~kind": "Literal" }, {
		type: LiteralTypeName(value),
		const: value
	}, options);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/types/record.mjs
var IntegerKey = `^${IntegerPattern}$`;
`${NumberPattern}`;
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/script/mapping.mjs
function PatternBigIntMapping(input) {
	return BigInt$1();
}
function PatternStringMapping(input) {
	return String$1();
}
function PatternNumberMapping(input) {
	return Number$1();
}
function PatternIntegerMapping(input) {
	return Integer();
}
function PatternNeverMapping(input) {
	return Never();
}
function PatternTextMapping(input) {
	return Literal(input);
}
function PatternBaseMapping(input) {
	return input;
}
function PatternGroupMapping(input) {
	return Union(input[1]);
}
function PatternUnionMapping(input) {
	return input.length === 3 ? [...input[0], ...input[2]] : input.length === 1 ? [...input[0]] : [];
}
function PatternTermMapping(input) {
	return [input[0], ...input[1]];
}
function PatternBodyMapping(input) {
	return input;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/script/token/internal/match.mjs
/** Checks the value is a Tuple-2 [string, string] result */
function IsMatch(value) {
	return IsEqual(value.length, 2);
}
/** Matches on a result and dispatches either left or right arm */
function Match$2(input, ok, fail) {
	return IsMatch(input) ? ok(input[0], input[1]) : fail();
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/script/token/internal/take.mjs
function TakeVariant(variant, input) {
	return IsEqual(input.indexOf(variant), 0) ? [variant, input.slice(variant.length)] : [];
}
/** Takes one of the given variants or fail */
function Take(variants, input) {
	for (let i = 0; i < variants.length; i++) {
		const result = TakeVariant(variants[i], input);
		if (IsMatch(result)) return result;
	}
	return [];
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/script/token/internal/char.mjs
function Range(start, end) {
	return Array.from({ length: end - start + 1 }, (_, i) => String.fromCharCode(start + i));
}
var Alpha = [...Range(97, 122), ...Range(65, 90)];
var Digit = ["0", ...Range(49, 57)];
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/script/token/internal/trim.mjs
var LineComment = "//";
var OpenComment = "/*";
var CloseComment = "*/";
function DiscardMultilineComment(input) {
	const index = input.indexOf(CloseComment);
	return IsEqual(index, -1) ? "" : input.slice(index + 2);
}
function DiscardLineComment(input) {
	const index = input.indexOf("\n");
	return IsEqual(index, -1) ? "" : input.slice(index);
}
function TrimStartUntilNewline(input) {
	return input.replace(/^[ \t\r\f\v]+/, "");
}
function TrimWhitespace(input) {
	const trimmed = TrimStartUntilNewline(input);
	return trimmed.startsWith(OpenComment) ? TrimWhitespace(DiscardMultilineComment(trimmed.slice(2))) : trimmed.startsWith(LineComment) ? TrimWhitespace(DiscardLineComment(trimmed.slice(2))) : trimmed;
}
function Trim(input) {
	const trimmed = input.trimStart();
	return trimmed.startsWith(OpenComment) ? Trim(DiscardMultilineComment(trimmed.slice(2))) : trimmed.startsWith(LineComment) ? Trim(DiscardLineComment(trimmed.slice(2))) : trimmed;
}
[...Digit];
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/script/token/const.mjs
function TakeConst(const_, input) {
	return Take([const_], input);
}
/** Matches if next is the given Const value */
function Const(const_, input) {
	return IsEqual(const_, "") ? ["", input] : const_.startsWith("\n") ? TakeConst(const_, TrimWhitespace(input)) : const_.startsWith(" ") ? TakeConst(const_, input) : TakeConst(const_, Trim(input));
}
[...[
	...Alpha,
	"_",
	"$"
], ...Digit];
[...Digit];
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/script/token/until.mjs
function TakeOne(input) {
	return IsEqual(input, "") ? [] : [input.slice(0, 1), input.slice(1)];
}
function IsInputMatchSentinal(end, input) {
	return ShiftLeft(end, (left, right) => input.startsWith(left) ? true : IsInputMatchSentinal(right, input), () => false);
}
/** Match Input until but not including End. No match if End not found. */
function Until(end, input, result = "") {
	return Match$2(TakeOne(input), (One, Rest) => IsInputMatchSentinal(end, input) ? [result, input] : Until(end, Rest, `${result}${One}`), () => []);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/script/token/until_1.mjs
/** Match Input until but not including End. No match if End not found or match is zero-length. */
function Until_1(end, input) {
	return Match$2(Until(end, input), (Until, UntilRest) => IsEqual(Until, "") ? [] : [Until, UntilRest], () => []);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/type/script/parser.mjs
var If = (result, left, right = () => []) => result.length === 2 ? left(result) : right();
var PatternBigInt = (input) => If(Const("-?(?:0|[1-9][0-9]*)n", input), ([_0, input]) => [PatternBigIntMapping(_0), input]);
var PatternString = (input) => If(Const(".*", input), ([_0, input]) => [PatternStringMapping(_0), input]);
var PatternNumber = (input) => If(Const("-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?", input), ([_0, input]) => [PatternNumberMapping(_0), input]);
var PatternInteger = (input) => If(Const("-?(?:0|[1-9][0-9]*)", input), ([_0, input]) => [PatternIntegerMapping(_0), input]);
var PatternNever = (input) => If(Const("(?!)", input), ([_0, input]) => [PatternNeverMapping(_0), input]);
var PatternText = (input) => If(Until_1([
	"-?(?:0|[1-9][0-9]*)n",
	".*",
	"-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?",
	"-?(?:0|[1-9][0-9]*)",
	"(?!)",
	"(",
	")",
	"$",
	"|"
], input), ([_0, input]) => [PatternTextMapping(_0), input]);
var PatternBase = (input) => If(If(PatternBigInt(input), ([_0, input]) => [_0, input], () => If(PatternString(input), ([_0, input]) => [_0, input], () => If(PatternNumber(input), ([_0, input]) => [_0, input], () => If(PatternInteger(input), ([_0, input]) => [_0, input], () => If(PatternNever(input), ([_0, input]) => [_0, input], () => If(PatternGroup(input), ([_0, input]) => [_0, input], () => If(PatternText(input), ([_0, input]) => [_0, input], () => []))))))), ([_0, input]) => [PatternBaseMapping(_0), input]);
var PatternGroup = (input) => If(If(Const("(", input), ([_0, input]) => If(PatternBody(input), ([_1, input]) => If(Const(")", input), ([_2, input]) => [[
	_0,
	_1,
	_2
], input]))), ([_0, input]) => [PatternGroupMapping(_0), input]);
var PatternUnion = (input) => If(If(If(PatternTerm(input), ([_0, input]) => If(Const("|", input), ([_1, input]) => If(PatternUnion(input), ([_2, input]) => [[
	_0,
	_1,
	_2
], input]))), ([_0, input]) => [_0, input], () => If(If(PatternTerm(input), ([_0, input]) => [[_0], input]), ([_0, input]) => [_0, input], () => If([[], input], ([_0, input]) => [_0, input], () => []))), ([_0, input]) => [PatternUnionMapping(_0), input]);
var PatternTerm = (input) => If(If(PatternBase(input), ([_0, input]) => If(PatternBody(input), ([_1, input]) => [[_0, _1], input])), ([_0, input]) => [PatternTermMapping(_0), input]);
var PatternBody = (input) => If(If(PatternUnion(input), ([_0, input]) => [_0, input], () => If(PatternTerm(input), ([_0, input]) => [_0, input], () => [])), ([_0, input]) => [PatternBodyMapping(_0), input]);
new RegExp(IntegerKey);
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/_refine.mjs
/**
* Returns true if the schema contains an '~refine` keyword
* @specification None
*/
function IsRefine(value) {
	return HasPropertyKey(value, "~refine") && IsArray$1(value["~refine"]) && Every(value["~refine"], 0, (value) => IsObject$1(value) && HasPropertyKey(value, "check") && HasPropertyKey(value, "error") && IsFunction$1(value.check) && IsFunction$1(value.error));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/schema.mjs
/** Returns true if this value is object like */
function IsSchemaObject$1(value) {
	return IsObject$1(value) && !IsArray$1(value);
}
/** Returns true if this value is a boolean */
function IsSchemaBoolean(value) {
	return IsBoolean$2(value);
}
/** Returns true if this value is schema like */
function IsSchema(value) {
	return IsSchemaObject$1(value) || IsSchemaBoolean(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/additionalItems.mjs
/**
* Returns true if the schema contains a valid additionalItems property
* @specification Json Schema 7
*/
function IsAdditionalItems(schema) {
	return HasPropertyKey(schema, "additionalItems") && IsSchema(schema.additionalItems);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/additionalProperties.mjs
/**
* Returns true if the schema contains a valid additionalProperties property
* @specification Json Schema 7
*/
function IsAdditionalProperties(schema) {
	return HasPropertyKey(schema, "additionalProperties") && IsSchema(schema.additionalProperties);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/allOf.mjs
/**
* Returns true if the schema contains a valid allOf property
* @specification Json Schema 7
*/
function IsAllOf(schema) {
	return HasPropertyKey(schema, "allOf") && IsArray$1(schema.allOf) && schema.allOf.every((value) => IsSchema(value));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/anchor.mjs
/**
* Returns true if the schema contains a valid $anchor property
*/
function IsAnchor(schema) {
	return HasPropertyKey(schema, "$anchor") && IsString$2(schema.$anchor);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/anyOf.mjs
/**
* Returns true if the schema contains a valid anyOf property
* @specification Json Schema 7
*/
function IsAnyOf(schema) {
	return HasPropertyKey(schema, "anyOf") && IsArray$1(schema.anyOf) && schema.anyOf.every((value) => IsSchema(value));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/const.mjs
/**
* Returns true if the schema contains a valid const property
* @specification Json Schema 7
*/
function IsConst(value) {
	return HasPropertyKey(value, "const");
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/contains.mjs
/**
* Returns true if the schema contains a valid contains property
* @specification Json Schema 7
*/
function IsContains(schema) {
	return HasPropertyKey(schema, "contains") && IsSchema(schema.contains);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/dependencies.mjs
/**
* Returns true if the schema contains a valid dependencies property
* @specification Json Schema 7
*/
function IsDependencies(schema) {
	return HasPropertyKey(schema, "dependencies") && IsObject$1(schema.dependencies) && Object.values(schema.dependencies).every((value) => IsSchema(value) || IsArray$1(value) && value.every((value) => IsString$2(value)));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/dependentRequired.mjs
/**
* Returns true if the schema contains a valid dependentRequired property
* @specification Json Schema 2019-09
*/
function IsDependentRequired(schema) {
	return HasPropertyKey(schema, "dependentRequired") && IsObject$1(schema.dependentRequired) && Object.values(schema.dependentRequired).every((value) => IsArray$1(value) && value.every((value) => IsString$2(value)));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/dependentSchemas.mjs
/**
* Returns true if the schema contains a valid dependentRequired property
* @specification Json Schema 2019-09
*/
function IsDependentSchemas(schema) {
	return HasPropertyKey(schema, "dependentSchemas") && IsObject$1(schema.dependentSchemas) && Object.values(schema.dependentSchemas).every((value) => IsSchema(value));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/dynamicAnchor.mjs
/**
* Returns true if the schema contains a valid $dynamicAnchor property
*/
function IsDynamicAnchor(schema) {
	return HasPropertyKey(schema, "$dynamicAnchor") && IsString$2(schema.$dynamicAnchor);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/dynamicRef.mjs
/**
* Returns true if the schema contains a valid $dynamicRef property
*/
function IsDynamicRef(schema) {
	return HasPropertyKey(schema, "$dynamicRef") && IsString$2(schema.$dynamicRef);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/else.mjs
/**
* Returns true if the schema contains a valid else property
* @specification Json Schema 7
*/
function IsElse(schema) {
	return HasPropertyKey(schema, "else") && IsSchema(schema.else);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/enum.mjs
/**
* Returns true if the schema contains a valid enum property
* @specification Json Schema 7
*/
function IsEnum(schema) {
	return HasPropertyKey(schema, "enum") && IsArray$1(schema.enum);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/exclusiveMaximum.mjs
/**
* Returns true if the schema contains a valid exclusiveMaximum property
* @specification Json Schema 7
*/
function IsExclusiveMaximum(schema) {
	return HasPropertyKey(schema, "exclusiveMaximum") && (IsNumber$2(schema.exclusiveMaximum) || IsBigInt$1(schema.exclusiveMaximum));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/exclusiveMinimum.mjs
/**
* Returns true if the schema contains a valid exclusiveMinimum property
* @specification Json Schema 7
*/
function IsExclusiveMinimum(schema) {
	return HasPropertyKey(schema, "exclusiveMinimum") && (IsNumber$2(schema.exclusiveMinimum) || IsBigInt$1(schema.exclusiveMinimum));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/format.mjs
/**
* Returns true if the schema contains a valid format property
* @specification Json Schema 7
*/
function IsFormat(schema) {
	return HasPropertyKey(schema, "format") && IsString$2(schema.format);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/id.mjs
/**
* Returns true if the schema contains a valid $id property
* @specification Json Schema 7
*/
function IsId(schema) {
	return HasPropertyKey(schema, "$id") && IsString$2(schema.$id);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/if.mjs
/**
* Returns true if the schema contains a valid $id property
* @specification Json Schema 7
*/
function IsIf(schema) {
	return HasPropertyKey(schema, "if") && IsSchema(schema.if);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/items.mjs
/**
* Returns true if the schema contains a valid items property
* @specification Json Schema 7
*/
function IsItems(schema) {
	return HasPropertyKey(schema, "items") && (IsSchema(schema.items) || IsArray$1(schema.items) && schema.items.every((value) => {
		return IsSchema(value);
	}));
}
/** Returns true if this schema is a sized items variant */
function IsItemsSized(schema) {
	return IsItems(schema) && IsArray$1(schema.items);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/maximum.mjs
/**
* Returns true if the schema contains a valid maximum property
* @specification Json Schema 7
*/
function IsMaximum(schema) {
	return HasPropertyKey(schema, "maximum") && (IsNumber$2(schema.maximum) || IsBigInt$1(schema.maximum));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/maxContains.mjs
/**
* Returns true if the schema contains a valid maxContains property
* @specification Json Schema 2019-09
*/
function IsMaxContains(schema) {
	return HasPropertyKey(schema, "maxContains") && IsNumber$2(schema.maxContains);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/maxItems.mjs
/**
* Returns true if the schema contains a valid maxItems property
* @specification Json Schema 7
*/
function IsMaxItems(schema) {
	return HasPropertyKey(schema, "maxItems") && IsNumber$2(schema.maxItems);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/maxLength.mjs
/**
* Returns true if the schema contains a valid maxLength property
* @specification Json Schema 7
*/
function IsMaxLength(schema) {
	return HasPropertyKey(schema, "maxLength") && IsNumber$2(schema.maxLength);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/maxProperties.mjs
/**
* Returns true if the schema contains a valid maxProperties property
* @specification Json Schema 7
*/
function IsMaxProperties(schema) {
	return HasPropertyKey(schema, "maxProperties") && IsNumber$2(schema.maxProperties);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/minimum.mjs
/**
* Returns true if the schema contains a valid minimum property
* @specification Json Schema 7
*/
function IsMinimum(schema) {
	return HasPropertyKey(schema, "minimum") && (IsNumber$2(schema.minimum) || IsBigInt$1(schema.minimum));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/minContains.mjs
/**
* Returns true if the schema contains a valid maxContains property
* @specification Json Schema 2019-09
*/
function IsMinContains(schema) {
	return HasPropertyKey(schema, "minContains") && IsNumber$2(schema.minContains);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/minItems.mjs
/**
* Returns true if the schema contains a valid minItems property
* @specification Json Schema 7
*/
function IsMinItems(schema) {
	return HasPropertyKey(schema, "minItems") && IsNumber$2(schema.minItems);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/minLength.mjs
/**
* Returns true if the schema contains a valid minLength property
* @specification Json Schema 7
*/
function IsMinLength(schema) {
	return HasPropertyKey(schema, "minLength") && IsNumber$2(schema.minLength);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/minProperties.mjs
/**
* Returns true if the schema contains a valid minProperties property
* @specification Json Schema 7
*/
function IsMinProperties(schema) {
	return HasPropertyKey(schema, "minProperties") && IsNumber$2(schema.minProperties);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/multipleOf.mjs
/**
* Returns true if the schema contains a valid multipleOf property
* @specification Json Schema 7
*/
function IsMultipleOf(schema) {
	return HasPropertyKey(schema, "multipleOf") && (IsNumber$2(schema.multipleOf) || IsBigInt$1(schema.multipleOf));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/not.mjs
/**
* Returns true if the schema contains a valid not property
* @specification Json Schema 7
*/
function IsNot(schema) {
	return HasPropertyKey(schema, "not") && IsSchema(schema.not);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/oneOf.mjs
/**
* Returns true if the schema contains a valid oneOf property
* @specification Json Schema 7
*/
function IsOneOf(schema) {
	return HasPropertyKey(schema, "oneOf") && IsArray$1(schema.oneOf) && schema.oneOf.every((value) => IsSchema(value));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/pattern.mjs
/**
* Returns true if the schema contains a valid pattern property
* @specification Json Schema 7
*/
function IsPattern(schema) {
	return HasPropertyKey(schema, "pattern") && (IsString$2(schema.pattern) || schema.pattern instanceof RegExp);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/patternProperties.mjs
/**
* Returns true if the schema contains a valid patternProperties property
* @specification Json Schema 7
*/
function IsPatternProperties(schema) {
	return HasPropertyKey(schema, "patternProperties") && IsObject$1(schema.patternProperties) && Object.values(schema.patternProperties).every((value) => IsSchema(value));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/prefixItems.mjs
/**
* Returns true if the schema contains a valid prefixItems property
*/
function IsPrefixItems(schema) {
	return HasPropertyKey(schema, "prefixItems") && IsArray$1(schema.prefixItems) && schema.prefixItems.every((schema) => IsSchema(schema));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/properties.mjs
/**
* Returns true if the schema contains a valid properties property
* @specification Json Schema 7
*/
function IsProperties(schema) {
	return HasPropertyKey(schema, "properties") && IsObject$1(schema.properties) && Object.values(schema.properties).every((value) => IsSchema(value));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/propertyNames.mjs
/**
* Returns true if the schema contains a valid propertyNames property
* @specification Json Schema 7
*/
function IsPropertyNames(schema) {
	return HasPropertyKey(schema, "propertyNames") && (IsObject$1(schema.propertyNames) || IsSchema(schema.propertyNames));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/recursiveAnchor.mjs
/**
* Returns true if the schema contains a valid $recursiveAnchor property
*/
function IsRecursiveAnchor(schema) {
	return HasPropertyKey(schema, "$recursiveAnchor") && IsBoolean$2(schema.$recursiveAnchor);
}
/**
* Returns true if the schema contains a valid $recursiveAnchor property that is true
*/
function IsRecursiveAnchorTrue(schema) {
	return IsRecursiveAnchor(schema) && IsEqual(schema.$recursiveAnchor, true);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/recursiveRef.mjs
/**
* Returns true if the schema contains a valid $recursiveRef property
*/
function IsRecursiveRef(schema) {
	return HasPropertyKey(schema, "$recursiveRef") && IsString$2(schema.$recursiveRef);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/ref.mjs
/**
* Returns true if the schema contains a valid $ref property
* @specification Json Schema 7
*/
function IsRef(schema) {
	return HasPropertyKey(schema, "$ref") && IsString$2(schema.$ref);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/required.mjs
/**
* Returns true if the schema contains a valid required property
* @specification Json Schema 7
*/
function IsRequired(schema) {
	return HasPropertyKey(schema, "required") && IsArray$1(schema.required) && schema.required.every((value) => IsString$2(value));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/then.mjs
/**
* Returns true if the schema contains a valid then property
* @specification Json Schema 7
*/
function IsThen(schema) {
	return HasPropertyKey(schema, "then") && IsSchema(schema.then);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/type.mjs
/**
* Returns true if the schema contains a valid type property
* @specification Json Schema 7
*/
function IsType(schema) {
	return HasPropertyKey(schema, "type") && (IsString$2(schema.type) || IsArray$1(schema.type) && schema.type.every((value) => IsString$2(value)));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/uniqueItems.mjs
/**
* Returns true if the schema contains a valid uniqueItems property
* @specification Json Schema 7
*/
function IsUniqueItems(schema) {
	return HasPropertyKey(schema, "uniqueItems") && IsBoolean$2(schema.uniqueItems);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/unevaluatedItems.mjs
/**
* Returns true if the schema contains a valid unevaluatedItems property
* @specification Json Schema 2019-09
*/
function IsUnevaluatedItems(schema) {
	return HasPropertyKey(schema, "unevaluatedItems") && IsSchema(schema.unevaluatedItems);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/types/unevaluatedProperties.mjs
/**
* Returns true if the schema contains a valid unevaluatedProperties property
* @specification Json Schema 2019-09
*/
function IsUnevaluatedProperties(schema) {
	return HasPropertyKey(schema, "unevaluatedProperties") && IsSchema(schema.unevaluatedProperties);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/_context.mjs
var CheckContext = class {
	constructor() {
		const indices = /* @__PURE__ */ new Set();
		const keys = /* @__PURE__ */ new Set();
		this.stack = [{
			indices,
			keys
		}];
	}
	Push() {
		const indices = /* @__PURE__ */ new Set();
		const keys = /* @__PURE__ */ new Set();
		this.stack.push({
			indices,
			keys
		});
		return true;
	}
	Pop() {
		this.stack.pop();
		return true;
	}
	AddIndex(index) {
		this.GetIndices().add(index);
		return true;
	}
	AddKey(key) {
		this.GetKeys().add(key);
		return true;
	}
	GetIndices() {
		return this.stack[this.stack.length - 1].indices;
	}
	GetKeys() {
		return this.stack[this.stack.length - 1].keys;
	}
	Merge(results) {
		for (const context of results) {
			context.GetIndices().forEach((value) => this.GetIndices().add(value));
			context.GetKeys().forEach((value) => this.GetKeys().add(value));
		}
		return true;
	}
};
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/_refine.mjs
function CheckRefine(_stack, _context, schema, value) {
	return Every(schema["~refine"], 0, (refinement, _) => refinement.check(value));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/_json.mjs
/** Returns true for schemas built by Type.Json(); `~json` is the extension's hidden marker. */
function IsJsonExtension(schema) {
	return IsObject$1(schema) && schema["~json"] === true;
}
function IsJsonValue(value) {
	return IsNull$1(value) || IsBoolean$2(value) || IsNumber$2(value) || IsString$2(value) || (IsArray$1(value) ? Every(value, 0, (element) => IsJsonValue(element)) : IsObjectNotArray(value) && Keys$1(value).every((key) => IsJsonValue(value[key])));
}
/** Checks a Json value and records the indices or keys its `items` or `additionalProperties` evaluate. */
function CheckJsonExtension(context, value) {
	if (!IsJsonValue(value)) return false;
	if (IsArray$1(value)) Every(value, 0, (_element, index) => context.AddIndex(index));
	else if (IsObjectNotArray(value)) Keys$1(value).forEach((key) => context.AddKey(key));
	return true;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/_stack.mjs
var DefaultUri = "urn:typebox:root";
function NextUri(ref, base) {
	return URL.canParse(ref, base) ? new URL(ref, base) : IsEqual(base, "urn:typebox:root") ? new URL(`${base}:${ref}`) : new URL(`${base.slice(0, base.lastIndexOf(":"))}:${ref}`);
}
function Stack(context, schema) {
	const base = IsSchemaObject$1(schema) && IsId(schema) ? NextUri(schema.$id, DefaultUri).href : DefaultUri;
	return {
		context,
		schema,
		lexicalSchema: schema,
		lexicalBase: base,
		resourceBase: base,
		referenceBase: base,
		ids: [],
		useResourceBaseForReference: true,
		recursiveAnchor: void 0,
		dynamicAnchors: [],
		resourceEntries: /* @__PURE__ */ new Map(),
		pendingResource: true,
		enteredResource: false
	};
}
function RegisterResourceAnchors(anchors, schema, isRoot = true) {
	if (IsSchemaBoolean(schema)) return anchors;
	if (Array.isArray(schema)) return schema.reduce((result, item) => RegisterResourceAnchors(result, item, false), anchors);
	if (!IsSchemaObject$1(schema)) return anchors;
	if (!isRoot && IsId(schema)) return anchors;
	const next = !isRoot && IsDynamicAnchor(schema) ? [...anchors, schema] : anchors;
	return Object.keys(schema).reduce((result, key) => RegisterResourceAnchors(result, schema[key], false), next);
}
function ResourceEntry(stack, schema) {
	return stack.resourceEntries.get(schema);
}
function NextEnteredResource(stack, schema) {
	return stack.enteredResource || ResourceEntry(stack, schema) !== void 0;
}
function IsRelativeId(schema) {
	return !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(schema.$id);
}
function NextIds(stack, schema) {
	return IsId(schema) ? [...stack.ids, schema] : stack.ids;
}
function NextRecursiveAnchor(stack, schema) {
	return stack.recursiveAnchor ?? (IsRecursiveAnchorTrue(schema) ? schema : void 0);
}
function NextDynamicAnchors(stack, schema) {
	const registered = IsId(schema) ? RegisterResourceAnchors(stack.dynamicAnchors, schema) : stack.dynamicAnchors;
	return IsDynamicAnchor(schema) ? [...registered, schema] : registered;
}
function NextPendingResource(stack, schema) {
	return IsId(schema) ? false : stack.pendingResource;
}
function NextLexicalBase(stack, schema) {
	const entry = ResourceEntry(stack, schema);
	if (entry) return entry.base;
	return IsId(schema) ? NextUri(schema.$id, stack.lexicalBase).href : stack.lexicalBase;
}
function NextResourceBase(stack, schema) {
	const entry = ResourceEntry(stack, schema);
	if (entry) return entry.base;
	return IsId(schema) && stack.pendingResource ? NextUri(schema.$id, stack.resourceBase).href : stack.resourceBase;
}
function NextUseResourceBaseForReference(stack, schema) {
	return IsId(schema) ? !IsRelativeId(schema) : stack.useResourceBaseForReference;
}
function NextReferenceBase(stack, schema) {
	const isRetrieved = NextEnteredResource(stack, schema);
	const useResourceBaseForReference = NextUseResourceBaseForReference(stack, schema);
	return isRetrieved || useResourceBaseForReference ? NextResourceBase(stack, schema) : NextLexicalBase(stack, schema);
}
function NextLexicalSchema(stack, schema) {
	const entry = ResourceEntry(stack, schema);
	if (entry) return entry.root;
	return IsId(schema) ? schema : stack.lexicalSchema;
}
function HasStackKeywords(stack, schema) {
	return IsSchemaObject$1(schema) && (IsId(schema) || IsDynamicAnchor(schema) || IsUndefined$1(stack.recursiveAnchor) && IsRecursiveAnchorTrue(schema) || !IsUndefined$1(ResourceEntry(stack, schema)));
}
function NextStack(stack, schema) {
	return HasStackKeywords(stack, schema) ? {
		...stack,
		ids: NextIds(stack, schema),
		dynamicAnchors: NextDynamicAnchors(stack, schema),
		recursiveAnchor: NextRecursiveAnchor(stack, schema),
		pendingResource: NextPendingResource(stack, schema),
		lexicalBase: NextLexicalBase(stack, schema),
		resourceBase: NextResourceBase(stack, schema),
		useResourceBaseForReference: NextUseResourceBaseForReference(stack, schema),
		referenceBase: NextReferenceBase(stack, schema),
		lexicalSchema: NextLexicalSchema(stack, schema),
		enteredResource: NextEnteredResource(stack, schema)
	} : stack;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/additionalItems.mjs
function IsValid$4(schema) {
	return IsItems(schema) && IsArray$1(schema.items);
}
function CheckAdditionalItems(stack, context, schema, value) {
	if (!IsValid$4(schema)) return true;
	return Every(value, 0, (item, index) => {
		return IsLessThan(index, schema.items.length) || CheckSchemaPushStack(stack, context, schema.additionalItems, item) && context.AddIndex(index);
	});
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/_regexp.mjs
/** Standard RegExp with Unicode */
function UnicodeRegExp(pattern) {
	return new RegExp(pattern, "u");
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/additionalProperties.mjs
function GetPropertyKeyAsPattern(key) {
	return `^${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
}
function GetPropertiesPattern(schema) {
	const patterns = [];
	if (IsPatternProperties(schema)) patterns.push(...Keys$1(schema.patternProperties));
	if (IsProperties(schema)) patterns.push(...Keys$1(schema.properties).map(GetPropertyKeyAsPattern));
	return IsEqual(patterns.length, 0) ? "(?!)" : `(${patterns.join("|")})`;
}
function CheckAdditionalProperties(stack, context, schema, value) {
	const regexp = UnicodeRegExp(GetPropertiesPattern(schema));
	return Every(Keys$1(value), 0, (key, _index) => {
		return regexp.test(key) || CheckSchemaPushStack(stack, context, schema.additionalProperties, value[key]) && context.AddKey(key);
	});
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/allOf.mjs
function CheckAllOf(stack, context, schema, value) {
	const results = schema.allOf.reduce((result, schema) => {
		const nextContext = new CheckContext();
		return CheckSchema(stack, nextContext, schema, value) ? [...result, nextContext] : result;
	}, []);
	return IsEqual(results.length, schema.allOf.length) && context.Merge(results);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/anyOf.mjs
function CheckAnyOf(stack, context, schema, value) {
	const results = schema.anyOf.reduce((result, schema) => {
		const nextContext = new CheckContext();
		return CheckSchema(stack, nextContext, schema, value) ? [...result, nextContext] : result;
	}, []);
	return IsGreaterThan(results.length, 0) && context.Merge(results);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/boolean.mjs
function CheckSchemaBoolean(_stack, _context, schema, _value) {
	return schema;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/const.mjs
function CheckConst(_stack, _context, schema, value) {
	return IsValueLike(schema.const) ? IsEqual(value, schema.const) : IsDeepEqual(value, schema.const);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/contains.mjs
function IsValid$3(schema) {
	return !(IsMinContains(schema) && IsEqual(schema.minContains, 0));
}
function CheckContains(stack, context, schema, value) {
	if (!IsValid$3(schema)) return true;
	return !IsEqual(value.length, 0) && SomeAll(value, (item, index) => {
		return CheckSchema(stack, context, schema.contains, item) && context.AddIndex(index);
	});
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/dependencies.mjs
function CheckDependencies(stack, context, schema, value) {
	const isLength = IsEqual(Keys$1(value).length, 0);
	const isEvery = Every(Entries(schema.dependencies), 0, ([key, schema]) => {
		return !HasPropertyKey(value, key) || (IsArray$1(schema) ? schema.every((key) => HasPropertyKey(value, key)) : CheckSchema(stack, context, schema, value));
	});
	return isLength || isEvery;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/dependentRequired.mjs
function CheckDependentRequired(_stack, _context, schema, value) {
	const isLength = IsEqual(Keys$1(value).length, 0);
	const isEvery = Every(Entries(schema.dependentRequired), 0, ([key, keys]) => {
		return !HasPropertyKey(value, key) || keys.every((key) => HasPropertyKey(value, key));
	});
	return isLength || isEvery;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/dependentSchemas.mjs
function CheckDependentSchemas(stack, context, schema, value) {
	const isLength = IsEqual(Keys$1(value).length, 0);
	const isEvery = Every(Entries(schema.dependentSchemas), 0, ([key, schema]) => {
		return !HasPropertyKey(value, key) || CheckSchema(stack, context, schema, value);
	});
	return isLength || isEvery;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/pointer/pointer.mjs
function Indices(pointer) {
	const indices = pointer.split("/").map((index) => index.replace(/~1/g, "/").replace(/~0/g, "~"));
	return indices[0] === "" ? indices.slice(1) : indices;
}
function Get(value, pointer) {
	let current = value;
	for (const index of Indices(pointer)) {
		if (!IsObject$1(current) || IsUnsafePropertyKey(index)) return void 0;
		current = current[index];
	}
	return current;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/resolve/resolve.mjs
function RelativeBase(schema, base) {
	return IsSchemaObject$1(schema) && IsId(schema) ? NextUri(schema.$id, base.href) : base;
}
function AbsoluteBase(base) {
	return NextUri(base, DefaultUri);
}
function CanonicalHref(url) {
	return url.href.split("#")[0];
}
function Base(schema, base, target) {
	return SearchBase(schema, AbsoluteBase(base), target);
}
function RefRoot(stack, ref) {
	return ref.$ref.startsWith("#") || stack.enteredResource ? stack.lexicalSchema : stack.schema;
}
function IsPointerFragment(fragment) {
	return fragment.startsWith("#/");
}
function SearchDynamicAnchor(schema, name) {
	if (IsObject$1(schema) && IsDynamicAnchor(schema) && IsEqual(schema.$dynamicAnchor, name)) return schema;
	if (IsObject$1(schema)) for (const key of Keys$1(schema)) {
		const result = SearchDynamicAnchor(schema[key], name);
		if (result) return result;
	}
}
function SearchBase(schema, base, target) {
	if (IsEqual(schema, target)) return base.href;
	const nextBase = RelativeBase(schema, base);
	if (IsArray$1(schema)) for (const item of schema) {
		const result = SearchBase(item, nextBase, target);
		if (!IsUndefined$1(result)) return result;
	}
	else if (IsObject$1(schema)) for (const key of Keys$1(schema)) {
		const result = SearchBase(schema[key], nextBase, target);
		if (!IsUndefined$1(result)) return result;
	}
}
function MatchWithHash(schema, ref) {
	if (ref.href.endsWith("#")) return schema;
	if (!ref.hash.startsWith("#")) return void 0;
	const fragment = decodeURIComponent(ref.hash.slice(1));
	if (!fragment.startsWith("/")) return void 0;
	return Get(schema, fragment);
}
function MatchWithId(schema, base, ref) {
	if (!IsId(schema)) return void 0;
	if (IsEqual(schema.$id, ref.hash)) return schema;
	const absoluteRef = new URL(ref.href, base.href);
	if (IsEqual(base.pathname, absoluteRef.pathname)) return ref.hash.startsWith("#") ? MatchWithHash(schema, ref) : schema;
}
function MatchWithAnchor(schema, base, ref) {
	if (!IsAnchor(schema)) return void 0;
	const absoluteAnchor = new URL(`#${schema.$anchor}`, base.href);
	const absoluteRef = new URL(ref.href, base.href);
	return IsEqual(absoluteAnchor.href, absoluteRef.href) ? schema : void 0;
}
function MatchWithDynamicAnchor(schema, base, ref) {
	if (!IsDynamicAnchor(schema)) return void 0;
	const absoluteAnchor = new URL(`#${schema.$dynamicAnchor}`, base.href);
	const absoluteRef = new URL(ref.href, base.href);
	return IsEqual(absoluteAnchor.href, absoluteRef.href) ? schema : void 0;
}
function MatchSchemaObject(schema, base, ref) {
	if (!IsSchemaObject$1(schema)) return void 0;
	return MatchWithId(schema, base, ref) ?? MatchWithAnchor(schema, base, ref) ?? MatchWithDynamicAnchor(schema, base, ref) ?? MatchWithHash(schema, ref);
}
function MatchFromArray(schema, base, ref) {
	if (!IsArray$1(schema)) return void 0;
	return schema.reduce((result, item) => {
		const match = Match(item, base, ref);
		return !IsUndefined$1(match) ? match : result;
	}, void 0);
}
function MatchFromObject(schema, base, ref) {
	if (!IsObject$1(schema)) return void 0;
	return Keys$1(schema).reduce((result, key) => {
		if (IsEqual(key, "const") || IsEqual(key, "enum")) return result;
		const match = Match(schema[key], base, ref);
		return !IsUndefined$1(match) ? match : result;
	}, void 0);
}
function Match(schema, base, ref) {
	const relativeBase = RelativeBase(schema, base);
	return MatchSchemaObject(schema, relativeBase, ref) ?? MatchFromArray(schema, relativeBase, ref) ?? MatchFromObject(schema, relativeBase, ref);
}
function Resource(context, schema, base, ref) {
	const result = RefInternal(context, schema, base, ref);
	return IsSchemaObject$1(result) && IsId(result) ? result : void 0;
}
function FindDeferredResourceLegacy(stack, ref, schema) {
	if (!ref.$ref.startsWith("#")) return void 0;
	if (!IsSchemaObject$1(stack.schema) || HasPropertyKey(stack.schema, "$schema")) return void 0;
	const targetBase = Base(stack.lexicalSchema, stack.referenceBase, schema);
	if (IsUndefined$1(targetBase) || IsEqual(targetBase, stack.referenceBase)) return void 0;
	return {
		target: schema,
		base: targetBase,
		root: stack.lexicalSchema
	};
}
function FindDeferredResourceModern(stack, canonical, schema) {
	const remoteRoot = stack.context[canonical];
	if (!IsSchemaObject$1(remoteRoot)) return void 0;
	return {
		target: schema,
		base: canonical,
		root: remoteRoot
	};
}
function FindDeferredResource(stack, ref, schema, canonical, isRemote) {
	const remote = isRemote ? FindDeferredResourceModern(stack, canonical, schema) : void 0;
	return IsUndefined$1(remote) ? FindDeferredResourceLegacy(stack, ref, schema) : remote;
}
function FindResolvedResource(stack, canonical, schema) {
	if (IsId(schema)) return void 0;
	const resource = Resource(stack.context, stack.schema, stack.referenceBase, canonical);
	if (!resource || stack.ids.includes(resource)) return void 0;
	return { resource };
}
function RefInternalWithContext(context, ref) {
	return HasPropertyKey(context, ref) ? context[ref] : void 0;
}
function RefInternalWithLocal(schema, base, ref) {
	return Match(schema, base, ref);
}
function RefInternalWithRemote(context, base, ref) {
	const canonicalHref = CanonicalHref(ref);
	if (!HasPropertyKey(context, canonicalHref) || IsEqual(canonicalHref, CanonicalHref(base))) return void 0;
	const remoteSchema = context[canonicalHref];
	const remoteBase = RelativeBase(remoteSchema, new URL(canonicalHref));
	return IsEqual(ref.hash, "") ? remoteSchema : Match(remoteSchema, remoteBase, ref);
}
function RefInternal(context, schema, base, ref) {
	const absoluteBase = AbsoluteBase(base);
	const target = NextUri(ref, absoluteBase.href);
	return RefInternalWithContext(context, ref) ?? RefInternalWithLocal(schema, absoluteBase, target) ?? RefInternalWithRemote(context, absoluteBase, target);
}
function RefNextStackDeferred(stack, deferredResource) {
	if (!deferredResource) return stack;
	const resourceEntries = new Map(stack.resourceEntries);
	resourceEntries.set(deferredResource.target, {
		base: deferredResource.base,
		root: deferredResource.root
	});
	return {
		...stack,
		resourceEntries
	};
}
function RefNextStackResolved(stack, resolvedResource) {
	return resolvedResource ? NextStack(stack, resolvedResource.resource) : stack;
}
function RefNextStack(stack, pendingResource, deferredResource, resolvedResource) {
	return RefNextStackResolved(RefNextStackDeferred({
		...stack,
		pendingResource
	}, deferredResource), resolvedResource);
}
function RefResultFound(stack, ref, schema) {
	const canonical = CanonicalHref(NextUri(ref.$ref, stack.referenceBase));
	const isRemote = !IsEqual(canonical, stack.resourceBase);
	return {
		schema,
		stack: RefNextStack(stack, true, FindDeferredResource(stack, ref, schema, canonical, isRemote), isRemote ? FindResolvedResource(stack, canonical, schema) : void 0)
	};
}
function RefResultNotFound(stack, schema) {
	return {
		schema,
		stack: RefNextStack(stack, !IsUndefined$1(schema))
	};
}
function Ref(stack, ref) {
	const schema = RefInternal(stack.context, RefRoot(stack, ref), stack.referenceBase, ref.$ref);
	return IsSchemaObject$1(schema) ? RefResultFound(stack, ref, schema) : RefResultNotFound(stack, schema);
}
function IsRecursiveAnchorInScope(stack) {
	return IsSchemaObject$1(stack.lexicalSchema) && IsRecursiveAnchorTrue(stack.lexicalSchema);
}
function RecursiveRef(stack, recursiveRef) {
	const schema = IsRecursiveAnchorInScope(stack) ? stack.recursiveAnchor : stack.lexicalSchema;
	return RefInternal(stack.context, schema, stack.lexicalBase, recursiveRef.$recursiveRef);
}
function DynamicRefFragment(stack, dynamicRef) {
	return NextUri(dynamicRef.$dynamicRef, AbsoluteBase(stack.lexicalBase).href).hash;
}
function FindScopedDynamicAnchor(stack, name) {
	return stack.dynamicAnchors.find((anchor) => IsEqual(anchor.$dynamicAnchor, name)) ?? SearchDynamicAnchor(stack.schema, name);
}
function DynamicRefWhenFound(stack, dynamicRef, fragmentTarget) {
	if (!IsSchemaObject$1(fragmentTarget) || !IsDynamicAnchor(fragmentTarget)) return fragmentTarget;
	return IsPointerFragment(DynamicRefFragment(stack, dynamicRef)) ? fragmentTarget : FindScopedDynamicAnchor(stack, fragmentTarget.$dynamicAnchor);
}
function DynamicRefWhenNotFound(stack, dynamicRef) {
	const fragment = DynamicRefFragment(stack, dynamicRef);
	return FindScopedDynamicAnchor(stack, decodeURIComponent(fragment.slice(1)));
}
function DynamicRef(stack, dynamicRef) {
	const fragmentRoot = dynamicRef.$dynamicRef.startsWith("#") ? stack.lexicalSchema : stack.schema;
	const fragmentTarget = RefInternal(stack.context, fragmentRoot, stack.lexicalBase, dynamicRef.$dynamicRef);
	return IsUndefined$1(fragmentTarget) ? DynamicRefWhenNotFound(stack, dynamicRef) : DynamicRefWhenFound(stack, dynamicRef, fragmentTarget);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/dynamicRef.mjs
function CheckDynamicRef(stack, context, schema, value) {
	const target = DynamicRef(stack, schema) ?? false;
	const nextStack = target ? {
		...stack,
		pendingResource: true
	} : stack;
	return IsSchema(target) && CheckSchema(nextStack, context, target, value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/enum.mjs
function CheckEnum(_stack, _context, schema, value) {
	return Some(schema.enum, (option) => IsValueLike(option) ? IsEqual(value, option) : IsDeepEqual(value, option));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/exclusiveMaximum.mjs
function CheckExclusiveMaximum(_stack, _context, schema, value) {
	return IsLessThan(value, schema.exclusiveMaximum);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/exclusiveMinimum.mjs
function CheckExclusiveMinimum(_stack, _context, schema, value) {
	return IsGreaterThan(value, schema.exclusiveMinimum);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/date.mjs
var DAYS = [
	0,
	31,
	28,
	31,
	30,
	31,
	30,
	31,
	31,
	30,
	31,
	30,
	31
];
var DATE = /^(\d\d\d\d)-(\d\d)-(\d\d)$/;
function IsLeapYear(year) {
	return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}
/**
* Returns true if the value is a ISO8601 Date component string
* @description https://datatracker.ietf.org/doc/html/rfc3339
* @example `2020-12-12`
*/
function IsDate(value) {
	const matches = DATE.exec(value);
	if (!matches) return false;
	const year = +matches[1];
	const month = +matches[2];
	const day = +matches[3];
	return month >= 1 && month <= 12 && day >= 1 && day <= (month === 2 && IsLeapYear(year) ? 29 : DAYS[month]);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/time.mjs
var TIME = /^(\d\d):(\d\d):(\d\d)(?:\.\d+)?(?:([Zz])|([+-])(\d\d):(\d\d))?$/;
/**
* Returns true if the value is an ISO time string
* @specification https://datatracker.ietf.org/doc/html/rfc3339
*/
function IsTime(value, strictTimeZone = true) {
	const matches = TIME.exec(value);
	if (!matches) return false;
	if (strictTimeZone && !matches[4] && !matches[5]) return false;
	const hr = +matches[1];
	const min = +matches[2];
	const sec = +matches[3];
	if (hr > 23 || min > 59 || sec > 60) return false;
	if (matches[5]) {
		const tzH = +matches[6];
		const tzM = +matches[7];
		if (tzH > 23 || tzM > 59) return false;
	}
	if (sec < 60) return true;
	const tzSign = matches[5] === "-" ? -1 : 1;
	const tzH = +(matches[6] || 0);
	const tzM = +(matches[7] || 0);
	return ((hr * 60 + min - tzSign * (tzH * 60 + tzM)) % 1440 + 1440) % 1440 === 1439;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/date_time.mjs
var DATE_TIME_SUFFIX = /^(?:\[!?(?:(?!\.{1,2}[/\]])[A-Za-z._][A-Za-z._0-9+-]{0,13}(?:\/(?!\.{1,2}[/\]])[A-Za-z._][A-Za-z._0-9+-]{0,13})*|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])\](?:\[!?[a-z_][a-z_0-9-]*=[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*\])*|(?:\[!?[a-z_][a-z_0-9-]*=[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*\])*)$/;
/**
* Returns true if the string is an [RFC 3339](https://datatracker.ietf.org/doc/html/rfc3339) date-time with optional [RFC 9557](https://datatracker.ietf.org/doc/html/rfc9557) suffix.
* @specification https://datatracker.ietf.org/doc/html/rfc3339
* @specification https://datatracker.ietf.org/doc/html/rfc9557
* @example `2020-12-12T20:20:40+00:00`
*/
function IsDateTime(value) {
	const index = value.indexOf("[");
	const datetime = index === -1 ? value : value.slice(0, index);
	if (index !== -1 && !DATE_TIME_SUFFIX.test(value.slice(index))) return false;
	const split = datetime.split(/T/i);
	return split.length === 2 && IsDate(split[0]) && IsTime(split[1]);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/duration.mjs
var Duration = /^P((\d+Y(\d+M(\d+D)?)?|\d+M(\d+D)?|\d+D)(T(\d+H(\d+M(\d+S)?)?|\d+M(\d+S)?|\d+S))?|T(\d+H(\d+M(\d+S)?)?|\d+M(\d+S)?|\d+S)|\d+W)$/;
/**
* Returns true if the value is a valid duration.
* @specification https://www.rfc-editor.org/rfc/rfc3339.html#appendix-A
*/
function IsDuration(value) {
	return Duration.test(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/email.mjs
var Email = /^(?:[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*|"(?:[^"\\]|\\[\x20-\x7e])*")@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[(?:IPv6:[a-f0-9:]+|(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3})\])$/i;
/**
* Returns true if the value is an Email
* @specification https://datatracker.ietf.org/doc/html/rfc5322
*/
function IsEmail(value) {
	return Email.test(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/idna/pattern/pattern.mjs
var RE_RULE_HYPHEN_PLACEMENT = /^(?!-).*(?<!-)$/;
var RE_RULE_NOT_RESERVED_ACE = /^(?!..--)/;
var RE_ASCII_LDH = /^[a-zA-Z0-9-]*$/;
var RE_NON_ASCII = /[^\p{ASCII}]/u;
var RE_ASCII_DIGIT = /[0-9]/;
var RE_ARABIC_INDIC_DIGIT = /[\u{0660}-\u{0669}]/u;
var RE_EXT_ARABIC_INDIC_DIGIT = /[\u{06f0}-\u{06f9}]/u;
var RE_COMMON_SEPARATOR = /[\u{002e}\u{002c}\u{003a}\u{002f}]/u;
var RE_EUROPEAN_SEPARATOR = /[\u{002d}\u{002b}]/u;
var RE_MARK_NONSPACING = /\p{Mn}/u;
var RE_MARK_SPACING_COMBINING = /\p{Mc}/u;
var RE_COMBINING_MARK = /[\p{Mn}\p{Mc}\p{Me}]/u;
var RE_LETTER = /\p{L}/u;
var RE_NUMBER_DECIMAL = /\p{Nd}/u;
var RE_SCRIPT_GREEK = /\p{Script=Greek}/u;
var RE_SCRIPT_HEBREW = /\p{Script=Hebrew}/u;
var RE_SCRIPT_JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
var RE_SCRIPT_ARABIC_LETTER = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Mandaic}]/u;
var RE_VIRAMA = /[\u{094d}\u{09cd}\u{0a4d}\u{0acd}\u{0b4d}\u{0bcd}\u{0c4d}\u{0ccd}\u{0d3b}\u{0d3c}\u{0d4d}\u{0dca}\u{1b44}\u{1baa}\u{1bab}\u{a9c0}\u{11046}\u{1107f}\u{110b9}\u{11133}\u{11134}\u{111c0}\u{11235}\u{1134d}\u{11442}\u{114c2}\u{115bf}\u{1163f}\u{116b6}\u{11c3f}\u{11d44}\u{11d45}]/u;
var RE_RFC5892_DISALLOWED = /[\u{0640}\u{07fa}\u{302e}\u{302f}\u{3031}\u{3032}\u{3033}\u{3034}\u{3035}\u{303b}]/u;
var RE_CONTEXTO_EXCEPTIONS = /[\u{00b7}\u{0375}\u{05f3}\u{05f4}\u{200c}\u{200d}\u{30fb}]/u;
var RE_PVALID_EXCEPTIONS = /[\u{00df}\u{03c2}\u{06fd}\u{06fe}\u{0f0b}\u{3007}]/u;
var RE_EUROPEAN_NUMBER = new RegExp([RE_ASCII_DIGIT, RE_EXT_ARABIC_INDIC_DIGIT].map((regexp) => regexp.source).join("|"), "u");
var RE_PERMITTED_CATEGORY = new RegExp([
	RE_LETTER,
	RE_EUROPEAN_SEPARATOR,
	RE_COMMON_SEPARATOR,
	RE_NUMBER_DECIMAL,
	RE_MARK_NONSPACING,
	RE_MARK_SPACING_COMBINING,
	RE_CONTEXTO_EXCEPTIONS,
	RE_PVALID_EXCEPTIONS
].map((regexp) => regexp.source).join("|"), "u");
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/idna/label/ascii.mjs
function IsAsciiLabel(value) {
	return RE_RULE_HYPHEN_PLACEMENT.test(value) && RE_RULE_NOT_RESERVED_ACE.test(value) && RE_ASCII_LDH.test(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/idna/format/puny.mjs
var PUNYCODE_BASE = 36;
var PUNYCODE_TMIN = 1;
var PUNYCODE_TMAX = 26;
var PUNYCODE_SKEW = 38;
var PUNYCODE_DAMP = 700;
var PUNYCODE_INITIAL_BIAS = 72;
var PUNYCODE_INITIAL_N = 128;
function ThrowDontCare() {
	throw null;
}
function IsAcePrefixed(value) {
	return value.toLowerCase().startsWith("xn--");
}
function Adapt(delta, numPoints, firstTime) {
	delta = firstTime ? Math.floor(delta / PUNYCODE_DAMP) : delta >> 1;
	delta += Math.floor(delta / numPoints);
	let k = 0;
	while (delta > 455) {
		delta = Math.floor(delta / 35);
		k += PUNYCODE_BASE;
	}
	return k + Math.floor(36 * delta / (delta + PUNYCODE_SKEW));
}
function Decode$7(value) {
	const output = [];
	let n = PUNYCODE_INITIAL_N;
	let i = 0;
	let bias = PUNYCODE_INITIAL_BIAS;
	const delimIdx = value.lastIndexOf("-");
	if (delimIdx > 0) for (let j = 0; j < delimIdx; j++) {
		const cp = value.charCodeAt(j);
		if (cp >= 128) ThrowDontCare();
		output.push(cp);
	}
	let inIdx = delimIdx < 0 ? 0 : delimIdx + 1;
	while (inIdx < value.length) {
		const oldi = i;
		let w = 1;
		let k = PUNYCODE_BASE;
		while (true) {
			if (inIdx >= value.length) ThrowDontCare();
			const ch = value.charCodeAt(inIdx++);
			let digit;
			if (ch >= 97 && ch <= 122) digit = ch - 97;
			else if (ch >= 48 && ch <= 57) digit = ch - 48 + 26;
			else ThrowDontCare();
			i += digit * w;
			const t = k <= bias ? PUNYCODE_TMIN : k >= bias + PUNYCODE_TMAX ? PUNYCODE_TMAX : k - bias;
			if (digit < t) break;
			w *= PUNYCODE_BASE - t;
			k += PUNYCODE_BASE;
		}
		const outLen = output.length + 1;
		bias = Adapt(i - oldi, outLen, oldi === 0);
		n += Math.floor(i / outLen);
		i %= outLen;
		output.splice(i, 0, n);
		i++;
	}
	return String.fromCodePoint(...output);
}
function DigitToChar(digit) {
	return digit < 26 ? String.fromCharCode(digit + 97) : String.fromCharCode(digit - 26 + 48);
}
var RE_REPLACE_NON_ASCII = new RegExp(RE_NON_ASCII.source, "gu");
function Encode$7(input) {
	const basic = input.replace(RE_REPLACE_NON_ASCII, "");
	const basicLength = basic.length;
	const result = basicLength > 0 ? [basic, "-"] : [];
	const codePoints = Array.from(input, (char) => char.codePointAt(0));
	let n = PUNYCODE_INITIAL_N;
	let delta = 0;
	let bias = PUNYCODE_INITIAL_BIAS;
	let handledCPCount = basicLength;
	while (handledCPCount < codePoints.length) {
		let m = Infinity;
		for (const cp of codePoints) if (cp >= n && cp < m) m = cp;
		delta += (m - n) * (handledCPCount + 1);
		n = m;
		for (const cp of codePoints) {
			if (cp < n) delta++;
			if (cp === n) {
				let q = delta;
				for (let k = PUNYCODE_BASE;; k += PUNYCODE_BASE) {
					const t = k <= bias ? PUNYCODE_TMIN : k >= bias + PUNYCODE_TMAX ? PUNYCODE_TMAX : k - bias;
					if (q < t) break;
					const digit = t + (q - t) % (PUNYCODE_BASE - t);
					result.push(DigitToChar(digit));
					q = Math.floor((q - t) / (PUNYCODE_BASE - t));
				}
				result.push(DigitToChar(q));
				bias = Adapt(delta, handledCPCount + 1, handledCPCount === basicLength);
				delta = 0;
				handledCPCount++;
			}
		}
		delta++;
		n++;
	}
	return result.join("");
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/idna/format/bidi.mjs
var RE_RTL_ALLOWED = /^(?:R|AL|AN|EN|ES|CS|ET|ON|BN|NSM)$/;
var RE_LTR_ALLOWED = /^(?:L|EN|ES|CS|ET|ON|BN|NSM)$/;
var RE_RTL_CLASSES = /^(?:R|AL|AN)$/;
function HasBidiChars(value) {
	if (IsAcePrefixed(value)) try {
		return HasRightToLeftCharacters(Decode$7(value.slice(4).toLowerCase()));
	} catch {
		return false;
	}
	return HasRightToLeftCharacters(value);
}
function GetBidiClass(codePoint) {
	const char = String.fromCodePoint(codePoint);
	return RE_EUROPEAN_NUMBER.test(char) ? "EN" : RE_ARABIC_INDIC_DIGIT.test(char) ? "AN" : RE_MARK_NONSPACING.test(char) ? "NSM" : RE_SCRIPT_HEBREW.test(char) ? "R" : RE_SCRIPT_ARABIC_LETTER.test(char) ? "AL" : RE_LETTER.test(char) ? "L" : "ON";
}
function HasRightToLeftCharacters(value) {
	for (const ch of value) if (RE_RTL_CLASSES.test(GetBidiClass(ch.codePointAt(0)))) return true;
	return false;
}
function SatisfiesBidiRule(value) {
	let isRtl = false;
	let allowed = RE_LTR_ALLOWED;
	let sawEN = false;
	let sawAN = false;
	let isFirst = true;
	for (const ch of value) {
		const bidiClass = GetBidiClass(ch.codePointAt(0));
		if (isFirst) {
			if (bidiClass !== "L" && bidiClass !== "R" && bidiClass !== "AL") return false;
			isRtl = bidiClass === "R" || bidiClass === "AL";
			allowed = isRtl ? RE_RTL_ALLOWED : RE_LTR_ALLOWED;
			isFirst = false;
		}
		if (!allowed.test(bidiClass)) return false;
		if (bidiClass === "EN") sawEN = true;
		else if (bidiClass === "AN") sawAN = true;
	}
	if (isRtl && sawEN && sawAN) return false;
	return true;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/idna/label/unicode.mjs
function ExceedsMaxALabelLength(value) {
	return RE_NON_ASCII.test(value) && Encode$7(value).length + 4 > 63;
}
function HasInvalidHyphens(chars) {
	if (chars[0] === "-" || chars[chars.length - 1] === "-") return true;
	return chars.slice(2).join("").startsWith("--");
}
function IsUnicodeLabel(value) {
	if (ExceedsMaxALabelLength(value)) return false;
	if (HasRightToLeftCharacters(value) && !SatisfiesBidiRule(value)) return false;
	const chars = [...value];
	const codePoints = chars.map((c) => c.codePointAt(0));
	const length = codePoints.length;
	if (HasInvalidHyphens(chars)) return false;
	if (RE_COMBINING_MARK.test(chars[0])) return false;
	let hasJapanese = false;
	for (let i = 0; i < length; i++) {
		const codePoint = codePoints[i];
		const char = chars[i];
		if (RE_RFC5892_DISALLOWED.test(char)) return false;
		if (!RE_PERMITTED_CATEGORY.test(char)) return false;
		if (RE_SCRIPT_JAPANESE.test(char)) hasJapanese = true;
		const prev = codePoints[i - 1], next = codePoints[i + 1];
		switch (codePoint) {
			case 183:
				if (prev !== 108 || next !== 108) return false;
				break;
			case 885:
				if (!next || !RE_SCRIPT_GREEK.test(chars[i + 1])) return false;
				break;
			case 1523:
			case 1524:
				if (!prev || !RE_SCRIPT_HEBREW.test(chars[i - 1])) return false;
				break;
			case 8204:
				if (!prev || prev < 128 && !RE_VIRAMA.test(chars[i - 1])) return false;
				break;
			case 8205: if (!prev || !RE_VIRAMA.test(chars[i - 1])) return false;
		}
	}
	if (value.includes("・") && !hasJapanese) return false;
	return true;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/idna/label/puny.mjs
function IsPunyLabel(value) {
	if (!IsAcePrefixed(value)) return false;
	try {
		const body = value.slice(4).toLowerCase();
		if (body.lastIndexOf("-") === 0) return false;
		const decoded = Decode$7(body);
		if (!RE_NON_ASCII.test(decoded)) return false;
		return IsUnicodeLabel(decoded);
	} catch {
		return false;
	}
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/idna/hostname.mjs
function IsValidLabelLength$1(value) {
	return value.length > 0 && value.length <= 63;
}
function IsLabel$1(value) {
	return IsValidLabelLength$1(value) && (IsPunyLabel(value) || IsAsciiLabel(value));
}
function IsHostname$1(value) {
	if (value.length === 0 || value.length > 253) return false;
	if (value.charCodeAt(value.length - 1) === 46) return false;
	return value.split(".").every((label) => IsLabel$1(label));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/idna/idn-hostname.mjs
function IsValidLabelLength(value) {
	return value.length > 0 && value.length <= 63;
}
function IsLabel(value) {
	return IsValidLabelLength(value) && (IsPunyLabel(value) || IsUnicodeLabel(value));
}
function NormalizeHostname(value) {
	return value.replace(/[\uff01-\uff5e]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 65248)).normalize("NFC").replace(/[\u00ad\u034f\u180b-\u180d\u200b\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu, "").replace(/[\u002E\u3002\uFF0E\uFF61]/g, ".");
}
function IsIdnHostname$1(value) {
	if (value.length === 0 || value.includes(" ")) return false;
	const normalized = NormalizeHostname(value);
	if (normalized.length > 253) return false;
	const labels = normalized.split(".");
	const hasBidiChars = labels.some((label) => HasBidiChars(label));
	return labels.every((label) => IsLabel(label) && (!hasBidiChars || SatisfiesBidiRule(label)));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/hostname.mjs
/**
* Returns true if the value is a valid hostname.
* @specification https://tools.ietf.org/html/rfc1123
* @specification https://tools.ietf.org/html/rfc5891
* @specification https://tools.ietf.org/html/rfc5892
*/
function IsHostname(value) {
	return IsHostname$1(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/idn_email.mjs
var IdnEmail = /^(?:[A-Za-z0-9!#$%&'*+\/=?^_`{|}~\u{0080}-\u{10FFFF}-]+(?:\.[A-Za-z0-9!#$%&'*+\/=?^_`{|}~\u{0080}-\u{10FFFF}-]+)*|"(?:[^"\\]|\\.)*")@[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,62})(?<!-)(?:\.[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,62})(?<!-))*$/iu;
/**
* Returns true if the value is an IdnEmail
* @specification https://datatracker.ietf.org/doc/html/rfc4952
* @specification https://datatracker.ietf.org/doc/html/rfc6531
*/
function IsIdnEmail(value) {
	return IdnEmail.test(value.normalize("NFC"));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/idn_hostname.mjs
/**
* Returns true if the value is a valid internationalized (IDN) hostname.
* @specification https://datatracker.ietf.org/doc/html/rfc5890
* @specification https://tools.ietf.org/html/rfc5891
* @specification https://tools.ietf.org/html/rfc5892
* @specification https://tools.ietf.org/html/rfc5893
*/
function IsIdnHostname(value) {
	return IsIdnHostname$1(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/ipv4.mjs
var IPv4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
/**
* Returns true if the value is an IPv4 address
* @specification https://datatracker.ietf.org/doc/html/rfc3986#section-3.2.2
*/
function IsIPv4(value) {
	return IPv4.test(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/ipv6.mjs
var IPv6 = /^(?:(?:(?:[0-9a-f]{1,4}:){6}|::(?:[0-9a-f]{1,4}:){5}|(?:[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){4}|(?:(?:[0-9a-f]{1,4}:)?[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){3}|(?:(?:[0-9a-f]{1,4}:){0,2}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){2}|(?:(?:[0-9a-f]{1,4}:){0,3}[0-9a-f]{1,4})?::[0-9a-f]{1,4}:|(?:(?:[0-9a-f]{1,4}:){0,4}[0-9a-f]{1,4})?::)(?:[0-9a-f]{1,4}:[0-9a-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4})?::[0-9a-f]{1,4}|(?:(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4})?::)$/i;
/**
* Returns true if the value is an IPv6 address
* @specification https://datatracker.ietf.org/doc/html/rfc4291#section-2.2
*/
function IsIPv6(value) {
	return IPv6.test(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/iri_reference.mjs
var InvalidIriChars$1 = /[\x00-\x20\x7F\\]|%(?![0-9a-fA-F]{2})/;
var MalformedScheme = /^[a-zA-Z][a-zA-Z0-9+\-.]*\/\//;
/**
* Returns true if the value is an IRI reference
* @specification https://tools.ietf.org/html/rfc3987
*/
function IsIriReference(value) {
	return !InvalidIriChars$1.test(value) && !MalformedScheme.test(value) && URL.canParse(value, "http://example.com");
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/iri.mjs
var InvalidIriChars = /[\x00-\x20<>\^`{|}\\]/;
var InvalidPercentEncoding = /%(?![0-9a-fA-F]{2})/;
/**
* Returns true if the value is a valid Internationalized Resource Identifier.
* @specification https://datatracker.ietf.org/doc/html/rfc3987
*/
function IsIri(value) {
	if (InvalidIriChars.test(value)) return false;
	if (InvalidPercentEncoding.test(value)) return false;
	return URL.canParse(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/json_pointer_uri_fragment.mjs
var JsonPointerUriFragment = /^#(?:\/(?:[a-z0-9_\-.!$&'()*+,;:=@]|%[0-9a-f]{2}|~0|~1)*)*$/i;
/**
* Returns true if the value is a json pointer uri fragment
* @specification https://datatracker.ietf.org/doc/html/rfc6901
* @source https://github.com/ajv-validator/ajv-formats
*/
function IsJsonPointerUriFragment(value) {
	return JsonPointerUriFragment.test(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/json_pointer.mjs
var JsonPointer = /^(?:\/(?:[^~/]|~0|~1)*)*$/;
/**
* Returns true if the value is a json pointer
* @specification https://datatracker.ietf.org/doc/html/rfc6901
* @source https://github.com/ajv-validator/ajv-formats
*/
function IsJsonPointer(value) {
	return JsonPointer.test(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/regex.mjs
/**
* Returns true if the value is a regular expression string pattern
* @specification https://ecma-international.org/ecma-262
*/
function IsRegex(value) {
	try {
		new RegExp(value, "u");
		return true;
	} catch {
		return false;
	}
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/relative_json_pointer.mjs
var RelativeJsonPointer = /^(?:0|[1-9][0-9]*)(?:#|(?:\/(?:[^~/]|~0|~1)*)*)$/;
/**
* Returns true if the value is a relative JSON Pointer
* @specification https://datatracker.ietf.org/doc/html/draft-handrews-relative-json-pointer/
* @source https://github.com/ajv-validator/ajv-formats
*/
function IsRelativeJsonPointer(value) {
	return RelativeJsonPointer.test(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/uri_reference.mjs
var UriReference = /^(?:[a-z][a-z0-9+\-.]*:(?:\/\/(?:(?:[-a-z0-9._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:[\da-f]{1,4}:){6}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|::(?:[\da-f]{1,4}:){5}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:[\da-f]{1,4})?::(?:[\da-f]{1,4}:){4}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,1}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){3}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,2}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){2}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,3}[\da-f]{1,4})?::[\da-f]{1,4}:(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,4}[\da-f]{1,4})?::(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,5}[\da-f]{1,4})?::[\da-f]{1,4}|(?:(?:[\da-f]{1,4}:){0,6}[\da-f]{1,4})?::)|v[0-9a-f]+\.[-a-z0-9._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|(?:[-a-z0-9._~!$&'()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:\/\/(?:(?:[-a-z0-9._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:[\da-f]{1,4}:){6}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|::(?:[\da-f]{1,4}:){5}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:[\da-f]{1,4})?::(?:[\da-f]{1,4}:){4}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,1}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){3}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,2}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){2}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,3}[\da-f]{1,4})?::[\da-f]{1,4}:(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,4}[\da-f]{1,4})?::(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,5}[\da-f]{1,4})?::[\da-f]{1,4}|(?:(?:[\da-f]{1,4}:){0,6}[\da-f]{1,4})?::)|v[0-9a-f]+\.[-a-z0-9._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|(?:[-a-z0-9._~!$&'()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[-a-z0-9._~!$&'()*+,;=@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?)(?:\?(?:[-a-z0-9._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?(?:#(?:[-a-z0-9._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?$/i;
/**
* Returns true if the value is a valid Uri Reference.
* @specification https://tools.ietf.org/html/rfc3986
*/
function IsUriReference(value) {
	return UriReference.test(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/uri_template.mjs
var UriTemplate = /^(?:(?:[^\x00-\x20"<>%\\^`{|}\x7f]|%[0-9a-f]{2})|\{[+#./;?&=,!@|]?(?:[a-z0-9_]|%[0-9a-f]{2})+(?:\.(?:[a-z0-9_]|%[0-9a-f]{2})+)*(?::[1-9]\d{0,3}|\*)?(?:,(?:[a-z0-9_]|%[0-9a-f]{2})+(?:\.(?:[a-z0-9_]|%[0-9a-f]{2})+)*(?::[1-9]\d{0,3}|\*)?)*\})*$/i;
/**
* Returns true if the value is a valid Uri Template
* @specification https://datatracker.ietf.org/doc/html/rfc6570
*/
function IsUriTemplate(value) {
	return UriTemplate.test(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/uri.mjs
var Uri = /^[a-z][a-z0-9+\-.]*:(?:\/\/(?:(?:[-a-z0-9._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:[\da-f]{1,4}:){6}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|::(?:[\da-f]{1,4}:){5}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:[\da-f]{1,4})?::(?:[\da-f]{1,4}:){4}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,1}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){3}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,2}[\da-f]{1,4})?::(?:[\da-f]{1,4}:){2}(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,3}[\da-f]{1,4})?::[\da-f]{1,4}:(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,4}[\da-f]{1,4})?::(?:[\da-f]{1,4}:[\da-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))|(?:(?:[\da-f]{1,4}:){0,5}[\da-f]{1,4})?::[\da-f]{1,4}|(?:(?:[\da-f]{1,4}:){0,6}[\da-f]{1,4})?::)|v[0-9a-f]+\.[-a-z0-9._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|(?:[-a-z0-9._~!$&'()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[-a-z0-9._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?(?:\?(?:[-a-z0-9._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?(?:#(?:[-a-z0-9._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?$/i;
/**
* Returns true if the value is a valid Uniform Resource Identifier.
* @specification https://tools.ietf.org/html/rfc3986
*/
function IsUri(value) {
	return Uri.test(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/url.mjs
/**
* Returns true if the value is a valid Uniform Resource Locator
* @specification https://datatracker.ietf.org/doc/html/rfc3986
* @specification https://datatracker.ietf.org/doc/html/rfc3987
*/
function IsUrl(value) {
	return URL.canParse(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/uuid.mjs
var Uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
/**
* Returns true if the value is a uuid
* @specification https://www.rfc-editor.org/info/rfc4122/
* @specification https://www.rfc-editor.org/info/rfc9562/
*/
function IsUuid(value) {
	return Uuid.test(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/format/_registry.mjs
var formats = /* @__PURE__ */ new Map();
/** Clears all entries */
function Clear() {
	formats.clear();
}
/** Tests a value against a format, if the format is not registered, true */
function Test(format, value) {
	return formats.get(format)?.(value) ?? true;
}
/** Resets all formats to defaults */
function Reset() {
	Clear();
	formats.set("date-time", IsDateTime);
	formats.set("date", IsDate);
	formats.set("duration", IsDuration);
	formats.set("email", IsEmail);
	formats.set("hostname", IsHostname);
	formats.set("idn-email", IsIdnEmail);
	formats.set("idn-hostname", IsIdnHostname);
	formats.set("ipv4", IsIPv4);
	formats.set("ipv6", IsIPv6);
	formats.set("iri-reference", IsIriReference);
	formats.set("iri", IsIri);
	formats.set("json-pointer-uri-fragment", IsJsonPointerUriFragment);
	formats.set("json-pointer", IsJsonPointer);
	formats.set("regex", IsRegex);
	formats.set("relative-json-pointer", IsRelativeJsonPointer);
	formats.set("time", IsTime);
	formats.set("uri-reference", IsUriReference);
	formats.set("uri-template", IsUriTemplate);
	formats.set("uri", IsUri);
	formats.set("url", IsUrl);
	formats.set("uuid", IsUuid);
}
Reset();
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/format.mjs
function CheckFormat(_stack, _context, schema, value) {
	return Test(schema.format, value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/if.mjs
function CheckIf(stack, context, schema, value) {
	const thenSchema = IsThen(schema) ? schema.then : true;
	const elseSchema = IsElse(schema) ? schema.else : true;
	return CheckSchema(stack, context, schema.if, value) ? CheckSchema(stack, context, thenSchema, value) : CheckSchema(stack, context, elseSchema, value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/items.mjs
function CheckItemsSized(stack, context, schema, value) {
	return Every(schema.items, 0, (schema, index) => {
		return IsLessEqualThan(value.length, index) || CheckSchemaPushStack(stack, context, schema, value[index]) && context.AddIndex(index);
	});
}
function CheckItemsUnsized(stack, context, schema, value) {
	return Every(value, IsPrefixItems(schema) ? schema.prefixItems.length : 0, (element, index) => {
		return CheckSchemaPushStack(stack, context, schema.items, element) && context.AddIndex(index);
	});
}
function CheckItems(stack, context, schema, value) {
	return IsItemsSized(schema) ? CheckItemsSized(stack, context, schema, value) : CheckItemsUnsized(stack, context, schema, value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/maxContains.mjs
function IsValid$2(schema) {
	return IsContains(schema);
}
function CheckMaxContains(stack, context, schema, value) {
	if (!IsValid$2(schema)) return true;
	return IsLessEqualThan(Counted(value, (item) => CheckSchema(stack, context, schema.contains, item)), schema.maxContains);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/maximum.mjs
function CheckMaximum(_stack, _context, schema, value) {
	return IsLessEqualThan(value, schema.maximum);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/maxItems.mjs
function CheckMaxItems(_stack, _context, schema, value) {
	return IsLessEqualThan(value.length, schema.maxItems);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/maxLength.mjs
function CheckMaxLength(_stack, _context, schema, value) {
	return IsMaxLength$1(value, schema.maxLength);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/maxProperties.mjs
function CheckMaxProperties(_stack, _context, schema, value) {
	return IsLessEqualThan(Keys$1(value).length, schema.maxProperties);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/minContains.mjs
function IsValid$1(schema) {
	return IsContains(schema);
}
function CheckMinContains(stack, context, schema, value) {
	if (!IsValid$1(schema)) return true;
	return IsGreaterEqualThan(Counted(value, (item, index) => CheckSchema(stack, context, schema.contains, item) && context.AddIndex(index)), schema.minContains);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/minimum.mjs
function CheckMinimum(_stack, _context, schema, value) {
	return IsGreaterEqualThan(value, schema.minimum);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/minItems.mjs
function CheckMinItems(_stack, _context, schema, value) {
	return IsGreaterEqualThan(value.length, schema.minItems);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/minLength.mjs
function CheckMinLength(_stack, _context, schema, value) {
	return IsMinLength$1(value, schema.minLength);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/minProperties.mjs
function CheckMinProperties(_stack, _context, schema, value) {
	return IsGreaterEqualThan(Keys$1(value).length, schema.minProperties);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/multipleOf.mjs
function CheckMultipleOf(_stack, _context, schema, value) {
	return IsMultipleOf$1(value, schema.multipleOf);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/not.mjs
function CheckNot(stack, context, schema, value) {
	const nextContext = new CheckContext();
	return !CheckSchema(stack, nextContext, schema.not, value) && context.Merge([nextContext]);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/oneOf.mjs
function CheckOneOf(stack, context, schema, value) {
	const passedContexts = schema.oneOf.reduce((result, schema) => {
		const nextContext = new CheckContext();
		return CheckSchema(stack, nextContext, schema, value) ? [...result, nextContext] : result;
	}, []);
	return IsEqual(passedContexts.length, 1) && context.Merge(passedContexts);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/pattern.mjs
function CheckPattern(_stack, _context, schema, value) {
	return (IsString$2(schema.pattern) ? UnicodeRegExp(schema.pattern) : schema.pattern).test(value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/patternProperties.mjs
function CheckPatternProperties(stack, context, schema, value) {
	return Every(Entries(schema.patternProperties), 0, ([pattern, schema]) => {
		const regexp = UnicodeRegExp(pattern);
		return Every(Entries(value), 0, ([key, prop]) => {
			return !regexp.test(key) || CheckSchemaPushStack(stack, context, schema, prop) && context.AddKey(key);
		});
	});
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/prefixItems.mjs
function CheckPrefixItems(stack, context, schema, value) {
	return IsEqual(value.length, 0) || Every(schema.prefixItems, 0, (schema, index) => {
		return IsLessEqualThan(value.length, index) || CheckSchemaPushStack(stack, context, schema, value[index]) && context.AddIndex(index);
	});
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/_exact_optional.mjs
function IsExactOptional(required, key) {
	return required.includes(key) || Get$2().exactOptionalPropertyTypes;
}
function InexactOptionalCheck(value, key) {
	return IsUndefined$1(value[key]);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/properties.mjs
function CheckProperties(stack, context, schema, value) {
	const required = IsRequired(schema) ? schema.required : [];
	return Every(Entries(schema.properties), 0, ([key, schema]) => {
		const isProperty = !HasPropertyKey(value, key) || CheckSchemaPushStack(stack, context, schema, value[key]) && context.AddKey(key);
		return IsExactOptional(required, key) ? isProperty : InexactOptionalCheck(value, key) || isProperty;
	});
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/propertyNames.mjs
function CheckPropertyNames(stack, context, schema, value) {
	return Every(Keys$1(value), 0, (key, _index) => CheckSchema(stack, context, schema.propertyNames, key));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/recursiveRef.mjs
function CheckRecursiveRef(stack, context, schema, value) {
	const target = RecursiveRef(stack, schema) ?? false;
	const nextStack = target ? {
		...stack,
		pendingResource: true
	} : stack;
	return IsSchema(target) && CheckSchema(nextStack, context, target, value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/ref.mjs
function CheckRef(stack, context, schema, value) {
	const result = Ref(stack, schema);
	const target = result.schema ?? false;
	const nextContext = new CheckContext();
	const valid = IsSchema(target) && CheckSchema(result.stack, nextContext, target, value);
	if (valid) context.Merge([nextContext]);
	return valid;
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/required.mjs
function CheckRequired(_stack, _context, schema, value) {
	return Every(schema.required, 0, (key) => HasPropertyKey(value, key));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/type.mjs
function CheckTypeName(_stack, _context, type, _schema, value) {
	return IsEqual(type, "object") ? IsObjectNotArray(value) : IsEqual(type, "array") ? IsArray$1(value) : IsEqual(type, "boolean") ? IsBoolean$2(value) : IsEqual(type, "integer") ? IsInteger$1(value) : IsEqual(type, "number") ? IsNumber$2(value) : IsEqual(type, "null") ? IsNull$1(value) : IsEqual(type, "string") ? IsString$2(value) : IsEqual(type, "bigint") ? IsBigInt$1(value) : IsEqual(type, "constructor") ? IsConstructor$1(value) : IsEqual(type, "function") ? IsFunction$1(value) : IsEqual(type, "symbol") ? IsSymbol$1(value) : IsEqual(type, "undefined") ? IsUndefined$1(value) : IsEqual(type, "void") ? IsUndefined$1(value) : true;
}
function CheckTypeNames(stack, context, types, schema, value) {
	return Some(types, (type) => CheckTypeName(stack, context, type, schema, value));
}
function CheckType(stack, context, schema, value) {
	return IsArray$1(schema.type) ? CheckTypeNames(stack, context, schema.type, schema, value) : CheckTypeName(stack, context, schema.type, schema, value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/unevaluatedItems.mjs
function CheckUnevaluatedItems(stack, context, schema, value) {
	const indices = context.GetIndices();
	return Every(value, 0, (item, index) => {
		return (indices.has(index) || CheckSchema(stack, context, schema.unevaluatedItems, item)) && context.AddIndex(index);
	});
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/unevaluatedProperties.mjs
function CheckUnevaluatedProperties(stack, context, schema, value) {
	const keys = context.GetKeys();
	return Every(Entries(value), 0, ([key, prop]) => {
		return keys.has(key) || CheckSchema(stack, context, schema.unevaluatedProperties, prop) && context.AddKey(key);
	});
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/uniqueItems.mjs
function IsValid(schema) {
	return !IsEqual(schema.uniqueItems, false);
}
function CheckUniqueItems(_stack, _context, schema, value) {
	if (!IsValid(schema)) return true;
	const set = new Set(value.map(Hash)).size;
	const isLength = value.length;
	return IsEqual(set, isLength);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/engine/schema.mjs
function CheckSchemaPushStack(stack, context, schema, value) {
	return context.Push() && CheckSchema(stack, context, schema, value) && context.Pop();
}
function CheckSchema(stack, context, schema, value) {
	if (IsJsonExtension(schema)) return CheckJsonExtension(context, value);
	const current = NextStack(stack, schema);
	return IsSchemaBoolean(schema) ? CheckSchemaBoolean(current, context, schema, value) : (!IsType(schema) || CheckType(current, context, schema, value)) && (!(IsObject$1(value) && !IsArray$1(value)) || (!IsRequired(schema) || CheckRequired(current, context, schema, value)) && (!IsAdditionalProperties(schema) || CheckAdditionalProperties(current, context, schema, value)) && (!IsDependencies(schema) || CheckDependencies(current, context, schema, value)) && (!IsDependentRequired(schema) || CheckDependentRequired(current, context, schema, value)) && (!IsDependentSchemas(schema) || CheckDependentSchemas(current, context, schema, value)) && (!IsPatternProperties(schema) || CheckPatternProperties(current, context, schema, value)) && (!IsProperties(schema) || CheckProperties(current, context, schema, value)) && (!IsPropertyNames(schema) || CheckPropertyNames(current, context, schema, value)) && (!IsMinProperties(schema) || CheckMinProperties(current, context, schema, value)) && (!IsMaxProperties(schema) || CheckMaxProperties(current, context, schema, value))) && (!IsArray$1(value) || (!IsAdditionalItems(schema) || CheckAdditionalItems(current, context, schema, value)) && (!IsContains(schema) || CheckContains(current, context, schema, value)) && (!IsItems(schema) || CheckItems(current, context, schema, value)) && (!IsMinContains(schema) || CheckMinContains(current, context, schema, value)) && (!IsMaxContains(schema) || CheckMaxContains(current, context, schema, value)) && (!IsMinItems(schema) || CheckMinItems(current, context, schema, value)) && (!IsMaxItems(schema) || CheckMaxItems(current, context, schema, value)) && (!IsPrefixItems(schema) || CheckPrefixItems(current, context, schema, value)) && (!IsUniqueItems(schema) || CheckUniqueItems(current, context, schema, value))) && (!IsString$2(value) || (!IsMinLength(schema) || CheckMinLength(current, context, schema, value)) && (!IsMaxLength(schema) || CheckMaxLength(current, context, schema, value)) && (!IsFormat(schema) || CheckFormat(current, context, schema, value)) && (!IsPattern(schema) || CheckPattern(current, context, schema, value))) && (!(IsNumber$2(value) || IsBigInt$1(value)) || (!IsExclusiveMinimum(schema) || CheckExclusiveMinimum(current, context, schema, value)) && (!IsExclusiveMaximum(schema) || CheckExclusiveMaximum(current, context, schema, value)) && (!IsMinimum(schema) || CheckMinimum(current, context, schema, value)) && (!IsMaximum(schema) || CheckMaximum(current, context, schema, value)) && (!IsMultipleOf(schema) || CheckMultipleOf(current, context, schema, value))) && (!IsRef(schema) || CheckRef(current, context, schema, value)) && (!IsRecursiveRef(schema) || CheckRecursiveRef(current, context, schema, value)) && (!IsDynamicRef(schema) || CheckDynamicRef(current, context, schema, value)) && (!IsConst(schema) || CheckConst(current, context, schema, value)) && (!IsEnum(schema) || CheckEnum(current, context, schema, value)) && (!IsIf(schema) || CheckIf(current, context, schema, value)) && (!IsNot(schema) || CheckNot(current, context, schema, value)) && (!IsAllOf(schema) || CheckAllOf(current, context, schema, value)) && (!IsAnyOf(schema) || CheckAnyOf(current, context, schema, value)) && (!IsOneOf(schema) || CheckOneOf(current, context, schema, value)) && (!IsUnevaluatedItems(schema) || !IsArray$1(value) || CheckUnevaluatedItems(current, context, schema, value)) && (!IsUnevaluatedProperties(schema) || !IsObject$1(value) || CheckUnevaluatedProperties(current, context, schema, value)) && (!IsRefine(schema) || CheckRefine(current, context, schema, value));
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/schema/check.mjs
/** Checks a value against the provided schema */
function Check$1(...args) {
	const [context, schema, value] = Match$3(args, {
		3: (context, schema, value) => [
			context,
			schema,
			value
		],
		2: (schema, value) => [
			{},
			schema,
			value
		]
	});
	return CheckSchema(Stack(context, schema), new CheckContext(), schema, value);
}
// ../../node_modules/.pnpm/typebox@1.4.3_patch_hash=832f4c7da7558366bd105bfc7d9d585287103fc2e38022d90e33591eed180bc8/node_modules/typebox/build/value/check/check.mjs
/** Checks a value matches the provided type. */
function Check(...args) {
	const [context, type, value] = Match$3(args, {
		3: (context, type, value) => [
			context,
			type,
			value
		],
		2: (type, value) => [
			{},
			type,
			value
		]
	});
	return Check$1(context, type, value);
}
BigInt(Number.MAX_SAFE_INTEGER);
BigInt(Number.MIN_SAFE_INTEGER);
Union([
	_Object_({
		type: Literal("insert"),
		path: String$1(),
		value: Unknown()
	}),
	Object({
		type: Literal("update"),
		path: String$1(),
		value: Unknown()
	}),
	_Object_({
		type: Literal("delete"),
		path: String$1()
	})
]);
// ../protocol/src/schema.ts
/** Zod-facing validator over the actual canonical TypeBox value; no conversion or cloning. */
function validator(schema) {
	return custom((value) => Check(schema, value));
}
// ../protocol/src/transcript.ts
var strict$1 = { additionalProperties: false };
var count = Integer({
	minimum: 0,
	maximum: Number.MAX_SAFE_INTEGER
});
var identifier$1 = String$1({
	minLength: 1,
	maxLength: 256
});
var title = String$1({
	minLength: 1,
	maxLength: 120
});
/**
* Tool call IDs come from the model provider and are opaque. Some providers append the model's
* reasoning signature to them (Gemini through an OpenAI-compatible gateway), which can run to many
* kilobytes, so the bound only keeps one value from growing without limit.
*/
var TOOL_CALL_ID_MAX_LENGTH = 262144;
/** The TypeBox Json extension owns both recursive inference and the serialized JSON schema. */
var JsonValueSchema = Json();
var TranscriptUsageSchema = _Object_({
	input: count,
	output: count,
	cacheRead: count,
	cacheWrite: count,
	cacheWrite1h: Optional(count),
	reasoning: Optional(count),
	totalTokens: count,
	cost: _Object_({
		input: Number$1({ minimum: 0 }),
		output: Number$1({ minimum: 0 }),
		cacheRead: Number$1({ minimum: 0 }),
		cacheWrite: Number$1({ minimum: 0 }),
		total: Number$1({ minimum: 0 }),
		totalFromProvider: Optional(Boolean$1())
	}, strict$1)
}, { additionalProperties: JsonValueSchema });
var text = _Object_({
	type: Literal("text"),
	text: String$1({ maxLength: 3145728 })
}, strict$1);
var image = _Object_({
	type: Literal("image"),
	data: String$1({ maxLength: Math.ceil(5242880 / 3) * 4 }),
	mimeType: String$1({
		minLength: 1,
		maxLength: 128
	})
}, strict$1);
var thinking = _Object_({
	type: Literal("thinking"),
	thinking: String$1({ maxLength: 3145728 }),
	redacted: Optional(Boolean$1())
}, strict$1);
var toolFields = {
	toolCallId: String$1({
		minLength: 1,
		maxLength: TOOL_CALL_ID_MAX_LENGTH
	}),
	toolName: identifier$1,
	input: JsonValueSchema
};
var toolCall = _Object_({
	type: Literal("toolCall"),
	...toolFields
}, strict$1);
var base = {
	id: identifier$1,
	timestamp: count
};
var assistant = {
	...base,
	role: Literal("assistant"),
	content: _Array_(Union([
		text,
		thinking,
		toolCall
	]), { maxItems: 2e3 }),
	model: _Object_({
		provider: String$1({
			minLength: 1,
			maxLength: 128
		}),
		id: identifier$1
	}, strict$1),
	responseModel: Optional(String$1({ maxLength: 256 })),
	usage: Optional(TranscriptUsageSchema),
	answeredMessageUi: Optional(_Array_(String$1({ pattern: "^[A-Za-z][A-Za-z0-9_.-]{0,63}$" }), { maxItems: 64 }))
};
var tool = {
	...base,
	role: Literal("tool"),
	...toolFields,
	content: _Array_(Union([text, image]), { maxItems: 2e3 }),
	details: Optional(JsonValueSchema),
	usage: Optional(TranscriptUsageSchema)
};
var SessionHistoryItemSchema = Union([
	_Object_({
		...base,
		role: Literal("user"),
		content: _Array_(Union([text, image]), { maxItems: 2e3 })
	}, strict$1),
	_Object_({
		...assistant,
		status: Literal("streaming")
	}, strict$1),
	_Object_({
		...assistant,
		status: Literal("complete"),
		stopReason: Union([
			Literal("stop"),
			Literal("length"),
			Literal("toolUse")
		])
	}, strict$1),
	_Object_({
		...assistant,
		status: Literal("error"),
		stopReason: Literal("error"),
		errorMessage: Optional(String$1({ maxLength: 1e5 }))
	}, strict$1),
	_Object_({
		...assistant,
		status: Literal("aborted"),
		stopReason: Literal("aborted"),
		errorMessage: Optional(String$1({ maxLength: 1e5 }))
	}, strict$1),
	_Object_({
		...base,
		role: Literal("notification"),
		title,
		priority: Union([Literal("normal"), Literal("high")]),
		content: String$1({ maxLength: 6e4 }),
		urgent: Optional(Boolean$1()),
		notificationId: Optional(String$1({ pattern: "^[a-f0-9-]{32,64}$" })),
		source: _Object_({
			chatId: identifier$1,
			title,
			runId: Optional(identifier$1),
			automation: Optional(_Object_({
				id: identifier$1,
				name: title
			}, strict$1))
		}, strict$1),
		project: Optional(_Object_({
			id: identifier$1,
			name: title,
			threadName: String$1({
				minLength: 1,
				maxLength: 64
			}),
			event: Union([
				Literal("progress"),
				Literal("completion"),
				Literal("blocker"),
				Literal("info")
			]),
			eventId: String$1({ pattern: "^[a-f0-9]{64}$" })
		}, strict$1)),
		/** A sub-thread or fork reporting to the chat it nests under. */
		parent: Optional(_Object_({
			event: Union([
				Literal("progress"),
				Literal("completion"),
				Literal("blocker"),
				Literal("info")
			]),
			eventId: String$1({ pattern: "^[a-f0-9]{64}$" })
		}, strict$1))
	}, strict$1),
	_Object_({
		...tool,
		status: Literal("running"),
		isError: Literal(false)
	}, strict$1),
	_Object_({
		...tool,
		status: Literal("complete"),
		isError: Literal(false)
	}, strict$1),
	_Object_({
		...tool,
		status: Literal("error"),
		isError: Literal(true)
	}, strict$1)
]);
var sessionHistoryItemSchema = validator(SessionHistoryItemSchema);
// ../protocol/src/chat.ts
var strict = { additionalProperties: false };
var uuid$1 = String$1({ pattern: "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|[fF]{8}-[fF]{4}-[fF]{4}-[fF]{4}-[fF]{12})$" });
var id = String$1({ minLength: 1 });
var revision$1 = Integer({
	minimum: 0,
	maximum: Number.MAX_SAFE_INTEGER
});
var ThinkingLevelSchema = Union([
	Literal("off"),
	Literal("minimal"),
	Literal("low"),
	Literal("medium"),
	Literal("high"),
	Literal("xhigh"),
	Literal("max")
]);
validator(ThinkingLevelSchema);
var SessionPhaseSchema = Union([
	Literal("idle"),
	Literal("turn"),
	Literal("compaction"),
	Literal("branch_summary"),
	Literal("retry")
]);
validator(SessionPhaseSchema);
var ModelRefSchema = _Object_({
	provider: id,
	id
}, strict);
validator(ModelRefSchema);
var ModelEffortSelectionSchema = _Object_({
	model: ModelRefSchema,
	thinkingLevel: ThinkingLevelSchema
}, strict);
validator(ModelEffortSelectionSchema);
validator(_Object_({
	...ModelRefSchema.properties,
	name: String$1(),
	api: String$1(),
	reasoning: Boolean$1(),
	input: _Array_(Union([Literal("text"), Literal("image")])),
	contextWindow: Number$1({ exclusiveMinimum: 0 }),
	maxTokens: Number$1({ exclusiveMinimum: 0 }),
	cost: _Object_({
		input: Number$1(),
		output: Number$1(),
		cacheRead: Number$1(),
		cacheWrite: Number$1()
	}, strict),
	supportedThinkingLevels: _Array_(ThinkingLevelSchema),
	authenticated: Boolean$1()
}, strict));
var SessionMetadataSchema = _Object_({
	id,
	createdAt: Number$1(),
	updatedAt: Optional(Number$1()),
	parentSessionId: Optional(String$1()),
	sessionName: Optional(String$1()),
	cwd: Optional(String$1())
}, strict);
validator(SessionMetadataSchema);
var pendingFields = {
	id: uuid$1,
	text: String$1({ maxLength: 6e4 }),
	imageCount: Integer({
		minimum: 0,
		maximum: 4
	}),
	error: Optional(String$1({ maxLength: 1e3 }))
};
var QueuedMessageSchema = _Object_({
	...pendingFields,
	status: Union([
		Literal("queued"),
		Literal("sending"),
		Literal("failed")
	])
}, strict);
object$1({
	id: validator(QueuedMessageSchema.properties.id),
	text: validator(QueuedMessageSchema.properties.text),
	imageCount: validator(QueuedMessageSchema.properties.imageCount),
	status: validator(QueuedMessageSchema.properties.status),
	error: validator(QueuedMessageSchema.properties.error).optional()
}).strict();
var CommandActivitySchema = _Object_({
	...pendingFields,
	status: Union([
		Literal("waiting"),
		Literal("running"),
		Literal("failed")
	])
}, strict);
validator(CommandActivitySchema);
var PendingWorkItemSchema = Union([_Object_({
	...QueuedMessageSchema.properties,
	kind: Literal("message"),
	canEdit: Optional(Literal(true))
}, strict), _Object_({
	...CommandActivitySchema.properties,
	kind: Literal("command")
}, strict)]);
validator(PendingWorkItemSchema);
validator(_Object_({ ids: _Array_(uuid$1, {
	minItems: 1,
	maxItems: 1e3
}) }, strict));
validator(_Object_({ ids: _Array_(uuid$1, { maxItems: 1e3 }) }, strict));
validator(_Object_({
	text: pendingFields.text,
	expectedText: pendingFields.text
}, strict));
/** The same bounded, presentation-safe projection serves HTTP previews and live replication. */
var SessionSnapshotSchema = _Object_({
	id,
	name: Optional(String$1()),
	cwd: String$1(),
	createdAt: Number$1(),
	updatedAt: Number$1(),
	phase: SessionPhaseSchema,
	model: ModelRefSchema,
	thinkingLevel: ThinkingLevelSchema,
	revision: revision$1,
	extensionGeneration: Optional(revision$1),
	transcript: _Array_(SessionHistoryItemSchema, { maxItems: 160 }),
	pendingWork: _Array_(PendingWorkItemSchema, { maxItems: 1e3 })
}, strict);
validator(SessionSnapshotSchema);
validator(_Object_({
	...SessionSnapshotSchema.properties,
	transcript: _Array_(Unknown(), { maxItems: 160 })
}, strict));
var CreateChatOptionsSchema = _Object_({
	id: Optional(uuid$1),
	parentChatId: Optional(uuid$1),
	cwd: Optional(String$1()),
	name: Optional(String$1({ maxLength: 120 })),
	model: Optional(ModelRefSchema)
}, strict);
validator(CreateChatOptionsSchema);
var ChatPromptSchema = _Object_({ text: String$1({
	minLength: 1,
	maxLength: 6e4
}) }, strict);
validator(ChatPromptSchema);
var AttachmentDescriptorSchema = _Object_({
	serverId: id,
	sessionId: id,
	attachmentId: id
}, strict);
validator(AttachmentDescriptorSchema);
var SelectionResultSchema = _Object_({
	revision: revision$1,
	attachment: AttachmentDescriptorSchema
}, strict);
validator(SelectionResultSchema);
var PresentationSnapshotSchema = _Object_({
	serverId: id,
	revision: revision$1,
	attachment: Union([AttachmentDescriptorSchema, Null()])
}, strict);
validator(PresentationSnapshotSchema);
remote("promi.presentation", {
	version: 1,
	input: _Object_({}, strict),
	host: hostNamed("server"),
	variants: { default: {
		state: { state: PresentationSnapshotSchema },
		methods: {
			list: method(void 0, _Array_(SessionMetadataSchema)),
			create: method(CreateChatOptionsSchema, SelectionResultSchema),
			attach: method(_Object_({
				sessionId: id,
				traceId: Optional(String$1({ format: "uuid" }))
			}, strict), SelectionResultSchema),
			detach: method(_Object_({ attachmentId: id }, strict))
		}
	} }
});
remote("promi.chat", {
	version: 1,
	input: _Object_({
		sessionId: id,
		attachmentId: id
	}, strict),
	host: hostNamed("server"),
	variants: { default: {
		state: { state: SessionSnapshotSchema },
		methods: {
			submit: method(ChatPromptSchema),
			steer: method(ChatPromptSchema),
			abort: method(),
			setModel: method(ModelRefSchema),
			setThinking: method(ThinkingLevelSchema),
			setModelEffort: method(ModelEffortSelectionSchema)
		}
	} }
});
array(object$1({
	id: string().min(1).max(256),
	tool: string().min(1).max(256),
	summary: string().min(1).max(500),
	expiresAt: number().int().nonnegative(),
	status: _enum([
		"pending",
		"allow",
		"deny",
		"expired",
		"cancelled"
	])
}).strict()).max(1e3);
object$1({
	id: string().min(1).max(256),
	decision: _enum(["allow", "deny"])
}).strict();
// ../protocol/src/message-ui.ts
var MESSAGE_UI_LIMITS = {
	bytes: 2e5,
	nodes: 1e3,
	depth: 24,
	attributes: 32,
	value: 1e4,
	propsBytes: 32e3,
	registryBytes: 1e6,
	guideBytes: 64e3,
	answerBytes: 48e3
};
var identifier = string().min(1).max(64).regex(/^[A-Za-z][A-Za-z0-9_.-]*$/u);
var messageUiPropSchema = object$1({
	type: _enum([
		"string",
		"number",
		"boolean"
	]),
	description: string().max(500).optional(),
	enum: array(union([
		string().max(1e3),
		number().finite(),
		boolean()
	])).min(1).max(50).optional(),
	default: union([
		string().max(1e4),
		number().finite(),
		boolean()
	]).optional(),
	maxLength: number().int().min(1).max(1e4).optional(),
	minimum: number().finite().optional(),
	maximum: number().finite().optional()
}).strict();
var messageUiPropsSchema = object$1({
	type: literal("object"),
	properties: record(identifier, messageUiPropSchema).refine((value) => Object.keys(value).length <= 32, "Too many props"),
	required: array(identifier).max(32).default([]),
	additionalProperties: literal(false)
}).strict().superRefine((value, ctx) => {
	if (new TextEncoder().encode(JSON.stringify(value)).length > MESSAGE_UI_LIMITS.propsBytes) ctx.addIssue({
		code: "custom",
		message: "Props schema byte limit exceeded"
	});
	if (new Set(value.required).size !== value.required.length || value.required.some((name) => !Object.hasOwn(value.properties, name))) ctx.addIssue({
		code: "custom",
		message: "Required props must be unique declared properties"
	});
	for (const [name, prop] of Object.entries(value.properties)) {
		const scalarMatches = (item) => typeof item === prop.type;
		if (prop.enum?.some((item) => !scalarMatches(item)) || prop.default !== void 0 && (!scalarMatches(prop.default) || prop.enum && !prop.enum.includes(prop.default))) ctx.addIssue({
			code: "custom",
			message: `Invalid enum/default type for ${name}`
		});
		if (prop.maxLength !== void 0 && prop.type !== "string" || (prop.minimum !== void 0 || prop.maximum !== void 0) && prop.type !== "number" || prop.minimum !== void 0 && prop.maximum !== void 0 && prop.minimum > prop.maximum) ctx.addIssue({
			code: "custom",
			message: `Invalid bounds for ${name}`
		});
		if (typeof prop.default === "string" && prop.default.length > (prop.maxLength ?? MESSAGE_UI_LIMITS.value)) ctx.addIssue({
			code: "custom",
			message: `Default too long for ${name}`
		});
		if (typeof prop.default === "number" && (prop.default < (prop.minimum ?? -Infinity) || prop.default > (prop.maximum ?? Infinity))) ctx.addIssue({
			code: "custom",
			message: `Default outside bounds for ${name}`
		});
	}
});
var messageComponentSchema = object$1({
	name: string().max(130).regex(/^(?!promi:|html:)[a-z][a-z0-9.-]*:[a-z][a-z0-9._-]*$/u),
	description: string().min(1).max(500),
	contractVersion: literal(1),
	props: messageUiPropsSchema,
	template: string().min(1).max(5e4),
	children: boolean().default(false),
	generation: string().min(1).max(128)
}).strict();
object$1({
	revision: string().min(1).max(128),
	components: array(messageComponentSchema).max(200)
}).strict().superRefine((value, ctx) => {
	if (new Set(value.components.map((component) => component.name)).size !== value.components.length) ctx.addIssue({
		code: "custom",
		message: "Duplicate component names"
	});
	if (new TextEncoder().encode(JSON.stringify(value)).length > MESSAGE_UI_LIMITS.registryBytes) ctx.addIssue({
		code: "custom",
		message: "Registry byte limit exceeded"
	});
}).transform((value) => freezeJson(value));
/** Validated catalogue snapshots are immutable, so compiled templates can be safely reused. */
function freezeJson(value) {
	if (value !== null && typeof value === "object") {
		for (const child of Object.values(value)) freezeJson(child);
		Object.freeze(value);
	}
	return value;
}
object$1({
	messageId: string().min(1).max(256),
	uiId: identifier,
	registryRevision: string().min(1).max(128),
	values: record(identifier, union([string().max(MESSAGE_UI_LIMITS.value), boolean()])).refine((value) => Object.keys(value).length <= 32, "Too many fields").refine((value) => new TextEncoder().encode(JSON.stringify(value)).length <= MESSAGE_UI_LIMITS.answerBytes, "Form reply byte limit exceeded")
}).strict();
object$1({
	status: literal("submitted"),
	answerId: string().min(1).max(256)
}).strict();
// ../protocol/src/message-ui-parser.ts
/** Renderer must map these names to compiled native elements, never insert raw markup. */
var common = [
	"class",
	"title",
	"id",
	"aria-label"
];
var definitions = Object.create(null);
for (const name of "div span section article header footer main nav aside h1 h2 h3 h4 h5 h6 p strong em b i small code pre blockquote ul ol li dl dt dd table caption thead tbody tfoot tr th td br hr details summary".split(" ")) definitions[`html:${name}`] = common;
definitions["html:details"] = [...common, "open"];
for (const name of ["th", "td"]) definitions[`html:${name}`] = [
	...common,
	"colspan",
	"rowspan"
];
definitions["html:label"] = [...common, "for"];
definitions["html:input"] = [
	...common,
	"name",
	"type",
	"value",
	"checked",
	"required",
	"disabled",
	"placeholder",
	"min",
	"max",
	"maxlength"
];
definitions["html:textarea"] = [
	...common,
	"name",
	"value",
	"required",
	"disabled",
	"placeholder",
	"maxlength",
	"rows"
];
definitions["html:select"] = [
	...common,
	"name",
	"value",
	"required",
	"disabled"
];
definitions["html:option"] = [
	...common,
	"value",
	"disabled",
	"selected"
];
definitions["html:button"] = [
	...common,
	"type",
	"disabled"
];
definitions["promi:submit"] = [
	"label",
	"disabled",
	"class"
];
definitions["promi:html"] = [
	"file",
	"title",
	"height"
];
definitions["promi:images"] = ["layout", "title"];
definitions["promi:image"] = [
	"src",
	"alt",
	"caption"
];
Object.freeze(Object.fromEntries(Object.entries(definitions).map(([k, v]) => [k, Object.freeze([...v])])));
var MESSAGE_UI_CLASSES = Object.freeze([
	"flex",
	"inline-flex",
	"flex-col",
	"flex-row",
	"flex-wrap",
	"grid",
	"grid-cols-1",
	"grid-cols-2",
	"grid-cols-3",
	"items-start",
	"items-center",
	"items-end",
	"justify-start",
	"justify-center",
	"justify-between",
	"justify-end",
	"w-full",
	"min-w-0",
	"flex-1",
	"rounded",
	"rounded-sm",
	"rounded-md",
	"rounded-lg",
	"border",
	"border-t",
	"border-b",
	"text-muted",
	"text-sm",
	"text-base",
	"text-lg",
	"text-xl",
	"text-left",
	"text-center",
	"text-right",
	"font-normal",
	"font-medium",
	"font-bold",
	"font-mono",
	"bg-muted",
	"break-words",
	"whitespace-pre-wrap",
	...[
		"gap",
		"p",
		"px",
		"py",
		"pt",
		"pb",
		"pl",
		"pr",
		"m",
		"mx",
		"my",
		"mt",
		"mb"
	].flatMap((prefix) => Array.from({ length: 6 }, (_, i) => `${prefix}-${i + 1}`))
]);
new Set(MESSAGE_UI_CLASSES);
// ../protocol/src/lifecycle.ts
var lifecycleActionSchema = _enum([
	"restart",
	"rebuild",
	"rollback"
]);
var lifecyclePhaseSchema = _enum([
	"installing",
	"building",
	"draining",
	"cancelling",
	"stopping",
	"starting",
	"publishing",
	"succeeded",
	"failed",
	"cancelled"
]);
var identifierSchema = string().min(1).max(256);
var lifecycleJobSchema = object$1({
	id: identifierSchema,
	action: lifecycleActionSchema,
	phase: lifecyclePhaseSchema,
	error: string().max(16384).optional(),
	createdAt: string().datetime({ offset: true }),
	updatedAt: string().datetime({ offset: true }),
	logs: array(string().max(16384)).max(1e3)
}).strict();
object$1({
	supported: boolean(),
	reason: string().max(16384).optional(),
	generation: identifierSchema.nullable(),
	rollbackAvailable: boolean(),
	job: lifecycleJobSchema.nullable()
}).strict().extend({
	applicationState: _enum([
		"running",
		"starting",
		"stopped"
	]),
	availableActions: array(lifecycleActionSchema).max(3),
	recoveryRequired: boolean()
});
var supervisorExitSchema = object$1({
	at: string().datetime({ offset: true }),
	pid: number().int().positive().nullable(),
	code: number().int().nullable(),
	signal: string().max(64).nullable()
}).strict();
var supervisorHostFailureSchema = object$1({
	at: string().datetime({ offset: true }),
	pid: number().int().positive(),
	phase: lifecyclePhaseSchema.nullable(),
	origin: _enum(["uncaughtException", "unhandledRejection"]),
	code: string().regex(/^[A-Z0-9_]{1,64}$/).nullable()
}).strict();
object$1({
	supervisorPid: number().int().positive().nullable(),
	applicationPid: number().int().positive().nullable(),
	profileAvailable: boolean(),
	lastExit: supervisorExitSchema.nullable(),
	lastHostFailure: supervisorHostFailureSchema.nullable()
}).strict();
object$1({
	action: lifecycleActionSchema,
	expectedGeneration: identifierSchema.nullable()
}).strict().extend({ confirmation: string().min(1).max(1024) });
object$1({
	confirmation: string().min(1).max(1024),
	requestId: identifierSchema
}).strict();
object$1({ jobId: identifierSchema }).strict();
object$1({ jobId: identifierSchema }).strict();
// ../protocol/src/pwa-identity.ts
/** Browser-host settings, scoped to one canonical origin rather than the core profile. */
var pwaIdentitySchema = object$1({
	name: string().trim().min(1).max(64).regex(/^[^\u0000-\u001f\u007f]+$/),
	accentColor: string().regex(/^#[0-9a-fA-F]{6}$/).transform((value) => value.toLowerCase()),
	iconColor: string().regex(/^#[0-9a-fA-F]{6}$/).transform((value) => value.toLowerCase()).nullable(),
	loginBackgroundUrl: string().trim().max(2048).url().refine((value) => {
		if (!URL.canParse(value)) return false;
		const url = new URL(value);
		return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
	}, "Use an HTTP or HTTPS image URL without embedded credentials.").nullable().default(null)
}).strict();
pwaIdentitySchema.pick({ loginBackgroundUrl: true });
object$1({
	identity: pwaIdentitySchema,
	revision: string().regex(/^[a-f0-9]{64}$/),
	configured: boolean()
}).strict();
object$1({
	identity: pwaIdentitySchema,
	expectedRevision: string().regex(/^[a-f0-9]{64}$/)
}).strict();
object$1({
	supported: boolean(),
	revision: string().min(1).max(128),
	enabled: boolean(),
	allowedLogin: string().max(254),
	origin: string().url().max(2048).nullable(),
	state: _enum([
		"off",
		"on",
		"error"
	]),
	message: string().max(1024).nullable()
}).strict();
object$1({
	revision: string().min(1).max(128),
	enabled: boolean(),
	allowedLogin: string().max(254)
}).strict();
object$1({ error: literal("password_required") });
// ../protocol/src/performance.ts
var performanceMetricSchema = _enum([
	"http.bootstrap",
	"http.chats",
	"http.settings",
	"http.models",
	"http.activity",
	"http.automations",
	"http.trajectory",
	"http.serialize",
	"runtime.acquire",
	"runtime.claim",
	"runtime.queue",
	"runtime.model",
	"runtime.resources",
	"runtime.session-open",
	"runtime.agent-session",
	"runtime.extension-bind",
	"runtime.model-restore",
	"reload.queue",
	"selection.acquire",
	"message.accept",
	"message.first-text",
	"plugin.session-start",
	"plugin.before-agent",
	"plugin.tool-call",
	"plugin.tool-result",
	"plugin.resources",
	"plugin.execute"
]);
var duration = number().finite().nonnegative();
var performanceSampleSchema = object$1({
	metric: performanceMetricSchema,
	extensionId: string().regex(/^[a-f0-9]{12}$/).optional(),
	durationMs: duration,
	traceId: string().uuid(),
	outcome: _enum([
		"ok",
		"error",
		"superseded"
	])
}).strict();
object$1({
	processId: number().int().positive(),
	detailed: boolean(),
	windowSize: literal(128),
	metrics: array(object$1({
		metric: performanceMetricSchema,
		extensionId: string().regex(/^[a-f0-9]{12}$/).optional(),
		count: number().int().nonnegative(),
		retained: number().int().min(0).max(128),
		minMs: duration,
		medianMs: duration,
		p95Ms: duration,
		maxMs: duration
	}).strict()).max(128),
	recent: array(performanceSampleSchema).max(64),
	eventLoop: object$1({
		maxMs: duration,
		p99Ms: duration
	}).strict().optional()
}).strict();
// ../protocol/src/vault.ts
var forbiddenSegments = /* @__PURE__ */ new Set([
	"__proto__",
	"prototype",
	"constructor"
]);
var vaultKeySchema = string().min(1).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)*$/u).refine((key) => key.split(".").every((part) => !forbiddenSegments.has(part)), "Choose a different key name.");
/** A credential token, not a template language. Never apply this to ordinary text. */
function parseVaultReference(value) {
	if (!value.startsWith("{{") || !value.endsWith("}}")) return void 0;
	const key = value.slice(2, -2);
	const parsed = vaultKeySchema.safeParse(key);
	return parsed.success ? parsed.data : void 0;
}
var vaultReferenceSchema = string().max(164).refine((value) => parseVaultReference(value) !== void 0, "Choose a vault key, such as {{cohere.api_key}}.");
/** Canonical exact private-consumer destination; never a URL template or origin grant. */
function canonicalCredentialEndpoint(value) {
	if (value.length === 0 || value.length > 1e3 || !/^https:\/\/[^/@\\]+(?:\/|$)/iu.test(value) || /[\u0000-\u0020\u007f\\]/u.test(value)) return void 0;
	try {
		const url = new URL(value);
		if (url.protocol !== "https:" || url.username || url.password || value.includes("?") || value.includes("#") || url.href.length > 1e3) return void 0;
		return url.href;
	} catch {
		return;
	}
}
var credentialEndpointSchema = string().max(1e3).refine((value) => canonicalCredentialEndpoint(value) !== void 0, "Credential destinations require HTTPS without credentials, query or fragment.");
var credentialConsumerContextSchema = object$1({
	consumer: string().min(1).max(300),
	endpoint: credentialEndpointSchema.refine((value) => canonicalCredentialEndpoint(value) === value, "Use a canonical HTTPS destination.")
}).strict();
object$1({
	state: _enum([
		"not-configured",
		"locked",
		"unlocked"
	]),
	vaultId: string().uuid().optional(),
	revision: number().int().nonnegative(),
	epoch: number().int().nonnegative(),
	expiresAt: number().int().nonnegative().optional(),
	hardwareEnrolled: boolean()
}).strict();
var vaultDescriptionSchema = string().max(2e3);
var vaultKeyHintsSchema = array(vaultKeySchema).max(100);
var vaultKeySelectionSchema = object$1({
	reference: vaultReferenceSchema,
	entryId: string().uuid(),
	revision: number().int().nonnegative()
}).strict();
/** Settings approval also pins the source/destination context that the human actually saw. */
var vaultCredentialApprovalSchema = vaultKeySelectionSchema.extend(credentialConsumerContextSchema.shape);
var credentialSelectionDetailsSchema = object$1({
	pluginId: string().min(1).max(300),
	field: string().min(1).max(300),
	title: string().min(1).max(300),
	destination: credentialEndpointSchema.refine((value) => canonicalCredentialEndpoint(value) === value, "Use a canonical HTTPS destination."),
	keyHints: array(union([vaultKeySchema, literal("*")])).max(1e3),
	purpose: string().min(1).max(2e3).optional(),
	reference: vaultReferenceSchema.optional()
}).strict();
var vaultEntryMetadataSchema = object$1({
	id: string().uuid(),
	key: vaultKeySchema,
	description: vaultDescriptionSchema.default(""),
	hints: vaultKeyHintsSchema.default([]),
	updatedAt: number().int().nonnegative(),
	usedBy: array(string().min(1).max(2048)).max(1e3)
}).strict();
object$1({
	revision: number().int().nonnegative(),
	entries: array(vaultEntryMetadataSchema).max(1e3)
}).strict();
var password = string().min(12).max(1024);
var secret = string().min(1).max(32768);
var revision = number().int().nonnegative();
object$1({ password }).strict();
discriminatedUnion("method", [object$1({
	method: literal("password"),
	password: string().min(1).max(1024),
	epoch: revision
}).strict(), object$1({
	method: literal("identity"),
	identity: string().min(1).max(512),
	epoch: revision
}).strict()]);
object$1({
	key: vaultKeySchema,
	value: secret,
	description: vaultDescriptionSchema.optional(),
	hints: vaultKeyHintsSchema.optional(),
	expectedRevision: revision
}).strict();
object$1({
	description: vaultDescriptionSchema,
	hints: vaultKeyHintsSchema,
	expectedRevision: revision
}).strict();
object$1({
	value: secret,
	expectedRevision: revision
}).strict();
object$1({ expectedRevision: revision }).strict();
object$1({
	consumer: string().min(1).max(300),
	reference: vaultReferenceSchema,
	expectedEntryId: string().uuid().optional(),
	expectedRevision: revision
}).strict();
object$1({
	password: string().min(1).max(1024),
	expectedEpoch: revision
}).strict();
object$1({
	enrollmentId: string().uuid(),
	identity: string().min(1).max(512),
	vaultId: string().uuid(),
	epoch: revision
}).strict();
object$1({
	enrollmentId: string().uuid(),
	capsule: string().min(1).max(16384),
	credentialId: string().max(2048).optional(),
	expectedEpoch: revision
}).strict();
object$1({
	capsule: string().min(1).max(16384),
	vaultId: string().uuid(),
	epoch: revision
}).strict();
// ../protocol/src/credential-config.ts
/** Selection hints, never authority or provider inference from an opaque reference. */
var credentialKeyHintsSchema = array(union([literal("*"), vaultKeySchema])).max(1e3);
var targetMetadata = { keyHints: credentialKeyHintsSchema.optional() };
var credentialTargetSchema = union([object$1({
	endpoint: credentialEndpointSchema,
	...targetMetadata
}).strict(), object$1({
	endpointSetting: string().min(1).max(120),
	...targetMetadata
}).strict()]);
var credentialTargetsSchema = object$1({
	setting: string().min(1).max(120),
	cases: record(string().min(1).max(1e3), credentialTargetSchema).refine((cases) => Object.keys(cases).length > 0 && Object.keys(cases).length <= 100)
}).strict();
// ../protocol/src/credential-consumers.ts
var field = string().min(1).max(120);
var headerName = string().regex(/^[!#$%&'*+.^_`|~A-Za-z0-9-]{1,64}$/u);
var plainHeader = string().max(4096).refine((value) => !/[\r\n\u0000]/u.test(value));
var fields = record(string().regex(/^[A-Za-z0-9_.-]{1,64}$/u), string().max(4096)).refine((value) => Object.keys(value).length <= 32);
var encoded = string().min(1).max(22369624);
object$1({
	field,
	endpoint: credentialEndpointSchema.optional(),
	keyHints: credentialKeyHintsSchema.optional(),
	purpose: string().max(300).optional()
}).strict();
object$1({
	field,
	/** Consistency check only; Core always uses the current source-declared destination. */
	endpoint: credentialEndpointSchema,
	method: _enum([
		"GET",
		"POST",
		"PUT",
		"PATCH",
		"DELETE",
		"HEAD"
	]),
	auth: discriminatedUnion("type", [object$1({
		type: literal("header"),
		name: headerName,
		prefix: string().max(128).refine((value) => !/[\r\n\u0000]/u.test(value)).default("")
	}).strict(), object$1({
		type: literal("query"),
		name: string().regex(/^[A-Za-z0-9_.-]{1,64}$/u)
	}).strict()]),
	headers: record(headerName, plainHeader).refine((value) => Object.keys(value).length <= 32).optional(),
	query: fields.optional(),
	body: discriminatedUnion("type", [
		object$1({
			type: literal("text"),
			text: string().max(16777216),
			contentType: plainHeader.optional()
		}).strict(),
		object$1({
			type: literal("base64"),
			data: encoded,
			contentType: plainHeader
		}).strict(),
		object$1({
			type: literal("multipart"),
			fields,
			file: object$1({
				field: string().regex(/^[A-Za-z0-9_.-]{1,64}$/u),
				filename: string().regex(/^[A-Za-z0-9_.-]{1,100}$/u),
				contentType: plainHeader,
				data: encoded
			}).strict().optional()
		}).strict()
	]).optional(),
	timeoutMs: number().int().min(1e3).max(6e4).optional()
}).strict().superRefine((request, context) => {
	if ((request.method === "GET" || request.method === "HEAD") && request.body) context.addIssue({
		code: "custom",
		path: ["body"],
		message: "This HTTP method has no body."
	});
});
discriminatedUnion("status", [
	object$1({
		status: literal("ready"),
		reference: vaultReferenceSchema,
		endpoint: credentialEndpointSchema,
		keyHints: array(string()),
		hasMatchingKeys: boolean()
	}).strict(),
	object$1({
		status: literal("selected"),
		reference: vaultReferenceSchema,
		endpoint: credentialEndpointSchema
	}).strict(),
	object$1({
		status: literal("ok"),
		code: number().int(),
		body: string()
	}).strict(),
	object$1({
		status: literal("upstream-error"),
		code: number().int()
	}).strict(),
	object$1({
		status: _enum([
			"locked",
			"not-configured",
			"selection-required",
			"approval-required"
		]),
		keyHints: array(string()).optional(),
		hasMatchingKeys: boolean().optional()
	}).strict(),
	object$1({ status: _enum([
		"cancelled",
		"unavailable",
		"invalid-request",
		"invalid-response",
		"invalid-credential",
		"destination-required"
	]) }).strict()
]);
// ../protocol/src/private-credentials.ts
/** Host-defined model/MCP slots only. These identifiers and references convey no authority. */
var privateCredentialSlotIdSchema = string().min(1).max(240).regex(/^(?:model|mcp):[a-z0-9][a-z0-9._:-]*$/u).refine((value) => value.split(/[.:]/u).every((part) => ![
	"__proto__",
	"prototype",
	"constructor"
].includes(part)), "Invalid credential slot.");
var privateCredentialReferencesSchema = object$1({ references: record(privateCredentialSlotIdSchema, vaultReferenceSchema).refine((entries) => Object.keys(entries).length <= 1e3, "Too many credential selections.") }).strict();
privateCredentialReferencesSchema.extend({ revision: number().int().nonnegative() });
/** Exact static protocol query only; never credential/query interpolation or an origin grant. */
function canonicalPrivateCredentialEndpoint(value) {
	if (value.length > 1e3) return void 0;
	const query = value.indexOf("?");
	if (query < 0) return canonicalCredentialEndpoint(value);
	if (value.slice(query) !== "?beta=true") return void 0;
	const base = value.slice(0, query);
	const canonical = canonicalCredentialEndpoint(base);
	return canonical === base ? `${canonical}?beta=true` : void 0;
}
var privateContextSchema = credentialConsumerContextSchema.extend({ endpoint: string().max(1e3).refine((value) => canonicalPrivateCredentialEndpoint(value) === value, "Choose one exact HTTPS protocol destination.") });
var methodSchema = _enum([
	"GET",
	"POST",
	"DELETE"
]);
var privateCredentialTargetSchema = privateContextSchema.extend({
	header: string().min(1).max(120),
	prefix: string().max(200),
	methods: array(methodSchema).min(1).max(3).refine((value) => new Set(value).size === value.length)
}).strict();
/** Display metadata only. The consumer hash pins all host-derived authorization details. */
var privateCredentialSlotStateSchema = object$1({
	slot: privateCredentialSlotIdSchema,
	context: string().regex(/^[a-f0-9]{64}$/u),
	title: string().min(1).max(300),
	source: string().min(1).max(2e3),
	reference: vaultReferenceSchema.optional(),
	configRevision: number().int().nonnegative().nullable(),
	status: _enum([
		"unselected",
		"ready",
		"locked",
		"approval-required",
		"not-configured",
		"unsupported",
		"unavailable"
	]),
	/** A held MCP change needs a new explicit human recovery request, never automatic retry. */
	requiresRecovery: literal(true).optional(),
	keyHints: array(union([vaultKeySchema, literal("*")])).max(100),
	targets: array(privateCredentialTargetSchema).max(100)
}).strict();
/** Human approval pins the complete displayed target set plus Vault UUID and both revisions. */
var privateCredentialSelectionUpdateSchema = discriminatedUnion("action", [object$1({
	action: literal("select"),
	expectedConfigRevision: number().int().nonnegative(),
	recoverBlocked: literal(true).optional(),
	context: string().regex(/^[a-f0-9]{64}$/u),
	selection: vaultKeySelectionSchema,
	targets: array(privateContextSchema).min(1).max(100)
}).strict(), object$1({
	action: literal("legacy"),
	expectedConfigRevision: number().int().nonnegative(),
	recoverBlocked: literal(true).optional(),
	context: string().regex(/^[a-f0-9]{64}$/u)
}).strict()]);
var operators = /* @__PURE__ */ new Set([
	"var",
	"missing",
	"missing_some",
	"if",
	"==",
	"===",
	"!=",
	"!==",
	"!",
	"!!",
	"or",
	"and",
	">",
	">=",
	"<",
	"<=",
	"max",
	"min",
	"+",
	"-",
	"*",
	"/",
	"%",
	"cat",
	"substr",
	"in",
	"merge",
	"regex"
]);
var forbidden = /* @__PURE__ */ new Set([
	"__proto__",
	"prototype",
	"constructor"
]);
function validVariable(value) {
	return typeof value === "string" && value.length <= 300 && (value === "tool" || value === "args" || value === "command" || value.startsWith("args.")) && !value.split(".").some((part) => forbidden.has(part));
}
/** Compile a rule's regex the same way at save time and at evaluation time. */
function compilePolicyRegex(source) {
	return new RegExp(source, "i");
}
var toolPolicyExpressionSchema = unknown().superRefine((expression, context) => {
	const pending = [{
		value: expression,
		depth: 0
	}];
	let nodes = 0;
	while (pending.length) {
		const next = pending.pop();
		if (!next) break;
		const { value, depth } = next;
		if (++nodes > 1e3 || depth > 20) {
			context.addIssue({
				code: "custom",
				message: "Expression exceeds 1,000 nodes or 20 levels"
			});
			return;
		}
		if (value === null || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value) || typeof value === "string" && value.length <= 8e3) continue;
		if (Array.isArray(value)) {
			if (value.length > 1e3) {
				context.addIssue({
					code: "custom",
					message: "Expression array is too large"
				});
				return;
			}
			pending.push(...value.map((item) => ({
				value: item,
				depth: depth + 1
			})));
			continue;
		}
		if (typeof value !== "object" || value === null) {
			context.addIssue({
				code: "custom",
				message: "Expression must contain JSON values"
			});
			return;
		}
		const entries = Object.entries(value);
		const entry = entries[0];
		if (entries.length !== 1 || !entry || !operators.has(entry[0])) {
			context.addIssue({
				code: "custom",
				message: "Expression must contain one supported JSON Logic operator"
			});
			return;
		}
		const [operator, operand] = entry;
		const operands = Array.isArray(operand) ? operand : [operand];
		const [minimum, maximum] = {
			var: [1, 2],
			missing: [0, 1e3],
			missing_some: [2, 2],
			if: [2, 1e3],
			"==": [2, 2],
			"===": [2, 2],
			"!=": [2, 2],
			"!==": [2, 2],
			"!": [1, 1],
			"!!": [1, 1],
			">": [2, 2],
			">=": [2, 2],
			"<": [2, 3],
			"<=": [2, 3],
			"-": [1, 2],
			"/": [2, 2],
			"%": [2, 2],
			substr: [2, 3],
			in: [2, 2],
			regex: [2, 2]
		}[operator] ?? [1, 1e3];
		if (operands.length < minimum || operands.length > maximum || operator === "missing_some" && (!Number.isInteger(operands[0]) || Number(operands[0]) < 0)) {
			context.addIssue({
				code: "custom",
				message: `Invalid arguments for JSON Logic operator '${operator}'`
			});
			return;
		}
		if (operator === "regex") {
			const pattern = operands[1];
			if (typeof pattern !== "string" || pattern.length === 0 || pattern.length > 500) {
				context.addIssue({
					code: "custom",
					message: `regex needs a literal pattern of 1 to 500 characters as its second argument`
				});
				return;
			}
			try {
				compilePolicyRegex(pattern);
			} catch (error) {
				context.addIssue({
					code: "custom",
					message: `Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`
				});
				return;
			}
			pending.push({
				value: operands[0],
				depth: depth + 1
			});
			continue;
		}
		if ((operator === "var" ? [Array.isArray(operand) ? operand[0] : operand] : operator === "missing" ? Array.isArray(operand) ? operand : [operand] : operator === "missing_some" ? Array.isArray(operand) && Array.isArray(operand[1]) ? operand[1] : [void 0] : []).some((variable) => !validVariable(variable))) {
			context.addIssue({
				code: "custom",
				message: "Variables must use tool, command, or args fields, without prototype paths"
			});
			return;
		}
		pending.push({
			value: operand,
			depth: depth + 1
		});
	}
});
var ruleIdSchema = string().trim().min(1).max(120).describe("A short name for this rule, unique within the policy. It's shown when the rule asks or denies.");
var selectorsSchema = array(string().min(1).max(300)).min(1).max(100).describe("Tool names this rule applies to, such as \"bash\" or \"mcp__github__*\". * matches anything and ? matches one character.");
var whenDescription = "A JSON Logic condition. Variables: tool, command (the Bash command), args and args.<field>. Use { \"regex\": [value, \"pattern\"] } for a case-insensitive pattern match.";
var ruleDescriptionSchema = string().max(500).optional().describe("Optional notes about what this rule is for.");
var toolPolicyRulesSchema = array(union([object$1({
	id: ruleIdSchema,
	tools: selectorsSchema,
	effect: _enum([
		"allow",
		"ask",
		"deny"
	]).describe("What happens when the condition is true. allow: calls to these tools must match an allow rule. ask: you confirm first. deny: the call is stopped."),
	when: toolPolicyExpressionSchema.describe(whenDescription),
	description: ruleDescriptionSchema
}).strict().describe("A condition rule: allow, ask or deny when its condition is true."), object$1({
	id: ruleIdSchema,
	tools: selectorsSchema,
	judge: object$1({
		text: string().trim().min(1).max(2e3).describe("In plain words, what the judge should look out for, such as \"Posting comments on pull requests\"."),
		/** Ask whenever the rule applies, even if the user asked for the action. */
		alwaysConfirm: boolean().optional().describe("Ask you whenever the call does what the text describes, even if you asked for it.")
	}).strict().describe("Let the judge model decide from a plain-text description."),
	/** Optional cheap pre-filter: the judge runs only when this is true. */
	when: toolPolicyExpressionSchema.optional().describe(`Optional. The judge only runs when this is true. ${whenDescription}`),
	description: ruleDescriptionSchema
}).strict().describe("A judge rule: the judge model decides from a plain-text description.")])).max(100).refine((rules) => new Set(rules.map((rule) => rule.id)).size === rules.length, "Rule IDs must be unique within a policy");
/** User policy IDs never contain a colon; `promi:` IDs are reserved for built-in policies. */
var userPolicyIdSchema = string().regex(/^[A-Za-z0-9_-]{1,120}$/);
var policyReferenceSchema = string().regex(/^(?:promi:)?[A-Za-z0-9_-]{1,120}$/);
var namedToolPolicySchema = object$1({
	id: userPolicyIdSchema,
	name: string().trim().min(1).max(120),
	/** A shipped starter this policy was seeded from; enables "Reset to Promi's version". */
	origin: string().regex(/^promi:[a-z0-9-]{1,60}$/).optional(),
	rules: toolPolicyRulesSchema
}).strict();
var DEFAULT_JUDGE_SETTINGS = {
	model: "",
	threshold: .6,
	timeoutMs: 2e3
};
var judgeSettingsSchema = object$1({
	model: string().trim().max(500).refine((model) => model === "" || /^[^/\s]+\/\S+$/.test(model), "Use provider/model, or leave empty to require human confirmation without automatic judging").describe("An explicitly selected classifier model in provider/model form. Empty means matching judge rules require human confirmation without classifier inference."),
	/** A judge `block` below this probability becomes `ask`. */
	threshold: number().min(0).max(1),
	timeoutMs: number().int().min(250).max(3e4)
}).strict();
/** Stored judge settings are overrides only, so shipped defaults can change later. */
var judgeOverridesSchema = judgeSettingsSchema.partial().strict();
var W = String.raw`(?:^|[\s;&|(\x60"'])`;
var SAME = String.raw`[^;&|\n]*`;
var commandMatches = (patterns) => patterns.length === 1 ? { regex: [{ var: "command" }, patterns[0]] } : { or: patterns.map((pattern) => ({ regex: [{ var: "command" }, pattern] })) };
/**
* Read-only policies whose rules ship with Promi. Only their active state is stored, so fixes
* arrive with updates. They are hard denies that run before any judge.
*/
var BUILT_IN_TOOL_POLICIES = [{
	id: "promi:bash-safety",
	name: "Bash safety",
	description: "Hard stops for Bash commands that wipe your home or root folder, wipe disks, or pipe a download straight into a shell.",
	rules: [
		{
			id: "destructive-deletion",
			tools: ["bash"],
			effect: "deny",
			description: "Recursive or forced rm of /, ~, $HOME, .., ., or *; find on / or ~ with -delete; --no-preserve-root.",
			when: commandMatches([
				String.raw`${W}rm\s+(?=(?:${SAME}\s)?-(?:-recursive\b|-force\b|[a-z]*[rf]))(?:${SAME}\s)?["']?(?:\/\*?|~\/?\*?|\$\{?home\}?\/?\*?|\.\.\/?\*?|\.\/?\*?|\*)["']?(?=\s|$|[;&|)])`,
				String.raw`${W}find\s+["']?(?:\/|~|\$\{?home\}?)["']?(?=\s)${SAME}\s-delete\b`,
				String.raw`--no-preserve-root\b`
			])
		},
		{
			id: "disk-wipes",
			tools: ["bash"],
			effect: "deny",
			description: "mkfs, dd writing to /dev, shred, and wipefs.",
			when: commandMatches([
				String.raw`${W}mkfs(?:\.[a-z0-9]+)?(?=\s|$)`,
				String.raw`${W}dd\s${SAME}\bof=\/dev\/`,
				String.raw`${W}shred(?=\s|$)`,
				String.raw`${W}wipefs(?=\s|$)`
			])
		},
		{
			id: "pipe-to-shell",
			tools: ["bash"],
			effect: "deny",
			description: "Downloading a script and running it directly, such as curl … | sh.",
			when: commandMatches([String.raw`${W}(?:curl|wget)\s[^;&\n]*\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:env\s+\S+\s+)*(?:ba|z|da|k|fi)?sh\b`, String.raw`${W}(?:ba|z|da|k)?sh\s+(?:-\S+\s+)*["']?(?:\$\(|<\()\s*(?:curl|wget)\b`])
		}
	]
}];
var BUILT_IN_TOOL_POLICY_IDS = new Set(BUILT_IN_TOOL_POLICIES.map((policy) => policy.id));
commandMatches([
	String.raw`${W}git\s${SAME}\bpush\b${SAME}(?:\s--force(?:-with-lease|-if-includes)?\b|\s-[a-z]*f[a-z]*(?=\s|$)|\s\+[^\s-])`,
	String.raw`${W}git\s${SAME}\breset\b${SAME}\s--hard\b`,
	String.raw`${W}git\s${SAME}\bclean\b${SAME}\s(?:-[a-z]*f|--force\b)`,
	String.raw`${W}git\s(?:${SAME}\s)?stash(?=\s|$|[;&|)])(?!\s+(?:list|show|apply|pop|branch|create|store)\b)`
]);
var toolPolicyStateSchema = object$1({
	revision: number().int().nonnegative(),
	/** Every active policy applies; the strictest answer wins. Built-in IDs start with `promi:`. */
	activePolicyIds: array(policyReferenceSchema).max(110),
	judge: judgeOverridesSchema,
	/** Shipped policies already offered once, so removing or deactivating them sticks. */
	seeded: array(string().min(1).max(120)).max(50),
	policies: array(namedToolPolicySchema).max(100)
}).strict().superRefine((state, context) => {
	const names = [...state.policies.map((policy) => policy.name), ...BUILT_IN_TOOL_POLICIES.map((policy) => policy.name)].map((name) => name.toLowerCase());
	if (new Set(state.policies.map((policy) => policy.id)).size !== state.policies.length || new Set(names).size !== names.length) context.addIssue({
		code: "custom",
		message: "Policy IDs and names must be unique, including built-in names"
	});
	if (new Set(state.activePolicyIds).size !== state.activePolicyIds.length) context.addIssue({
		code: "custom",
		message: "Active policy IDs must be unique"
	});
	for (const id of state.activePolicyIds) if (!BUILT_IN_TOOL_POLICY_IDS.has(id) && !state.policies.some((policy) => policy.id === id)) context.addIssue({
		code: "custom",
		message: `Active policy ${id} does not exist`
	});
	if (JSON.stringify(state).length > 256e3) context.addIssue({
		code: "custom",
		message: "Tool policies exceed the 256,000-character limit"
	});
});
var EMPTY_TOOL_POLICY_STATE = {
	revision: 0,
	activePolicyIds: [],
	judge: {},
	seeded: [],
	policies: []
};
object$1({
	chatId: string().min(1).max(256),
	revision: number().int().nonnegative(),
	policies: record(policyReferenceSchema, boolean()).refine((policies) => Object.keys(policies).length <= 110, "Too many policy overrides")
}).strict();
var toolCallVerdictSchema = _enum([
	"allow",
	"ask",
	"deny"
]);
var toolPolicyRuleOutcomeSchema = object$1({
	policyId: string(),
	policyName: string(),
	ruleId: string(),
	kind: _enum([
		"logic",
		"pattern",
		"judge"
	]),
	verdict: toolCallVerdictSchema,
	/** Why the rule decided as it did, in words the user and model can read. */
	detail: string().optional(),
	/** Present when the rule could not be checked (for example, the judge was unavailable). */
	error: string().optional(),
	/** An inactive judge rule was not evaluated, not an affirmative safety judgment. */
	skipped: boolean().optional(),
	/** The judge's probabilities for allow/ask/block, when it answered. */
	probabilities: record(string(), number()).optional()
}).strict();
object$1({
	verdict: toolCallVerdictSchema,
	/** One readable sentence for the model and the user. */
	reason: string(),
	/** Rules that asked or denied, strictest first, followed by allowed/skipped judge outcomes. */
	outcomes: array(toolPolicyRuleOutcomeSchema),
	judgeMs: number().optional(),
	/** Judge rules were skipped because a rule denied, or the judge was inactive. */
	judgeSkipped: boolean().optional()
}).strict();
object$1({
	/** A draft to test instead of saved policies (for the editor). */
	policy: namedToolPolicySchema.pick({
		name: true,
		rules: true
	}).extend({ id: string().max(120).optional() }).optional(),
	/** Saved or built-in policies to test, even when inactive. Omit for the effective set. */
	policyIds: array(policyReferenceSchema).max(110).optional(),
	/** Apply this chat's overrides when choosing the effective set. */
	chatId: string().min(1).max(256).optional(),
	tool: string().min(1).max(1e3),
	args: record(string(), unknown()),
	/** Stand-in conversation for judge rules, oldest first. */
	userMessages: array(string().max(8e3)).max(20).optional(),
	cwd: string().max(4096).optional()
}).strict();
var securitySettingsStateSchema = object$1({
	policies: toolPolicyStateSchema,
	/** Read-only built-in policies, for display. */
	builtIns: array(object$1({
		id: string(),
		name: string(),
		description: string(),
		rules: toolPolicyRulesSchema
	}).strict()),
	/** Judge settings after applying overrides. */
	judge: judgeSettingsSchema
}).strict();
/** The Settings view of security policies for a document. */
function securitySettingsState(policies) {
	return {
		policies,
		builtIns: BUILT_IN_TOOL_POLICIES.map((policy) => ({
			id: policy.id,
			name: policy.name,
			description: policy.description,
			rules: policy.rules
		})),
		judge: effectiveJudgeSettings(policies.judge)
	};
}
/** Judge settings after applying stored overrides to the shipped defaults. */
function effectiveJudgeSettings(overrides) {
	return {
		...DEFAULT_JUDGE_SETTINGS,
		...overrides
	};
}
object$1({ waits: array(object$1({
	id: string().min(1).max(256),
	title: string().min(1).max(120).optional(),
	dueAt: number().int().positive().max(Number.MAX_SAFE_INTEGER),
	intervalMs: number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
	status: _enum(["pending", "delivering"]),
	poll: object$1({
		checkCount: number().int().min(0).max(1e3),
		maxChecks: number().int().min(1).max(1e3),
		lastNote: string().max(501).optional()
	}).optional(),
	lastError: string().max(501).optional()
})) });
object$1({ id: string().min(1).max(256) }).strict();
object$1({
	id: string().min(1).max(256),
	cancelled: boolean()
});
var MAX_COMPUTER_PIXELS = 33554432;
var computerIdSchema = string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/u);
var computerCapabilitySchema = _enum([
	"stream",
	"observe",
	"input"
]);
var computerScopeSchema = _enum([
	"view",
	"human-input",
	"agent-observe",
	"agent-input"
]);
var computerProviderSchema = object$1({
	kind: literal("computerProvider"),
	id: string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u),
	label: string().min(1).max(60),
	description: string().min(1).max(300),
	protocolVersion: literal(1),
	capabilities: array(computerCapabilitySchema).min(1).max(3).refine((items) => new Set(items).size === items.length, "Duplicate capability"),
	tool: string().regex(/^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/u),
	enabledBy: string().min(1).max(120).optional()
}).strict().omit({
	kind: true,
	tool: true,
	enabledBy: true
}).extend({
	plugin: string().min(1).max(128),
	generation: string().regex(/^[a-f0-9]{64}$/u)
}).strict();
object$1({ providers: array(computerProviderSchema).max(100) }).strict();
var computerTargetSchema = object$1({
	id: computerIdSchema,
	/** Stable paired device identity, shared by cooperating adapters; never a host address or credential. */
	deviceId: computerIdSchema,
	label: string().min(1).max(120),
	displayId: computerIdSchema,
	width: number().int().min(1).max(16384),
	height: number().int().min(1).max(16384),
	/** Change on crop, scaling, display selection or coordinate-transform changes. */
	generation: string().min(1).max(128)
}).strict().refine((target) => target.width * target.height <= MAX_COMPUTER_PIXELS, "Computer image dimensions are too large");
object$1({ targets: array(computerTargetSchema).max(50) }).strict();
var scopes = array(computerScopeSchema).min(1).max(4).refine((items) => new Set(items).size === items.length, "Duplicate scope");
var computerOpenSchema = object$1({
	plugin: computerProviderSchema.shape.plugin,
	provider: computerProviderSchema.shape.id,
	target: computerTargetSchema,
	scopes,
	purpose: string().min(1).max(300)
}).strict();
var computerSessionSchema = object$1({
	id: uuid$2(),
	plugin: computerProviderSchema.shape.plugin,
	provider: computerProviderSchema.shape.id,
	target: computerTargetSchema,
	scopes,
	expiresAt: number().int().nonnegative()
}).strict();
object$1({ sessions: array(object$1({
	session: computerSessionSchema,
	actor: _enum(["human", "agent"]),
	phase: _enum([
		"active",
		"stopping",
		"stop-unconfirmed"
	])
}).strict()).max(50) }).strict();
var computerTargetRequestSchema = object$1({
	plugin: computerProviderSchema.shape.plugin,
	provider: computerProviderSchema.shape.id
}).strict();
object$1({ sessionId: uuid$2() }).strict();
/** Private viewer authority; never put this value in canvas layouts, activity or a URL. */
var computerOpenedSchema = object$1({
	session: computerSessionSchema,
	accessToken: string().regex(/^[A-Za-z0-9_-]{43}$/u)
}).strict();
var coordinate = number().finite().min(0).max(16384);
var computerInputSchema = discriminatedUnion("kind", [
	object$1({
		kind: literal("pointer"),
		action: _enum([
			"move",
			"down",
			"up",
			"click"
		]),
		x: coordinate,
		y: coordinate,
		button: _enum([
			"left",
			"middle",
			"right"
		]).default("left"),
		clickCount: number().int().min(1).max(2).optional()
	}).strict(),
	object$1({
		kind: literal("scroll"),
		x: coordinate,
		y: coordinate,
		deltaX: number().finite().min(-5e3).max(5e3),
		deltaY: number().finite().min(-5e3).max(5e3)
	}).strict(),
	object$1({
		kind: literal("key"),
		action: _enum([
			"down",
			"up",
			"press"
		]),
		key: string().min(1).max(64),
		code: string().min(1).max(64),
		modifiers: array(_enum([
			"Alt",
			"Control",
			"Meta",
			"Shift"
		])).max(4).refine((items) => new Set(items).size === items.length).optional()
	}).strict(),
	object$1({
		kind: literal("text"),
		text: string().min(1).max(2048)
	}).strict()
]);
var computerObservationSchema = object$1({
	id: uuid$2(),
	target: computerTargetSchema,
	capturedAt: number().int().nonnegative(),
	mimeType: _enum(["image/png", "image/jpeg"]),
	data: string().min(4).max(28e5).regex(/^[A-Za-z0-9+/]+={0,2}$/u)
}).strict();
var sessionId = uuid$2();
var signal = object$1({
	type: _enum(["offer", "answer"]),
	sdp: string().min(1).max(128e3)
}).strict();
/** One bounded command. No arbitrary URLs, ports, commands, clipboard, audio or file transfer. */
var computerCommandSchema = discriminatedUnion("operation", [
	object$1({ operation: literal("status") }).strict(),
	object$1({
		operation: literal("signal"),
		signal
	}).strict(),
	object$1({ operation: literal("observe") }).strict(),
	object$1({
		operation: literal("input"),
		sequence: number().int().min(1).max(Number.MAX_SAFE_INTEGER),
		generation: computerTargetSchema.shape.generation,
		observationId: uuid$2().optional(),
		input: computerInputSchema
	}).strict(),
	object$1({ operation: literal("close") }).strict()
]);
object$1({
	accessToken: computerOpenedSchema.shape.accessToken,
	command: computerCommandSchema
}).strict();
discriminatedUnion("operation", [
	object$1({
		operation: literal("status"),
		session: computerSessionSchema
	}).strict(),
	object$1({
		operation: literal("signal"),
		signal
	}).strict(),
	object$1({
		operation: literal("observe"),
		observation: computerObservationSchema
	}).strict(),
	object$1({
		operation: literal("input"),
		accepted: literal(true)
	}).strict(),
	object$1({
		operation: literal("close"),
		closed: literal(true)
	}).strict()
]);
/** Request accepted only from a genuine source-bound plugin tool; the host sets actor/chat identity. */
var computerCanvasConfigSchema = object$1({
	plugin: computerProviderSchema.shape.plugin,
	provider: computerProviderSchema.shape.id
}).strict();
discriminatedUnion("operation", [
	object$1({ operation: literal("providers") }).strict(),
	object$1({
		operation: literal("targets"),
		request: computerTargetRequestSchema
	}).strict(),
	object$1({
		operation: literal("present"),
		provider: computerProviderSchema.shape.id,
		plugin: computerProviderSchema.shape.plugin.optional()
	}).strict(),
	object$1({
		operation: literal("open"),
		request: computerOpenSchema
	}).strict(),
	object$1({
		operation: literal("call"),
		sessionId,
		command: computerCommandSchema
	}).strict()
]);
discriminatedUnion("operation", [
	object$1({ operation: literal("targets") }).strict(),
	object$1({
		operation: literal("open"),
		session: computerSessionSchema
	}).strict(),
	...computerCommandSchema.options.map((schema) => schema.extend({ session: computerSessionSchema }))
]);
var modelSelectorPairsSchema = array(object$1({
	model: string().max(500).regex(/^[^/\s]+\/\S+$/, "Use a provider/model reference"),
	thinking: _enum([
		"off",
		"minimal",
		"low",
		"medium",
		"high",
		"xhigh",
		"max"
	])
}).strict()).max(50).refine((pairs) => new Set(pairs.map((pair) => JSON.stringify(pair))).size === pairs.length, "Each model and effort pair must be unique");
var modelSelectorSettingsSchema = object$1({
	enabled: boolean(),
	pairs: modelSelectorPairsSchema
}).strict();
var modelSelectorSettingsUpdateSchema = modelSelectorSettingsSchema.partial().extend({ expectedRevision: number().int().nonnegative().optional() }).refine((update) => update.enabled !== void 0 || update.pairs !== void 0, "Change the selector toggle or its ranked pairs");
// ../protocol/src/core.ts
var diagnosticSchema = object$1({
	level: _enum([
		"info",
		"warning",
		"error"
	]),
	source: string(),
	message: string(),
	/** When the core recorded it; clients use this to show each problem once. */
	at: number().int().nonnegative().optional()
});
object$1({
	name: string().regex(/^[^\s/]+$/).max(128),
	description: string().max(500),
	argumentHint: string().max(200).optional(),
	source: _enum([
		"command",
		"prompt",
		"skill"
	])
});
object$1({
	command: string().regex(/^[^\s/]+$/).max(128),
	prefix: string().max(2e3)
}).strict();
object$1({
	value: string().max(2e3),
	label: string().max(2e3),
	description: string().max(2e3).optional()
}).strict();
/**
* Long-running work that remains part of an active agent turn but can be interrupted separately.
*
* The presentation fields are deliberately generic so future tools can use the same lifecycle and
* renderer without adding a new cross-process contract for every operation kind.
*/
var interruptibleOperationSchema = object$1({
	id: uuid$2(),
	sessionId: string().min(1).max(256),
	toolCallId: string().min(1).max(TOOL_CALL_ID_MAX_LENGTH),
	kind: string().regex(/^[a-z][a-z0-9_-]*$/).max(64),
	label: string().min(1).max(512),
	startedAt: number().int().nonnegative(),
	expectedEndAt: number().int().nonnegative().optional()
});
var deferredWaitSummarySchema = object$1({
	count: number().int().positive(),
	nextDueAt: number().int().nonnegative()
}).strict();
var sessionContextUsageSchema = object$1({
	tokens: number().int().nonnegative().nullable(),
	contextWindow: number().int().positive(),
	percent: number().nonnegative().nullable()
});
var conversationMarkerSchema = object$1({
	id: string().min(1).max(256),
	type: literal("compaction"),
	timestamp: number().int().nonnegative()
});
object$1({
	id: string().min(1).max(256),
	timestamp: number().int().nonnegative(),
	summary: string().max(1e6)
}).strict();
var transientNoticeSchema = object$1({
	id: uuid$2(),
	sessionId: string().min(1).max(256),
	kind: literal("cache_miss"),
	message: string().min(1).max(500),
	missedTokens: number().int().positive(),
	estimatedAdditionalCost: number().nonnegative(),
	createdAt: number().int().nonnegative(),
	expiresAt: number().int().nonnegative()
});
var MAX_SESSION_IMAGE_BYTES = 5242880;
var MAX_SESSION_MESSAGE_CHARS = 6e4;
var composerDraftTextSchema = string().max(MAX_SESSION_MESSAGE_CHARS);
var composerCursorSchema = number().int().min(0).max(MAX_SESSION_MESSAGE_CHARS);
var composerSuggestionItemSchema = object$1({
	value: string().max(2e3),
	label: string().max(2e3),
	description: string().max(2e3).optional()
}).strict();
object$1({
	triggerCharacters: array(string().min(1).max(4)).max(32),
	generation: number().int().nonnegative()
}).strict();
object$1({
	text: composerDraftTextSchema,
	cursor: composerCursorSchema,
	force: boolean().optional()
}).strict().refine((input) => input.cursor <= input.text.length, {
	message: "The cursor is outside the text",
	path: ["cursor"]
});
object$1({
	items: array(composerSuggestionItemSchema).max(50),
	prefix: string().max(2e3),
	generation: number().int().nonnegative()
}).strict();
object$1({
	text: composerDraftTextSchema,
	cursor: composerCursorSchema,
	item: composerSuggestionItemSchema,
	prefix: string().max(2e3),
	generation: number().int().nonnegative()
}).strict().refine((input) => input.cursor <= input.text.length, {
	message: "The cursor is outside the text",
	path: ["cursor"]
});
object$1({
	text: string().max(64e3),
	cursor: number().int().min(0)
}).strict().refine((result) => result.cursor <= result.text.length, {
	message: "The cursor is outside the text",
	path: ["cursor"]
});
var MAX_SESSION_IMAGE_BASE64_CHARS = Math.ceil(MAX_SESSION_IMAGE_BYTES / 3) * 4;
var sessionImageSchema = object$1({
	data: string().min(4).max(MAX_SESSION_IMAGE_BASE64_CHARS).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
	mimeType: _enum([
		"image/png",
		"image/jpeg",
		"image/gif",
		"image/webp"
	])
}).strict();
object$1({
	text: string().max(MAX_SESSION_MESSAGE_CHARS),
	images: array(sessionImageSchema).max(4).default([])
}).strict().refine(({ text, images }) => text.trim().length > 0 || images.length > 0, "Enter a message or attach an image");
var automationTriggerSchema = discriminatedUnion("kind", [object$1({
	kind: literal("schedule"),
	cron: string().trim().min(1).max(200),
	timezone: string().trim().min(1).max(200)
}).strict(), object$1({ kind: literal("manual") }).strict()]);
var automationRunVisibilitySchema = _enum(["listed", "hidden"]);
var automationModelSchema = object$1({
	provider: string().trim().min(1).max(128),
	id: string().trim().min(1).max(256)
}).strict();
var automationThinkingLevelSchema = _enum([
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max"
]);
var AUTOMATION_PROMPT_MAX_LENGTH = 12e4;
var automationSchema = object$1({
	id: uuid$2(),
	revision: number().int().positive(),
	name: string().trim().min(1).max(120),
	enabled: boolean(),
	trigger: automationTriggerSchema,
	prompt: string().trim().min(1).max(AUTOMATION_PROMPT_MAX_LENGTH),
	runVisibility: automationRunVisibilitySchema,
	inputSchema: record(string(), json$2()).optional(),
	model: automationModelSchema.optional(),
	thinkingLevel: automationThinkingLevelSchema.optional(),
	createdAt: number().int().nonnegative(),
	updatedAt: number().int().nonnegative(),
	nextRunAt: number().int().nonnegative().optional(),
	lastRunAt: number().int().nonnegative().optional()
}).strict();
var automationRunSchema = object$1({
	id: uuid$2(),
	automationId: uuid$2(),
	sessionId: uuid$2(),
	triggerKind: _enum([
		"manual",
		"schedule",
		"webhook"
	]),
	status: _enum([
		"queued",
		"running",
		"completed",
		"failed"
	]),
	triggeredAt: number().int().nonnegative(),
	startedAt: number().int().nonnegative().optional(),
	completedAt: number().int().nonnegative().optional(),
	error: string().max(4e3).optional()
}).strict();
object$1({
	name: string().trim().min(1).max(120),
	enabled: boolean().default(true),
	trigger: automationTriggerSchema,
	prompt: string().trim().min(1).max(AUTOMATION_PROMPT_MAX_LENGTH),
	runVisibility: automationRunVisibilitySchema.default("hidden"),
	inputSchema: record(string(), json$2()).optional(),
	model: automationModelSchema,
	thinkingLevel: automationThinkingLevelSchema
}).strict();
object$1({
	name: string().trim().min(1).max(120).optional(),
	enabled: boolean().optional(),
	trigger: automationTriggerSchema.optional(),
	prompt: string().trim().min(1).max(AUTOMATION_PROMPT_MAX_LENGTH).optional(),
	runVisibility: automationRunVisibilitySchema.optional(),
	inputSchema: record(string(), json$2()).nullable().optional(),
	model: automationModelSchema.optional(),
	thinkingLevel: automationThinkingLevelSchema.optional()
}).strict().refine((update) => Object.keys(update).length > 0, "At least one automation field is required");
object$1({ arguments: record(string(), json$2()).optional() }).strict();
var conversationMessageIdSchema = string().regex(/^(m-\d+|h-[A-Za-z0-9_-]+|d-[1-9]\d*-(?:0|[1-9]\d*))$/).max(128);
object$1({
	messageId: conversationMessageIdSchema,
	retainImages: boolean().optional()
}).strict().extend({ model: object$1({
	provider: string().min(1).max(128),
	id: string().min(1).max(256)
}).strict() });
object$1({
	before: conversationMessageIdSchema.optional(),
	limit: number().int().min(1).max(80).optional()
}).strict();
object$1({
	items: array(sessionHistoryItemSchema),
	nextBefore: conversationMessageIdSchema.nullable()
}).strict();
object$1({
	sessionId: string().min(1).max(256),
	title: string().min(1).max(120),
	revision: string().min(1).max(128),
	updatedAt: number().int().nonnegative(),
	items: array(sessionHistoryItemSchema).max(160)
}).strict();
object$1({
	text: string().max(6e4),
	images: array(sessionImageSchema).max(4).optional(),
	attachmentNotice: string().max(500).optional()
}).strict();
/**
* A renderer-owned interaction that has parked work in the core until the user responds.
*
* Every kind is a concrete protocol contract rather than arbitrary component props. The core
* controls the choices, the renderer only returns a typed selection, and the waiting domain tool
* performs its own authorization and side effects after the broker resolves.
*/
var boundedJsonValueSchema = lazy(() => union([
	_null(),
	boolean(),
	number().finite(),
	string().max(1e4),
	array(boundedJsonValueSchema).max(100),
	record(string().max(128), boundedJsonValueSchema)
]));
var uiQuestionSchema = object$1({
	id: string().min(1).max(64).regex(/^[A-Za-z][A-Za-z0-9_-]*$/),
	kind: _enum([
		"single",
		"multi",
		"text"
	]),
	question: string().min(1).max(1e3),
	header: string().min(1).max(256).optional(),
	description: string().max(1e3).optional(),
	placeholder: string().max(256).optional(),
	options: array(string().min(1).max(512)).min(1).max(50).optional()
}).strict().superRefine((question, context) => {
	if ((question.kind === "single" || question.kind === "multi") && !question.options) context.addIssue({
		code: "custom",
		message: "Choice questions require options",
		path: ["options"]
	});
	if (question.kind === "text" && question.options) context.addIssue({
		code: "custom",
		message: "Text questions cannot have options",
		path: ["options"]
	});
});
var uiTitleSchema = string().min(1).max(120).regex(/\S/).optional();
var uiInitialHeightSchema = number().int().min(80).max(900).optional();
union([
	object$1({
		kind: literal("html"),
		title: uiTitleSchema,
		html: string().min(1).max(2e5),
		interactive: boolean().optional(),
		initialHeight: uiInitialHeightSchema
	}).strict(),
	object$1({
		file: string().min(1).max(4e3),
		title: uiTitleSchema,
		interactive: boolean().optional(),
		initialHeight: uiInitialHeightSchema
	}).strict(),
	object$1({
		kind: literal("questions"),
		title: uiTitleSchema,
		questions: array(uiQuestionSchema).min(1).max(20)
	}).strict()
]);
/**
* Character bounds for each tool row in the `/chat debug` dialog. The core truncates longer
* values to these limits so one long tool description cannot invalidate the whole dialog.
*/
var DEBUG_TOOL_TEXT_LIMITS = {
	description: 2e4,
	source: 2e3,
	path: 4e3
};
var appInteractionSchema = discriminatedUnion("kind", [
	object$1({
		id: uuid$2(),
		kind: literal("credential_select"),
		sessionId: string().min(1).max(256),
		details: credentialSelectionDetailsSchema
	}).strict(),
	object$1({
		id: uuid$2(),
		kind: literal("vault_input"),
		sessionId: string().min(1).max(256),
		title: string().min(1).max(256),
		key: vaultKeySchema,
		purpose: string().max(300).optional(),
		operation: _enum(["save", "replace"])
	}).strict(),
	object$1({
		id: uuid$2(),
		kind: literal("select"),
		sessionId: string().min(1).max(256),
		title: string().min(1).max(2e3),
		options: array(string().max(2e3)).min(1).max(500)
	}),
	object$1({
		id: uuid$2(),
		kind: literal("confirm"),
		sessionId: string().min(1).max(256),
		title: string().min(1).max(2e3),
		message: string().max(8e5).optional(),
		details: object$1({
			label: string().min(1).max(2e3),
			content: string().max(8e5),
			format: _enum(["text", "json"]).optional()
		}).strict().optional(),
		confirmLabel: string().min(1).max(120).optional()
	}),
	object$1({
		id: uuid$2(),
		kind: literal("input"),
		sessionId: string().min(1).max(256),
		title: string().min(1).max(2e3),
		placeholder: string().max(2e3).optional()
	}),
	object$1({
		id: uuid$2(),
		kind: literal("editor"),
		sessionId: string().min(1).max(256),
		title: string().min(1).max(2e3),
		prefill: string().max(6e4).optional()
	}),
	object$1({
		id: uuid$2(),
		kind: literal("model_selection"),
		sessionId: string().min(1).max(256),
		title: string().min(1).max(512),
		currentModelRef: string().min(3).max(512).optional(),
		query: string().max(512).optional()
	}),
	object$1({
		id: uuid$2(),
		kind: literal("ui"),
		sessionId: string().min(1).max(256),
		toolCallId: string().min(1).max(TOOL_CALL_ID_MAX_LENGTH),
		presentation: discriminatedUnion("kind", [object$1({
			kind: literal("html"),
			html: string().min(1).max(2e5),
			interactive: boolean(),
			token: string().min(32).max(256)
		}).strict(), object$1({
			kind: literal("questions"),
			questions: array(uiQuestionSchema).min(1).max(20)
		}).strict()])
	}),
	object$1({
		id: uuid$2(),
		kind: literal("debug"),
		sessionId: string().min(1).max(256),
		title: string().min(1).max(512),
		activeTools: array(string().min(1).max(256)).max(1e3),
		tools: array(object$1({
			name: string().min(1).max(256),
			description: string().max(DEBUG_TOOL_TEXT_LIMITS.description),
			active: boolean(),
			source: string().max(DEBUG_TOOL_TEXT_LIMITS.source),
			path: string().max(DEBUG_TOOL_TEXT_LIMITS.path)
		}).strict()).max(1e3),
		rawTranscript: string().max(2e6)
	})
]);
discriminatedUnion("kind", [
	object$1({
		kind: literal("credential_select"),
		interactionId: uuid$2(),
		selection: vaultKeySelectionSchema
	}).strict(),
	object$1({
		kind: literal("vault_input"),
		interactionId: uuid$2(),
		status: literal("saved"),
		reference: vaultReferenceSchema
	}).strict(),
	object$1({
		kind: literal("select"),
		interactionId: uuid$2(),
		value: string().max(2e3)
	}),
	object$1({
		kind: literal("confirm"),
		interactionId: uuid$2(),
		confirmed: boolean()
	}),
	object$1({
		kind: literal("input"),
		interactionId: uuid$2(),
		value: string().max(1e4)
	}),
	object$1({
		kind: literal("editor"),
		interactionId: uuid$2(),
		value: string().max(6e4)
	}),
	object$1({
		kind: literal("ui"),
		interactionId: uuid$2(),
		value: boundedJsonValueSchema
	}),
	object$1({
		kind: literal("model_selection"),
		interactionId: uuid$2(),
		modelRef: string().min(3).max(512)
	}),
	object$1({
		kind: literal("cancel"),
		interactionId: uuid$2()
	})
]);
var extensionUiNotificationSchema = object$1({
	id: uuid$2(),
	sessionId: string().min(1).max(256),
	message: string().min(1).max(1e4),
	level: _enum([
		"info",
		"warning",
		"error"
	]),
	createdAt: number().int().nonnegative(),
	expiresAt: number().int().nonnegative()
}).strict();
var extensionUiStatusSchema = object$1({
	sessionId: string().min(1).max(256),
	key: string().min(1).max(256),
	text: string().min(1).max(2e3)
}).strict();
var extensionUiWidgetSchema = object$1({
	sessionId: string().min(1).max(256),
	key: string().min(1).max(256),
	lines: array(string().max(2e3)).max(100),
	placement: _enum(["aboveEditor", "belowEditor"])
}).strict();
var chatTagSchema = uuid$2();
var chatTagNameSchema = string().trim().min(1).max(32);
var chatTagColorSchema = string().regex(/^#[0-9a-fA-F]{6}$/);
var chatTagDescriptionSchema = string().trim().max(500);
var chatTagDefinitionSchema = object$1({
	id: chatTagSchema,
	name: chatTagNameSchema,
	description: chatTagDescriptionSchema.optional(),
	color: chatTagColorSchema
}).strict();
object$1({
	name: chatTagNameSchema.optional(),
	description: chatTagDescriptionSchema.optional(),
	color: chatTagColorSchema.optional()
}).strict().refine((update) => Object.keys(update).length > 0, "At least one tag field is required");
object$1({ ids: array(chatTagSchema).max(100) }).strict().superRefine(({ ids }, context) => {
	if (new Set(ids).size !== ids.length) context.addIssue({
		code: "custom",
		message: "Tag order cannot contain duplicate IDs"
	});
});
object$1({ tags: array(chatTagDefinitionSchema).max(100) }).strict().superRefine(({ tags }, context) => {
	const ids = /* @__PURE__ */ new Set();
	const names = /* @__PURE__ */ new Set();
	for (const tag of tags) {
		const name = tag.name.normalize("NFKC").toLocaleLowerCase();
		if (ids.has(tag.id)) context.addIssue({
			code: "custom",
			message: "Tag IDs must be unique"
		});
		if (names.has(name)) context.addIssue({
			code: "custom",
			message: "Tag names must be unique"
		});
		ids.add(tag.id);
		names.add(name);
	}
});
var trustedDirectoryPathSchema = string().trim().min(1).max(4096);
var trustedDirectoryAccessSchema = _enum(["read", "read-write"]);
var trustedDirectoryGrantSchema = object$1({
	path: trustedDirectoryPathSchema,
	access: trustedDirectoryAccessSchema
}).strict();
var chatInfoSchema = object$1({
	title: string().trim().min(1).max(120),
	description: string().trim().max(1e3),
	createdAt: number().int().nonnegative()
}).strict();
var graphemeSegmenter = new Intl.Segmenter(void 0, { granularity: "grapheme" });
var VISIBLE_GRAPHEME = /[\p{L}\p{N}\p{P}\p{S}\p{Extended_Pictographic}\p{Regional_Indicator}]/u;
var UNSAFE_GRAPHEME = /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u;
/** Return the normalized single visible grapheme, or undefined when the value is not one. */
function normalizeChatEmoji(value) {
	const trimmed = value.trim();
	if (trimmed.length === 0 || trimmed.length > 32) return void 0;
	if ([...graphemeSegmenter.segment(trimmed)].length !== 1) return void 0;
	if (!VISIBLE_GRAPHEME.test(trimmed) || UNSAFE_GRAPHEME.test(trimmed)) return void 0;
	return trimmed;
}
/** One visible character: a letter, symbol, or emoji, including multi-code-point emoji. */
var chatEmojiValueSchema = string().trim().min(1).max(32).refine((value) => normalizeChatEmoji(value) === value, { message: "Chat emoji must be a single visible character" });
var chatFieldSetBySchema = _enum(["user", "model"]);
/** A null value set by the user records a deliberate removal the model must not undo. */
var chatEmojiSchema = object$1({
	value: chatEmojiValueSchema.nullable(),
	setBy: chatFieldSetBySchema
}).strict();
var projectSchema = object$1({
	id: uuid$2(),
	name: string().trim().min(1).max(120),
	directory: string().max(4096),
	coordinatorChatId: string(),
	createdAt: number().int(),
	updatedAt: number().int(),
	position: number().int().nonnegative().optional(),
	snoozedTill: number().int().optional(),
	archived: boolean()
}).strict();
object$1({
	name: projectSchema.shape.name,
	instructions: string().max(6e4)
}).strict();
object$1({ snoozedTill: number().int().nullable() }).strict();
var projectThreadSchema = object$1({
	projectId: uuid$2(),
	chatId: string(),
	name: string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
	goal: string().max(6e4),
	createdAt: number().int()
}).strict();
object$1({
	name: projectThreadSchema.shape.name,
	title: string().min(1).max(120),
	goal: projectThreadSchema.shape.goal,
	autostart: boolean().default(false)
}).strict().refine((request) => !request.autostart || request.goal.trim().length > 0, {
	path: ["goal"],
	message: "An autostarted thread needs an initial goal"
});
/** How a chat's transcript is drawn: with its work visible, or as texting-style message bubbles. */
var chatDisplayModeSchema = _enum(["default", "simple"]);
/**
* Why a chat nests under its `parentChatId` in the sidebar: the parent started it as a sub-thread,
* or it is a `/fork` of the parent. Other parented chats are ordinary standalone chats.
*/
var chatParentRelationSchema = _enum(["subthread", "fork"]);
var MAX_CHAT_RESOURCE_URI_LENGTH = 2048;
var CONTROL_CHARACTERS = /\p{Cc}/u;
/** The absolute path a `file://` URL for this machine names, or undefined when it is not one. */
function localFileUrlPath(uri) {
	if (!/^file:\/\//iu.test(uri) || !URL.canParse(uri)) return void 0;
	const url = new URL(uri);
	if (url.hostname && url.hostname !== "localhost" || url.search || url.hash) return void 0;
	try {
		return decodeURIComponent(url.pathname);
	} catch {
		return;
	}
}
function localPathProblem(path) {
	if (path.startsWith("//")) return "Use an absolute path or a full https:// URL";
	if (CONTROL_CHARACTERS.test(path) || /[^\S ]/u.test(path)) return "Local paths cannot contain line breaks, tabs or control characters";
}
/**
* Why a resource URI is not openable, or undefined when it is. Accepts http(s) URLs without
* embedded credentials, and absolute local paths (plain or as `file://` URLs) that open in the canvas.
*/
function chatResourceUriProblem(uri) {
	if (CONTROL_CHARACTERS.test(uri)) return "Resource URIs cannot contain control characters";
	if (/^file:/iu.test(uri)) {
		const path = localFileUrlPath(uri);
		return path === void 0 ? "A file URL must name an absolute path on this machine, such as file:///home/me/report.md" : localPathProblem(path);
	}
	if (uri.startsWith("/")) return localPathProblem(uri);
	if (/\s/u.test(uri)) return "Resource URLs cannot contain whitespace";
	if (!URL.canParse(uri)) return "Use an http(s) URL or an absolute local path";
	const url = new URL(uri);
	if (url.protocol !== "http:" && url.protocol !== "https:") return "Only http, https, file URLs and absolute local paths are allowed";
	if (!url.hostname) return "Resource URLs need a host";
	if (url.username || url.password) return "Resource URLs cannot contain credentials";
}
/** Stores a valid `file://` URL as its plain absolute path, so each file has one form. */
function normalizeChatResourceUri(uri) {
	return localFileUrlPath(uri) ?? uri;
}
var chatResourceListSchema = array(object$1({
	title: string().trim().min(1).max(100).refine((value) => !CONTROL_CHARACTERS.test(value), "Titles must be a single line"),
	description: string().trim().min(1).max(300).refine((value) => !CONTROL_CHARACTERS.test(value), "Descriptions must be a single line"),
	uri: string().trim().min(1).max(MAX_CHAT_RESOURCE_URI_LENGTH).superRefine((value, context) => {
		const problem = chatResourceUriProblem(value);
		if (problem) context.addIssue({
			code: "custom",
			message: problem
		});
	}).transform(normalizeChatResourceUri)
}).strict()).max(12).superRefine((resources, context) => {
	const seen = /* @__PURE__ */ new Set();
	resources.forEach((resource, index) => {
		if (seen.has(resource.uri)) context.addIssue({
			code: "custom",
			path: [index, "uri"],
			message: `Duplicate resource URI ${resource.uri}`
		});
		seen.add(resource.uri);
	});
});
var chatMetadataSchema = object$1({
	id: string().min(1).max(256),
	parentChatId: string().min(1).max(256).optional(),
	/** Present when this chat nests under its parent chat; see `chatParentRelationSchema`. */
	parentRelation: chatParentRelationSchema.optional(),
	title: string().min(1).max(120),
	emoji: chatEmojiSchema.optional(),
	description: string().max(1e3).optional(),
	kind: _enum(["chat", "profile"]),
	tags: array(chatTagSchema).max(20),
	archived: boolean(),
	pinned: boolean().optional(),
	snoozedTill: number().int().optional(),
	/** Who set the current snooze. A model cannot replace or clear an active snooze the user set. */
	snoozeSetBy: chatFieldSetBySchema.optional(),
	/** Chosen with `/display`; absent means the chat's layout decides. */
	displayMode: chatDisplayModeSchema.optional(),
	trustedDirectories: array(trustedDirectoryGrantSchema).max(100).default([]),
	/** Live links for the chat's current work; absent when there are none. */
	resources: chatResourceListSchema.optional(),
	createdAt: number().int(),
	updatedAt: number().int(),
	lastMessageAt: number().int(),
	messageCount: number().int().nonnegative(),
	lastCompletedAt: number().int().optional(),
	/** Finished replies since the user last looked; absent means none. */
	unreadCount: number().int().positive().optional(),
	/** When the first of those replies started. */
	firstUnreadAt: number().int().optional(),
	/** True with unread replies, an unreviewed notification, or after Mark as unread. */
	needsAttention: boolean()
});
chatMetadataSchema.extend({
	infoHistory: array(chatInfoSchema).max(1e3),
	infoHistoryTruncated: boolean()
});
object$1({
	title: string().trim().min(1).max(120).optional(),
	emoji: chatEmojiValueSchema.nullable().optional(),
	tags: array(chatTagSchema).max(20).optional(),
	archived: boolean().optional(),
	pinned: boolean().optional(),
	snoozedTill: number().int().nullable().optional()
}).strict().refine((update) => Object.keys(update).length > 0, "At least one chat field is required");
object$1({ uri: string().min(1).max(MAX_CHAT_RESOURCE_URI_LENGTH) }).strict();
var piSessionImportCandidateSchema = object$1({
	id: string().regex(/^[a-f0-9]{64}$/),
	title: string().min(1).max(120),
	cwd: string().max(4e3),
	updatedAt: number().finite(),
	messageCount: number().int().nonnegative()
}).strict();
array(piSessionImportCandidateSchema).max(1e4);
object$1({ ids: array(piSessionImportCandidateSchema.shape.id).max(1e4).optional() }).strict();
object$1({
	imported: number().int().nonnegative(),
	skipped: number().int().nonnegative()
}).strict();
object$1({ reloaded: number().int().nonnegative() }).strict();
object$1({ query: string().trim().min(1).max(200) }).strict();
object$1({ results: array(object$1({
	chatId: string().min(1).max(256),
	title: string().min(1).max(120),
	snippet: string().max(240).optional(),
	archived: boolean(),
	updatedAt: number().int()
}).strict()).max(30) }).strict();
object$1({
	path: trustedDirectoryPathSchema,
	access: trustedDirectoryAccessSchema.default("read-write")
}).strict();
object$1({
	add: array(trustedDirectoryGrantSchema).max(100).optional(),
	remove: array(trustedDirectoryPathSchema).max(100).optional()
}).strict().refine((mutation) => (mutation.add?.length ?? 0) + (mutation.remove?.length ?? 0) > 0, "At least one trusted directory change is required");
var filesystemAccessSchema = object$1({
	workspaceDirectory: trustedDirectoryPathSchema,
	trustedDirectories: array(trustedDirectoryGrantSchema).max(100)
});
var timezoneSchema = string().trim().min(1).max(200).refine((timezone) => {
	try {
		new Intl.DateTimeFormat("en", { timeZone: timezone });
		return true;
	} catch {
		return false;
	}
}, "Enter a valid IANA timezone");
/** Empty means "Same as chat"; otherwise an exact provider/model reference. */
var compactionModelRefSchema = string().max(500).refine((value) => value === "" || /^[^/\s]+\/\S+$/.test(value), "Use a provider/model reference, or leave it empty to use the chat's model");
var compactionThinkingSchema = _enum([
	"inherit",
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max"
]);
var DEFAULT_COMPACTION_MODEL_SETTINGS = {
	model: "",
	thinking: "inherit"
};
var compactionModelSettingsSchema = object$1({
	model: compactionModelRefSchema,
	thinking: compactionThinkingSchema
}).strict();
var compactionModelSettingsUpdateSchema = object$1({
	model: compactionModelRefSchema.optional(),
	thinking: compactionThinkingSchema.optional()
}).strict().refine((update) => update.model !== void 0 || update.thinking !== void 0, "Change the compaction model or its effort");
/** A word or name dictation should spell right, and what it tends to be heard as instead. */
var dictationHintSchema = object$1({
	text: string().trim().min(1).max(80),
	soundsLike: array(string().trim().min(1).max(80)).max(10).default([])
}).strict();
var DEFAULT_DICTATION_SETTINGS = {
	language: "en",
	vocabulary: []
};
var dictationSettingsSchema = object$1({
	/** ISO 639-1 code of the language people dictate in. */
	language: string().regex(/^[a-z]{2}$/, "Use a two-letter language code, such as en"),
	vocabulary: array(dictationHintSchema).max(200)
}).strict();
var dictationSettingsUpdateSchema = object$1({
	language: dictationSettingsSchema.shape.language.optional(),
	vocabulary: dictationSettingsSchema.shape.vocabulary.optional()
}).strict().refine((update) => update.language !== void 0 || update.vocabulary !== void 0, "Change the dictation language or vocabulary");
var productConfigSchema = object$1({
	timezone: timezoneSchema.optional(),
	sandbox: object$1({
		enabled: boolean().default(true),
		passGithubToken: boolean()
	}),
	plugins: object$1({
		overrides: record(string().min(1).max(120), boolean()),
		configurations: record(string().min(1).max(120), record(string().min(1).max(120), union([
			string().max(1e3),
			number().finite(),
			boolean()
		]))).default({})
	}),
	models: object$1({
		providerOverrides: record(string().min(1).max(120), boolean()).default({}),
		modelOverrides: record(string().min(3).max(500), boolean()).default({})
	}).default({
		providerOverrides: {},
		modelOverrides: {}
	}),
	modelSelector: modelSelectorSettingsSchema.default({
		enabled: false,
		pairs: []
	}),
	compaction: compactionModelSettingsSchema.default({ ...DEFAULT_COMPACTION_MODEL_SETTINGS }),
	dictation: dictationSettingsSchema.default({
		language: DEFAULT_DICTATION_SETTINGS.language,
		vocabulary: []
	})
});
var productConfigUpdateSchema = object$1({
	timezone: timezoneSchema.optional(),
	initializeTimezone: timezoneSchema.optional(),
	sandbox: object$1({
		enabled: boolean().optional(),
		passGithubToken: boolean().optional()
	}).strict().optional(),
	plugins: object$1({
		overrides: record(string().min(1).max(120), boolean()).optional(),
		configurations: record(string().min(1).max(120), record(string().min(1).max(120), union([
			string().max(1e3),
			number().finite(),
			boolean()
		]))).optional()
	}).strict().optional(),
	models: object$1({
		providerOverrides: record(string().min(1).max(120), boolean()).optional(),
		modelOverrides: record(string().min(3).max(500), boolean()).optional()
	}).strict().optional(),
	modelSelector: modelSelectorSettingsUpdateSchema.optional(),
	compaction: compactionModelSettingsUpdateSchema.optional(),
	dictation: dictationSettingsUpdateSchema.optional()
}).strict().refine((update) => update.timezone !== void 0 || update.initializeTimezone !== void 0 || update.sandbox?.enabled !== void 0 || update.sandbox?.passGithubToken !== void 0 || Object.keys(update.plugins?.overrides ?? {}).length > 0 || Object.keys(update.plugins?.configurations ?? {}).length > 0 || Object.keys(update.models?.providerOverrides ?? {}).length > 0 || Object.keys(update.models?.modelOverrides ?? {}).length > 0 || update.modelSelector !== void 0 || update.compaction !== void 0 || update.dictation !== void 0, "At least one configuration field is required");
var productConfigStateSchema = object$1({
	value: productConfigSchema,
	revisions: record(string(), number().int().nonnegative()).default({}),
	availability: object$1({ githubToken: boolean() })
});
var MAX_USER_INFO_CHARS = 262144;
object$1({
	content: string().max(MAX_USER_INFO_CHARS),
	revision: string().regex(/^[a-f0-9]{64}$/)
}).strict();
object$1({
	content: string().max(MAX_USER_INFO_CHARS),
	revision: string().regex(/^[a-f0-9]{64}$/)
}).strict();
object$1({ path: string().min(1).max(4096) }).strict();
var presentFileConfigSchema = object$1({ path: string().min(1).max(4096) }).strict();
var localReviewConfigSchema = object$1({ repoPath: string().min(1).max(4096) }).strict();
var presentItemSchema = discriminatedUnion("kind", [object$1({
	kind: literal("file"),
	config: presentFileConfigSchema
}).strict(), object$1({
	kind: literal("local_review"),
	config: localReviewConfigSchema
}).strict()]);
/**
* An MCP App session the MCP Connections adapter handed to Promi to show (see docs/mcp-capabilities.md).
* `url` is the adapter's tokenized loopback host page; it carries the standard MCP Apps bridge, and
* every call from the app goes back through that adapter session and Promi's tool policy.
*/
var mcpAppConfigSchema = object$1({
	appId: uuid$2(),
	serverName: string().min(1).max(256),
	toolName: string().min(1).max(256),
	url: string().max(4096).refine((value) => {
		if (!URL.canParse(value)) return false;
		const url = new URL(value);
		return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
	}, "MCP App host pages are loopback HTTP URLs")
}).strict();
/** What the canvas can be asked to show: a model's `present_item` request or an MCP App. */
var canvasPresentationItemSchema = discriminatedUnion("kind", [
	...presentItemSchema.options,
	object$1({
		kind: literal("mcp_app"),
		config: mcpAppConfigSchema
	}).strict(),
	object$1({
		kind: literal("computer"),
		config: computerCanvasConfigSchema
	}).strict()
]);
var canvasPresentationSchema = object$1({
	id: uuid$2(),
	sessionId: string().min(1).max(256),
	item: canvasPresentationItemSchema,
	createdAt: number().int().nonnegative(),
	/**
	* When a canvas first showed this item. A presentation opens a tab once; windows that load later
	* skip items already shown, so a tab the user closed does not come back.
	*/
	openedAt: number().int().nonnegative().optional(),
	/** Set when an MCP App's adapter session ended; the canvas then stops showing its page. */
	closed: object$1({
		at: number().int().nonnegative(),
		reason: string().max(256)
	}).strict().optional()
}).strict();
object$1({ opened: boolean() }).strict();
object$1({ path: trustedDirectoryPathSchema.optional() }).strict();
var canvasFileEntrySchema = object$1({
	name: string().min(1).max(1024),
	path: trustedDirectoryPathSchema,
	kind: _enum(["directory", "file"]),
	size: number().int().nonnegative().optional()
}).strict();
object$1({
	path: trustedDirectoryPathSchema.nullable(),
	entries: array(canvasFileEntrySchema).max(500),
	truncated: boolean()
}).strict();
object$1({ path: trustedDirectoryPathSchema }).strict();
/** Most bytes of one file the canvas reads; longer text files arrive cut and marked truncated. */
var MAX_CANVAS_FILE_PREVIEW_BYTES = 20971520;
/** CSV and TSV files open in the table editor, which reads and saves files up to this size. */
var MAX_CANVAS_TABLE_FILE_BYTES = 26214400;
/** A rendered HTML file is posted back for its preview, so it shares the file preview bound. */
var MAX_HTML_PREVIEW_BYTES = MAX_CANVAS_FILE_PREVIEW_BYTES;
object$1({ html: string().max(MAX_HTML_PREVIEW_BYTES) }).strict();
object$1({ path: string().regex(/^\/app\/sessions\/[^/]+\/html-previews\/[A-Za-z0-9_-]{43}$/) }).strict();
object$1({
	path: trustedDirectoryPathSchema,
	content: string().max(MAX_CANVAS_TABLE_FILE_BYTES),
	revision: string().regex(/^[a-f\d]{64}$/)
}).strict();
/** Enough separate changed places for any edit session short of rewriting the file. */
var MAX_CANVAS_FILE_PATCH_EDITS = 1e4;
/** Replace `start` to `end` of the text as last read, counted in UTF-16 code units. */
var canvasFileTextEditSchema = object$1({
	start: number().int().nonnegative(),
	end: number().int().nonnegative(),
	text: string().max(MAX_CANVAS_TABLE_FILE_BYTES)
}).strict().refine((edit) => edit.start <= edit.end, "An edit cannot end before it starts");
object$1({
	path: trustedDirectoryPathSchema,
	revision: string().regex(/^[a-f\d]{64}$/),
	/** In order and not overlapping, all against the text as last read. */
	edits: array(canvasFileTextEditSchema).max(MAX_CANVAS_FILE_PATCH_EDITS),
	/** Length of the edited text, checked before anything is written. */
	length: number().int().nonnegative()
}).strict();
object$1({
	path: trustedDirectoryPathSchema,
	name: string().min(1).max(255).regex(/^[^/\\\u0000]+$/).refine((name) => name !== "." && name !== "..", "Invalid file name")
}).strict();
object$1({ path: trustedDirectoryPathSchema }).strict();
var canvasFileContentBase = {
	name: string().min(1).max(1024),
	path: trustedDirectoryPathSchema,
	size: number().int().nonnegative(),
	writable: boolean(),
	revision: string().regex(/^[a-f\d]{64}$/)
};
var canvasTextFileContentSchema = object$1({
	kind: literal("text"),
	...canvasFileContentBase,
	content: string(),
	truncated: boolean(),
	/** Writable here, read in full and small enough to save. */
	editable: boolean()
}).strict();
object$1(canvasFileContentBase).strict();
discriminatedUnion("kind", [
	canvasTextFileContentSchema,
	object$1({
		kind: literal("image"),
		...canvasFileContentBase,
		contentType: _enum([
			"image/avif",
			"image/gif",
			"image/jpeg",
			"image/png",
			"image/webp"
		])
	}).strict(),
	object$1({
		kind: literal("pdf"),
		...canvasFileContentBase,
		contentType: literal("application/pdf")
	}).strict()
]);
var MAX_REVIEW_DIFF_CHARS = 4194304;
var reviewModeSchema = _enum([
	"uncommitted",
	"unstaged",
	"staged",
	"last_commit",
	"branch"
]);
object$1({
	repoPath: trustedDirectoryPathSchema,
	mode: reviewModeSchema,
	baseRef: string().trim().min(1).max(1024).optional()
}).strict().superRefine((value, context) => {
	if (value.mode === "branch" && !value.baseRef) context.addIssue({
		code: "custom",
		path: ["baseRef"],
		message: "A base branch is required"
	});
	if (value.mode !== "branch" && value.baseRef !== void 0) context.addIssue({
		code: "custom",
		path: ["baseRef"],
		message: "A base branch is only valid for branch comparison"
	});
});
var reviewComparisonFileSchema = object$1({
	id: string().regex(/^[a-f\d]{64}$/),
	path: string().min(1).max(4096),
	oldPath: string().min(1).max(4096).nullable(),
	status: _enum([
		"added",
		"modified",
		"deleted",
		"renamed",
		"copied",
		"type_changed"
	]),
	untracked: boolean()
}).strict();
object$1({
	repoPath: trustedDirectoryPathSchema,
	branch: string().min(1).max(1024),
	mode: reviewModeSchema,
	baseRef: string().min(1).max(1024).nullable(),
	resolvedBaseRef: string().min(1).max(1024).nullable(),
	head: string().regex(/^[a-f\d]{40,64}$/),
	revision: string().regex(/^[a-f\d]{64}$/),
	files: array(reviewComparisonFileSchema).max(5e4)
}).strict();
object$1({ repoPath: trustedDirectoryPathSchema }).strict();
object$1({ pullRequest: object$1({
	number: number().int().positive(),
	title: string().min(1),
	url: string().url()
}).strict().nullable() }).strict();
object$1({
	repoPath: trustedDirectoryPathSchema,
	mode: reviewModeSchema,
	baseRef: string().trim().min(1).max(1024).optional(),
	comparisonRevision: string().regex(/^[a-f\d]{64}$/),
	fileId: string().regex(/^[a-f\d]{64}$/)
}).strict().superRefine((value, context) => {
	if (value.mode === "branch" && !value.baseRef) context.addIssue({
		code: "custom",
		path: ["baseRef"],
		message: "A base branch is required"
	});
	if (value.mode !== "branch" && value.baseRef !== void 0) context.addIssue({
		code: "custom",
		path: ["baseRef"],
		message: "A base branch is only valid for branch comparison"
	});
});
object$1({
	repoPath: trustedDirectoryPathSchema,
	branch: string().min(1).max(1024),
	mode: reviewModeSchema,
	baseRef: string().min(1).max(1024).nullable(),
	resolvedBaseRef: string().min(1).max(1024).nullable(),
	head: string().regex(/^[a-f\d]{40,64}$/),
	comparisonRevision: string().regex(/^[a-f\d]{64}$/),
	file: reviewComparisonFileSchema,
	revision: string().regex(/^[a-f\d]{64}$/),
	patch: string().max(MAX_REVIEW_DIFF_CHARS)
}).strict();
var reviewCommentStatusSchema = _enum([
	"draft",
	"sent",
	"resolved"
]);
var reviewMessageAuthorSchema = _enum(["user", "assistant"]);
var reviewMessageBodySchema = string().trim().min(1).max(1e4);
var reviewMessageSchema = object$1({
	id: uuid$2(),
	threadId: uuid$2(),
	authorKind: reviewMessageAuthorSchema,
	authorLabel: string().trim().min(1).max(200).nullable(),
	modelProvider: string().trim().min(1).max(200).nullable(),
	modelId: string().trim().min(1).max(500).nullable(),
	body: reviewMessageBodySchema,
	createdAt: number().int().nonnegative(),
	updatedAt: number().int().nonnegative()
}).strict();
var reviewCommentFields = {
	id: uuid$2(),
	sessionId: string().min(1).max(256).nullable(),
	repoPath: trustedDirectoryPathSchema,
	branch: string().min(1).max(1024),
	filePath: string().min(1).max(4096),
	side: _enum(["old", "new"]),
	lineStart: number().int().positive(),
	lineEnd: number().int().positive(),
	quote: string().max(1e5),
	body: reviewMessageBodySchema,
	messages: array(reviewMessageSchema).min(1).max(500),
	status: reviewCommentStatusSchema,
	snapshotRevision: string().regex(/^[a-f\d]{64}$/),
	createdAt: number().int().nonnegative(),
	updatedAt: number().int().nonnegative()
};
object$1(reviewCommentFields).strict().refine((comment) => comment.lineEnd >= comment.lineStart, {
	path: ["lineEnd"],
	message: "The ending line must not precede the starting line"
}).refine((comment) => comment.messages[0]?.body === comment.body, {
	path: ["body"],
	message: "The discussion body must match its opening message"
});
object$1({
	repoPath: trustedDirectoryPathSchema,
	branch: reviewCommentFields.branch
}).strict();
object$1({
	repoPath: reviewCommentFields.repoPath,
	branch: reviewCommentFields.branch,
	filePath: reviewCommentFields.filePath,
	side: reviewCommentFields.side,
	lineStart: reviewCommentFields.lineStart,
	lineEnd: reviewCommentFields.lineEnd,
	quote: reviewCommentFields.quote,
	body: reviewCommentFields.body,
	snapshotRevision: reviewCommentFields.snapshotRevision
}).strict().refine((comment) => comment.lineEnd >= comment.lineStart, {
	path: ["lineEnd"],
	message: "The ending line must not precede the starting line"
});
object$1({ body: reviewMessageBodySchema }).strict();
object$1({
	body: string().trim().min(1).max(1e4).optional(),
	status: reviewCommentStatusSchema.optional()
}).strict().refine((value) => value.body !== void 0 || value.status !== void 0, { message: "At least one review comment field is required" });
object$1({
	ids: array(uuid$2()).min(1).max(200),
	status: reviewCommentStatusSchema
}).strict();
object$1({
	repoPath: reviewCommentFields.repoPath,
	branch: reviewCommentFields.branch,
	ids: array(uuid$2()).min(1).max(200)
}).strict();
object$1({
	id: uuid$2(),
	databasePath: trustedDirectoryPathSchema,
	threadIds: array(uuid$2()).min(1).max(200),
	createdAt: number().int().nonnegative()
}).strict();
object$1({
	repoPath: reviewCommentFields.repoPath,
	branch: reviewCommentFields.branch,
	ids: array(uuid$2()).min(1).max(200)
}).strict();
object$1({ artifactPath: trustedDirectoryPathSchema }).strict();
var pluginIdSchema = string().min(1).max(120);
var pluginPreferenceSchema = _enum([
	"automatic",
	"enabled",
	"disabled"
]);
var pluginConfigurationMetadata = {
	title: string().min(1).max(120),
	description: string().min(1).max(500)
};
var pluginConfigurationPropertySchema = discriminatedUnion("type", [
	object$1({
		...pluginConfigurationMetadata,
		type: literal("string"),
		default: string().max(1e3),
		format: _enum(["model-ref", "secret-ref"]).optional(),
		credentialEndpoint: credentialEndpointSchema.optional(),
		credentialEndpointSetting: string().min(1).max(120).optional(),
		credentialTargets: credentialTargetsSchema.optional(),
		/** Suggestions only, never an access grant. Omitted means all names/tags. */
		keyHints: credentialKeyHintsSchema.optional(),
		modelIdProperty: string().min(1).max(120).optional(),
		thinkingProperty: string().min(1).max(120).optional(),
		minLength: number().int().nonnegative().optional(),
		maxLength: number().int().positive().max(1e3).optional(),
		enum: array(string().max(1e3)).min(1).max(100).optional(),
		/** Presentation and passive host-environment availability, never credential values. */
		enumOptions: record(string().max(1e3), object$1({
			label: string().min(1).max(120),
			requiresEnv: array(string().regex(/^[A-Z][A-Z0-9_]{0,119}$/u)).min(1).max(20).optional(),
			credentialSetting: string().min(1).max(120).optional(),
			/** This choice can ask the human for a Vault key instead of requiring launch-time env. */
			requestCredential: boolean().optional(),
			disabledReason: string().min(1).max(500).optional(),
			autoFrom: array(string().max(1e3)).min(1).max(100).optional()
		}).strict()).optional()
	}).strict(),
	object$1({
		...pluginConfigurationMetadata,
		type: literal("boolean"),
		default: boolean()
	}).strict(),
	object$1({
		...pluginConfigurationMetadata,
		type: literal("integer"),
		default: number().int(),
		minimum: number().finite().optional(),
		maximum: number().finite().optional(),
		multipleOf: number().positive().optional()
	}).strict(),
	object$1({
		...pluginConfigurationMetadata,
		type: literal("number"),
		default: number().finite(),
		minimum: number().finite().optional(),
		maximum: number().finite().optional(),
		multipleOf: number().positive().optional()
	}).strict()
]);
/** Values a model-ref's `thinkingProperty` may offer; `inherit` uses the chat's effort. */
var PLUGIN_THINKING_VALUES = /* @__PURE__ */ new Set([
	"inherit",
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max"
]);
var pluginConfigurationSchema = object$1({
	type: literal("object"),
	properties: record(string().min(1).max(120), pluginConfigurationPropertySchema),
	required: array(string().min(1).max(120)).max(100).default([]),
	additionalProperties: literal(false)
}).strict().superRefine((schema, context) => {
	for (const [settingId, property] of Object.entries(schema.properties)) {
		if (property.type !== "string") continue;
		const endpoint = property.credentialEndpoint;
		const endpointSetting = property.credentialEndpointSetting;
		const targets = property.credentialTargets;
		if (property.format === "secret-ref") {
			if (property.default !== "" || [
				endpoint,
				endpointSetting,
				targets
			].filter((value) => value !== void 0).length !== 1 || property.enum !== void 0) context.addIssue({
				code: "custom",
				path: ["properties", settingId],
				message: "Credential fields must default to empty, have no enum and declare exactly one destination strategy."
			});
			if (endpointSetting !== void 0) {
				const target = schema.properties[endpointSetting];
				if (target?.type !== "string" || target.format !== void 0 || endpointSetting === settingId) context.addIssue({
					code: "custom",
					path: ["properties", settingId],
					message: "The credential destination must name a different plain string setting."
				});
			}
			if (targets) {
				const selector = schema.properties[targets.setting];
				if (targets.setting === settingId || selector?.type !== "string" || selector.format !== void 0 || !selector.enum) context.addIssue({
					code: "custom",
					path: [
						"properties",
						settingId,
						"credentialTargets"
					],
					message: "Credential target selection requires a different plain string enum."
				});
				for (const [choice, target] of Object.entries(targets.cases)) {
					if (selector?.type !== "string" || !selector.enum?.includes(choice)) context.addIssue({
						code: "custom",
						path: [
							"properties",
							settingId,
							"credentialTargets",
							"cases",
							choice
						],
						message: "Credential target choices must belong to the selector enum."
					});
					if ("endpointSetting" in target) {
						const destination = schema.properties[target.endpointSetting];
						if (target.endpointSetting === settingId || destination?.type !== "string" || destination.format !== void 0) context.addIssue({
							code: "custom",
							path: [
								"properties",
								settingId,
								"credentialTargets",
								"cases",
								choice
							],
							message: "A credential destination must name a different plain string setting."
						});
					}
				}
			}
		} else if (endpoint !== void 0 || endpointSetting !== void 0 || targets !== void 0 || property.keyHints !== void 0) context.addIssue({
			code: "custom",
			path: ["properties", settingId],
			message: "Credential destinations and keyHints require format secret-ref."
		});
	}
	for (const [settingId, property] of Object.entries(schema.properties)) {
		if (property.type !== "string" || !property.enumOptions) continue;
		for (const [option, metadata] of Object.entries(property.enumOptions)) {
			if (metadata.requestCredential && metadata.credentialSetting === void 0) context.addIssue({
				code: "custom",
				path: [
					"properties",
					settingId,
					"enumOptions",
					option
				],
				message: "Requesting a credential requires a declared credential setting."
			});
			if (metadata.credentialSetting !== void 0) {
				const credential = schema.properties[metadata.credentialSetting];
				if (credential?.type !== "string" || credential.format !== "secret-ref") context.addIssue({
					code: "custom",
					path: [
						"properties",
						settingId,
						"enumOptions",
						option,
						"credentialSetting"
					],
					message: "credentialSetting must refer to a secret-ref setting."
				});
				else if (metadata.requestCredential && credential.credentialTargets?.setting === settingId && !Object.hasOwn(credential.credentialTargets.cases, option)) context.addIssue({
					code: "custom",
					path: [
						"properties",
						settingId,
						"enumOptions",
						option
					],
					message: "A requestable credential choice must declare its destination case."
				});
			}
			if (property.format !== void 0 || !property.enum?.includes(option) || metadata.autoFrom && (metadata.requiresEnv || metadata.credentialSetting || metadata.requestCredential || metadata.disabledReason || metadata.autoFrom.some((candidate) => candidate === option || !property.enum?.includes(candidate) || !(property.enumOptions?.[candidate]?.requiresEnv || property.enumOptions?.[candidate]?.credentialSetting)))) context.addIssue({
				code: "custom",
				path: [
					"properties",
					settingId,
					"enumOptions",
					option
				],
				message: "Enum metadata requires a plain string enum and listed choices; automatic choices must refer to credential-gated choices"
			});
		}
	}
	const claimedModelIdProperties = /* @__PURE__ */ new Set();
	for (const [settingId, property] of Object.entries(schema.properties)) {
		if (property.type !== "string" || property.modelIdProperty === void 0) continue;
		if (property.format !== "model-ref") context.addIssue({
			code: "custom",
			path: [
				"properties",
				settingId,
				"modelIdProperty"
			],
			message: "modelIdProperty requires format model-ref"
		});
		const modelIdProperty = schema.properties[property.modelIdProperty];
		if (property.modelIdProperty === settingId || modelIdProperty?.type !== "string" || modelIdProperty.format !== void 0) context.addIssue({
			code: "custom",
			path: [
				"properties",
				settingId,
				"modelIdProperty"
			],
			message: "modelIdProperty must refer to a different plain string setting"
		});
		if (claimedModelIdProperties.has(property.modelIdProperty)) context.addIssue({
			code: "custom",
			path: [
				"properties",
				settingId,
				"modelIdProperty"
			],
			message: "A model ID setting can belong to only one model-ref setting"
		});
		claimedModelIdProperties.add(property.modelIdProperty);
	}
	const claimedThinkingProperties = /* @__PURE__ */ new Set();
	for (const [settingId, property] of Object.entries(schema.properties)) {
		if (property.type !== "string" || property.thinkingProperty === void 0) continue;
		const path = [
			"properties",
			settingId,
			"thinkingProperty"
		];
		if (property.format !== "model-ref") context.addIssue({
			code: "custom",
			path,
			message: "thinkingProperty requires format model-ref"
		});
		const thinking = schema.properties[property.thinkingProperty];
		if (property.thinkingProperty === settingId || property.thinkingProperty === property.modelIdProperty || thinking?.type !== "string" || thinking.format !== void 0 || !thinking.enum?.every((value) => PLUGIN_THINKING_VALUES.has(value))) context.addIssue({
			code: "custom",
			path,
			message: "thinkingProperty must refer to a different string setting whose enum lists inherit or thinking levels"
		});
		if (claimedThinkingProperties.has(property.thinkingProperty)) context.addIssue({
			code: "custom",
			path,
			message: "A thinking setting can belong to only one model-ref setting"
		});
		claimedThinkingProperties.add(property.thinkingProperty);
	}
});
var pluginConfigurationValueSchema = union([
	string().max(1e3),
	number().finite(),
	boolean()
]);
var pluginStateSchema = object$1({
	id: pluginIdSchema,
	name: string().min(1).max(120),
	description: string().min(1).max(500),
	category: string().min(1).max(80),
	/** Where the plugin comes from, used as a Settings filter: Core, Optional, a collection's name, or Built by you. */
	source: string().min(1).max(120),
	activation: _enum([
		"core",
		"automatic",
		"disabled"
	]),
	preference: pluginPreferenceSchema,
	status: _enum([
		"available",
		"installing",
		"enabled",
		"disabled",
		"unavailable"
	]),
	installed: boolean(),
	enabled: boolean(),
	canDisable: boolean(),
	configurationSchema: pluginConfigurationSchema.optional(),
	/** Non-secret consistency tokens; not grants and never entry identities or values. */
	credentialConsumers: record(string().min(1).max(120), credentialConsumerContextSchema).optional(),
	configurationAvailability: record(string().min(1).max(120), record(string().max(1e3), object$1({
		available: boolean(),
		message: string().min(1).max(500)
	}).strict())).optional(),
	configuration: record(string().min(1).max(120), pluginConfigurationValueSchema).default({}),
	condition: object$1({
		met: boolean(),
		message: string().min(1).max(500)
	}).strict().optional(),
	message: string().max(1e3).optional(),
	/** The plugin has a stylesheet that restyles Promi's main window while it is on. */
	restyles: literal(true).optional()
}).strict();
object$1({
	preference: pluginPreferenceSchema.optional(),
	configuration: record(string().min(1).max(120), pluginConfigurationValueSchema).optional(),
	/** Explicit human selection proof; a stored reference alone is not an approval. */
	credentialSelections: record(string().min(1).max(120), vaultCredentialApprovalSchema).optional()
}).strict().superRefine((update, context) => {
	for (const [field, selection] of Object.entries(update.credentialSelections ?? {})) if (update.configuration?.[field] !== selection.reference) context.addIssue({
		code: "custom",
		path: ["credentialSelections", field],
		message: "A credential selection must match its configuration reference."
	});
}).refine((update) => update.preference !== void 0 || Object.keys(update.configuration ?? {}).length > 0, "At least one plugin field is required");
discriminatedUnion("action", [
	object$1({ action: literal("inspect") }).strict(),
	object$1({
		action: literal("prepare"),
		source: string().min(1).max(4096)
	}).strict(),
	object$1({
		action: literal("activate"),
		plugin: string().min(1).max(128),
		/** Run a copy older than the plugin's data after the user confirmed that risk. */
		acceptDataDowngrade: boolean().optional()
	}).strict(),
	object$1({
		action: literal("rollback"),
		plugin: string().min(1).max(128),
		acceptDataDowngrade: boolean().optional()
	}).strict(),
	object$1({
		action: literal("remove"),
		plugin: string().min(1).max(128)
	}).strict(),
	object$1({
		action: literal("restore"),
		plugin: string().min(1).max(128),
		acceptDataDowngrade: boolean().optional()
	}).strict()
]);
var managedPluginCopySchema = object$1({
	id: string(),
	preparedAt: string(),
	source: string(),
	version: string().optional(),
	dataVersion: number().int().min(1).optional(),
	/** The copy restyles Promi's main window. */
	stylesheet: literal(true).optional()
}).strict();
object$1({ plugins: array(object$1({
	plugin: string(),
	/** Whether Promi loads the current copy; false after Remove. */
	enabled: boolean(),
	current: managedPluginCopySchema.optional(),
	previous: managedPluginCopySchema.optional(),
	/** Checked and waiting for approval. */
	pending: managedPluginCopySchema.optional(),
	data: object$1({
		version: number().int().min(1),
		copy: string(),
		pluginVersion: string().optional()
	}).strict().optional()
}).strict()) }).strict();
/** A UI contribution of an enabled plugin (plugin host API 2). */
var pluginContributionBase = {
	plugin: string().min(1).max(128),
	id: string().min(1).max(64),
	title: string().min(1).max(60),
	/** Digest of the entry document; a new value means clients must remount the view. */
	generation: string().regex(/^[a-f\d]{16}$/)
};
object$1({ contributions: array(discriminatedUnion("kind", [
	object$1({
		...pluginContributionBase,
		kind: literal("fileViewer"),
		fileSuffixes: array(string().min(2).max(33)).min(1).max(20)
	}).strict(),
	object$1({
		...pluginContributionBase,
		kind: literal("threadPanel"),
		/** Relative to the chat's folder. */
		file: string().min(1).max(255),
		/** Tools whose transcript entries offer to open this panel. */
		tools: array(string().min(1).max(128)).max(32)
	}).strict(),
	object$1({
		...pluginContributionBase,
		kind: literal("sidebarEntry"),
		/** Relative to Main Chat's folder; the page opens in Main Chat's canvas. */
		file: string().min(1).max(255)
	}).strict()
])) }).strict();
object$1({
	plugin: string().min(1).max(128),
	id: string().min(1).max(64),
	html: string().max(1048576),
	generation: string().regex(/^[a-f\d]{16}$/)
}).strict();
object$1({ stylesheets: array(object$1({
	plugin: string().min(1).max(128),
	/** Digest of the CSS; a new value means clients must reload it. */
	generation: string().regex(/^[a-f\d]{16}$/)
}).strict()) }).strict();
object$1({
	plugin: string().min(1).max(128),
	css: string().max(262144),
	generation: string().regex(/^[a-f\d]{16}$/)
}).strict();
var composerActionInputKindSchema = _enum([
	"none",
	"audio",
	"file",
	"image",
	"selection"
]);
var composerActionResultKindSchema = _enum([
	"insert",
	"replace",
	"send"
]);
object$1({ actions: array(object$1({
	plugin: string().min(1).max(128),
	id: string().min(1).max(64),
	label: string().min(1).max(40),
	description: string().min(1).max(200).optional(),
	icon: string().min(1).max(40).optional(),
	input: composerActionInputKindSchema,
	result: composerActionResultKindSchema,
	/** File and image actions: accepted types, as in an `<input accept>` list. */
	accept: array(string().min(1).max(100)).min(1).max(50).optional(),
	/** Audio actions: ISO 639-1 codes the tool understands; absent means it does not say. */
	languages: array(string().regex(/^[a-z]{2}$/)).min(1).max(100).optional(),
	pluginName: string().min(1).max(200),
	sendAllowed: boolean()
}).strict()).max(200) }).strict();
/** The WAV header plus the longest recording, with room for extra chunks. */
var MAX_DICTATION_BYTES = 9604140;
/** The largest file or image a composer action accepts. */
var MAX_COMPOSER_ACTION_FILE_BYTES = 20971520;
var MAX_COMPOSER_DRAFT_CHARS = 2e5;
Math.ceil(Math.max(MAX_DICTATION_BYTES, MAX_COMPOSER_ACTION_FILE_BYTES) * 4 / 3) + MAX_COMPOSER_DRAFT_CHARS * 4 + 65536;
/** The message box when the action ran: its text and selection (equal ends mean a caret). */
var composerDraftSchema = object$1({
	text: string().max(MAX_COMPOSER_DRAFT_CHARS),
	selectionStart: number().int().nonnegative(),
	selectionEnd: number().int().nonnegative()
}).strict().refine((draft) => draft.selectionStart <= draft.selectionEnd && draft.selectionEnd <= draft.text.length, "Invalid selection");
var base64Schema = (max) => string().max(Math.ceil(max * 4 / 3) + 4).regex(/^[A-Za-z0-9+/]*={0,2}$/u);
var pickedFileSchema = {
	name: string().min(1).max(255),
	mimeType: string().max(255),
	data: base64Schema(MAX_COMPOSER_ACTION_FILE_BYTES)
};
object$1({
	draft: composerDraftSchema,
	input: discriminatedUnion("kind", [
		object$1({ kind: literal("none") }).strict(),
		object$1({
			kind: literal("selection"),
			text: string().min(1).max(MAX_COMPOSER_DRAFT_CHARS)
		}).strict(),
		object$1({
			kind: literal("audio"),
			data: base64Schema(MAX_DICTATION_BYTES)
		}).strict(),
		object$1({
			kind: literal("file"),
			...pickedFileSchema
		}).strict(),
		object$1({
			kind: literal("image"),
			...pickedFileSchema
		}).strict()
	]),
	voice: literal(true).optional()
}).strict();
discriminatedUnion("status", [object$1({
	status: literal("done"),
	text: string().max(MAX_COMPOSER_DRAFT_CHARS),
	result: composerActionResultKindSchema
}).strict(), object$1({ status: literal("silent") }).strict()]);
/**
* A voice an enabled plugin offers for voice mode. Promi sends it one sentence at a time and plays
* the audio its tool returns; clients never learn the tool.
*/
/** First-use choice for an off-by-default speech output, saved through ordinary plugin settings. */
var speechOutputSetupSchema = object$1({
	title: string().min(1).max(120),
	description: string().min(1).max(1e3),
	confirmLabel: string().min(1).max(40),
	setting: string().min(1).max(120),
	settingTitle: string().min(1).max(120)
}).strict();
object$1({ outputs: array(object$1({
	plugin: string().min(1).max(128),
	id: string().min(1).max(64),
	label: string().min(1).max(40),
	description: string().min(1).max(200).optional(),
	pluginName: string().min(1).max(200),
	/** An offer, not a usable voice. Never synthesize until the setting is explicitly enabled. */
	setup: speechOutputSetupSchema.optional()
}).strict()).max(50) }).strict();
object$1({ text: string().max(1e3) }).strict();
object$1({ on: boolean() }).strict();
object$1({
	path: string().min(1).max(4096),
	exists: boolean()
}).strict();
var skillStateSchema = object$1({
	id: string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64),
	name: string().min(1).max(64),
	title: string().min(1).max(120),
	description: string().min(1).max(1024),
	enabled: boolean(),
	core: boolean(),
	source: _enum([
		"built-in",
		"installed",
		"shared",
		"package"
	])
}).strict();
object$1({ enabled: boolean() }).strict();
var modelIdSchema = string().min(1).max(400);
var modelThinkingLevelSchema = _enum([
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max"
]);
var modelProviderOAuthStateSchema = discriminatedUnion("status", [
	object$1({
		status: literal("starting"),
		message: string().min(1).max(500).optional()
	}).strict(),
	object$1({
		status: literal("awaiting_user"),
		authorizationUrl: url(),
		instructions: string().min(1).max(1e3).optional(),
		userCode: string().min(1).max(200).optional(),
		acceptsCode: boolean()
	}).strict(),
	object$1({
		status: literal("failed"),
		message: string().min(1).max(1e3)
	}).strict()
]);
object$1({ code: string().trim().min(1).max(8192) }).strict();
object$1({ provider: string().min(1).max(120).optional() }).strict();
object$1({
	aborted: boolean(),
	providers: array(object$1({
		id: string().min(1).max(120),
		name: string().min(1).max(120),
		status: _enum([
			"refreshed",
			"failed",
			"skipped"
		]),
		message: string().min(1).max(300).optional()
	}).strict())
}).strict();
object$1({ modelId: modelIdSchema }).strict();
var modelProviderStateSchema = object$1({
	id: string().min(1).max(120),
	name: string().min(1).max(120),
	enabled: boolean(),
	configured: boolean(),
	selectedModelId: modelIdSchema.optional(),
	credentialSource: string().min(1).max(120).optional(),
	privateCredential: privateCredentialSlotStateSchema.optional(),
	supportsApiKey: boolean(),
	supportsOAuth: boolean().optional(),
	usesOAuth: boolean().optional(),
	oauthNotice: string().min(1).max(1e3).optional(),
	oauth: modelProviderOAuthStateSchema.optional(),
	pluginId: string().min(1).max(120).optional(),
	models: array(object$1({
		id: modelIdSchema,
		name: string().min(1).max(300),
		enabled: boolean(),
		available: boolean(),
		reasoning: boolean(),
		supportedThinkingLevels: array(modelThinkingLevelSchema).min(1).optional(),
		contextWindow: number().int().positive()
	}).strict())
}).strict();
object$1({
	enabled: boolean().optional(),
	apiKey: string().trim().min(1).max(8192).refine((value) => !vaultReferenceSchema.safeParse(value).success, "Select this reference in the Vault credential field instead of entering it as a literal API key.").optional(),
	privateCredential: privateCredentialSelectionUpdateSchema.optional(),
	oauth: literal(true).optional(),
	removeCredential: literal(true).optional(),
	models: record(modelIdSchema, boolean()).optional()
}).strict().refine((update) => update.enabled !== void 0 || update.apiKey !== void 0 || update.privateCredential !== void 0 || update.oauth === true || update.removeCredential === true || Object.keys(update.models ?? {}).length > 0, "At least one model provider field is required").refine((update) => !(update.apiKey !== void 0 && update.removeCredential), "A credential cannot be added and removed together").refine((update) => update.privateCredential === void 0 || update.apiKey === void 0 && !update.oauth && !update.removeCredential, "Choose one credential mode at a time.").refine((update) => !update.privateCredential?.recoverBlocked, "Connection recovery is available only for an MCP connection credential.");
var coreStateSectionSchema = _enum([
	"bootstrap",
	"chats",
	"settings",
	"models",
	"activity",
	"automations"
]);
/** A hand-editable settings file Promi will neither use nor overwrite until it is fixed or reset. */
var unreadableSettingsFileSchema = object$1({
	file: _enum(["config", "trusted-directories"]),
	path: string().min(1).max(4096),
	message: string().max(1e3)
}).strict();
var coreBootstrapStateSchema = object$1({
	profileRoot: string(),
	/** The permanent Main Chat, opened as Ask Promi. */
	mainChat: object$1({ sessionId: string() }).strict(),
	diagnostics: array(diagnosticSchema),
	unreadableSettingsFiles: array(unreadableSettingsFileSchema).max(2).default([]),
	projects: array(projectSchema).default([]),
	projectThreads: array(projectThreadSchema).default([])
}).strict();
var coreChatStateSchema = object$1({
	tags: array(chatTagDefinitionSchema).default([]),
	chats: array(chatMetadataSchema).default([]),
	workingSessionIds: array(string().min(1).max(256)).default([])
}).strict();
var coreSettingsStateSchema = object$1({
	filesystem: filesystemAccessSchema,
	config: productConfigStateSchema,
	plugins: array(pluginStateSchema).default([]),
	pluginMode: literal("disabled").optional(),
	skills: array(skillStateSchema).default([]),
	security: securitySettingsStateSchema.default(() => securitySettingsState(EMPTY_TOOL_POLICY_STATE))
}).strict();
var coreModelStateSchema = object$1({ modelProviders: array(modelProviderStateSchema).default([]) }).strict();
var coreActivityStateSchema = object$1({
	interactions: array(appInteractionSchema).default([]),
	extensionUi: object$1({
		notifications: array(extensionUiNotificationSchema).default([]),
		statuses: array(extensionUiStatusSchema).default([]),
		widgets: array(extensionUiWidgetSchema).default([])
	}).default({
		notifications: [],
		statuses: [],
		widgets: []
	}),
	operations: array(interruptibleOperationSchema).default([]),
	deferredWaits: record(string().min(1).max(256), deferredWaitSummarySchema).default({}),
	contextUsage: record(string().min(1).max(256), sessionContextUsageSchema).default({}),
	/** Committed total inference usage, including native after-run maintenance.
	* Not model context occupancy; never sum it again into pi.usage. */
	inferenceUsage: record(string().min(1).max(256), object$1({
		tokens: number().finite().nonnegative(),
		costUsd: number().finite().nonnegative()
	}).strict()).default({}),
	conversationMarkers: record(string().min(1).max(256), array(conversationMarkerSchema)).default({}),
	notices: array(transientNoticeSchema).default([]),
	canvasPresentations: array(canvasPresentationSchema).max(100).default([])
}).strict();
var coreAutomationStateSchema = object$1({
	automations: array(automationSchema).max(500).default([]),
	runs: array(automationRunSchema).max(500).default([])
}).strict();
object$1({ version: number().int().positive() }).strict();
object$1({
	error: string(),
	code: literal("refresh_required"),
	contract: number().int().positive()
}).strict();
object$1({
	bootstrap: number().int().nonnegative(),
	chats: number().int().nonnegative(),
	settings: number().int().nonnegative(),
	models: number().int().nonnegative(),
	activity: number().int().nonnegative(),
	automations: number().int().nonnegative()
}).strict();
object$1({
	section: coreStateSectionSchema,
	revision: number().int().nonnegative()
}).strict();
discriminatedUnion("section", [
	object$1({
		section: literal("bootstrap"),
		revision: number().int().nonnegative(),
		state: coreBootstrapStateSchema
	}).strict(),
	object$1({
		section: literal("chats"),
		revision: number().int().nonnegative(),
		state: coreChatStateSchema
	}).strict(),
	object$1({
		section: literal("settings"),
		revision: number().int().nonnegative(),
		state: coreSettingsStateSchema
	}).strict(),
	object$1({
		section: literal("models"),
		revision: number().int().nonnegative(),
		state: coreModelStateSchema
	}).strict(),
	object$1({
		section: literal("activity"),
		revision: number().int().nonnegative(),
		state: coreActivityStateSchema
	}).strict(),
	object$1({
		section: literal("automations"),
		revision: number().int().nonnegative(),
		state: coreAutomationStateSchema
	}).strict()
]);
object$1({
	...coreBootstrapStateSchema.shape,
	...coreChatStateSchema.shape,
	...coreSettingsStateSchema.shape,
	...coreModelStateSchema.shape,
	...coreActivityStateSchema.shape,
	...coreAutomationStateSchema.shape
}).strict();
object$1({
	generation: uuid$2().optional(),
	serverId: uuid$2(),
	httpOrigin: string().url(),
	webSocketUrl: string().url(),
	token: string().min(32)
});
// ../protocol/src/plugin-pages.ts
/** Supported page capabilities, never arbitrary iframe/CSP strings. Network and app-origin access stay denied. */
var pluginPageCapabilitySchema = _enum([
	"scripts",
	"file.read",
	"file.save",
	"downloads",
	"tools.call"
]);
/** A tool name a page may call; the same shape Pi accepts for registered tools. */
var pluginPageToolNameSchema = string().min(1).max(128).regex(/^[A-Za-z_][A-Za-z0-9_.:-]*$/);
var pluginPagePermissionsSchema = object$1({
	capabilities: array(pluginPageCapabilitySchema).max(5).refine((items) => new Set(items).size === items.length, "Duplicate capability").refine((items) => !items.includes("file.save") || items.includes("file.read"), "file.save requires file.read").refine((items) => !items.includes("tools.call") || items.includes("scripts"), "tools.call requires scripts"),
	/** Optional limit for `tools.call`. Omitted means every tool this chat can use. */
	tools: array(pluginPageToolNameSchema).min(1).max(64).refine((items) => new Set(items).size === items.length, "Duplicate tool").optional(),
	reason: string().min(1).max(500)
}).strict().refine((value) => value.tools === void 0 || value.capabilities.includes("tools.call"), "tools requires the tools.call capability");
var pluginPagePermissionSchema = object$1({
	plugin: string().min(1).max(128),
	id: string().min(1).max(64),
	title: string().min(1).max(60),
	source: string().min(1).max(4096),
	fingerprint: string().regex(/^[a-f\d]{64}$/),
	permissions: pluginPagePermissionsSchema,
	remembered: boolean(),
	revocation: number().int().nonnegative()
}).strict();
object$1({ approvals: array(pluginPagePermissionSchema.omit({
	remembered: true,
	revocation: true
}).extend({ approvedAt: string().datetime() })).max(256) }).strict();
object$1({
	fingerprint: pluginPagePermissionSchema.shape.fingerprint,
	/** Omitted only when using an existing remembered approval. */
	decision: _enum(["once", "remember"]).optional(),
	/** File viewers use the human-selected path. Panels resolve their own fixed binding. */
	path: string().min(1).max(4096).optional()
}).strict();
var pluginPageAccessSchema = object$1({ accessToken: object$1({
	path: string().regex(/^\/app\/sessions\/[^/]+\/plugin-pages\/[A-Za-z0-9_-]{43}$/),
	accessToken: string().regex(/^[A-Za-z0-9_-]{43}$/),
	revocation: number().int().nonnegative(),
	capabilities: array(pluginPageCapabilitySchema).max(5),
	fingerprint: pluginPagePermissionSchema.shape.fingerprint
}).strict().shape.accessToken }).strict();
pluginPageAccessSchema.extend({
	content: string().max(1048576),
	revision: string().regex(/^[a-f\d]{64}$/)
});
var pluginPageToolCallSchema = object$1({
	name: pluginPageToolNameSchema,
	arguments: record(string(), unknown()).default({})
}).strict();
pluginPageAccessSchema.extend({ calls: array(pluginPageToolCallSchema).min(1).max(16) });
object$1({ results: array(object$1({
	name: pluginPageToolNameSchema,
	isError: boolean(),
	/** The tool's text content joined with newlines; images are omitted. */
	text: string(),
	truncated: boolean(),
	structuredContent: unknown().optional()
}).strict()).max(16) }).strict();
union([canvasTextFileContentSchema, object$1({
	absent: literal(true),
	path: string(),
	name: string()
}).strict()]);
// src/vault/codec.ts
var replySchema = discriminatedUnion("ok", [object$1({
	id: number().int().positive(),
	ok: literal(true),
	value: string().max(16777216)
}).strict(), object$1({
	id: number().int().positive(),
	ok: literal(false)
}).strict()]);
var WORKER_FILE = "./crypto-worker.mjs";
/** All age operations (including scrypt) execute outside the chat event loop. */
var WorkerVaultCodec = class {
	workerUrl;
	worker;
	pending = /* @__PURE__ */ new Map();
	serial = 0;
	closed = false;
	constructor(workerUrl = new URL(WORKER_FILE, import.meta.url)) {
		this.workerUrl = workerUrl;
	}
	start() {
		if (this.closed) throw new VaultError("CLOSED");
		if (!this.worker) {
			const worker = new Worker(this.workerUrl, { execArgv: [] });
			this.worker = worker;
			worker.on("message", (message) => {
				const parsed = replySchema.safeParse(message);
				if (!parsed.success) {
					this.fail();
					return;
				}
				const pending = this.pending.get(parsed.data.id);
				if (!pending) {
					this.fail();
					return;
				}
				clearTimeout(pending.timer);
				this.pending.delete(parsed.data.id);
				if (parsed.data.ok) pending.resolve(parsed.data.value);
				else pending.reject(new VaultError("CRYPTO"));
			});
			worker.on("error", () => this.fail());
			worker.on("exit", () => this.fail());
		}
		return this.worker;
	}
	fail() {
		this.closed = true;
		const worker = this.worker;
		this.worker = void 0;
		if (worker) worker.terminate().catch(() => void 0);
		for (const pending of this.pending.values()) {
			clearTimeout(pending.timer);
			pending.reject(new VaultError("CRYPTO"));
		}
		this.pending.clear();
	}
	run(request) {
		if (this.closed) return Promise.reject(new VaultError("CLOSED"));
		if (this.pending.size >= 8) return Promise.reject(new VaultError("LIMIT_EXCEEDED"));
		return new Promise((resolve, reject) => {
			try {
				const worker = this.start();
				const id = ++this.serial;
				const timer = setTimeout(() => this.fail(), 12e4);
				timer.unref();
				this.pending.set(id, {
					resolve,
					reject,
					timer
				});
				worker.postMessage({
					id,
					request
				});
			} catch {
				this.fail();
				reject(new VaultError("CRYPTO"));
			}
		});
	}
	generateIdentity() {
		return this.run({ op: "generate" });
	}
	sealWithIdentity(identity, text) {
		return this.run({
			op: "sealIdentity",
			identity,
			text
		});
	}
	openWithIdentity(identity, text) {
		return this.run({
			op: "openIdentity",
			identity,
			text
		});
	}
	sealWithPassword(password, text) {
		return this.run({
			op: "sealPassword",
			password,
			text
		});
	}
	openWithPassword(password, text) {
		return this.run({
			op: "openPassword",
			password,
			text
		});
	}
	async validateHardwareCapsule(text) {
		await this.run({
			op: "hardware",
			text
		});
	}
	close() {
		this.fail();
	}
};
function missing(error) {
	return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
function directories(path) {
	if (typeof constants.O_NOFOLLOW !== "number" || typeof constants.O_DIRECTORY !== "number") throw new VaultError("UNSAFE_PATH");
	if (!isAbsolute(path) || normalize(path) !== path) throw new VaultError("UNSAFE_PATH");
	const root = parse(path).root;
	const result = [root];
	let current = root;
	for (const part of relative(root, dirname(path)).split(sep).filter(Boolean)) {
		current = join(current, part);
		result.push(current);
	}
	return result;
}
function validLeaf(stat) {
	if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 63) !== 0 || process.getuid && stat.uid !== process.getuid()) throw new VaultError("UNSAFE_PATH");
}
/** Callers provide an already-created private directory; we never chmod an unrelated path. */
async function checkPath(path) {
	const dirs = directories(path);
	for (const dir of dirs) {
		const stat = await lstat(dir);
		if (!stat.isDirectory() || stat.isSymbolicLink()) throw new VaultError("UNSAFE_PATH");
		if (dir === dirname(path) && ((stat.mode & 63) !== 0 || process.getuid && stat.uid !== process.getuid())) throw new VaultError("UNSAFE_PATH");
	}
}
function checkPathSync(path) {
	for (const dir of directories(path)) {
		const stat = lstatSync(dir);
		if (!stat.isDirectory() || stat.isSymbolicLink()) throw new VaultError("UNSAFE_PATH");
		if (dir === dirname(path) && ((stat.mode & 63) !== 0 || process.getuid && stat.uid !== process.getuid())) throw new VaultError("UNSAFE_PATH");
	}
	try {
		validLeaf(lstatSync(path));
	} catch (error) {
		if (!missing(error)) throw error;
	}
}
async function readPrivateFile(path) {
	try {
		await checkPath(path);
		let before;
		try {
			before = await lstat(path);
		} catch (error) {
			if (missing(error)) return void 0;
			throw error;
		}
		validLeaf(before);
		const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const stat = await file.stat();
			validLeaf(stat);
			if (stat.ino !== before.ino || stat.dev !== before.dev) throw new VaultError("UNSAFE_PATH");
			if (stat.size > 16777216) throw new VaultError("LIMIT_EXCEEDED");
			const bytes = Buffer.alloc(stat.size + 1);
			let offset = 0;
			while (offset < bytes.length) {
				const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
				if (bytesRead === 0) break;
				offset += bytesRead;
			}
			if (offset !== stat.size) throw new VaultError("CORRUPT");
			return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset));
		} finally {
			await file.close();
		}
	} catch (error) {
		throw safeError(error, "IO");
	}
}
/**
* Core's profile-wide single-writer lock is required across processes. The store also serializes
* in-process writers and compares the entire previous ciphertext, not merely the revision number.
* No await occurs between the last epoch guard, rename, and publication of the committed snapshot.
*/
async function writePrivateFile(path, text, previous, guard, committed) {
	if (Buffer.byteLength(text) > 16777216) throw new VaultError("LIMIT_EXCEEDED");
	const temp = join(dirname(path), `.vault-${randomUUID()}.tmp`);
	let created = false;
	try {
		await checkPath(path);
		guard();
		const file = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 384);
		created = true;
		try {
			guard();
			await file.chmod(384);
			guard();
			await file.writeFile(text, "utf8");
			guard();
			await file.sync();
			guard();
		} finally {
			await file.close();
		}
		const current = await readPrivateFile(path);
		guard();
		if (current !== previous) throw new VaultError("STALE_REVISION");
		checkPathSync(path);
		const directory = openSync(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
		try {
			guard();
			renameSync(temp, path);
			created = false;
			committed();
			fsyncSync(directory);
		} finally {
			closeSync(directory);
		}
	} catch (error) {
		throw safeError(error, "IO");
	} finally {
		if (created) try {
			await unlink(temp);
		} catch {}
	}
}
// src/vault/store.ts
var MAX_PAYLOAD_BYTES = 8388608;
var MAX_ENTRIES = 1e3;
var MAX_BINDINGS = 1e3;
var ENROLLMENT_MS = 6e4;
var integer = number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1);
var uuid = string().uuid();
var passwordInput = string().min(1).max(1024);
var setupPassword = string().min(12).max(1024);
var identityInput = string().min(1).max(512);
var valueInput = string().min(1).max(32768);
var consumerInput = string().min(1).max(300);
var hardwareInput = string().min(1).max(16384);
var keyCapsuleSchema = object$1({
	version: literal(1),
	vaultId: uuid,
	identity: identityInput
}).strict();
var entrySchema = object$1({
	id: uuid,
	key: vaultKeySchema,
	value: valueInput,
	description: vaultDescriptionSchema.default(""),
	hints: vaultKeyHintsSchema.default([]),
	updatedAt: integer
}).strict();
var bindingSchema = object$1({
	consumer: consumerInput,
	reference: vaultReferenceSchema,
	entryId: uuid,
	label: string().min(1).max(2048).optional()
}).strict();
var payloadSchema = object$1({
	version: literal(1),
	vaultId: uuid,
	revision: integer,
	epoch: integer,
	entries: array(entrySchema).max(MAX_ENTRIES),
	bindings: array(bindingSchema).max(MAX_BINDINGS),
	hardware: object$1({
		capsule: hardwareInput,
		credentialId: string().max(2048).optional()
	}).strict().optional()
}).strict().superRefine((data, context) => {
	if (new Set(data.entries.map((e) => e.id)).size !== data.entries.length || new Set(data.entries.map((e) => e.key)).size !== data.entries.length || new Set(data.bindings.map((b) => JSON.stringify([b.consumer, b.reference]))).size !== data.bindings.length) context.addIssue({
		code: "custom",
		message: "CORRUPT"
	});
	for (const binding of data.bindings) {
		const entry = data.entries.find((e) => e.id === binding.entryId);
		if (entry && parseVaultReference(binding.reference) !== entry.key) context.addIssue({
			code: "custom",
			message: "CORRUPT"
		});
	}
});
function input(schema, value) {
	const parsed = schema.safeParse(value);
	if (!parsed.success) throw new VaultError("INVALID_INPUT");
	return parsed.data;
}
function json$1(text) {
	try {
		return JSON.parse(text);
	} catch {
		throw new VaultError("CORRUPT");
	}
}
function metadata(entry, data) {
	return {
		id: entry.id,
		key: entry.key,
		description: entry.description,
		hints: [...entry.hints],
		updatedAt: entry.updatedAt,
		usedBy: [...new Set(data.bindings.filter((b) => b.entryId === entry.id).map((b) => b.label ?? b.consumer))].sort()
	};
}
var paths = /* @__PURE__ */ new Map();
var CredentialVault = class {
	path;
	now;
	sessionMs;
	codec;
	onChange;
	initialized;
	loaded = false;
	raw;
	file;
	session;
	lease;
	epoch = 0;
	generation = 0;
	closed = false;
	timer;
	queued = 0;
	notificationPending = false;
	faulted = false;
	boundUses = /* @__PURE__ */ new Set();
	abortBoundUses() {
		const uses = [...this.boundUses];
		this.boundUses.clear();
		for (const use of uses) use.abort();
	}
	constructor(options) {
		this.path = options.path;
		this.now = options.now ?? Date.now;
		this.onChange = options.onChange;
		this.sessionMs = options.sessionMs ?? 3e5;
		if (!Number.isSafeInteger(this.sessionMs) || this.sessionMs < 1 || this.sessionMs > 864e5) throw new VaultError("INVALID_INPUT");
		this.codec = options.codec ?? new WorkerVaultCodec();
	}
	time() {
		const now = this.now();
		if (!Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER - 864e5) throw new VaultError("INVALID_INPUT");
		return now;
	}
	notify() {
		if (!this.onChange || this.notificationPending) return;
		this.notificationPending = true;
		queueMicrotask(() => {
			this.notificationPending = false;
			try {
				Promise.resolve(this.onChange?.()).catch(() => void 0);
			} catch {}
		});
	}
	invalidate() {
		this.epoch += 1;
		this.generation += 1;
		this.abortBoundUses();
		this.session = void 0;
		this.lease = void 0;
		if (this.timer) clearTimeout(this.timer);
		this.timer = void 0;
		this.notify();
	}
	failClosed(code) {
		if (![
			"CORRUPT",
			"UNSUPPORTED_VERSION",
			"UNSAFE_PATH",
			"IO",
			"CRYPTO",
			"LIMIT_EXCEEDED"
		].includes(code)) return;
		if (!this.faulted || this.session || this.lease) {
			this.faulted = true;
			this.invalidate();
		}
	}
	expire() {
		if (this.session && this.time() >= this.session.expiresAt) this.invalidate();
		if (this.lease && this.time() >= this.lease.expiresAt) this.lease = void 0;
	}
	guard(operation) {
		if (this.closed) throw new VaultError("CLOSED");
		this.expire();
		if (operation.generation !== this.generation) throw new VaultError("STALE_EPOCH");
		if (operation.signal?.aborted) throw new VaultError("ABORTED");
	}
	touch(session) {
		session.expiresAt = this.time() + this.sessionMs;
		if (this.timer) clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.timer = void 0;
			this.expire();
			if (this.session) this.armRemaining();
		}, this.sessionMs);
		this.timer.unref();
	}
	armRemaining() {
		if (!this.session) return;
		this.timer = setTimeout(() => {
			this.timer = void 0;
			this.expire();
			if (this.session) this.armRemaining();
		}, Math.max(1, this.session.expiresAt - this.time()));
		this.timer.unref();
	}
	active(generation, renew = true) {
		this.guard(generation);
		const session = this.session;
		if (!session) throw new VaultError("LOCKED");
		if (renew) this.touch(session);
		this.guard(generation);
		return session;
	}
	requireFile() {
		if (!this.file) throw new VaultError("NOT_CONFIGURED");
		return this.file;
	}
	revision(expected) {
		input(integer, expected);
		if (expected !== this.requireFile().revision) throw new VaultError("STALE_REVISION");
	}
	expectedEpoch(expected) {
		input(integer, expected);
		if (expected !== this.epoch) throw new VaultError("STALE_EPOCH");
	}
	/** Native subclass checks mandatory primary admission on every disk observation. */
	assertFileAdmission(_vaultId) {}
	async initialize() {
		this.initialized ??= (async () => {
			const raw = await readPrivateFile(this.path);
			const file = raw === void 0 ? void 0 : parseVaultEnvelope(raw);
			this.assertFileAdmission(file?.vaultId);
			this.raw = raw;
			this.file = file;
			this.epoch = Math.max(this.epoch, file?.epoch ?? 0);
			this.loaded = true;
			this.notify();
		})();
		await this.initialized;
	}
	async refresh() {
		const raw = await readPrivateFile(this.path);
		const file = raw === void 0 ? void 0 : parseVaultEnvelope(raw);
		this.assertFileAdmission(file?.vaultId);
		if (raw === this.raw) {
			this.faulted = false;
			return;
		}
		this.invalidate();
		this.raw = raw;
		this.file = file;
		this.faulted = false;
		this.epoch = Math.max(this.epoch, file?.epoch ?? 0);
		this.notify();
		throw new VaultError("STALE_REVISION");
	}
	run(work, options) {
		if (this.closed) return Promise.reject(new VaultError("CLOSED"));
		if (options?.signal?.aborted) return Promise.reject(new VaultError("ABORTED"));
		if (this.queued >= 64) return Promise.reject(new VaultError("LIMIT_EXCEEDED"));
		const generation = {
			generation: this.generation,
			signal: options?.signal
		};
		this.queued += 1;
		const result = (paths.get(this.path) ?? Promise.resolve()).then(async () => {
			try {
				this.guard(generation);
				await this.initialize();
				this.guard(generation);
				await this.refresh();
				this.guard(generation);
				const result = await work(generation);
				this.guard(generation);
				return result;
			} catch (error) {
				const safe = safeError(error, "IO");
				this.failClosed(safe.code);
				throw safe;
			} finally {
				this.queued -= 1;
			}
		});
		const tail = result.then(() => void 0, () => void 0);
		paths.set(this.path, tail);
		tail.then(() => {
			if (paths.get(this.path) === tail) paths.delete(this.path);
		});
		return result;
	}
	snapshot() {
		return {
			state: !this.file ? "not-configured" : this.session ? "unlocked" : "locked",
			...this.file ? { vaultId: this.file.vaultId } : {},
			revision: this.file?.revision ?? 0,
			epoch: this.epoch,
			...this.session ? { expiresAt: this.session.expiresAt } : {},
			hardwareEnrolled: this.file?.hardwareCapsule !== void 0
		};
	}
	async status() {
		const read = () => this.run(async () => this.snapshot());
		try {
			return await read();
		} catch (error) {
			if (error instanceof VaultError && error.code === "STALE_EPOCH") return read();
			throw error;
		}
	}
	/** Invalidation is synchronous, including while a worker KDF or an atomic write is pending. */
	lock() {
		if (this.closed) return Promise.reject(new VaultError("CLOSED"));
		this.invalidate();
		return this.loaded ? Promise.resolve(this.snapshot()) : this.status();
	}
	async crypto(operation, code = "CRYPTO") {
		try {
			return await operation();
		} catch {
			throw new VaultError(code);
		}
	}
	async identityFromPassword(password, file) {
		const text = await this.crypto(() => this.codec.openWithPassword(password, file.keyCapsule), "INVALID_PASSWORD");
		const parsed = keyCapsuleSchema.safeParse(json$1(text));
		if (!parsed.success || parsed.data.vaultId !== file.vaultId) throw new VaultError("CORRUPT");
		return parsed.data.identity;
	}
	async dataFromIdentity(identity, file, code) {
		const text = await this.crypto(() => this.codec.openWithIdentity(identity, file.dataCapsule), code);
		if (Buffer.byteLength(text) > MAX_PAYLOAD_BYTES) throw new VaultError("LIMIT_EXCEEDED");
		const parsed = payloadSchema.safeParse(json$1(text));
		if (!parsed.success || parsed.data.vaultId !== file.vaultId || parsed.data.revision !== file.revision || parsed.data.epoch !== file.epoch || parsed.data.hardware?.capsule !== file.hardwareCapsule) throw new VaultError("CORRUPT");
		return parsed.data;
	}
	install(identity, data) {
		this.session = {
			identity,
			data,
			expiresAt: 0
		};
		this.touch(this.session);
		this.notify();
	}
	async commit(generation, identity, data, keyCapsule, rotate = false, extraGuard = () => void 0) {
		this.guard(generation);
		extraGuard();
		const parsed = payloadSchema.safeParse(data);
		if (!parsed.success) throw new VaultError("LIMIT_EXCEEDED");
		const text = JSON.stringify(parsed.data);
		if (Buffer.byteLength(text) > MAX_PAYLOAD_BYTES) throw new VaultError("LIMIT_EXCEEDED");
		const encrypted = await this.crypto(() => this.codec.sealWithIdentity(identity, text));
		this.guard(generation);
		extraGuard();
		const next = {
			version: 1,
			vaultId: data.vaultId,
			revision: data.revision,
			epoch: data.epoch,
			keyCapsule,
			dataCapsule: encrypted,
			...data.hardware ? { hardwareCapsule: data.hardware.capsule } : {}
		};
		parseVaultEnvelopeValue(next, "LIMIT_EXCEEDED");
		const raw = JSON.stringify(next);
		await writePrivateFile(this.path, raw, this.raw, () => {
			this.guard(generation);
			extraGuard();
			this.assertFileAdmission(this.file?.vaultId);
		}, () => {
			if (rotate) {
				this.invalidate();
				generation.generation = this.generation;
			}
			this.abortBoundUses();
			this.raw = raw;
			this.file = next;
			this.install(identity, parsed.data);
		});
		this.guard(generation);
	}
	/** Host-only conversion primitive. No source session, lease, identity or hardware is ever
	* installed. Only the genuine fixed-path Owner may publish this result under its fence.
	* Password arguments must come from host-private human entry, never model tools/forms.
	*/
	sealArchivedPassword(sourceText, sourcePassword, destinationPassword, options) {
		const assertCurrent = () => {
			try {
				options.assertCurrent?.();
			} catch {
				throw new VaultError("ABORTED");
			}
		};
		return this.run(async (operation) => {
			assertCurrent();
			if (this.file) throw new VaultError("ALREADY_CONFIGURED");
			input(passwordInput, sourcePassword);
			input(setupPassword, destinationPassword);
			if (Buffer.byteLength(sourceText) > 16777216) throw new VaultError("LIMIT_EXCEEDED");
			const source = parseVaultEnvelope(sourceText);
			const oldIdentity = await this.identityFromPassword(sourcePassword, source);
			this.guard(operation);
			assertCurrent();
			const authenticated = await this.dataFromIdentity(oldIdentity, source, "CORRUPT");
			this.guard(operation);
			assertCurrent();
			const identity = await this.crypto(() => this.codec.generateIdentity());
			this.guard(operation);
			assertCurrent();
			const vaultId = randomUUID();
			if (identity === oldIdentity || vaultId === source.vaultId) throw new VaultError("CRYPTO");
			const data = {
				version: 1,
				vaultId,
				revision: 0,
				epoch: 0,
				entries: authenticated.entries,
				bindings: []
			};
			const text = JSON.stringify(payloadSchema.parse(data));
			if (Buffer.byteLength(text) > MAX_PAYLOAD_BYTES) throw new VaultError("LIMIT_EXCEEDED");
			const keyCapsule = await this.crypto(() => this.codec.sealWithPassword(destinationPassword, JSON.stringify({
				version: 1,
				vaultId,
				identity
			})));
			this.guard(operation);
			assertCurrent();
			const dataCapsule = await this.crypto(() => this.codec.sealWithIdentity(identity, text));
			this.guard(operation);
			assertCurrent();
			const next = parseVaultEnvelopeValue({
				version: 1,
				vaultId,
				revision: 0,
				epoch: 0,
				keyCapsule,
				dataCapsule
			}, "IO");
			const verifiedIdentity = await this.identityFromPassword(destinationPassword, next);
			this.guard(operation);
			assertCurrent();
			const verified = await this.dataFromIdentity(verifiedIdentity, next, "CORRUPT");
			this.guard(operation);
			assertCurrent();
			if (verifiedIdentity !== identity || verified.bindings.length || verified.hardware) throw new VaultError("CORRUPT");
			return {
				vaultId,
				ciphertext: JSON.stringify(next)
			};
		}, options);
	}
	setup(password, options) {
		return this.run(async (generation) => {
			input(setupPassword, password);
			if (this.file) throw new VaultError("ALREADY_CONFIGURED");
			const identity = await this.crypto(() => this.codec.generateIdentity());
			this.guard(generation);
			const vaultId = randomUUID();
			const key = await this.crypto(() => this.codec.sealWithPassword(password, JSON.stringify({
				version: 1,
				vaultId,
				identity
			})));
			this.guard(generation);
			const data = {
				version: 1,
				vaultId,
				revision: 0,
				epoch: this.epoch,
				entries: [],
				bindings: []
			};
			await this.commit(generation, identity, data, key);
			return this.snapshot();
		}, options);
	}
	unlockWithPassword(password, expectedEpoch, options) {
		return this.run(async (generation) => {
			input(passwordInput, password);
			this.expectedEpoch(expectedEpoch);
			const file = this.requireFile();
			const identity = await this.identityFromPassword(password, file);
			this.guard(generation);
			const data = await this.dataFromIdentity(identity, file, "CORRUPT");
			this.guard(generation);
			await this.refresh();
			this.guard(generation);
			this.expectedEpoch(expectedEpoch);
			this.install(identity, data);
			this.guard(generation);
			return this.snapshot();
		}, options);
	}
	unlockWithIdentity(identity, expectedEpoch, options) {
		return this.run(async (generation) => {
			input(identityInput, identity);
			this.expectedEpoch(expectedEpoch);
			const data = await this.dataFromIdentity(identity, this.requireFile(), "INVALID_IDENTITY");
			this.guard(generation);
			await this.refresh();
			this.guard(generation);
			this.expectedEpoch(expectedEpoch);
			this.install(identity, data);
			this.guard(generation);
			return this.snapshot();
		}, options);
	}
	list() {
		return this.run(async (generation) => {
			const { data } = this.active(generation, false);
			return {
				revision: data.revision,
				entries: data.entries.map((entry) => metadata(entry, data))
			};
		});
	}
	next(data) {
		if (data.revision >= Number.MAX_SAFE_INTEGER - 2) throw new VaultError("LIMIT_EXCEEDED");
		return {
			...structuredClone(data),
			revision: data.revision + 1,
			epoch: this.epoch
		};
	}
	create(request, options) {
		const assertCurrent = options?.assertCurrent;
		const guardScope = () => {
			try {
				assertCurrent?.();
			} catch {
				throw new VaultError("ABORTED");
			}
		};
		request = {
			...request,
			...request.hints ? { hints: [...request.hints] } : {}
		};
		return this.run(async (generation) => {
			guardScope();
			input(vaultKeySchema, request.key);
			input(valueInput, request.value);
			const description = input(vaultDescriptionSchema, request.description ?? "");
			const hints = input(vaultKeyHintsSchema, request.hints ?? []);
			const session = this.active(generation);
			this.revision(request.expectedRevision);
			if (session.data.entries.some((entry) => entry.key === request.key)) throw new VaultError("ALREADY_EXISTS");
			if (session.data.entries.length >= MAX_ENTRIES) throw new VaultError("LIMIT_EXCEEDED");
			const data = this.next(session.data);
			const entry = {
				id: randomUUID(),
				key: request.key,
				value: request.value,
				description,
				hints,
				updatedAt: this.time()
			};
			data.entries.push(entry);
			await this.commit(generation, session.identity, data, this.requireFile().keyCapsule, false, guardScope);
			return metadata(entry, data);
		}, options);
	}
	replace(id, request, options) {
		const assertCurrent = options?.assertCurrent;
		const guardScope = () => {
			try {
				assertCurrent?.();
			} catch {
				throw new VaultError("ABORTED");
			}
		};
		request = { ...request };
		return this.run(async (generation) => {
			guardScope();
			input(uuid, id);
			input(valueInput, request.value);
			const session = this.active(generation);
			this.revision(request.expectedRevision);
			const data = this.next(session.data);
			const entry = data.entries.find((entry) => entry.id === id);
			if (!entry) throw new VaultError("NOT_FOUND");
			entry.value = request.value;
			entry.updatedAt = this.time();
			await this.commit(generation, session.identity, data, this.requireFile().keyCapsule, false, guardScope);
			return metadata(entry, data);
		}, options);
	}
	remove(id, request, options) {
		request = { ...request };
		return this.run(async (generation) => {
			input(uuid, id);
			const session = this.active(generation);
			this.revision(request.expectedRevision);
			if (!session.data.entries.some((entry) => entry.id === id)) throw new VaultError("NOT_FOUND");
			const data = this.next(session.data);
			data.entries = data.entries.filter((entry) => entry.id !== id);
			await this.commit(generation, session.identity, data, this.requireFile().keyCapsule);
		}, options);
	}
	bind(consumer, reference, expectedRevision, options) {
		const prefix = options?.replacePrefix;
		const label = options?.label;
		const expectedEntryId = options?.expectedEntryId;
		const assertCurrent = options?.assertCurrent;
		const guardScope = () => {
			try {
				assertCurrent?.();
			} catch {
				throw new VaultError("ABORTED");
			}
		};
		return this.run(async (generation) => {
			guardScope();
			input(consumerInput, consumer);
			input(vaultReferenceSchema, reference);
			if (label !== void 0) input(string().min(1).max(2048), label);
			if (expectedEntryId !== void 0) input(uuid, expectedEntryId);
			if (prefix !== void 0) {
				input(consumerInput, prefix);
				if (!consumer.startsWith(prefix)) throw new VaultError("INVALID_INPUT");
			}
			const session = this.active(generation);
			this.revision(expectedRevision);
			const key = parseVaultReference(reference);
			const entry = session.data.entries.find((entry) => entry.key === key);
			if (!entry) throw new VaultError("NOT_FOUND");
			if (expectedEntryId !== void 0 && entry.id !== expectedEntryId) throw new VaultError("STALE_REVISION");
			const data = this.next(session.data);
			data.bindings = data.bindings.filter((binding) => prefix !== void 0 ? !binding.consumer.startsWith(prefix) : binding.consumer !== consumer || binding.reference === reference);
			const binding = data.bindings.find((binding) => binding.consumer === consumer && binding.reference === reference);
			if (binding) {
				binding.entryId = entry.id;
				if (label !== void 0) binding.label = label;
			} else {
				if (data.bindings.length >= MAX_BINDINGS) throw new VaultError("LIMIT_EXCEEDED");
				data.bindings.push({
					consumer,
					reference,
					entryId: entry.id,
					...label === void 0 ? {} : { label }
				});
			}
			await this.commit(generation, session.identity, data, this.requireFile().keyCapsule, false, guardScope);
		}, options);
	}
	/** Host-only atomic approval of one selected UUID for a bounded set of exact destinations. */
	bindAll(prefix, consumers, reference, expectedRevision, options) {
		const selected = consumers.map((item) => ({ ...item }));
		const expectedEntryId = options.expectedEntryId;
		const assertCurrent = options.assertCurrent;
		const guardScope = () => {
			try {
				assertCurrent?.();
			} catch {
				throw new VaultError("ABORTED");
			}
		};
		return this.run(async (operation) => {
			guardScope();
			input(consumerInput, prefix);
			input(vaultReferenceSchema, reference);
			input(uuid, expectedEntryId);
			if (!selected.length || selected.length > MAX_BINDINGS || new Set(selected.map((item) => item.consumer)).size !== selected.length) throw new VaultError("INVALID_INPUT");
			for (const item of selected) {
				input(consumerInput, item.consumer);
				if (!item.consumer.startsWith(prefix)) throw new VaultError("INVALID_INPUT");
				if (item.label !== void 0) input(string().min(1).max(2048), item.label);
			}
			const session = this.active(operation);
			this.revision(expectedRevision);
			const entry = session.data.entries.find((item) => item.key === parseVaultReference(reference));
			if (!entry) throw new VaultError("NOT_FOUND");
			if (entry.id !== expectedEntryId) throw new VaultError("STALE_REVISION");
			const data = this.next(session.data);
			data.bindings = data.bindings.filter((binding) => !binding.consumer.startsWith(prefix));
			if (data.bindings.length + selected.length > MAX_BINDINGS) throw new VaultError("LIMIT_EXCEEDED");
			for (const item of selected) data.bindings.push({
				...item,
				reference,
				entryId: entry.id
			});
			await this.commit(operation, session.identity, data, this.requireFile().keyCapsule, false, guardScope);
		}, options);
	}
	updateMetadata(id, request, options) {
		request = {
			...request,
			hints: [...request.hints]
		};
		return this.run(async (generation) => {
			input(uuid, id);
			const description = input(vaultDescriptionSchema, request.description);
			const hints = input(vaultKeyHintsSchema, request.hints);
			const session = this.active(generation);
			this.revision(request.expectedRevision);
			const data = this.next(session.data);
			const entry = data.entries.find((entry) => entry.id === id);
			if (!entry) throw new VaultError("NOT_FOUND");
			entry.description = description;
			entry.hints = hints;
			entry.updatedAt = this.time();
			await this.commit(generation, session.identity, data, this.requireFile().keyCapsule);
			return metadata(entry, data);
		}, options);
	}
	/** Revoke approvals, not compatibility hints. */
	revokeUses(id, expectedRevision, options) {
		return this.run(async (generation) => {
			input(uuid, id);
			const session = this.active(generation);
			this.revision(expectedRevision);
			if (!session.data.entries.some((entry) => entry.id === id)) throw new VaultError("NOT_FOUND");
			if (!session.data.bindings.some((binding) => binding.entryId === id)) return;
			const data = this.next(session.data);
			data.bindings = data.bindings.filter((binding) => binding.entryId !== id);
			await this.commit(generation, session.identity, data, this.requireFile().keyCapsule);
		}, options);
	}
	/** Passive metadata check: never releases values or renews the unlocked lease. */
	checkBinding(consumer, reference) {
		const check = () => this.run(async (generation) => {
			input(consumerInput, consumer);
			input(vaultReferenceSchema, reference);
			if (!this.file) return "not-configured";
			if (!this.session) return "locked";
			const { data } = this.active(generation, false);
			const binding = data.bindings.find((binding) => binding.consumer === consumer && binding.reference === reference);
			return (binding && data.entries.find((entry) => entry.id === binding.entryId))?.key === parseVaultReference(reference) ? "ready" : "approval-required";
		});
		return check().catch((error) => {
			if (error instanceof VaultError && error.code === "STALE_EPOCH") return check();
			throw error;
		});
	}
	/** Host-only revocation of one source-owned slot, across destination fingerprints. */
	unbind(prefix, expectedRevision, options) {
		return this.run(async (generation) => {
			input(consumerInput, prefix);
			const session = this.active(generation);
			this.revision(expectedRevision);
			if (!session.data.bindings.some((binding) => binding.consumer.startsWith(prefix))) return;
			const data = this.next(session.data);
			data.bindings = data.bindings.filter((binding) => !binding.consumer.startsWith(prefix));
			await this.commit(generation, session.identity, data, this.requireFile().keyCapsule);
		}, options);
	}
	/** Mint once per host operation; never pass this authority to wire/config/plugin input. */
	acquireBoundUse(consumer, reference, options) {
		let capability;
		return this.run(async (operation) => {
			input(consumerInput, consumer);
			input(vaultReferenceSchema, reference);
			const session = this.active(operation);
			const binding = session.data.bindings.find((b) => b.consumer === consumer && b.reference === reference);
			const entry = binding && session.data.entries.find((e) => e.id === binding.entryId);
			if (!entry || entry.key !== parseVaultReference(reference)) throw new VaultError("UNBOUND");
			capability = this.makeBoundUse(operation, consumer, reference, session.data.vaultId, session.data.revision, entry.id, options?.signal);
			return capability;
		}, options).catch((error) => {
			capability?.dispose();
			throw error;
		});
	}
	makeBoundUse(operation, consumer, reference, vaultId, revision, entryId, source) {
		if (this.boundUses.size >= 64) throw new VaultError("LIMIT_EXCEEDED");
		const controller = new AbortController();
		const dispose = () => {
			this.boundUses.delete(controller);
			source?.removeEventListener("abort", dispose);
			controller.abort();
		};
		const assertCurrent = () => {
			this.guard(operation);
			if (controller.signal.aborted) throw new VaultError("ABORTED");
			const current = this.active(operation, false).data;
			if (current.vaultId !== vaultId || current.revision !== revision || current.bindings.find((b) => b.consumer === consumer && b.reference === reference)?.entryId !== entryId || !current.entries.some((e) => e.id === entryId)) {
				dispose();
				throw new VaultError("STALE_REVISION");
			}
		};
		const assertFresh = async () => {
			assertCurrent();
			try {
				await this.run(async () => {
					assertCurrent();
				});
			} catch (error) {
				dispose();
				throw error;
			}
			assertCurrent();
		};
		let borrowed = false;
		const borrowSourceProof = () => {
			assertCurrent();
			if (borrowed) throw new VaultError("ABORTED");
			borrowed = true;
			return this.makeBoundSourceProof(operation.generation, consumer, reference, vaultId, revision, entryId);
		};
		try {
			this.boundUses.add(controller);
			source?.addEventListener("abort", dispose, { once: true });
			controller.signal.addEventListener("abort", () => {
				this.boundUses.delete(controller);
				source?.removeEventListener("abort", dispose);
			}, { once: true });
			assertCurrent();
			return Object.freeze({
				signal: controller.signal,
				assertCurrent,
				assertFresh,
				dispose,
				borrowSourceProof,
				withSecret: async (use) => {
					await assertFresh();
					try {
						assertCurrent();
						const result = await use(this.active(operation, false).data.entries.find((e) => e.id === entryId).value);
						await assertFresh();
						return result;
					} catch (error) {
						if (error instanceof VaultError) throw error;
						throw new VaultError("USE_FAILED");
					}
				}
			});
		} catch (error) {
			dispose();
			throw error;
		}
	}
	/** Separate lexical environment: original nonsecret IDs/fences + actual source owner ONLY.
	* No use object, I/O signal, entry, session, secret callback or unlock renewal. */
	makeBoundSourceProof(generation, consumer, reference, vaultId, revision, entryId) {
		if (this.boundUses.size >= 64) throw new VaultError("LIMIT_EXCEEDED");
		const operation = { generation };
		const controller = new AbortController();
		const dispose = () => {
			this.boundUses.delete(controller);
			controller.abort();
		};
		const assertCurrent = () => {
			try {
				if (controller.signal.aborted) throw new VaultError("ABORTED");
				const data = this.active(operation, false).data;
				if (data.vaultId !== vaultId || data.revision !== revision || data.bindings.find((b) => b.consumer === consumer && b.reference === reference)?.entryId !== entryId || !data.entries.some((e) => e.id === entryId && e.key === parseVaultReference(reference))) throw new VaultError("STALE_REVISION");
			} catch (error) {
				dispose();
				throw error;
			}
		};
		this.boundUses.add(controller);
		controller.signal.addEventListener("abort", () => this.boundUses.delete(controller), { once: true });
		assertCurrent();
		return Object.freeze({
			signal: controller.signal,
			assertCurrent,
			dispose,
			assertFresh: async () => {
				try {
					assertCurrent();
					await this.run(async () => {
						assertCurrent();
					});
					assertCurrent();
				} catch (error) {
					dispose();
					throw error;
				}
			}
		});
	}
	/** Trusted host/plugin closure only. Never expose this as an HTTP/model read-value operation. */
	async withBoundValue(consumer, reference, use) {
		const released = await this.run(async (generation) => {
			input(consumerInput, consumer);
			input(vaultReferenceSchema, reference);
			const session = this.active(generation);
			const revision = this.requireFile().revision;
			const binding = session.data.bindings.find((b) => b.consumer === consumer && b.reference === reference);
			const entry = binding && session.data.entries.find((e) => e.id === binding.entryId);
			if (!entry || entry.key !== parseVaultReference(reference)) throw new VaultError("UNBOUND");
			this.guard(generation);
			if (this.session !== session || session.data.revision !== revision || this.requireFile().revision !== revision) throw new VaultError("STALE_REVISION");
			let result;
			try {
				result = Promise.resolve(use(entry.value));
			} catch {
				throw new VaultError("USE_FAILED");
			}
			const safeResult = result.catch(() => {
				throw new VaultError("USE_FAILED");
			});
			safeResult.catch(() => void 0);
			return {
				result: safeResult,
				generation,
				revision,
				entryId: entry.id
			};
		});
		const result = await released.result;
		await this.run(async (generation) => {
			this.guard(released.generation);
			const { data } = this.active(generation, false);
			this.revision(released.revision);
			if (data.bindings.find((b) => b.consumer === consumer && b.reference === reference)?.entryId !== released.entryId) throw new VaultError("UNBOUND");
		});
		this.guard(released.generation);
		this.revision(released.revision);
		return result;
	}
	prepareHardwareEnrollment(password, expectedEpoch, options) {
		return this.run(async (generation) => {
			input(passwordInput, password);
			this.expectedEpoch(expectedEpoch);
			const session = this.active(generation);
			const file = this.requireFile();
			this.lease = void 0;
			const identity = await this.identityFromPassword(password, file);
			this.guard(generation);
			const data = await this.dataFromIdentity(identity, file, "CORRUPT");
			this.guard(generation);
			await this.refresh();
			this.guard(generation);
			this.expectedEpoch(expectedEpoch);
			if (identity !== session.identity || data.revision !== session.data.revision) throw new VaultError("CORRUPT");
			const id = randomUUID();
			this.lease = {
				id,
				vaultId: file.vaultId,
				revision: file.revision,
				epoch: this.epoch,
				expiresAt: this.time() + ENROLLMENT_MS
			};
			return {
				enrollmentId: id,
				identity,
				vaultId: file.vaultId,
				epoch: this.epoch
			};
		}, options);
	}
	finishHardwareEnrollment(request, options) {
		request = { ...request };
		return this.run(async (generation) => {
			this.expectedEpoch(request.expectedEpoch);
			const session = this.active(generation);
			const lease = this.lease;
			this.lease = void 0;
			input(uuid, request.enrollmentId);
			input(hardwareInput, request.capsule);
			if (request.credentialId !== void 0) input(string().max(2048), request.credentialId);
			if (!lease || lease.id !== request.enrollmentId || lease.epoch !== this.epoch || lease.vaultId !== this.requireFile().vaultId || this.time() >= lease.expiresAt) throw new VaultError("ENROLLMENT_EXPIRED");
			this.revision(lease.revision);
			await this.crypto(() => this.codec.validateHardwareCapsule(request.capsule), "INVALID_INPUT");
			this.guard(generation);
			this.expectedEpoch(request.expectedEpoch);
			if (this.time() >= lease.expiresAt) throw new VaultError("ENROLLMENT_EXPIRED");
			const data = this.next(session.data);
			data.hardware = {
				capsule: request.capsule,
				...request.credentialId === void 0 ? {} : { credentialId: request.credentialId }
			};
			await this.commit(generation, session.identity, data, this.requireFile().keyCapsule, false, () => {
				this.expectedEpoch(request.expectedEpoch);
				if (this.time() >= lease.expiresAt) throw new VaultError("ENROLLMENT_EXPIRED");
			});
			return this.snapshot();
		}, options);
	}
	hardwareCapsule() {
		return this.run(async (generation) => {
			const file = this.requireFile();
			const capsule = file.hardwareCapsule;
			if (!capsule) throw new VaultError("NOT_FOUND");
			await this.crypto(() => this.codec.validateHardwareCapsule(capsule), "CORRUPT");
			this.guard(generation);
			return {
				capsule,
				vaultId: file.vaultId,
				epoch: this.epoch
			};
		});
	}
	/** Optional private-host extension: reauth, new master identity, and hardware invalidation. */
	changePassword(currentPassword, newPassword, expectedRevision, options) {
		return this.run(async (generation) => {
			input(passwordInput, currentPassword);
			input(setupPassword, newPassword);
			const session = this.active(generation);
			this.revision(expectedRevision);
			const oldIdentity = await this.identityFromPassword(currentPassword, this.requireFile());
			this.guard(generation);
			if (oldIdentity !== session.identity) throw new VaultError("CORRUPT");
			const identity = await this.crypto(() => this.codec.generateIdentity());
			this.guard(generation);
			const key = await this.crypto(() => this.codec.sealWithPassword(newPassword, JSON.stringify({
				version: 1,
				vaultId: session.data.vaultId,
				identity
			})));
			this.guard(generation);
			const data = this.next(session.data);
			data.epoch = this.epoch + 1;
			delete data.hardware;
			await this.commit(generation, identity, data, key, true);
			return this.snapshot();
		}, options);
	}
	close() {
		if (this.closed) return;
		this.invalidate();
		this.closed = true;
		try {
			this.codec.close();
		} catch {}
	}
};
// src/native-vault-selection-data.ts
/** Selection DATA validation only. No grants, source translation, fallback or writes. */
var entry = object$1({
	schemaVersion: number().int().positive(),
	revision: number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1),
	value: unknown()
}).strict();
var v4 = object$1({
	version: literal(4),
	configs: record(string().min(1).max(160), entry)
}).strict();
function nativeVaultSelectionData(bytes) {
	if (bytes === void 0) return void 0;
	const text = new TextDecoder("utf-8", {
		fatal: true,
		ignoreBOM: true
	}).decode(bytes);
	if (text.startsWith("﻿") || !Buffer.from(text).equals(bytes)) throw new Error("Private selection DATA invalid");
	const raw = JSON.parse(text);
	if (raw !== null && typeof raw === "object" && "version" in raw && raw.version === 4) {
		const selected = v4.parse(raw).configs["core.private_credentials"];
		if (selected === void 0) return void 0;
		if (selected.schemaVersion !== 1) throw new Error("Private selection DATA invalid");
		privateCredentialReferencesSchema.parse(selected.value);
		return JSON.stringify(selected);
	}
	const sandbox = productConfigSchema.shape.sandbox, plugins = productConfigSchema.shape.plugins;
	union([
		object$1({
			version: literal(1),
			sandbox
		}).strict(),
		object$1({
			version: literal(2),
			sandbox,
			plugins
		}).strict(),
		object$1({
			version: literal(3),
			sandbox,
			plugins,
			timezone: productConfigSchema.shape.timezone,
			models: productConfigSchema.shape.models
		}).strict()
	]).parse(raw);
}
// src/native-model-storage.ts
var fail = () => /* @__PURE__ */ new Error("Private model storage unavailable or changed. Review the private profile files before retrying.");
var object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
function json(value, depth = 0) {
	if (depth > 40) throw fail();
	if (value === null || typeof value === "string" || typeof value === "boolean") return;
	if (typeof value === "number" && Number.isFinite(value)) return;
	if (Array.isArray(value)) {
		for (const entry of value) json(entry, depth + 1);
		return;
	}
	if (!object(value) || Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw fail();
	for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
		if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")) throw fail();
		json(descriptor.value, depth + 1);
	}
	if (Object.getOwnPropertySymbols(value).length) throw fail();
}
function parse$1(bytes) {
	if (!bytes) return {};
	try {
		const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/u, "");
		const value = JSON.parse(text);
		if (!object(value)) throw fail();
		json(value);
		return value;
	} catch {
		throw fail();
	}
}
function absent(error) {
	return object(error) && error.code === "ENOENT";
}
var opened = /* @__PURE__ */ new Set();
/** Trust is the real profile owner + canonical private paths, not a caller's arbitrary auth path. */
var Owner = class {
	paths;
	lock;
	conversion;
	token;
	stamp;
	closed = false;
	hostVerifier;
	admission;
	constructor(paths, lock, conversion = false) {
		this.paths = paths;
		this.lock = lock;
		this.conversion = conversion;
		try {
			assertAcquiredProfileLock(lock);
		} catch {
			throw fail();
		}
		if (process.platform === "win32" || !process.getuid || !isAbsolute(paths.root) || realpathSync(paths.root) !== resolve(paths.root) || paths.agentDir !== join(paths.root, "agent") || paths.authFile !== join(paths.agentDir, "auth.json") || lock.path !== paths.coreLockDir || lock.path !== join(paths.root, "core.lock")) throw fail();
		this.directory(paths.root, true);
		this.directory(paths.agentDir);
		const state = this.lockState();
		this.token = state.token;
		this.stamp = state.stamp;
		this.admission = conversion === true ? void 0 : readNativeAdmission(paths.root, conversion === "offline-copy");
		if (opened.has(paths.root)) throw fail();
		opened.add(paths.root);
	}
	directory(path, root = false) {
		const stat = lstatSync(path);
		if (stat.isSymbolicLink() || !stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & (root ? 63 : 18)) !== 0) throw fail();
	}
	lockState() {
		this.directory(this.lock.path);
		const file = this.read(join(this.lock.path, "owner.json"), 4096, false);
		const value = parse$1(file.bytes);
		if (value.version !== 1 || value.pid !== process.pid || typeof value.token !== "string" || !value.token) throw fail();
		return {
			token: value.token,
			stamp: file.stamp
		};
	}
	/** Actual fixed-path private leaf, no caller-supplied stamp/proof or alternate path. */
	bindHostVerifier() {
		if (this.conversion !== true || this.hostVerifier) throw fail();
		this.assert();
		const snapshot = this.read(join(this.paths.root, "password-verifier.json"), 2048);
		if (!snapshot.bytes) throw fail();
		this.hostVerifier = snapshot;
		return Buffer.from(snapshot.bytes);
	}
	assert() {
		if (this.closed) throw fail();
		try {
			assertAcquiredProfileLock(this.lock);
		} catch {
			throw fail();
		}
		this.directory(this.paths.root, true);
		this.directory(this.paths.agentDir);
		const state = this.lockState();
		if (state.token !== this.token || state.stamp !== this.stamp) throw fail();
		if (this.admission && readNativeAdmission(this.paths.root, this.conversion === "offline-copy").stamp !== this.admission.stamp) throw fail();
		if (this.hostVerifier) try {
			if (this.read(join(this.paths.root, "password-verifier.json"), 2048, false).stamp !== this.hostVerifier.stamp) throw fail();
		} catch {
			this.close();
			throw fail();
		}
	}
	read(path, limit, checkOwner = true) {
		if (checkOwner) this.assert();
		const rel = relative(this.paths.root, path);
		if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) throw fail();
		let parent = dirname(path);
		while (parent !== this.paths.root) {
			this.directory(parent);
			parent = dirname(parent);
		}
		let fd;
		try {
			fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		} catch (error) {
			if (absent(error)) return { stamp: "missing" };
			throw fail();
		}
		try {
			const before = fstatSync(fd, { bigint: true });
			if (!before.isFile() || before.nlink !== 1n || before.uid !== BigInt(process.getuid()) || (before.mode & 63n) !== 0n || before.size > BigInt(limit)) throw fail();
			const buffer = Buffer.alloc(Number(before.size) + 1);
			let length = 0;
			while (length < buffer.length) {
				const count = readSync(fd, buffer, length, buffer.length - length, length);
				if (!count) break;
				length += count;
			}
			if (length !== Number(before.size)) throw fail();
			const bytes = buffer.subarray(0, length);
			const after = fstatSync(fd, { bigint: true });
			const stamp = (stat) => [
				stat.dev,
				stat.ino,
				stat.size,
				stat.mtimeNs,
				stat.ctimeNs
			].join(":");
			if (stamp(before) !== stamp(after) || bytes.length > limit) throw fail();
			const leaf = lstatSync(path, { bigint: true });
			if (leaf.isSymbolicLink() || stamp(leaf) !== stamp(after)) throw fail();
			return {
				bytes,
				stamp: stamp(after) + ":" + createHash("sha256").update(bytes).digest("hex")
			};
		} catch {
			throw fail();
		} finally {
			closeSync(fd);
		}
	}
	write(path, bytes, before, limit) {
		this.assert();
		const temp = join(dirname(path), `.native-model-${randomUUID()}.tmp`);
		let fd;
		let renamed = false;
		try {
			fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 384);
			writeFileSync(fd, bytes);
			fsyncSync(fd);
			closeSync(fd);
			fd = void 0;
			this.assert();
			if (this.read(path, limit).stamp !== before.stamp) throw fail();
			renameSync(temp, path);
			renamed = true;
			const directory = openSync(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
			try {
				fsyncSync(directory);
			} finally {
				closeSync(directory);
			}
			return this.read(path, limit);
		} catch {
			if (renamed) this.close();
			throw fail();
		} finally {
			if (fd !== void 0) closeSync(fd);
			if (!renamed) try {
				unlinkSync(temp);
			} catch {}
		}
	}
	close() {
		if (!this.closed) {
			this.closed = true;
			opened.delete(this.paths.root);
		}
	}
};
/** Explicit host-human stage AFTER offline copy/publication. Not exported through tools or HTTP.
* Uses the actual Owner, held profile lock and WorkerVaultCodec; no injected owner/codec/proof.
* Close ordinary model storage before acquiring this exclusive owner. */
function openNativeVaultConversion(input) {
	const { paths, lock } = input;
	const root = paths.root;
	if (paths.vaultFile !== join(root, "credentials.age.json") || paths.configFile !== join(root, "config.json")) throw fail();
	const owner = new Owner(paths, lock, true);
	const files = {
		marker: join(root, "native-profile.v1.json"),
		pending: join(root, VAULT_CONVERSION_FENCE),
		offline: join(root, "offline-migration.pending"),
		source: join(root, "private-legacy-archive", "profile", "credentials.age.json"),
		config: paths.configFile,
		sourceConfig: join(root, "private-legacy-archive", "profile", "config.json"),
		vault: paths.vaultFile,
		oldPolicy: paths.vaultFile + ".opaque-import.v1.json"
	};
	const states = /* @__PURE__ */ new Map();
	const directories = /* @__PURE__ */ new Map();
	const digest = (bytes) => bytes === void 0 ? null : createHash("sha256").update(bytes).digest("hex");
	const directoryIdentity = (path) => {
		const s = lstatSync(path, { bigint: true });
		if (!process.getuid || !s.isDirectory() || s.isSymbolicLink() || realpathSync(path) !== path || s.uid !== 0n && s.uid !== BigInt(process.getuid()) || (s.mode & 18n) !== 0n && !(s.uid === 0n && (s.mode & 512n) !== 0n)) throw fail();
		return [
			s.dev,
			s.ino,
			s.uid,
			s.mode
		].join(":");
	};
	let vault;
	let hostGate;
	let closed = false, used = false, canConvert = false;
	let selectionToInstall;
	let recoveryReceipt;
	const close = () => {
		if (!closed) {
			closed = true;
			hostGate = void 0;
			vault?.close();
			owner.close();
		}
	};
	const guard = (signal) => {
		if (closed || signal?.aborted) throw fail();
		try {
			owner.assert();
		} catch {
			if (input.hostPrivateAuth === "fixed-verifier") close();
			throw fail();
		}
		for (const [path, stamp] of directories) if (directoryIdentity(path) !== stamp) throw fail();
		for (const [name, before] of states) if (owner.read(files[name], 16777216).stamp !== before.stamp) throw fail();
	};
	const write = (name, text, signal) => {
		guard(signal);
		states.set(name, owner.write(files[name], Buffer.from(text), states.get(name), 16777216));
		guard(signal);
	};
	const syncRoot = () => {
		const fd = openSync(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
		try {
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
	};
	const receipt = (text) => {
		const r = JSON.parse(text);
		if (!object(r) || r.version !== 1 || r.stage !== "sealed" || typeof r.vaultId !== "string" || typeof r.ciphertextSha256 !== "string" || !/^[0-9a-f]{64}$/u.test(r.ciphertextSha256) || typeof r.sourceSha256 !== "string" || !/^[0-9a-f]{64}$/u.test(r.sourceSha256) || !(r.configSha256 === null || typeof r.configSha256 === "string" && /^[0-9a-f]{64}$/u.test(r.configSha256)) || !(r.sourceConfigSha256 === null || typeof r.sourceConfigSha256 === "string" && /^[0-9a-f]{64}$/u.test(r.sourceConfigSha256)) || Object.keys(r).sort().join() !== "ciphertextSha256,configSha256,sourceConfigSha256,sourceSha256,stage,vaultId,version") throw fail();
		nativeV2Identity(r.vaultId);
		return {
			version: 1,
			stage: "sealed",
			vaultId: r.vaultId,
			ciphertextSha256: r.ciphertextSha256,
			sourceSha256: r.sourceSha256,
			sourceConfigSha256: r.sourceConfigSha256,
			configSha256: r.configSha256
		};
	};
	const finish = (r, signal) => {
		guard(signal);
		const raw = states.get("vault").bytes;
		if (!raw || digest(raw) !== r.ciphertextSha256 || digest(states.get("source").bytes) !== r.sourceSha256 || digest(states.get("sourceConfig").bytes) !== r.sourceConfigSha256 || digest(states.get("config").bytes) !== r.configSha256) throw fail();
		const file = parseVaultEnvelope(new TextDecoder("utf-8", { fatal: true }).decode(raw));
		if (file.vaultId !== r.vaultId || file.hardwareCapsule !== void 0) throw fail();
		const fd = openSync(files.vault, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		syncRoot();
		guard(signal);
		const marker = nativeV2Identity(r.vaultId);
		if (states.get("marker").bytes?.toString("utf8") !== marker) write("marker", marker, signal);
		guard(signal);
		syncRoot();
		guard(signal);
		unlinkSync(files.pending);
		syncRoot();
		if (input.hostPrivateAuth === "fixed-verifier") owner.assert();
		if (readNativeAdmission(root).vaultId !== r.vaultId) throw fail();
		close();
		return {
			state: "locked",
			vaultId: r.vaultId
		};
	};
	try {
		if (input.hostPrivateAuth === "fixed-verifier") {
			const bytes = owner.bindHostVerifier();
			try {
				const value = parse$1(bytes);
				if (Object.keys(value).sort().join() !== "hash,salt,version" || value.version !== 1 || typeof value.salt !== "string" || !/^[0-9a-f]{32}$/u.test(value.salt) || typeof value.hash !== "string" || !/^[0-9a-f]{64}$/u.test(value.hash)) throw fail();
				hostGate = new PasswordGate({
					version: 1,
					salt: value.salt,
					hash: value.hash
				});
			} finally {
				bytes.fill(0);
			}
		}
		for (const file of Object.values(files)) for (let p = dirname(file);; p = dirname(p)) {
			directories.set(p, directoryIdentity(p));
			if (dirname(p) === p) break;
		}
		for (const name of Object.keys(files)) states.set(name, owner.read(files[name], 16777216));
		if (states.get("offline").bytes || states.get("oldPolicy").bytes || !states.get("source").bytes) throw fail();
		const originalSelection = nativeVaultSelectionData(states.get("sourceConfig").bytes);
		const destinationSelection = nativeVaultSelectionData(states.get("config").bytes);
		if (originalSelection !== void 0 && originalSelection !== destinationSelection) {
			if (states.get("config").bytes !== void 0) throw fail();
			selectionToInstall = "{\"version\":4,\"configs\":{\"core.private_credentials\":" + originalSelection + "}}\n";
		}
		const pending = states.get("pending").bytes;
		const marker = states.get("marker").bytes?.toString("utf8");
		if (!pending) {
			if (input.recover || readNativeAdmission(root).version !== 1 || states.get("vault").bytes) throw fail();
			canConvert = true;
		} else {
			if (!input.recover) throw fail();
			const text = new TextDecoder("utf-8", { fatal: true }).decode(pending);
			const v1 = "{\"format\":\"promi-native-sqlite\",\"version\":1}\n";
			if (text === "{\"version\":1,\"stage\":\"preparing\"}\n") {
				if (marker !== v1 || states.get("vault").bytes) throw fail();
				canConvert = true;
			} else {
				let r;
				try {
					r = receipt(text);
				} catch {
					if (marker !== v1 || states.get("vault").bytes !== void 0) throw fail();
					canConvert = true;
				}
				if (r) {
					if (marker !== v1 && marker !== nativeV2Identity(r.vaultId)) throw fail();
					if (digest(states.get("source").bytes) !== r.sourceSha256 || digest(states.get("sourceConfig").bytes) !== r.sourceConfigSha256 || digest(states.get("config").bytes) !== r.configSha256) throw fail();
					recoveryReceipt = r;
					canConvert = marker === v1 && states.get("vault").bytes === void 0;
				}
			}
		}
		return Object.freeze({
			/** Private auth stays inside the actual guarded converter, never in review metadata. */
			authenticateHost(password) {
				guard();
				if (!hostGate) throw fail();
				const token = hostGate.authenticate(password, "private-stage");
				guard();
				return token;
			},
			hostAuthorized(token) {
				guard();
				if (!hostGate) throw fail();
				return hostGate.authorized(token);
			},
			availableActions() {
				guard();
				const actions = [];
				if (canConvert) actions.push("convert");
				if (input.recover && recoveryReceipt) {
					const r = recoveryReceipt, raw = states.get("vault").bytes;
					if (raw && digest(raw) === r.ciphertextSha256) {
						const file = parseVaultEnvelope(new TextDecoder("utf-8", { fatal: true }).decode(raw));
						if (file.vaultId === r.vaultId && file.hardwareCapsule === void 0) actions.push("finish-sealed-recovery");
					}
				}
				return actions;
			},
			/** Exact retained byte hashes, excluding ALL verifier data/incarnation evidence. */
			reviewSnapshot() {
				guard();
				return {
					profile: root,
					source: files.source,
					snapshot: Object.fromEntries([...states].map(([name, state]) => [files[name], digest(state.bytes)]))
				};
			},
			/** Synthetic source passwords in tests only; live caller must be a host-private human UI. */
			async convert(sourcePassword, destinationPassword, options = {}) {
				if (used || !canConvert) throw fail();
				used = true;
				try {
					guard(options.signal);
					if (states.get("pending").bytes === void 0) {
						guard(options.signal);
						const fd = openSync(files.pending, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_NONBLOCK, 384);
						try {
							writeFileSync(fd, "{\"version\":1,\"stage\":\"preparing\"}\n");
							fsyncSync(fd);
						} finally {
							closeSync(fd);
						}
						syncRoot();
						states.set("pending", owner.read(files.pending, 16777216));
						guard(options.signal);
					} else write("pending", "{\"version\":1,\"stage\":\"preparing\"}\n", options.signal);
					vault = new CredentialVault({ path: paths.vaultFile });
					const sealed = await vault.sealArchivedPassword(new TextDecoder("utf-8", { fatal: true }).decode(states.get("source").bytes), sourcePassword, destinationPassword, {
						signal: options.signal,
						assertCurrent: () => guard(options.signal)
					});
					guard(options.signal);
					if (selectionToInstall !== void 0) write("config", selectionToInstall, options.signal);
					const r = {
						version: 1,
						stage: "sealed",
						vaultId: sealed.vaultId,
						ciphertextSha256: digest(Buffer.from(sealed.ciphertext)),
						sourceSha256: digest(states.get("source").bytes),
						sourceConfigSha256: digest(states.get("sourceConfig").bytes),
						configSha256: digest(states.get("config").bytes)
					};
					write("pending", JSON.stringify(r) + "\n", options.signal);
					write("vault", sealed.ciphertext, options.signal);
					return finish(r, options.signal);
				} catch (error) {
					close();
					throw error;
				}
			},
			/** Explicit host recovery ONLY for a previously authenticated, sealed and durable output.
			* Digest is a positive receipt minted here, never != original and never source identity. */
			finishRecovery(options = {}) {
				if (used || !input.recover || !recoveryReceipt) throw fail();
				used = true;
				try {
					return finish(recoveryReceipt, options.signal);
				} catch (error) {
					close();
					throw error;
				}
			},
			close
		});
	} catch {
		close();
		throw fail();
	}
}
// src/vault/native-vault.ts
/** Production native owner. Admission is not a caller-supplied optional vaultId or sidecar. */
var NativeVault = class extends CredentialVault {
	root;
	admission;
	constructor(options) {
		const root = dirname(options.path);
		if (options.path !== join(root, "credentials.age.json")) throw new VaultError("UNSAFE_PATH");
		const admission = readNativeAdmission(root);
		super(options);
		this.root = root;
		this.admission = admission;
	}
	assertFileAdmission(vaultId) {
		try {
			const current = readNativeAdmission(this.root);
			if (current.stamp !== this.admission.stamp || current.version === 2 && vaultId !== current.vaultId) throw new VaultError("CORRUPT");
		} catch {
			throw new VaultError("CORRUPT");
		}
	}
};
// src/profile-version.ts
/**
* Profile files written by a newer Promi must not be read as "unknown, use defaults": the next
* save would overwrite the newer data. Refuse them clearly instead, like the SQLite stores do.
*/
var ProfileTooNewError = class extends Error {
	file;
	version;
	supported;
	constructor(file, version, supported) {
		super(`${file} was written by a newer Promi (format version ${String(version)}; this Promi reads up to ${String(supported)}). Update Promi to use this profile. The file was left unchanged.`);
		this.file = file;
		this.version = version;
		this.supported = supported;
		this.name = "ProfileTooNewError";
	}
};
/** Throw {@link ProfileTooNewError} when a parsed store document declares a newer `version`. */
function refuseNewerStore(document, supported, file) {
	if (typeof document !== "object" || document === null || !("version" in document)) return;
	const { version } = document;
	if (typeof version === "number" && Number.isInteger(version) && version > supported) throw new ProfileTooNewError(file, version, supported);
}
// src/settings-file.ts
/** Read one user-editable JSON settings file without ever treating a broken file as absent. */
function readSettingsJson(path) {
	const unreadable = {
		kind: "unreadable",
		message: "Settings file is unsafe, unreadable, too large, or invalid JSON."
	};
	let fd;
	try {
		const valid = (stat) => {
			if (!process.getuid || !stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || (stat.mode & 3602) !== 0) throw new Error("Unsafe settings file");
		};
		let before;
		try {
			before = lstatSync(path);
		} catch (error) {
			if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return { kind: "missing" };
			throw error;
		}
		valid(before);
		if (typeof constants.O_NOFOLLOW !== "number") return unreadable;
		fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		const stat = fstatSync(fd);
		valid(stat);
		if (stat.dev !== before.dev || stat.ino !== before.ino || stat.size > 4194304) return unreadable;
		const bytes = Buffer.alloc(stat.size + 1);
		let length = 0;
		while (length < bytes.length) {
			const count = readSync(fd, bytes, length, bytes.length - length, length);
			if (!count) break;
			length += count;
		}
		const after = fstatSync(fd);
		valid(after);
		const leaf = lstatSync(path);
		valid(leaf);
		const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
		if (length !== stat.size || !same(stat, after) || !same(after, leaf)) return unreadable;
		const contents = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length));
		try {
			return {
				kind: "parsed",
				value: JSON.parse(contents)
			};
		} catch (error) {
			const location = error instanceof SyntaxError ? / \(line (\d+) column (\d+)\)$/u.exec(error.message) : null;
			const line = Number(location?.[1]), column = Number(location?.[2]);
			if (Number.isSafeInteger(line) && line > 0 && line <= 4194304 && Number.isSafeInteger(column) && column > 0 && column <= 4194304) return {
				kind: "unreadable",
				message: `Settings file is invalid JSON (line ${line} column ${column}).`
			};
			return unreadable;
		}
	} catch {
		return unreadable;
	} finally {
		if (fd !== void 0) closeSync(fd);
	}
}
function unreadableSettingsFile(file, path, message) {
	return {
		file,
		path,
		message: message.slice(0, 1e3)
	};
}
/** Refuse a save that would replace a file the user can still repair. */
var UnreadableSettingsFileError = class extends Error {
	unreadable;
	constructor(unreadable) {
		super(`${basename(unreadable.path)} could not be read (${unreadable.message}). Fix the file and try again, or reset it to defaults in Promi.`);
		this.unreadable = unreadable;
		this.name = "UnreadableSettingsFileError";
	}
};
/** Replace a settings file so a crash leaves either the old or the new complete contents. */
function writeSettingsFileDurably(path, contents) {
	if (readSettingsJson(path).kind === "unreadable") throw new Error("Refusing to overwrite unreadable settings");
	const temporary = `${path}.${randomUUID()}.tmp`;
	let renamed = false;
	try {
		const file = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 384);
		try {
			const bytes = Buffer.from(contents);
			let offset = 0;
			while (offset < bytes.length) offset += writeSync(file, bytes, offset, bytes.length - offset);
			fsyncSync(file);
		} finally {
			closeSync(file);
		}
		if (readSettingsJson(path).kind === "unreadable") throw new Error("Refusing to overwrite unreadable settings");
		renameSync(temporary, path);
		renamed = true;
	} finally {
		if (!renamed) try {
			unlinkSync(temporary);
		} catch {}
	}
	const directory = openSync(dirname(path), "r");
	try {
		fsyncSync(directory);
	} finally {
		closeSync(directory);
	}
}
/** Keep the broken file beside the profile so the user can recover anything in it. */
function setAsideSettingsFile(path, now = /* @__PURE__ */ new Date()) {
	const destination = `${path}.corrupt-${now.toISOString().replace(/[:.]/g, "-")}`;
	renameSync(path, destination);
	return destination;
}
// src/config-registry.ts
var configKeySchema = string().trim().min(1).max(160).regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/);
var configOperationNameSchema = string().trim().min(1).max(80).regex(/^[a-z][a-z0-9_-]*$/);
function defineConfig(definition) {
	return definition;
}
var ConfigRegistry = class {
	definitions = /* @__PURE__ */ new Map();
	constructor(definitions) {
		for (const raw of definitions) {
			const key = configKeySchema.parse(raw.key);
			if (this.definitions.has(key)) throw new Error(`Duplicate config definition: ${key}`);
			if (!Number.isInteger(raw.schemaVersion) || raw.schemaVersion < 1) throw new Error(`Invalid schema version for config ${key}`);
			for (const operation of [...Object.keys(raw.reads), ...Object.keys(raw.mutations)]) configOperationNameSchema.parse(operation);
			if (!raw.reads.get) throw new Error(`Config ${key} must define a redacted get operation`);
			const definition = {
				...raw,
				key
			};
			definition.storedSchema.parse(definition.defaultValue);
			this.definitions.set(key, definition);
		}
	}
	keys() {
		return [...this.definitions.keys()].sort();
	}
	definition(key) {
		const parsed = configKeySchema.parse(key);
		const definition = this.definitions.get(parsed);
		if (!definition) throw new Error(`Unknown config: ${parsed}`);
		return definition;
	}
	defaultEntry(key) {
		const definition = this.definition(key);
		return {
			schemaVersion: definition.schemaVersion,
			revision: 0,
			value: definition.storedSchema.parse(structuredClone(definition.defaultValue))
		};
	}
	parseEntry(key, entry) {
		const definition = this.definition(key);
		let value = entry.value;
		if (entry.schemaVersion !== definition.schemaVersion) {
			if (!definition.migrate) return this.defaultEntry(key);
			value = definition.migrate(value, entry.schemaVersion);
		}
		return {
			schemaVersion: definition.schemaVersion,
			revision: Math.max(0, Math.trunc(entry.revision)),
			value: definition.storedSchema.parse(value)
		};
	}
	/** Whether a config is reached only through another config. */
	isInternal(key) {
		return this.definitions.get(key)?.internal === true;
	}
	search(query) {
		const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
		return [...this.definitions.values()].filter((definition) => {
			if (definition.internal) return false;
			if (terms.length === 0) return true;
			const haystack = [
				definition.key,
				definition.title,
				definition.description,
				...definition.keywords
			].join(" ").toLowerCase();
			return terms.every((term) => haystack.includes(term));
		}).sort((a, b) => a.key.localeCompare(b.key)).map(catalogEntry);
	}
	describe(key, entry, runtime) {
		const definition = this.definition(key);
		const parsed = this.parseEntry(key, entry);
		const value = this.runRead(key, "get", parsed, runtime, {});
		if (isPromiseLike(value)) throw new Error(`Config ${key} get must be synchronous`);
		return {
			...catalogEntry(definition),
			schemaVersion: definition.schemaVersion,
			revision: parsed.revision,
			value,
			operations: {
				reads: Object.fromEntries(Object.entries(definition.reads).map(([name, operation]) => [name, {
					description: operation.description,
					inputSchema: toJsonSchema(operation.inputSchema),
					outputSchema: toJsonSchema(operation.outputSchema)
				}])),
				mutations: Object.fromEntries(Object.entries(definition.mutations).map(([name, operation]) => [name, {
					description: operation.description,
					inputSchema: toJsonSchema(operation.inputSchema)
				}]))
			}
		};
	}
	runRead(key, operationName, entry, runtime, input) {
		const operation = this.definition(key).reads[configOperationNameSchema.parse(operationName)];
		if (!operation) throw new Error(`Config ${key} has no read operation ${operationName}`);
		const parsedEntry = this.parseEntry(key, entry);
		const parsedInput = operation.inputSchema.parse(input);
		return parseReadOutput(operation, operation.run({
			value: parsedEntry.value,
			revision: parsedEntry.revision,
			runtime
		}, parsedInput));
	}
	prepareMutation(key, operationName, entry, runtime, input) {
		const definition = this.definition(key);
		const operation = definition.mutations[configOperationNameSchema.parse(operationName)];
		if (!operation) throw new Error(`Config ${key} has no mutation ${operationName}`);
		const parsedEntry = this.parseEntry(key, entry);
		const parsedInput = operation.inputSchema.parse(input);
		const prepared = operation.prepare({
			value: parsedEntry.value,
			revision: parsedEntry.revision,
			runtime
		}, parsedInput);
		return {
			key: definition.key,
			operation: operationName,
			expectedRevision: parsedEntry.revision,
			schemaVersion: definition.schemaVersion,
			value: definition.storedSchema.parse(prepared.value),
			...prepared.confirmation ? { confirmation: prepared.confirmation } : {},
			effects: prepared.effects ?? []
		};
	}
};
function catalogEntry(definition) {
	return {
		key: definition.key,
		title: definition.title,
		description: definition.description,
		reads: Object.keys(definition.reads).sort(),
		mutations: Object.keys(definition.mutations).sort()
	};
}
function isPromiseLike(value) {
	return typeof value?.then === "function";
}
/** Validate a read result, awaiting it first when the operation is asynchronous. */
function parseReadOutput(operation, output) {
	return isPromiseLike(output) ? Promise.resolve(output).then((value) => operation.outputSchema.parse(value)) : operation.outputSchema.parse(output);
}
function toJsonSchema(schema) {
	return toJSONSchema(schema, {
		target: "draft-7",
		unrepresentable: "any"
	});
}
// src/configs/credential-routes.ts
var sourceEnvSchema = string().trim().min(1).max(160).regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
var exposedEnvSchema = sourceEnvSchema.refine((name) => /(auth|cookie|credential|key|password|secret|session|token)/i.test(name), "Masked environment aliases must use a credential-like name");
var hostSchema = string().trim().toLowerCase().min(1).max(253).refine((host) => {
	if (host.includes("*") || host.includes(":") || host.startsWith(".") || host.endsWith(".")) return false;
	const labels = host.split(".");
	return labels.length >= 2 && labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}, "Enter one exact DNS hostname without a scheme, port, or wildcard");
var pathPrefixSchema = string().trim().startsWith("/").max(1e3).refine((path) => !/[\r\n]/.test(path), "Path prefixes cannot contain line breaks");
var headerNameSchema = string().trim().min(1).max(80).regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/).refine((name) => ![
	"connection",
	"content-length",
	"host",
	"proxy-authorization",
	"transfer-encoding"
].includes(name.toLowerCase()), "This header cannot be used for credential injection");
var credentialInjectionSchema = discriminatedUnion("kind", [
	object$1({ kind: literal("bearer") }).strict(),
	object$1({
		kind: literal("header"),
		name: headerNameSchema
	}).strict(),
	object$1({
		kind: literal("basic"),
		username: string().min(1).max(200).regex(/^[^:\r\n]+$/, "Basic-auth usernames cannot contain colons or line breaks")
	}).strict()
]);
var legacyCredentialRouteSchema = object$1({
	id: uuid$2(),
	enabled: boolean(),
	sourceEnv: sourceEnvSchema,
	host: hostSchema,
	pathPrefix: pathPrefixSchema.optional(),
	injection: credentialInjectionSchema
}).strict();
var credentialRouteSchema = object$1({
	id: uuid$2(),
	enabled: boolean(),
	sourceEnvs: array(sourceEnvSchema).min(1).max(20),
	exposeAs: array(exposedEnvSchema).max(20).default([]),
	host: hostSchema,
	pathPrefix: pathPrefixSchema.optional(),
	injection: credentialInjectionSchema
}).strict();
/** Routes are user-created grants. Never add destinations during defaulting or migration. */
var DEFAULT_CREDENTIAL_ROUTES = [];
var storedSchema$6 = array(credentialRouteSchema).max(100);
var publicRouteSchema = credentialRouteSchema.extend({
	available: boolean(),
	availableSourceEnv: sourceEnvSchema.optional()
});
var publicListSchema = array(publicRouteSchema).max(100);
var routeInputSchema = credentialRouteSchema.omit({ id: true }).extend({ enabled: boolean().default(true) });
var routeChangesSchema = object$1({
	enabled: boolean().optional(),
	sourceEnvs: array(sourceEnvSchema).min(1).max(20).optional(),
	exposeAs: array(exposedEnvSchema).max(20).optional(),
	host: hostSchema.optional(),
	pathPrefix: pathPrefixSchema.optional(),
	injection: credentialInjectionSchema.optional()
}).strict().refine((changes) => Object.keys(changes).length > 0, "At least one route field is required");
var updateInputSchema = object$1({
	id: uuid$2(),
	changes: routeChangesSchema
}).strict();
var idInputSchema = object$1({ id: uuid$2() }).strict();
var credentialRoutesConfig = defineConfig({
	key: "core.credential_routes",
	title: "Credential routes",
	description: "Inject fallback host credentials into exact HTTPS destinations and optionally expose masked environment aliases; guide: promi://configs/credentials.md",
	keywords: [
		"credential",
		"environment",
		"alias",
		"fallback",
		"proxy",
		"authentication",
		"bearer",
		"header",
		"basic"
	],
	schemaVersion: 2,
	storedSchema: storedSchema$6,
	defaultValue: DEFAULT_CREDENTIAL_ROUTES,
	migrate: (value, schemaVersion) => {
		if (schemaVersion !== 1) throw new Error(`Unsupported credential-routes schema ${schemaVersion}`);
		return array(legacyCredentialRouteSchema).max(100).parse(value).map((route) => ({
			id: route.id,
			enabled: route.enabled,
			sourceEnvs: [route.sourceEnv],
			exposeAs: [],
			host: route.host,
			...route.pathPrefix ? { pathPrefix: route.pathPrefix } : {},
			injection: route.injection
		}));
	},
	reads: {
		get: {
			description: "List credential routes and availability without returning secret values",
			inputSchema: object$1({}).strict(),
			outputSchema: publicListSchema,
			run: ({ value, runtime }) => storedSchema$6.parse(value).map((route) => {
				const availableSourceEnv = route.sourceEnvs.find((name) => runtime.environmentAvailable(name));
				return {
					...route,
					available: availableSourceEnv !== void 0,
					...availableSourceEnv ? { availableSourceEnv } : {}
				};
			})
		},
		find: {
			description: "Read one credential route by ID",
			inputSchema: idInputSchema,
			outputSchema: publicRouteSchema.nullable(),
			run: ({ value, runtime }, input) => {
				const { id } = idInputSchema.parse(input);
				const route = storedSchema$6.parse(value).find((candidate) => candidate.id === id);
				if (!route) return null;
				const availableSourceEnv = route.sourceEnvs.find((name) => runtime.environmentAvailable(name));
				return {
					...route,
					available: availableSourceEnv !== void 0,
					...availableSourceEnv ? { availableSourceEnv } : {}
				};
			}
		}
	},
	mutations: {
		create: {
			description: "Create an exact-host HTTPS credential route",
			inputSchema: routeInputSchema,
			prepare: ({ value }, input) => {
				const current = storedSchema$6.parse(value);
				const route = credentialRouteSchema.parse({
					...routeInputSchema.parse(input),
					id: randomUUID()
				});
				assertSafeCredentialRoute(route);
				return {
					value: [...current, route],
					confirmation: routeConfirmation("Add credential route?", route),
					effects: ["abort-bash", "refresh-credentials"]
				};
			}
		},
		update: {
			description: "Update an existing credential route",
			inputSchema: updateInputSchema,
			prepare: ({ value }, input) => {
				const current = storedSchema$6.parse(value);
				const update = updateInputSchema.parse(input);
				const index = current.findIndex((route) => route.id === update.id);
				if (index < 0) throw new Error(`Unknown credential route: ${update.id}`);
				const route = credentialRouteSchema.parse({
					...current[index],
					...update.changes
				});
				assertSafeCredentialRoute(route);
				const next = [...current];
				next[index] = route;
				return {
					value: next,
					confirmation: routeConfirmation("Change credential route?", route),
					effects: ["abort-bash", "refresh-credentials"]
				};
			}
		},
		remove: {
			description: "Remove a credential route",
			inputSchema: idInputSchema,
			prepare: ({ value }, input) => {
				const current = storedSchema$6.parse(value);
				const { id } = idInputSchema.parse(input);
				const route = current.find((candidate) => candidate.id === id);
				if (!route) throw new Error(`Unknown credential route: ${id}`);
				return {
					value: current.filter((candidate) => candidate.id !== id),
					confirmation: {
						title: "Remove credential route?",
						message: `Stop injecting ${route.sourceEnvs.join(" or ")} into HTTPS requests to ${route.host}${route.pathPrefix ?? ""}?`,
						severity: "security"
					},
					effects: ["abort-bash", "refresh-credentials"]
				};
			}
		}
	}
});
function assertSafeCredentialRoute(route) {
	if (route.pathPrefix && route.exposeAs.length > 0) throw new Error("Masked environment aliases cannot be combined with a path-scoped route");
}
function routeConfirmation(title, route) {
	const method = route.injection.kind === "bearer" ? "an Authorization Bearer header" : route.injection.kind === "basic" ? `Basic authentication as ${route.injection.username}` : `the ${route.injection.name} header`;
	const exposure = route.exposeAs.length > 0 ? ` Commands will see masked sentinels in ${route.exposeAs.join(", ")}.` : "";
	return {
		title,
		message: `Use the first available credential from ${route.sourceEnvs.join(", ")} as ${method} only for HTTPS requests to ${route.host}${route.pathPrefix ?? ""}.${exposure} Real credential values remain hidden from commands.`,
		severity: "security"
	};
}
// src/configs/compaction.ts
var storedSchema$5 = compactionModelSettingsSchema;
var updateSchema$2 = compactionModelSettingsUpdateSchema;
/**
* The model that writes chat summaries when a long conversation is compacted. An empty model keeps
* Pi's default, which summarizes with each chat's own model.
*/
var compactionConfig = defineConfig({
	key: "core.compaction",
	title: "Compaction model",
	description: "Model and effort that write chat summaries when a long conversation is compacted; empty uses each chat's own model. Guide: promi://configs/compaction.md",
	keywords: [
		"compaction",
		"compact",
		"summary",
		"summaries",
		"context",
		"model",
		"thinking",
		"effort"
	],
	schemaVersion: 1,
	storedSchema: storedSchema$5,
	defaultValue: { ...DEFAULT_COMPACTION_MODEL_SETTINGS },
	reads: { get: {
		description: "Read the compaction model and effort",
		inputSchema: object$1({}).strict(),
		outputSchema: storedSchema$5,
		run: ({ value }) => value
	} },
	mutations: { set: {
		description: "Choose an enabled provider/model for compaction summaries, or \"\" to use each chat's own model, and optionally its effort (\"inherit\" uses the chat's effort)",
		inputSchema: updateSchema$2,
		prepare: ({ value, runtime }, input) => {
			const next = nextCompactionSettings(storedSchema$5.parse(value), updateSchema$2.parse(input), runtime);
			return {
				value: next,
				confirmation: {
					title: "Change the compaction model?",
					message: next.model ? `Write chat summaries with ${next.model} (${thinkingLabel(next.thinking)}). If it can't be used, chats fall back to their own model.` : "Write chat summaries with each chat's own model.",
					severity: "normal"
				}
			};
		}
	} }
});
/** Apply an update, rejecting a model that is unknown or disabled in Settings → Models. */
function nextCompactionSettings(current, update, runtime) {
	const next = storedSchema$5.parse({
		...current,
		...update
	});
	if (update.model) {
		const separator = update.model.indexOf("/");
		const provider = update.model.slice(0, separator);
		const id = update.model.slice(separator + 1);
		if (!runtime.modelEnabled) throw new Error("Model availability is not known yet; try again in a moment");
		if (!runtime.modelEnabled(provider, id)) throw new Error(`Model ${update.model} is unknown or disabled; enable it in Settings → Models first`);
	}
	return next;
}
function thinkingLabel(thinking) {
	return thinking === "inherit" ? "the chat's effort" : `${thinking} effort`;
}
// src/configs/dictation.ts
var storedSchema$4 = dictationSettingsSchema;
var updateSchema$1 = dictationSettingsUpdateSchema;
/**
* Dictation in the composer: the language people speak and the names it should spell right. The
* transcription itself comes from a plugin; these settings are passed to whichever one is on.
*/
var dictationConfig = defineConfig({
	key: "core.dictation",
	title: "Dictation",
	description: "Language and vocabulary for dictating messages with the composer's microphone, used by whichever dictation plugin is on. Guide: promi://configs/dictation.md",
	keywords: [
		"dictation",
		"dictate",
		"voice",
		"speech",
		"microphone",
		"mic",
		"transcribe",
		"transcription",
		"language",
		"vocabulary",
		"words",
		"names"
	],
	schemaVersion: 1,
	storedSchema: storedSchema$4,
	defaultValue: {
		language: DEFAULT_DICTATION_SETTINGS.language,
		vocabulary: []
	},
	reads: { get: {
		description: "Read the dictation language and vocabulary",
		inputSchema: object$1({}).strict(),
		outputSchema: storedSchema$4,
		run: ({ value }) => value
	} },
	mutations: { set: {
		description: "Set the dictation language (ISO 639-1 code such as \"en\") and/or replace the vocabulary: words or names to spell right, each with optional soundsLike forms it is misheard as",
		inputSchema: updateSchema$1,
		prepare: ({ value }, input) => {
			const next = nextDictationSettings(storedSchema$4.parse(value), updateSchema$1.parse(input));
			return {
				value: next,
				confirmation: {
					title: "Change dictation settings?",
					message: `Dictate in ${languageName(next.language)}${next.vocabulary.length > 0 ? `, spelling ${vocabularySummary(next)}` : ""}.`,
					severity: "normal"
				}
			};
		}
	} }
});
function nextDictationSettings(current, update) {
	const vocabulary = update.vocabulary ?? current.vocabulary;
	const seen = /* @__PURE__ */ new Set();
	const unique = vocabulary.filter((hint) => {
		const key = hint.text.toLocaleLowerCase();
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
	return storedSchema$4.parse({
		language: update.language ?? current.language,
		vocabulary: unique
	});
}
function languageName(code) {
	try {
		return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code;
	} catch {
		return code;
	}
}
function vocabularySummary(settings) {
	const names = settings.vocabulary.slice(0, 5).map((hint) => hint.text).join(", ");
	return settings.vocabulary.length > 5 ? `${names} and ${String(settings.vocabulary.length - 5)} more` : names;
}
// src/configs/model-selector.ts
var modelSelectorConfig = defineConfig({
	key: "core.model_selector",
	title: "Model Selector",
	description: "Optional composer slider over your ordered model-and-effort pairs. First rank is full/right. Never changes a chat's selection when configured. Guide: promi://configs/model-selector.md",
	keywords: [
		"model",
		"selector",
		"slider",
		"rank",
		"preset",
		"effort"
	],
	schemaVersion: 1,
	storedSchema: modelSelectorSettingsSchema,
	defaultValue: {
		enabled: false,
		pairs: []
	},
	reads: { get: {
		description: "Read the toggle and ordered model-and-effort pairs",
		inputSchema: object$1({}).strict(),
		outputSchema: modelSelectorSettingsSchema,
		run: ({ value }) => value
	} },
	mutations: { set: {
		description: "Change the toggle or replace the user-authored ordered pairs; retain unavailable pairs for repair, without selecting a model or changing any chat",
		inputSchema: modelSelectorSettingsUpdateSchema,
		prepare: ({ value }, input) => {
			const { expectedRevision: _expectedRevision, ...update } = modelSelectorSettingsUpdateSchema.parse(input);
			const next = modelSelectorSettingsSchema.parse({
				...modelSelectorSettingsSchema.parse(value),
				...update
			});
			return {
				value: next,
				confirmation: {
					title: "Change Model Selector?",
					message: `${next.enabled ? "Enable" : "Disable"} the composer slider with ${next.pairs.length} ranked pairs. Rank 1 is at the right. Existing chat selections stay unchanged.`,
					severity: "normal"
				}
			};
		}
	} }
});
// src/configs/models.ts
var storedSchema$3 = productConfigSchema.shape.models;
var modelsConfig = defineConfig({
	key: "core.models",
	title: "Model visibility",
	description: "Provider and model visibility overrides",
	keywords: [
		"model",
		"provider",
		"visibility",
		"enable",
		"disable"
	],
	schemaVersion: 1,
	storedSchema: storedSchema$3,
	defaultValue: {
		providerOverrides: {},
		modelOverrides: {}
	},
	reads: { get: {
		description: "Read provider and model visibility overrides",
		inputSchema: object$1({}).strict(),
		outputSchema: storedSchema$3,
		run: ({ value }) => value
	} },
	mutations: {}
});
// src/configs/plugins.ts
var storedSchema$2 = productConfigSchema.shape.plugins;
var pluginsConfig = defineConfig({
	key: "core.plugins",
	title: "Plugin preferences",
	description: "Plugin activation overrides and schema-owned settings",
	keywords: [
		"plugin",
		"extension",
		"integration",
		"enable",
		"disable"
	],
	schemaVersion: 1,
	storedSchema: storedSchema$2,
	defaultValue: {
		overrides: {},
		configurations: {}
	},
	reads: { get: {
		description: "Read plugin activation overrides and stored settings",
		inputSchema: object$1({}).strict(),
		outputSchema: storedSchema$2,
		run: ({ value }) => value
	} },
	mutations: {}
});
// src/configs/private-credentials.ts
/**
* Only references live here. Grants/UUIDs remain encrypted in CredentialVault.
* The private host selection flow, never the generic config dispatcher, owns mutations.
*/
var privateCredentialsConfig = defineConfig({
	key: "core.private_credentials",
	internal: true,
	title: "Private credential selections",
	description: "Non-secret Vault references for host-owned model and MCP credential slots; references do not authorize use.",
	keywords: [
		"vault",
		"credential",
		"model",
		"mcp"
	],
	schemaVersion: 1,
	storedSchema: privateCredentialReferencesSchema,
	defaultValue: { references: {} },
	reads: { get: {
		description: "Read selected references, never credential values or grants",
		inputSchema: object$1({}).strict(),
		outputSchema: privateCredentialReferencesSchema,
		run: ({ value }) => value
	} },
	mutations: {}
});
// src/configs/sandbox.ts
var storedSchema$1 = productConfigSchema.shape.sandbox;
var publicSchema = storedSchema$1.extend({ githubTokenAvailable: boolean() });
var updateSchema = object$1({
	enabled: boolean().optional(),
	passGithubToken: boolean().optional()
}).strict().refine((input) => input.enabled !== void 0 || input.passGithubToken !== void 0, "At least one sandbox setting is required");
/**
* Stored in config.json under `core.sandbox`, but not offered to the assistant directly: it reads
* and changes these settings through `core.security`.
*/
var sandboxConfig = defineConfig({
	key: "core.sandbox",
	internal: true,
	title: "Sandbox",
	description: "Filesystem isolation and protected credentials for Bash commands; guide: promi://configs/sandbox.md",
	keywords: [
		"bash",
		"security",
		"github",
		"token",
		"credential",
		"filesystem"
	],
	schemaVersion: 1,
	storedSchema: storedSchema$1,
	defaultValue: {
		enabled: true,
		passGithubToken: false
	},
	reads: { get: {
		description: "Read sandbox settings and GitHub credential availability",
		inputSchema: object$1({}).strict(),
		outputSchema: publicSchema,
		run: ({ value, runtime }) => ({
			...storedSchema$1.parse(value),
			githubTokenAvailable: runtime.environmentAvailable("GH_TOKEN")
		})
	} },
	mutations: { update: {
		description: "Enable or disable sandboxing and protected GitHub authentication",
		inputSchema: updateSchema,
		prepare: ({ value }, input) => {
			const current = storedSchema$1.parse(value);
			const update = updateSchema.parse(input);
			const next = storedSchema$1.parse({
				...current,
				...update
			});
			const changes = [...update.enabled === void 0 ? [] : [update.enabled ? "Future Bash commands will be limited to trusted folders and protected host capabilities." : "Bash commands will run with your account’s filesystem and network access, real home directory, and inherited environment (including credentials). Trusted folder limits and protected credential routing will not apply to Bash."], ...update.passGithubToken === void 0 ? [] : [update.passGithubToken ? "GitHub authentication will be injected automatically into approved HTTPS requests without exposing the real credential to commands." : "Future Bash commands will no longer receive protected GitHub authentication."]];
			return {
				value: next,
				confirmation: {
					title: update.enabled === void 0 ? update.passGithubToken ? "Proxy GitHub authentication?" : "Stop proxying GitHub authentication?" : update.passGithubToken === void 0 ? update.enabled ? "Turn on Bash protection?" : "Run Bash without protection?" : "Change Bash security settings?",
					message: changes.join("\n\n"),
					severity: "security"
				},
				effects: ["abort-bash", "refresh-credentials"]
			};
		}
	} }
});
// src/configs/timezone.ts
var storedSchema = object$1({ value: productConfigSchema.shape.timezone }).strict();
var outputSchema = storedSchema;
var setInputSchema = object$1({ value: productConfigSchema.shape.timezone.unwrap() }).strict();
var timezoneConfig = defineConfig({
	key: "core.timezone",
	title: "Timezone",
	description: "The timezone used for schedules and date-sensitive settings",
	keywords: [
		"time",
		"schedule",
		"automation",
		"iana"
	],
	schemaVersion: 1,
	storedSchema,
	defaultValue: {},
	reads: { get: {
		description: "Read the configured timezone",
		inputSchema: object$1({}).strict(),
		outputSchema,
		run: ({ value }) => value
	} },
	mutations: {
		set: {
			description: "Set the timezone",
			inputSchema: setInputSchema,
			prepare: ({ value }, input) => {
				const current = storedSchema.parse(value);
				const update = setInputSchema.parse(input);
				return {
					value: { value: update.value },
					confirmation: {
						title: "Change timezone?",
						message: `Use ${update.value} for schedules and date-sensitive settings?`,
						severity: "normal"
					},
					effects: current.value === update.value ? [] : ["reload-extensions"]
				};
			}
		},
		initialize: {
			description: "Set the timezone only when none has been configured",
			inputSchema: setInputSchema,
			prepare: ({ value }, input) => {
				const current = storedSchema.parse(value);
				const update = setInputSchema.parse(input);
				return { value: current.value ? current : { value: update.value } };
			}
		}
	}
});
// src/configs/index.ts
var PRODUCT_CONFIG_KEYS = {
	compaction: compactionConfig.key,
	credentialRoutes: credentialRoutesConfig.key,
	dictation: dictationConfig.key,
	modelSelector: modelSelectorConfig.key,
	models: modelsConfig.key,
	plugins: pluginsConfig.key,
	privateCredentials: privateCredentialsConfig.key,
	sandbox: sandboxConfig.key,
	timezone: timezoneConfig.key
};
var productConfigRegistry = new ConfigRegistry([
	compactionConfig,
	credentialRoutesConfig,
	dictationConfig,
	modelSelectorConfig,
	modelsConfig,
	pluginsConfig,
	privateCredentialsConfig,
	sandboxConfig,
	timezoneConfig
]);
// src/product-config.ts
var STORE_VERSION = 4;
var LEGACY_META_CHATS_PLUGIN_ID = "pi-keep-me-updated";
var META_CHATS_PLUGIN_ID = "pi-meta-chats";
var storedEntrySchema = object$1({
	schemaVersion: number().int().positive(),
	revision: number().int().nonnegative(),
	value: unknown()
}).strict();
var storedDocumentSchema = object$1({
	version: literal(STORE_VERSION),
	configs: record(string().min(1).max(160), storedEntrySchema)
}).strict();
var legacyStoredConfigV3Schema = object$1({
	version: literal(3),
	timezone: productConfigSchema.shape.timezone,
	sandbox: productConfigSchema.shape.sandbox,
	plugins: productConfigSchema.shape.plugins,
	models: productConfigSchema.shape.models
}).strict();
var legacyStoredConfigV2Schema = object$1({
	version: literal(2),
	sandbox: productConfigSchema.shape.sandbox,
	plugins: productConfigSchema.shape.plugins
}).strict();
var legacyStoredConfigV1Schema = object$1({
	version: literal(1),
	sandbox: productConfigSchema.shape.sandbox
}).strict();
/** Own durable configuration definitions without ever persisting credential values. */
var ProductConfigStore = class {
	paths;
	document = defaultDocument();
	unreadableFile;
	githubToken;
	listeners = /* @__PURE__ */ new Set();
	env;
	resolveGithubToken;
	modelEnabled;
	pluginSetupOwner;
	constructor(paths, options = {}) {
		this.paths = paths;
		this.env = options.env ?? process.env;
		this.resolveGithubToken = options.resolveGithubToken ?? (() => githubTokenFromCli(this.env));
		this.load();
		this.refreshCredentials();
		if (this.canAutoWrite()) this.write();
	}
	/** The broken config.json Promi is refusing to use or overwrite, if any. */
	unreadable() {
		return this.unreadableFile;
	}
	/** Set an unreadable config.json aside and start again from protected defaults. */
	resetUnreadable(now = /* @__PURE__ */ new Date()) {
		this.assertPluginMutationAccess();
		this.load();
		if (this.unreadableFile) {
			if (existsSync(this.paths.configFile)) setAsideSettingsFile(this.paths.configFile, now);
			this.document = defaultDocument();
			this.unreadableFile = void 0;
		}
		this.refreshCredentials();
		this.write();
		this.publish();
		return this.snapshot();
	}
	snapshot() {
		const timezone = this.timezoneValue();
		return {
			value: {
				...timezone ? { timezone } : {},
				sandbox: { ...this.sandboxValue() },
				plugins: clonePlugins(this.pluginsValue()),
				models: cloneModels(this.modelsValue()),
				modelSelector: structuredClone(this.modelSelectorValue()),
				compaction: { ...this.compactionValue() },
				dictation: cloneDictation(this.dictationValue())
			},
			revisions: Object.fromEntries(productConfigRegistry.keys().map((key) => [key, this.entry(key).revision])),
			availability: { githubToken: Boolean(this.githubToken) }
		};
	}
	/**
	* Let settings that name a chat model reject unknown or disabled ones. Model settings are built
	* from this store, so the check is attached once both exist.
	*/
	setModelAvailability(modelEnabled) {
		this.modelEnabled = modelEnabled;
	}
	/** The model that writes compaction summaries; an empty model means each chat's own. */
	compactionModel() {
		return { ...this.compactionValue() };
	}
	/** The language people dictate in and the words dictation should spell right. */
	dictation() {
		return cloneDictation(this.dictationValue());
	}
	/** Compatibility adapter for the existing renderer and authenticated HTTP update surface. */
	update(input) {
		const update = productConfigUpdateSchema.parse(input);
		const replacements = /* @__PURE__ */ new Map();
		if (update.timezone !== void 0 || update.initializeTimezone !== void 0) {
			const current = this.timezoneEntryValue();
			replacements.set(PRODUCT_CONFIG_KEYS.timezone, { value: update.timezone ?? current.value ?? update.initializeTimezone });
		}
		if (update.sandbox) replacements.set(PRODUCT_CONFIG_KEYS.sandbox, {
			...this.sandboxValue(),
			...update.sandbox
		});
		if (update.plugins) {
			const current = this.pluginsValue();
			replacements.set(PRODUCT_CONFIG_KEYS.plugins, {
				overrides: {
					...current.overrides,
					...update.plugins.overrides
				},
				configurations: mergePluginConfigurations(current.configurations, update.plugins.configurations)
			});
		}
		if (update.models) {
			const current = this.modelsValue();
			replacements.set(PRODUCT_CONFIG_KEYS.models, {
				providerOverrides: {
					...current.providerOverrides,
					...update.models.providerOverrides
				},
				modelOverrides: {
					...current.modelOverrides,
					...update.models.modelOverrides
				}
			});
		}
		if (update.modelSelector) {
			const expected = update.modelSelector.expectedRevision;
			if (expected !== void 0 && expected !== this.entry(PRODUCT_CONFIG_KEYS.modelSelector).revision) throw new Error("Model Selector changed in another window. Review the latest list and try again.");
			replacements.set(PRODUCT_CONFIG_KEYS.modelSelector, productConfigRegistry.prepareMutation(PRODUCT_CONFIG_KEYS.modelSelector, "set", this.entry(PRODUCT_CONFIG_KEYS.modelSelector), this.runtimeContext(), update.modelSelector).value);
		}
		if (update.compaction) replacements.set(PRODUCT_CONFIG_KEYS.compaction, productConfigRegistry.prepareMutation(PRODUCT_CONFIG_KEYS.compaction, "set", this.entry(PRODUCT_CONFIG_KEYS.compaction), this.runtimeContext(), update.compaction).value);
		if (update.dictation) replacements.set(PRODUCT_CONFIG_KEYS.dictation, productConfigRegistry.prepareMutation(PRODUCT_CONFIG_KEYS.dictation, "set", this.entry(PRODUCT_CONFIG_KEYS.dictation), this.runtimeContext(), update.dictation).value);
		this.replaceValues(replacements);
		return this.snapshot();
	}
	reload(owner) {
		this.assertPluginMutationAccess(owner);
		this.load();
		this.refreshCredentials();
		if (this.canAutoWrite()) this.write();
		this.publish();
		return this.snapshot();
	}
	searchConfigs(query = "") {
		return productConfigRegistry.search(query);
	}
	/** Whether a config is reached only through another config, such as the sandbox through security. */
	isInternalConfig(key) {
		return productConfigRegistry.isInternal(key);
	}
	describeConfig(key) {
		return productConfigRegistry.describe(key, this.entry(key), this.runtimeContext());
	}
	/** Run one read; asynchronous reads return a promise. `services` adds per-call capabilities. */
	readConfig(key, operation, input, services = {}) {
		return productConfigRegistry.runRead(key, operation, this.entry(key), {
			...this.runtimeContext(),
			...services
		}, input);
	}
	prepareConfigMutation(key, operation, input, expectedRevision) {
		this.assertWritableSchemaVersion(key);
		const entry = this.entry(key);
		if (expectedRevision !== void 0 && expectedRevision !== entry.revision) throw new Error(`Config ${key} changed: expected revision ${expectedRevision}, current revision ${entry.revision}`);
		return productConfigRegistry.prepareMutation(key, operation, entry, this.runtimeContext(), input);
	}
	commitConfigMutation(prepared) {
		const current = this.entry(prepared.key);
		if (current.revision !== prepared.expectedRevision) throw new Error(`Config ${prepared.key} changed: expected revision ${prepared.expectedRevision}, current revision ${current.revision}`);
		this.replaceValues(/* @__PURE__ */ new Map([[prepared.key, prepared.value]]));
		return this.describeConfig(prepared.key);
	}
	/** Credential for the trusted sandbox proxy; never pass this value to the command environment. */
	githubTokenForSandbox() {
		if (!this.sandboxValue().passGithubToken) return void 0;
		return this.githubToken;
	}
	/** Resolve enabled custom routes for a one-shot trusted worker without exposing values publicly. */
	credentialRoutesForSandbox() {
		const resolved = [];
		const exposedValues = /* @__PURE__ */ new Map();
		for (const route of this.credentialRoutesValue()) {
			assertSafeCredentialRoute(route);
			if (!route.enabled) continue;
			const sourceEnv = route.sourceEnvs.find((name) => Boolean(this.env[name]?.trim()));
			if (!sourceEnv) continue;
			const value = this.env[sourceEnv];
			if (!value) continue;
			if (/[\r\n]/.test(value)) throw new Error(`Credential ${sourceEnv} contains unsupported line breaks`);
			for (const name of route.exposeAs) {
				const previous = exposedValues.get(name);
				if (previous !== void 0 && previous !== value) throw new Error(`Credential environment alias ${name} maps to multiple values`);
				exposedValues.set(name, value);
			}
			resolved.push({
				...route,
				value
			});
		}
		return resolved;
	}
	/** Credential available to trusted core integrations without exposing it to the renderer. */
	githubTokenForCore() {
		return this.githubToken;
	}
	/** Metadata only. An unreadable/newer selection store must never mean legacy fallback. */
	privateCredentialSelections() {
		if (this.unreadableFile) throw new Error("Private credential selections are unavailable until settings are repaired.");
		this.assertWritableSchemaVersion(PRODUCT_CONFIG_KEYS.privateCredentials);
		const entry = this.entry(PRODUCT_CONFIG_KEYS.privateCredentials);
		const parsed = privateCredentialReferencesSchema.safeParse(entry.value);
		if (!parsed.success) throw new Error("Private credential selections are unavailable.");
		return {
			revision: entry.revision,
			references: { ...parsed.data.references }
		};
	}
	/**
	* Host-only selection publication, after UUID/source/destination approval in CredentialVault.
	* This stores no grants or values. Clearing is explicit; parse/write failure never clears it.
	*/
	setPrivateCredentialSelection(slot, reference, expectedRevision) {
		if (!privateCredentialSlotIdSchema.safeParse(slot).success || reference !== void 0 && !vaultReferenceSchema.safeParse(reference).success || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error("Invalid private credential selection.");
		const current = this.privateCredentialSelections();
		if (current.revision !== expectedRevision) throw new Error("Private credential selections changed. Review the latest selection and try again.");
		if (current.revision >= Number.MAX_SAFE_INTEGER) throw new Error("Private credential selection revision is exhausted.");
		const references = { ...current.references };
		if (reference === void 0) delete references[slot];
		else references[slot] = reference;
		const value = privateCredentialReferencesSchema.safeParse({ references });
		if (!value.success) throw new Error("Invalid private credential selection.");
		const next = {
			version: STORE_VERSION,
			configs: {
				...this.document.configs,
				[PRODUCT_CONFIG_KEYS.privateCredentials]: {
					schemaVersion: productConfigRegistry.definition(PRODUCT_CONFIG_KEYS.privateCredentials).schemaVersion,
					revision: current.revision + 1,
					value: value.data
				}
			}
		};
		writeSettingsFileDurably(this.paths.configFile, `${JSON.stringify(next, null, 2)}\n`);
		this.document = next;
		this.publish();
		return this.privateCredentialSelections();
	}
	/** Core-only capability; never a model or transport argument. */
	reservePluginSetup(owner) {
		if (this.pluginSetupOwner) throw new Error("Plugin setup already owns configuration publication");
		this.pluginSetupOwner = owner;
	}
	releasePluginSetup(owner) {
		if (this.pluginSetupOwner === owner) this.pluginSetupOwner = void 0;
	}
	assertPluginMutationAccess(owner) {
		if (this.pluginSetupOwner && this.pluginSetupOwner !== owner) throw new Error("Plugin setup owns configuration publication; finish or retry it from chat");
	}
	setPluginOverride(id, enabled, owner) {
		const pluginId = pluginIdSchema.parse(id);
		const current = this.pluginsValue();
		const overrides = { ...current.overrides };
		if (enabled === void 0) delete overrides[pluginId];
		else overrides[pluginId] = enabled;
		this.replaceValues(/* @__PURE__ */ new Map([[PRODUCT_CONFIG_KEYS.plugins, {
			...current,
			overrides
		}]]), owner);
		return this.snapshot();
	}
	setPluginConfiguration(id, configuration, owner) {
		const pluginId = pluginIdSchema.parse(id);
		const current = this.pluginsValue();
		this.replaceValues(/* @__PURE__ */ new Map([[PRODUCT_CONFIG_KEYS.plugins, {
			...current,
			configurations: mergePluginConfigurations(current.configurations, { [pluginId]: configuration })
		}]]), owner);
		return this.snapshot();
	}
	subscribe(listener) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	close() {
		this.listeners.clear();
	}
	entry(key) {
		const current = this.document.configs[key];
		return current ? productConfigRegistry.parseEntry(key, current) : productConfigRegistry.defaultEntry(key);
	}
	timezoneEntryValue() {
		return this.entry(PRODUCT_CONFIG_KEYS.timezone).value;
	}
	timezoneValue() {
		return this.timezoneEntryValue().value;
	}
	sandboxValue() {
		return this.entry(PRODUCT_CONFIG_KEYS.sandbox).value;
	}
	pluginsValue() {
		return this.entry(PRODUCT_CONFIG_KEYS.plugins).value;
	}
	modelsValue() {
		return this.entry(PRODUCT_CONFIG_KEYS.models).value;
	}
	modelSelectorValue() {
		return this.entry(PRODUCT_CONFIG_KEYS.modelSelector).value;
	}
	compactionValue() {
		return this.entry(PRODUCT_CONFIG_KEYS.compaction).value;
	}
	dictationValue() {
		return this.entry(PRODUCT_CONFIG_KEYS.dictation).value;
	}
	credentialRoutesValue() {
		return credentialRouteSchema.array().parse(this.entry(PRODUCT_CONFIG_KEYS.credentialRoutes).value);
	}
	runtimeContext() {
		return {
			environmentAvailable: (name) => name === "GH_TOKEN" ? Boolean(this.githubToken) : Boolean(this.env[name]?.trim()),
			...this.modelEnabled ? { modelEnabled: this.modelEnabled } : {}
		};
	}
	replaceValues(replacements, owner) {
		if (replacements.has(PRODUCT_CONFIG_KEYS.plugins)) this.assertPluginMutationAccess(owner);
		if (this.unreadableFile) throw new UnreadableSettingsFileError(this.unreadableFile);
		const configs = { ...this.document.configs };
		for (const [key, value] of replacements) {
			this.assertWritableSchemaVersion(key);
			const definition = productConfigRegistry.definition(key);
			const current = this.entry(key);
			configs[key] = {
				schemaVersion: definition.schemaVersion,
				revision: current.revision + 1,
				value: definition.storedSchema.parse(value)
			};
		}
		const next = {
			version: STORE_VERSION,
			configs
		};
		this.write(next);
		this.document = next;
		if (replacements.has(PRODUCT_CONFIG_KEYS.sandbox)) this.refreshCredentials();
		this.publish();
	}
	/** Unknown selected-mode semantics must not cause even an automatic formatting/default rewrite. */
	canAutoWrite() {
		if (this.unreadableFile) return false;
		const stored = this.document.configs[PRODUCT_CONFIG_KEYS.privateCredentials];
		return !stored || stored.schemaVersion <= productConfigRegistry.definition(PRODUCT_CONFIG_KEYS.privateCredentials).schemaVersion;
	}
	assertWritableSchemaVersion(key) {
		const stored = this.document.configs[key];
		const supported = productConfigRegistry.definition(key).schemaVersion;
		if (stored && stored.schemaVersion > supported) throw new Error(`Config ${key} uses newer schema version ${stored.schemaVersion}; this Promi supports ${supported}`);
	}
	load() {
		const unreadable = (message) => {
			this.document = defaultDocument();
			this.unreadableFile = unreadableSettingsFile("config", this.paths.configFile, message);
		};
		const file = readSettingsJson(this.paths.configFile);
		if (file.kind === "missing") {
			this.document = defaultDocument();
			this.unreadableFile = void 0;
			return;
		}
		if (file.kind === "unreadable") return unreadable(file.message);
		const document = this.parse(file.value);
		if (!document) return unreadable("Its contents are not Promi settings.");
		this.document = document;
		this.unreadableFile = void 0;
	}
	parse(raw) {
		refuseNewerStore(raw, STORE_VERSION, this.paths.configFile);
		try {
			const current = storedDocumentSchema.safeParse(raw);
			if (current.success) return normalizeDocument(current.data);
			const v3 = legacyStoredConfigV3Schema.safeParse(raw);
			if (v3.success) return documentFromLegacy(productConfigSchema.parse({
				timezone: v3.data.timezone,
				sandbox: v3.data.sandbox,
				plugins: v3.data.plugins,
				models: v3.data.models
			}));
			const v2 = legacyStoredConfigV2Schema.safeParse(raw);
			if (v2.success) return documentFromLegacy(productConfigSchema.parse({
				sandbox: v2.data.sandbox,
				plugins: v2.data.plugins,
				models: {
					providerOverrides: {},
					modelOverrides: {}
				}
			}));
			const v1 = legacyStoredConfigV1Schema.safeParse(raw);
			if (v1.success) return documentFromLegacy(productConfigSchema.parse({
				sandbox: v1.data.sandbox,
				plugins: {
					overrides: {},
					configurations: {}
				},
				models: {
					providerOverrides: {},
					modelOverrides: {}
				}
			}));
		} catch {}
	}
	refreshCredentials() {
		this.githubToken = this.env.GH_TOKEN?.trim() || (this.sandboxValue().passGithubToken ? this.resolveGithubToken() : void 0);
	}
	write(document = this.document) {
		mkdirSync(dirname(this.paths.configFile), { recursive: true });
		writeSettingsFileDurably(this.paths.configFile, `${JSON.stringify(document, null, 2)}\n`);
	}
	publish() {
		for (const listener of this.listeners) listener();
	}
};
function defaultDocument() {
	return {
		version: STORE_VERSION,
		configs: Object.fromEntries(productConfigRegistry.keys().map((key) => [key, productConfigRegistry.defaultEntry(key)]))
	};
}
function normalizeDocument(document) {
	const configs = { ...document.configs };
	for (const key of productConfigRegistry.keys()) try {
		const stored = configs[key];
		const supported = productConfigRegistry.definition(key).schemaVersion;
		if (stored && stored.schemaVersion > supported) continue;
		configs[key] = stored ? productConfigRegistry.parseEntry(key, stored) : productConfigRegistry.defaultEntry(key);
	} catch {
		if (key === PRODUCT_CONFIG_KEYS.privateCredentials) throw new Error("Invalid private credential selections.");
		configs[key] = productConfigRegistry.defaultEntry(key);
	}
	const storedPlugins = configs[PRODUCT_CONFIG_KEYS.plugins];
	const supportedPluginsVersion = productConfigRegistry.definition(PRODUCT_CONFIG_KEYS.plugins).schemaVersion;
	if (!storedPlugins || storedPlugins.schemaVersion <= supportedPluginsVersion) {
		const plugins = productConfigRegistry.parseEntry(PRODUCT_CONFIG_KEYS.plugins, storedPlugins ?? productConfigRegistry.defaultEntry(PRODUCT_CONFIG_KEYS.plugins));
		configs[PRODUCT_CONFIG_KEYS.plugins] = {
			...plugins,
			value: migrateMetaChatsPluginValue(plugins.value)
		};
	}
	return {
		version: STORE_VERSION,
		configs
	};
}
function documentFromLegacy(config) {
	const migratedPlugins = migrateMetaChatsPluginValue(config.plugins);
	const document = defaultDocument();
	document.configs[PRODUCT_CONFIG_KEYS.timezone] = {
		schemaVersion: 1,
		revision: 0,
		value: config.timezone ? { value: config.timezone } : {}
	};
	document.configs[PRODUCT_CONFIG_KEYS.sandbox] = {
		schemaVersion: 1,
		revision: 0,
		value: config.sandbox
	};
	document.configs[PRODUCT_CONFIG_KEYS.plugins] = {
		schemaVersion: 1,
		revision: 0,
		value: migratedPlugins
	};
	document.configs[PRODUCT_CONFIG_KEYS.models] = {
		schemaVersion: 1,
		revision: 0,
		value: config.models
	};
	return normalizeDocument(document);
}
function migrateMetaChatsPluginValue(plugins) {
	const overrides = { ...plugins.overrides };
	const configurations = { ...plugins.configurations };
	if (overrides[META_CHATS_PLUGIN_ID] === void 0 && overrides[LEGACY_META_CHATS_PLUGIN_ID] !== void 0) overrides[META_CHATS_PLUGIN_ID] = overrides[LEGACY_META_CHATS_PLUGIN_ID];
	if (configurations[META_CHATS_PLUGIN_ID] === void 0 && configurations[LEGACY_META_CHATS_PLUGIN_ID] !== void 0) configurations[META_CHATS_PLUGIN_ID] = configurations[LEGACY_META_CHATS_PLUGIN_ID];
	delete overrides[LEGACY_META_CHATS_PLUGIN_ID];
	delete configurations[LEGACY_META_CHATS_PLUGIN_ID];
	return {
		overrides,
		configurations
	};
}
function clonePlugins(plugins) {
	return {
		overrides: { ...plugins.overrides },
		configurations: Object.fromEntries(Object.entries(plugins.configurations).map(([id, configuration]) => [id, { ...configuration }]))
	};
}
function cloneModels(models) {
	return {
		providerOverrides: { ...models.providerOverrides },
		modelOverrides: { ...models.modelOverrides }
	};
}
function mergePluginConfigurations(current, update) {
	const merged = Object.fromEntries(Object.entries(current).map(([id, configuration]) => [id, { ...configuration }]));
	for (const [id, configuration] of Object.entries(update ?? {})) merged[id] = {
		...merged[id],
		...configuration
	};
	return merged;
}
function githubTokenFromCli(env) {
	try {
		const result = spawnSync("gh", ["auth", "token"], {
			encoding: "utf8",
			env: { ...env },
			stdio: [
				"ignore",
				"pipe",
				"ignore"
			],
			timeout: 3e3,
			maxBuffer: 65536
		});
		if (result.status !== 0) return void 0;
		return result.stdout.trim() || void 0;
	} catch {
		return;
	}
}
function cloneDictation(value) {
	return {
		language: value.language,
		vocabulary: value.vocabulary.map((hint) => ({
			text: hint.text,
			soundsLike: [...hint.soundsLike]
		}))
	};
}
export { CredentialVault, NATIVE_V1_IDENTITY, NativeVault, ProductConfigStore, VAULT_CONVERSION_FENCE, WorkerVaultCodec, acquireProfileLock, claimNativeProfile, createAppPaths, openNativeVaultConversion, parseVaultEnvelope, readNativeAdmission };
