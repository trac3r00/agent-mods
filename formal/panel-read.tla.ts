let folder = 1;
let active = 0;
let displayed = 0;
let first = false;
let second = false;

export function read(): void {
	if (active || displayed) return;
	if (folder === 1) first = true;
	else second = true;
	active = folder;
}

export function changeDirectory(): void {
	if (folder === 2) return;
	folder = 2;
	active = 0;
	displayed = 0;
}

export function finishPanelRead(id: 1 | 2): void {
	if (id === 1 ? !first : !second) return;
	if (id === 1) first = false;
	else second = false;
	if (active !== id) return;
	displayed = id;
	active = 0;
}

export function currentFolderOnly(): boolean {
	return displayed === 0 || displayed === folder;
}
