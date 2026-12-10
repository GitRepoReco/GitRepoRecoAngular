import createScatterplot from 'regl-scatterplot';
import { scaleLinear } from 'd3-scale';

export type Rgba = [number, number, number, number];
export type ColorType = 'categorical' | 'continuous';

/** Position of a point on the screen (pixels, relative to the stage). `fade` (1 = on the focus plane, <1 = far) is only meaningful in 3D. */
export interface ScreenPos { x: number; y: number; fade: number }

/** What the engine reports to the page. */
export interface EngineEvents {
  view(): void;                                                    // the camera moved (labels and pin must be repositioned)
  hover(i: number | null, x: number, y: number): void;
  select(points: number[]): void;
  deselect(): void;
}

/** A renderer of the map: the page does not care whether it is the 2D scatterplot or the 3D point cloud. */
export interface MapEngine {
  readonly dims: 2 | 3;
  /** Draws the points. `nx/ny/nz` are normalized coordinates (nz is null in 2D), `values` the color index / ramp position of each point. */
  draw(nx: Float32Array, ny: Float32Array, nz: Float32Array | null, values: Float32Array, palette: Rgba[], type: ColorType): Promise<void>;
  /** Screen position of a normalized point, or null if it is not visible (outside the view, behind the camera). */
  toScreen(x: number, y: number, z: number): ScreenPos | null;
  select(points: number[]): void;
  deselect(): void;
  zoomToPoint(i: number): void;
  zoomToPoints(points: number[]): void;
  reset(): void;
  resize(width: number, height: number): void;
  destroy(): void;
}

type Plot = ReturnType<typeof createScatterplot>;

/** 2D engine: regl-scatterplot (WebGL), the historical view. */
export class Regl2D implements MapEngine {
  readonly dims = 2 as const;
  private plot: Plot;
  private vx: ((v: number) => number) | null = null;
  private vy: ((v: number) => number) | null = null;
  private nx: Float32Array = new Float32Array(0);
  private ny: Float32Array = new Float32Array(0);

  constructor(canvas: HTMLCanvasElement, width: number, height: number, light: boolean, private ev: EngineEvents) {
    this.plot = createScatterplot({
      canvas, width: Math.max(width, 300), height: Math.max(height, 300), xScale: scaleLinear().domain([-1, 1]), yScale: scaleLinear().domain([-1, 1]),
      pointSize: 2.2, opacity: 0.85, backgroundColor: [0, 0, 0, 0], colorBy: 'valueA',
      pointColor: [[0.5, 0.5, 0.5, 1]], pointColorHover: light ? [0, 0, 0, 1] : [1, 1, 1, 1], pointColorActive: [1, 0.2, 0.35, 1], pointSizeSelected: 6,
      lassoColor: [0.4, 0.6, 1, 1], pointOutlineWidth: 0,
    });
    const plot = this.plot;
    // 'view': the camera moves; 'draw': first display (the scales of the view only arrive with these events)
    const onView = ({ xScale: xs, yScale: ys }: any) => { if (xs && ys) { this.vx = xs; this.vy = ys; this.ev.view(); } };
    plot.subscribe('view', onView);
    plot.subscribe('draw', onView);
    plot.subscribe('pointOver', (i: number) => { const pos = plot.getScreenPosition(i); this.ev.hover(pos ? i : null, pos?.[0] ?? 0, pos?.[1] ?? 0); });
    plot.subscribe('pointOut', () => this.ev.hover(null, 0, 0));
    plot.subscribe('select', ({ points }: { points: number[] }) => this.ev.select(points));
    plot.subscribe('deselect', () => this.ev.deselect());
  }

  draw(nx: Float32Array, ny: Float32Array, _nz: Float32Array | null, values: Float32Array, palette: Rgba[], type: ColorType): Promise<void> {
    this.nx = nx; this.ny = ny;
    this.plot.set({ pointColor: palette, colorBy: 'valueA' });
    return Promise.resolve(this.plot.draw({ x: nx, y: ny, valueA: values } as any, { zDataType: type } as any)).then(() => undefined);
  }
  toScreen(x: number, y: number): ScreenPos | null { return this.vx && this.vy ? { x: this.vx(x), y: this.vy(y), fade: 1 } : null; }
  select(points: number[]) { this.plot.select(points); }
  deselect() { this.plot.deselect(); }
  zoomToPoint(i: number) { this.plot.zoomToLocation([this.nx[i], this.ny[i]], 0.05, { transition: true, transitionDuration: 700 } as any); }   // 0.25 = 4x ; 0.05 = ~20x
  zoomToPoints(points: number[]) { this.plot.zoomToPoints(points, { transition: true, transitionDuration: 600 } as any); }
  reset() { this.plot.reset(); }
  resize(width: number, height: number) { this.plot.set({ width, height }); }
  destroy() { this.plot.destroy(); }
}
