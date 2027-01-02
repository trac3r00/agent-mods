export async function fetchUsageJson(
	url: string, init: RequestInit, signal?: AbortSignal,
	endpoint: "usage" | "reset grants" | "credits" | "Cursor usage" = "usage",
): Promise<unknown> {
	const response = await fetch(url, signal ? { ...init, signal } : init);
	if (!response.ok) throw new Error(`${endpoint} endpoint returned HTTP ${response.status}`);
	return response.json();
}
