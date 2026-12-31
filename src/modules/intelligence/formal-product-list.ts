import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

/** The only projects checked without a manifest of their own, each at the one path it has on its host. */
export const products = {
	"church-transcribe": "Developer", "opencua-browser": "Developer", openusage: "Developer", "open-wispr": "Developer",
	OpenX32: "Developer", OpenPresenter: "Developer", "praise-rm": "Developer", "Chodae-Control": "Developer", bop: "Developer",
	"bop-gadget-sdk": "src", "agent-memory-platform": "src", vw: "src",
} as const;
export type ProductId = keyof typeof products;

export const isProduct = (id: string): id is ProductId => Object.hasOwn(products, id);
export const productPath = (id: ProductId, home = homedir()): string => join(home, products[id], id);

/** Compares names before it touches the disk, so other projects cost nothing. A same-named folder elsewhere is not the product. */
export function productAt(cwd: string, home = homedir()): ProductId | undefined {
	const id = basename(cwd);
	if (!isProduct(id)) return undefined;
	try {
		return realpathSync(cwd) === realpathSync(productPath(id, home)) ? id : undefined;
	} catch {
		return undefined;
	}
}
