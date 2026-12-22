// The picture every <img> gets while images are off: answered in place of the download, so nothing is fetched. The
// request must succeed, not fail or hang: a page that waits for `onload` (a map's place panel, a gallery, a lazy
// product card) would otherwise never show the rest.

import { crc32, deflateSync } from 'node:zlib';

/** 24x24 transparent PNG: an icon's size, so a link that is only a picture keeps a box to see and click */
export const BLANK_PNG = png(24);

function png(size: number): string {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA
  const pixels = deflateSync(Buffer.alloc((size * 4 + 1) * size));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

/** Fetch.fulfillRequest parameters for it; `origin`: the request's Origin header (an <img crossorigin> needs CORS to load) */
export function blankImage(origin?: string): Record<string, unknown> {
  const cors = origin ? [{ name: 'Access-Control-Allow-Origin', value: origin }, { name: 'Access-Control-Allow-Credentials', value: 'true' }] : [];
  return { responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/png' }, { name: 'Cache-Control', value: 'no-store' }, ...cors], body: BLANK_PNG };
}
