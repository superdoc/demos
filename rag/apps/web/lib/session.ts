const STORAGE_KEY = "docrag-session";

function newSession(): string {
	return Array.from(crypto.getRandomValues(new Uint8Array(32)))
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

function loadSession(): string {
	try {
		const saved = localStorage.getItem(STORAGE_KEY);
		if (saved) return saved;
		const session = newSession();
		localStorage.setItem(STORAGE_KEY, session);
		return session;
	} catch {
		// Storage is blocked, so uploads stay reachable until the page reloads.
		return newSession();
	}
}

const session = loadSession();

// The API shows uploads only to requests that carry the session that added them.
export const sessionHeaders = { Authorization: `Bearer ${session}` };
