import { deflateSync } from "node:zlib";
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++)
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});
function crc32(data) {
    let c = 0xffffffff;
    for (const byte of data)
        c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, tail]);
}
export function iconPng(size) {
    const stride = 1 + size * 3;
    const pixels = Buffer.alloc(size * stride);
    const center = (size - 1) / 2;
    const radius = size * 0.3;
    const background = Buffer.from([10, 12, 16]);
    const foreground = Buffer.from([155, 140, 255]);
    for (let y = 0; y < size; y++) {
        const offset = y * stride + 1;
        pixels.fill(background, offset, offset + size * 3);
        const inset = Math.ceil(center + Math.abs(y - center) - radius);
        if (2 * inset < size) {
            pixels.fill(foreground, offset + 3 * inset, offset + 3 * (size - inset));
        }
    }
    const header = Buffer.alloc(13);
    header.writeUInt32BE(size, 0);
    header.writeUInt32BE(size, 4);
    header.set([8, 2, 0, 0, 0], 8);
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
}
export const MANIFEST = JSON.stringify({
    name: "OmO",
    short_name: "OmO",
    description: "Chat with OmO and watch your runs",
    start_url: "/#tab=chat",
    display: "standalone",
    background_color: "#0a0c10",
    theme_color: "#0a0c10",
    icons: [
        { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
});
