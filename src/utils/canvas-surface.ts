/** Minimal browser canvas and image operations shared with code checked under WebWorker. */
export interface DecodedImage {
  naturalWidth: number;
  naturalHeight: number;
  src: string;
  onload: (() => void) | null;
  onerror: (() => void) | null;
}

export interface DrawingContext {
  drawImage(source: DecodedImage | CanvasSurface, ...dimensions: number[]): void;
  fillStyle?: string;
  strokeStyle?: string;
  lineWidth?: number;
  font?: string;
  textBaseline?: string;
  fillRect?(x: number, y: number, width: number, height: number): void;
  strokeRect?(x: number, y: number, width: number, height: number): void;
  fillText?(text: string, x: number, y: number): void;
  measureText?(text: string): { width: number };
  save?(): void;
  restore?(): void;
}

export interface CanvasSurface {
  width: number;
  height: number;
  getContext(contextId: '2d'): DrawingContext | null;
  toDataURL?(mime: string, quality: number): string;
  convertToBlob?(options: { type: string; quality: number }): Promise<Blob>;
}

export interface CanvasDocument {
  createElement(tag: 'canvas'): CanvasSurface;
}
