import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { extensionPackageRoot, PACKAGE_NAME, PREVIOUS_NAME } from "../../shared/paths.ts";
import { runProcess, type RunProcess } from "./process.ts";
import { MessagingError, type Service, unreachable } from "./types.ts";

export function parseToken(service: Service, input: string): string {
	const token = input.trim();
	switch (service) {
		case "slack":
			if (/^xox[pb]-[A-Za-z0-9-]+$/.test(token)) return token;
			throw new MessagingError("token", "Slack login requires an xoxp user token or xoxb bot token on stdin.");
		case "discord":
			if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return token;
			throw new MessagingError("token", "Discord login requires a bot token from the Developer Portal on stdin. User tokens are not supported.");
		default: return unreachable(service);
	}
}
/** Where `agent-mods slack|discord login` keeps a token. */
export interface TokenStore {
	get(service: Service): Promise<string | undefined>;
	/** Answers where the token is kept, for the user. */
	set(service: Service, input: string): Promise<string>;
	remove(service: Service): Promise<void>;
}

interface SecretStore {
	get(name: string): Promise<string | undefined>;
	set(name: string, value: string): Promise<string>;
	remove(name: string): Promise<void>;
}
type SecretStoreModule = { secretStore(options: { service: string; dir: string }): SecretStore };

/** The vault skill owns the store because an installed skill folder must work without this package. */
class FileTokens implements TokenStore {
	private readonly dir: string;
	constructor(dir: string) {
		this.dir = dir;
	}
	private async store<T>(use: (store: SecretStore) => Promise<T>, name = PACKAGE_NAME): Promise<T> {
		try {
			const { secretStore } = await import(pathToFileURL(join(extensionPackageRoot(), "skills/vaultwarden/scripts/secret-store.mjs")).href) as SecretStoreModule;
			return await use(secretStore({ service: `${name}.messaging`, dir: this.dir }));
		} catch (error) {
			throw new MessagingError("token_store", error instanceof Error ? error.message : String(error));
		}
	}
	async get(service: Service): Promise<string | undefined> {
		const token = await this.store((store) => store.get(service));
		if (token !== undefined) return parseToken(service, token);
		const old = await this.store((store) => store.get(service), PREVIOUS_NAME);
		if (old === undefined) return undefined;
		await this.set(service, old);
		await this.store((store) => store.remove(service), PREVIOUS_NAME);
		return parseToken(service, old);
	}
	async set(service: Service, input: string): Promise<string> {
		const token = parseToken(service, input);
		return this.store((store) => store.set(service, token));
	}
	async remove(service: Service): Promise<void> {
		await this.store((store) => store.remove(service));
		await this.store((store) => store.remove(service), PREVIOUS_NAME);
	}
}

export function tokenStore(dataDir: string, platform: NodeJS.Platform = process.platform): TokenStore {
	return platform === "darwin" ? new Keychain() : new FileTokens(join(dataDir, "messaging", "tokens"));
}

export class Keychain implements TokenStore {
	private readonly run: RunProcess;
	constructor(run: RunProcess = runProcess) {
		this.run = run;
	}
	async get(service: Service): Promise<string | undefined> {
		const token = await this.find(service, PACKAGE_NAME);
		if (token !== undefined) return token;
		const old = await this.find(service, PREVIOUS_NAME);
		if (old !== undefined) {
			await this.set(service, old);
			await this.delete(service, PREVIOUS_NAME);
		}
		return old;
	}
	private async find(service: Service, name: string): Promise<string | undefined> {
		const result = await this.run({ command: "/usr/bin/security", args: ["find-generic-password", "-s", `${name}.messaging.${service}`, "-a", name, "-w"] });
		if (result.code === 44) return undefined;
		if (result.code !== 0) throw new MessagingError("keychain", "Cannot read Keychain. Unlock it and allow security access; this is not a missing token.");
		return parseToken(service, result.stdout);
	}
	async set(service: Service, input: string): Promise<string> {
		const token = parseToken(service, input);
		// security's interactive command mode accepts stdin, keeping the secret out of argv.
		// parseToken excludes quotes, whitespace and command separators.
		const result = await this.run({
			command: "/usr/bin/security", args: ["-i"],
			input: `add-generic-password -U -s agent-mods.messaging.${service} -a agent-mods -w "${token}"\n`,
		});
		// One command per invocation: security exits with that command's status.
		if (result.code !== 0) {
			throw new MessagingError("keychain", "Keychain login failed. Unlock your login keychain and try again.");
		}
		return "macOS Keychain";
	}
	async remove(service: Service): Promise<void> {
		await this.delete(service, PACKAGE_NAME);
		await this.delete(service, PREVIOUS_NAME);
	}
	private async delete(service: Service, name: string): Promise<void> {
		const result = await this.run({ command: "/usr/bin/security", args: ["delete-generic-password", "-s", `${name}.messaging.${service}`, "-a", name] });
		if (result.code !== 0 && result.code !== 44) throw new MessagingError("keychain", "Cannot remove the token from Keychain. Unlock it and try again.");
	}
}
