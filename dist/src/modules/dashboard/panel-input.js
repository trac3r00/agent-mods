export const MAX_PANEL_TEXT = 20_000;
export function isPanelMessage(value) {
    return typeof value === "string" && value.trim() !== "" && value.length <= MAX_PANEL_TEXT;
}
export function isPanelRequestId(value) {
    return typeof value === "string" && /^[\w:.-]{1,200}$/.test(value);
}
