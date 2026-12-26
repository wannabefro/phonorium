export type HtmlInCanvasMode = 'gpu-texture' | 'canvas-2d' | 'popover-fallback';

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface JCardProjection {
  visible: boolean;
  /** 4x4 DOMMatrix mapping local J-card CSS pixels (0..w, 0..h) to canvas CSS pixels */
  matrix: DOMMatrix;
  /** Projected corners in canvas CSS pixels: [topLeft, topRight, bottomRight, bottomLeft] */
  quad: [ScreenPoint, ScreenPoint, ScreenPoint, ScreenPoint];
}

interface DrawableCanvasElement extends HTMLCanvasElement {
  content?: string;
  updateElementGeometry?: (
    element: Element,
    options: { canvasTransform: DOMMatrix; preserveHitTestOrder?: boolean },
  ) => void;
}

interface DrawableContext2D extends CanvasRenderingContext2D {
  drawElementImage?: (
    element: Element,
    dx: number,
    dy: number,
    dw?: number,
    dh?: number,
  ) => void;
}

export interface HtmlInCanvasOptions {
  canvas: HTMLCanvasElement;
  jcardEl: HTMLElement;
  dockContainer: HTMLElement;
  getJCardProjection: (cssW: number, cssH: number) => JCardProjection | null;
  onModeChange?: (mode: HtmlInCanvasMode) => void;
}

export function supportsHtmlInCanvas(): boolean {
  if (typeof document === 'undefined') return false;
  const c = document.createElement('canvas');
  c.setAttribute('content', 'drawable');
  return (c as unknown as { content?: string }).content === 'drawable';
}

/**
 * Solves a 4-point planar projective homography mapping (0,0)-(w,0)-(w,h)-(0,h)
 * onto screen quad [tl, tr, br, bl], returning a column-major 4x4 DOMMatrix.
 */
export function computeQuadTransformMatrix(
  srcW: number,
  srcH: number,
  quad: [ScreenPoint, ScreenPoint, ScreenPoint, ScreenPoint],
): DOMMatrix | null {
  if (srcW <= 0 || srcH <= 0 || typeof DOMMatrix === 'undefined') return null;
  const [p0, p1, p2, p3] = quad;
  const x0 = p0.x, y0 = p0.y;
  const x1 = p1.x, y1 = p1.y;
  const x2 = p2.x, y2 = p2.y;
  const x3 = p3.x, y3 = p3.y;

  // Compute homography from unit square -> quad
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const dy3 = y0 - y1 + y2 - y3;

  const denom = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(denom) < 1e-6) return null;

  const g = (dx3 * dy2 - dx2 * dy3) / denom;
  const h = (dx1 * dy3 - dx3 * dy1) / denom;
  const a = (x1 - x0 + g * x1) / srcW;
  const b = (x3 - x0 + h * x3) / srcH;
  const c = x0;
  const d = (y1 - y0 + g * y1) / srcW;
  const e = (y3 - y0 + h * y3) / srcH;
  const f = y0;
  const gs = g / srcW;
  const hs = h / srcH;

  if (![a, b, c, d, e, f, gs, hs].every(Number.isFinite)) return null;

  // DOMMatrix 16-element array is column-major
  return new DOMMatrix([
    a, d, 0, gs,
    b, e, 0, hs,
    0, 0, 1, 0,
    c, f, 0, 1,
  ]);
}

export class HtmlInCanvasController {
  private readonly canvas: DrawableCanvasElement;
  private readonly jcardEl: HTMLElement;
  private readonly dockContainer: HTMLElement;
  private readonly getJCardProjection: (cssW: number, cssH: number) => JCardProjection | null;
  private readonly onModeChange?: (mode: HtmlInCanvasMode) => void;
  private readonly supported: boolean;

  private docked: boolean;
  private mode: HtmlInCanvasMode = 'popover-fallback';
  private overlayCanvas: DrawableCanvasElement | null = null;
  private overlayCtx: DrawableContext2D | null = null;
  private disposed = false;

  private cachedCssW = 1;
  private cachedCssH = 1;
  private cachedElW = 220;
  private cachedElH = 132;
  private contentDirty = true;
  private lastVisible = false;
  private lastQuad: [number, number, number, number, number, number, number, number] | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private readonly dirtyEvents: ReadonlyArray<keyof HTMLElementEventMap> = [
    'input',
    'change',
    'focusin',
    'focusout',
    'keyup',
    'click',
  ];
  private readonly onContentDirty = () => {
    this.contentDirty = true;
  };

