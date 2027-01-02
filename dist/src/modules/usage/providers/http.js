export async function fetchUsageJson(url, init, signal, endpoint = "usage") {
    const response = await fetch(url, signal ? { ...init, signal } : init);
    if (!response.ok)
        throw new Error(`${endpoint} endpoint returned HTTP ${response.status}`);
    return response.json();
}
