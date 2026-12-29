import type { EngineCaps } from '../../types.ts';

/**
 * What Lightpanda 1.0.7 cannot do. Its boxes are invented (every element full width, 20 px tall), so there is no
 * layout and nothing to aim at; JPEG screenshots fail and anything drawn would not match a page anyway; it refuses
 * a user agent containing "Mozilla" and accepts but ignores the Emulation calls. It never downloads by itself: the
 * engine pauses each document's response and saves attachments and undisplayable types as Chrome would (page.ts
 * onResponse). DOM.setFileInputFiles works on a real file input, and every request can be paused (see above).
 */
export const LIGHTPANDA_CAPS: EngineCaps = Object.freeze({
  pixels: false,
  layout: false,
  coords: false,
  upload: true,
  download: true,
  emulate: false,
  intercept: true,
  pdf: false,
});