  constructor(options: HtmlInCanvasOptions) {
    this.canvas = options.canvas as DrawableCanvasElement;
    this.jcardEl = options.jcardEl;
    this.dockContainer = options.dockContainer;
    this.getJCardProjection = options.getJCardProjection;
    this.onModeChange = options.onModeChange;
    this.supported = supportsHtmlInCanvas();
    this.docked = !this.supported;

    this.refreshCachedSizes();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.refreshCachedSizes();
        this.contentDirty = true;
      });
      this.resizeObserver.observe(this.canvas);
      this.resizeObserver.observe(this.jcardEl);
    }
    for (const ev of this.dirtyEvents) {
      this.jcardEl.addEventListener(ev, this.onContentDirty, { passive: true });
    }

    this.applyPlacement();
  }

  private refreshCachedSizes(): void {
    const r = this.canvas.getBoundingClientRect();
    this.cachedCssW = Math.max(1, r.width || this.canvas.clientWidth || 1);
    this.cachedCssH = Math.max(1, r.height || this.canvas.clientHeight || 1);
    this.cachedElW = Math.max(1, this.jcardEl.offsetWidth || 220);
    this.cachedElH = Math.max(1, this.jcardEl.offsetHeight || 132);
  }

  markDirty(): void {
    this.contentDirty = true;
  }

  isSupported(): boolean {
    return this.supported;
  }

  isDocked(): boolean {
    return this.docked;
  }

  getMode(): HtmlInCanvasMode {
    return this.mode;
  }

  setDocked(docked: boolean): void {
    const nextDocked = this.supported ? docked : true;
    if (nextDocked === this.docked && this.mode !== undefined) {
      return;
    }
    this.docked = nextDocked;
    this.contentDirty = true;
    this.lastQuad = null;
    this.applyPlacement();
  }

  private setMode(next: HtmlInCanvasMode): void {
    if (this.mode !== next) {
      this.mode = next;
      this.onModeChange?.(next);
    }
  }

  private ensureOverlay(): DrawableContext2D | null {
    if (this.overlayCanvas && this.overlayCtx) return this.overlayCtx;
    const parent = this.canvas.parentElement;
    if (!parent) return null;

    const overlay = document.createElement('canvas') as DrawableCanvasElement;
    overlay.setAttribute('content', 'drawable');
    overlay.setAttribute('aria-hidden', 'false');
    overlay.className = 'phonorium-jcard-overlay';
    overlay.style.cssText =
      'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:2;';
    parent.appendChild(overlay);

    const ctx = overlay.getContext('2d') as DrawableContext2D | null;
    if (!ctx || typeof ctx.drawElementImage !== 'function') {
      overlay.remove();
      return null;
    }

    this.overlayCanvas = overlay;
    this.overlayCtx = ctx;
    return ctx;
  }

  private removeOverlay(): void {
    if (this.overlayCanvas) {
      this.overlayCanvas.remove();
      this.overlayCanvas = null;
      this.overlayCtx = null;
    }
  }

  private applyPlacement(): void {
    if (this.disposed) return;
    this.contentDirty = true;
    this.lastQuad = null;

    if (this.docked || !this.supported) {
      this.removeOverlay();
      if (this.jcardEl.parentElement !== this.dockContainer) {
        this.dockContainer.appendChild(this.jcardEl);
      }
      this.jcardEl.removeAttribute('data-in-canvas');
      this.jcardEl.style.transform = '';
      this.jcardEl.style.transformOrigin = '';
      this.jcardEl.style.position = '';
      this.jcardEl.style.left = '';
      this.jcardEl.style.top = '';
      this.jcardEl.style.visibility = '';
      this.jcardEl.style.pointerEvents = '';
      this.setMode('popover-fallback');
      return;
    }

    // HTML-in-Canvas experimental path: keep drawable element inside a drawable 2D overlay canvas
    // so Three.js WebGPURenderer retains exclusive ownership of the WebGPU/WebGL context.
    this.canvas.setAttribute('content', 'drawable');
    this.jcardEl.setAttribute('drawable', '');
    this.jcardEl.setAttribute('data-in-canvas', 'true');

    const ctx = this.ensureOverlay();
    if (ctx && this.overlayCanvas) {
      if (this.jcardEl.parentElement !== this.overlayCanvas) {
        this.overlayCanvas.appendChild(this.jcardEl);
      }
      this.jcardEl.style.position = 'absolute';
      this.jcardEl.style.left = '0';
      this.jcardEl.style.top = '0';
      this.jcardEl.style.transformOrigin = '0 0';
      this.jcardEl.style.pointerEvents = 'auto';
      this.setMode('canvas-2d');
      return;
    }

    // Secondary experimental path when browser exposes updateElementGeometry without drawElementImage
    if (typeof this.canvas.updateElementGeometry === 'function') {
      if (this.jcardEl.parentElement !== this.canvas) {
        this.canvas.appendChild(this.jcardEl);
      }
      this.jcardEl.style.position = 'absolute';
      this.jcardEl.style.left = '0';
      this.jcardEl.style.top = '0';
      this.jcardEl.style.transformOrigin = '0 0';
      this.jcardEl.style.pointerEvents = 'auto';
      this.setMode('canvas-2d');
      return;
    }

    // Safe fallback if runtime reports attribute support but omits canvas drawing APIs
    this.docked = true;
    this.applyPlacement();
  }

  update(): void {
    if (
      this.disposed ||
      this.docked ||
      !this.supported ||
      (typeof document !== 'undefined' && document.hidden)
    ) {
      return;
    }

    const cssW = this.cachedCssW;
    const cssH = this.cachedCssH;
    const proj = this.getJCardProjection(cssW, cssH);

    if (!proj || !proj.visible) {
      if (this.lastVisible || this.contentDirty) {
        this.jcardEl.style.visibility = 'hidden';
        if (this.overlayCtx && this.overlayCanvas) {
          this.overlayCtx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
        }
        this.lastVisible = false;
        this.lastQuad = null;
        this.contentDirty = false;
      }
      return;
    }

    const [tl, tr, br, bl] = proj.quad;
    if (this.lastVisible && !this.contentDirty && this.lastQuad) {
      const maxDelta = Math.max(
        Math.abs(tl.x - this.lastQuad[0]),
        Math.abs(tl.y - this.lastQuad[1]),
        Math.abs(tr.x - this.lastQuad[2]),
        Math.abs(tr.y - this.lastQuad[3]),
        Math.abs(br.x - this.lastQuad[4]),
        Math.abs(br.y - this.lastQuad[5]),
        Math.abs(bl.x - this.lastQuad[6]),
        Math.abs(bl.y - this.lastQuad[7]),
      );
      if (maxDelta < 0.15) return;
    }

    this.jcardEl.style.visibility = 'visible';

    const elW = this.cachedElW;
    const elH = this.cachedElH;
    const quadMatrix = computeQuadTransformMatrix(elW, elH, proj.quad) ?? proj.matrix;

    if (this.overlayCanvas && this.overlayCtx) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pxW = Math.max(1, Math.round(cssW * dpr));
      const pxH = Math.max(1, Math.round(cssH * dpr));
      if (this.overlayCanvas.width !== pxW || this.overlayCanvas.height !== pxH) {
        this.overlayCanvas.width = pxW;
        this.overlayCanvas.height = pxH;
      }

      const ctx = this.overlayCtx;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, pxW, pxH);

      try {
        if (typeof this.overlayCanvas.updateElementGeometry === 'function') {
          this.overlayCanvas.updateElementGeometry(this.jcardEl, {
            canvasTransform: quadMatrix,
            preserveHitTestOrder: true,
          });
        }
        ctx.save();
        // Affine approximation for 2D context canvas paint when element image is drawn directly
        ctx.setTransform(
          ((tr.x - tl.x) / elW) * dpr,
          ((tr.y - tl.y) / elW) * dpr,
          ((bl.x - tl.x) / elH) * dpr,
          ((bl.y - tl.y) / elH) * dpr,
          tl.x * dpr,
          tl.y * dpr,
        );
        ctx.drawElementImage?.(this.jcardEl, 0, 0, elW, elH);
        ctx.restore();
      } catch {
        // Fallback safely to docked mode if experimental Chrome flag rejects transform
        this.setDocked(true);
        return;
      }
      this.lastVisible = true;
      this.lastQuad = [tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y];
      this.contentDirty = false;
      return;
    }

    if (typeof this.canvas.updateElementGeometry === 'function') {
      try {
        this.canvas.updateElementGeometry(this.jcardEl, {
          canvasTransform: quadMatrix,
          preserveHitTestOrder: true,
        });
        this.lastVisible = true;
        this.lastQuad = [tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y];
        this.contentDirty = false;
      } catch {
        this.setDocked(true);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    for (const ev of this.dirtyEvents) {
      this.jcardEl.removeEventListener(ev, this.onContentDirty);
    }
    this.removeOverlay();
    if (this.jcardEl.parentElement !== this.dockContainer) {
      this.dockContainer.appendChild(this.jcardEl);
    }
    this.jcardEl.removeAttribute('data-in-canvas');
    this.jcardEl.style.transform = '';
    this.jcardEl.style.visibility = '';
  }
}
