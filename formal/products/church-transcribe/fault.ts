/** One guard removed twice: from the model, where it breaks a property, and from a throwaway copy of the product. */
export interface Fault {
	readonly name: string;
	readonly breaks: string;
	/** The product traps on this mistake, so its driver dies instead of naming the property. */
	readonly crashes?: boolean;
	readonly model: { readonly from: string; readonly to: string };
	readonly product: { readonly file: string; readonly from: string; readonly to: string };
}

export function removeGuard(text: string, { from, to }: { readonly from: string; readonly to: string }): string {
	if (text.split(from).length !== 2) throw new Error(`the guard must occur exactly once: ${from}`);
	return text.replace(from, () => to);
}
