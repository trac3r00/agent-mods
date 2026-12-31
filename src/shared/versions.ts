/** Senpi engine builds: `YYYY.MM.DD` or `YYYY.MM.DD-N`. The `-N` suffix is a build serial and sorts after the same day with no serial. */
export function compareEngineVersions(a: string, b: string): number {
	const parse = (version: string): [number, number, number, number] | undefined => {
		const match = /^(\d+)\.(\d+)\.(\d+)(?:-(\d+))?$/.exec(version.trim());
		return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? -1 : Number(match[4])] : undefined;
	};
	const left = parse(a);
	const right = parse(b);
	if (!left || !right) return a.localeCompare(b, undefined, { numeric: true });
	for (let i = 0; i < 4; i++) {
		const diff = (left[i] ?? 0) - (right[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}
