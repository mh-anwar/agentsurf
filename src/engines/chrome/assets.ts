// Fetch.requestPaused, Network.requestWillBeSent and Page.frameNavigated can
// arrive in any order. Only the latter two identify the document's loader.
type Skipped = { kind: 'Image' | 'Font'; url: string; frame: string; loader?: string; generation: number };

export class SkippedAssets {
  readonly pictures = new Map<string, string>();
  readonly fonts = new Set<string>();
  private pending = new Map<string, Skipped>();
  private generation = 0;
  private loader = '';
  private main = '';

  navigated(frame: string, loader: string): void {
    this.generation++;
    this.main = frame;
    this.loader = loader;
    this.pictures.clear();
    this.fonts.clear();
    for (const [id, asset] of this.pending) {
      // An interception just before the commit can still be waiting for Network.
      if (!asset.loader && asset.generation === this.generation - 1) continue;
      this.pending.delete(id);
      if (asset.loader && asset.loader === loader && asset.frame === frame) this.mark(asset);
    }
  }

  skip(kind: Skipped['kind'], url: string, frame: string, id: string, loader?: string): void {
    const asset = { kind, url, frame, loader, generation: this.generation };
    // Subframes have their own loaders. Missing network IDs cannot be correlated.
    if (!id || !frame || (this.main && frame !== this.main) || (loader && loader === this.loader)) {
      this.mark(asset);
      return;
    }
    if (this.pending.size < 3100) this.pending.set(id, asset);
  }

  request(id: string, loader: string): void {
    const asset = this.pending.get(id);
    if (!asset) return;
    if (loader && loader !== this.loader) {
      asset.loader = loader;
      return;
    }
    this.pending.delete(id);
    if (asset.frame === this.main) this.mark(asset);
  }

  private mark(asset: Skipped): void {
    if (asset.kind === 'Image') {
      if (this.pictures.size < 3000) this.pictures.set(asset.url, asset.frame);
    } else {
      // Other frames and excessive lists keep a warning after the main page recovers.
      this.fonts.add(asset.frame === this.main && this.fonts.size < 64 ? asset.url : '');
    }
  }
}
