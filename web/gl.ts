// The canvas renderer: raw WebGL2, instanced draws. Boxes (frames and cards)
// are rounded rectangles filled with their kind's colour, rings the same with only a border; links are
// screen-width quads, solid, dashed or dotted; pictures are rounded quads
// that sample one layer of a texture array each, so every picture on the board
// draws in one call per array. Geometry is uploaded once; panning and zooming
// only change two uniforms, so a frame costs the same whatever the camera does.

export interface Camera {
  /** World point at the top-left of the view. */
  x: number;
  y: number;
  /** Screen pixels per world unit. */
  scale: number;
}

export type RGBA = [number, number, number, number];

export interface BoxInstance {
  x: number;
  y: number;
  w: number;
  h: number;
  fill: RGBA;
  border: RGBA;
  stripe: RGBA;
  /** Corner radius in screen pixels. */
  radius: number;
  /** Border width in screen pixels, 1 unless given; thinned on a box too small to carry it. */
  line?: number;
  /** The least size the box is drawn at on screen, in pixels, about its centre: how a lit card stays visible far out. */
  minW?: number;
  minH?: number;
  /** Screen pixels added on every side after the least size: a halo behind a mark, or a ring outside it. */
  pad?: number;
}

export interface LineInstance {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  colour: RGBA;
  /** 0 solid, 1 dashed, 2 dotted. */
  style: number;
  /** Width in screen pixels. */
  width: number;
}

export interface PictureInstance {
  x: number;
  y: number;
  w: number;
  h: number;
  /** A slot of the PictureArrays the layer draws from. */
  slot: number;
  /** How much of the layer's width and height the picture fills: its aspect. */
  u: number;
  v: number;
  alpha: number;
  /** Corner radius in screen pixels. */
  radius: number;
}

const BOX_VS = `#version 300 es
layout(location=0) in vec2 corner;
layout(location=1) in vec4 rect;
layout(location=2) in vec4 fill;
layout(location=3) in vec4 border;
layout(location=4) in vec4 stripe;
layout(location=5) in vec2 shape;   // radius, border width
layout(location=6) in vec3 grow;    // least width and height on screen, then a pad on every side, in px
uniform vec3 cam;   // x, y, scale
uniform vec2 view;  // css pixels
out vec2 vPx;       // fragment position from the box centre, in screen px
out vec2 vHalf;     // half size in screen px
out vec4 vFill; out vec4 vBorder; out vec4 vStripe; out float vRadius; out float vLine;
void main() {
  vec2 size = max(rect.zw * cam.z, grow.xy) + 2.0 * grow.z;
  vec2 centre = (rect.xy + rect.zw * 0.5 - cam.xy) * cam.z;
  vec2 screen = centre + (corner - 0.5) * size;
  gl_Position = vec4(screen / view * 2.0 - 1.0, 0.0, 1.0);
  gl_Position.y = -gl_Position.y;
  vHalf = size * 0.5;
  vPx = (corner - 0.5) * size;
  vFill = fill; vBorder = border; vStripe = stripe; vRadius = shape.x;
  vLine = min(shape.y, max(1.0, min(vHalf.x, vHalf.y) * 0.35));
}`;

const BOX_FS = `#version 300 es
precision highp float;
in vec2 vPx; in vec2 vHalf; in vec4 vFill; in vec4 vBorder; in vec4 vStripe; in float vRadius; in float vLine;
out vec4 outColour;
void main() {
  float r = min(vRadius, min(vHalf.x, vHalf.y));
  vec2 q = abs(vPx) - vHalf + r;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  float alpha = clamp(0.5 - d, 0.0, 1.0);
  if (alpha <= 0.0) discard;
  vec4 c = vFill;
  // The kind stripe: 4px down the left edge, once the box is big enough to carry it.
  if (vStripe.a > 0.0 && vHalf.x > 10.0 && vPx.x + vHalf.x < 4.0) c = vStripe;
  // Far out, a card is a block of its kind's colour.
  if (vStripe.a > 0.0 && vHalf.x <= 10.0) c = vec4(mix(vFill.rgb, vStripe.rgb, 0.75), vFill.a);
  // The border, alone when the box has no fill, as a ring has none.
  if (vBorder.a > 0.0) {
    float edge = vBorder.a * clamp(d + vLine + 0.5, 0.0, 1.0);
    c = vFill.a > 0.0 ? mix(c, vec4(vBorder.rgb, 1.0), edge) : vec4(vBorder.rgb, edge);
  }
  outColour = vec4(c.rgb, c.a * alpha);
}`;

const LINE_VS = `#version 300 es
layout(location=0) in vec2 corner;
layout(location=1) in vec4 ends;
layout(location=2) in vec4 colour;
layout(location=3) in vec2 styleWidth;
uniform vec3 cam;
uniform vec2 view;
out vec4 vColour; out float vAlong; out float vStyle;
void main() {
  vec2 a = (ends.xy - cam.xy) * cam.z;
  vec2 b = (ends.zw - cam.xy) * cam.z;
  vec2 dir = b - a;
  float len = max(length(dir), 0.0001);
  vec2 n = vec2(-dir.y, dir.x) / len;
  vec2 p = mix(a, b, corner.x) + n * (corner.y - 0.5) * styleWidth.y;
  gl_Position = vec4(p / view * 2.0 - 1.0, 0.0, 1.0);
  gl_Position.y = -gl_Position.y;
  vColour = colour; vAlong = corner.x * len; vStyle = styleWidth.x;
}`;

const LINE_FS = `#version 300 es
precision highp float;
in vec4 vColour; in float vAlong; in float vStyle;
out vec4 outColour;
void main() {
  if (vStyle > 0.5 && vStyle < 1.5 && mod(vAlong, 10.0) > 6.0) discard;
  if (vStyle > 1.5 && mod(vAlong, 6.0) > 2.0) discard;
  outColour = vColour;
}`;

const PICTURE_VS = `#version 300 es
layout(location=0) in vec2 corner;
layout(location=1) in vec4 rect;
layout(location=2) in vec4 slot;   // layer, u, v, alpha
layout(location=3) in float radius;
uniform vec3 cam;
uniform vec2 view;
out vec2 vPx; out vec2 vHalf; out vec2 vUV; out vec2 vUsed; out float vAlpha; out float vRadius;
flat out float vLayer;
void main() {
  vec2 world = rect.xy + corner * rect.zw;
  vec2 screen = (world - cam.xy) * cam.z;
  gl_Position = vec4(screen / view * 2.0 - 1.0, 0.0, 1.0);
  gl_Position.y = -gl_Position.y;
  vHalf = rect.zw * cam.z * 0.5;
  vPx = (corner - 0.5) * rect.zw * cam.z;
  vUV = corner; vUsed = slot.yz; vAlpha = slot.w; vLayer = slot.x; vRadius = radius;
}`;

const PICTURE_FS = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray pics;
uniform float minPx;  // on-screen width below which pictures fade out
in vec2 vPx; in vec2 vHalf; in vec2 vUV; in vec2 vUsed; in float vAlpha; in float vRadius;
flat in float vLayer;
out vec4 outColour;
void main() {
  float r = min(vRadius, min(vHalf.x, vHalf.y));
  vec2 q = abs(vPx) - vHalf + r;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  float alpha = clamp(0.5 - d, 0.0, 1.0) * vAlpha * smoothstep(minPx, minPx * 1.6, vHalf.x * 2.0);
  if (alpha <= 0.0) discard;
  // Cover the box: crop the picture to the box's aspect, centred.
  float pic = vUsed.x / vUsed.y;
  float box = vHalf.x / vHalf.y;
  vec2 uv = vUV - 0.5;
  if (box > pic) uv.y *= pic / box; else uv.x *= box / pic;
  uv = (uv + 0.5) * vUsed;
  vec4 c = texture(pics, vec3(uv, vLayer));
  outColour = vec4(c.rgb, c.a * alpha);
}`;

/**
 * Picture storage: texture arrays of square layers with their own mip levels,
 * created a chunk at a time as slots are asked for, so a board with forty
 * pictures does not pay for ten thousand. A slot is a chunk and a layer.
 */
export class PictureArrays {
  readonly size: number;
  readonly levels: number;
  readonly chunkLayers: number;
  readonly maxChunks: number;
  readonly textures: WebGLTexture[] = [];
  private gl: WebGL2RenderingContext;

  constructor(gl: WebGL2RenderingContext, opts: { size: number; chunkLayers: number; maxChunks: number; levels?: number }) {
    this.gl = gl;
    this.size = opts.size;
    this.levels = opts.levels ?? Math.floor(Math.log2(opts.size)) - 2;
    this.chunkLayers = Math.min(opts.chunkLayers, gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number);
    this.maxChunks = opts.maxChunks;
  }

  get capacity() {
    return this.chunkLayers * this.maxChunks;
  }

  /** Bytes of GPU memory the chunks made so far hold, mip levels included. */
  get bytes() {
    let perLayer = 0;
    for (let l = 0; l < this.levels; l++) perLayer += Math.max(1, this.size >> l) ** 2 * 4;
    return perLayer * this.chunkLayers * this.textures.length;
  }

  chunkOf(slot: number) {
    return Math.floor(slot / this.chunkLayers);
  }

  private texture(chunk: number): WebGLTexture {
    const gl = this.gl;
    while (this.textures.length <= chunk) {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, this.levels, gl.RGBA8, this.size, this.size, this.chunkLayers);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.textures.push(t);
    }
    return this.textures[chunk]!;
  }

  /** Writes one mip level of a slot, from its top-left corner. */
  upload(slot: number, level: number, source: TexImageSource, width: number, height: number) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.texture(this.chunkOf(slot)));
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, slot % this.chunkLayers, width, height, 1, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  /** Rebuilds every mip level of a chunk from its level 0; cheap only for small chunks. */
  generateMipmaps(chunk: number) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.texture(chunk));
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  }
}

function compile(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const program = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader failed");
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link failed");
  return program;
}

interface Batch {
  vao: WebGLVertexArrayObject;
  buffer: WebGLBuffer;
  count: number;
  data: Float32Array;
}

/** Floats per instance. */
const BOX_STRIDE = 4 + 4 + 4 + 4 + 2 + 3;
const LINE_STRIDE = 4 + 4 + 2;
const PICTURE_STRIDE = 4 + 4 + 1;

type Layer =
  | { kind: "box" | "line"; batch: Batch }
  /** One batch per texture chunk, since a draw samples one array. */
  | { kind: "picture"; batch: Batch; chunks: { chunk: number; batch: Batch }[]; arrays: PictureArrays | null };

export class GLRenderer {
  readonly gl: WebGL2RenderingContext;
  private boxProgram: WebGLProgram;
  private lineProgram: WebGLProgram;
  private pictureProgram: WebGLProgram;
  private quad: WebGLBuffer;
  /** Layers draw in order: each is boxes, lines or pictures. */
  private layers = new Map<string, Layer>();
  /** On-screen card width below which pictures fade out to the kind's block. */
  pictureMinPx = 20;
  private order: string[] = [];
  background: RGBA = [0.97, 0.965, 0.95, 1];

  readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: false, alpha: false });
    if (!gl) throw new Error("WebGL2 is not available in this browser");
    this.gl = gl;
    this.boxProgram = compile(gl, BOX_VS, BOX_FS);
    this.lineProgram = compile(gl, LINE_VS, LINE_FS);
    this.pictureProgram = compile(gl, PICTURE_VS, PICTURE_FS);
    this.quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  private makeBatch(stride: number, attribs: [number, number][], data: Float32Array): Batch {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const buffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    let offset = 0;
    for (const [loc, size] of attribs) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride * 4, offset * 4);
      gl.vertexAttribDivisor(loc, 1);
      offset += size;
    }
    gl.bindVertexArray(null);
    return { vao, buffer, count: data.length / stride, data };
  }

  /** Sets a layer of boxes, replacing any layer of that name. */
  setBoxes(name: string, boxes: BoxInstance[]) {
    const data = new Float32Array(boxes.length * BOX_STRIDE);
    boxes.forEach((b, i) => {
      data.set([b.x, b.y, b.w, b.h, ...b.fill, ...b.border, ...b.stripe, b.radius, b.line ?? 1, b.minW ?? 0, b.minH ?? 0, b.pad ?? 0], i * BOX_STRIDE);
    });
    this.setLayer(name, "box", this.makeBatch(BOX_STRIDE, [[1, 4], [2, 4], [3, 4], [4, 4], [5, 2], [6, 3]], data));
  }

  setLines(name: string, lines: LineInstance[]) {
    const data = new Float32Array(lines.length * LINE_STRIDE);
    lines.forEach((l, i) => data.set([l.ax, l.ay, l.bx, l.by, ...l.colour, l.style, l.width], i * LINE_STRIDE));
    this.setLayer(name, "line", this.makeBatch(LINE_STRIDE, [[1, 4], [2, 4], [3, 2]], data));
  }

  /** Sets a layer of pictures drawn from `arrays`, replacing any layer of that name. */
  setPictures(name: string, pictures: PictureInstance[], arrays: PictureArrays | null) {
    const byChunk = new Map<number, PictureInstance[]>();
    for (const p of pictures) {
      const chunk = arrays!.chunkOf(p.slot);
      let list = byChunk.get(chunk);
      if (!list) byChunk.set(chunk, (list = []));
      list.push(p);
    }
    const chunks = [...byChunk].map(([chunk, list]) => {
      const data = new Float32Array(list.length * PICTURE_STRIDE);
      list.forEach((p, i) => data.set([p.x, p.y, p.w, p.h, p.slot % arrays!.chunkLayers, p.u, p.v, p.alpha, p.radius], i * PICTURE_STRIDE));
      return { chunk, batch: this.makeBatch(PICTURE_STRIDE, [[1, 4], [2, 4], [3, 1]], data) };
    });
    const old = this.layers.get(name);
    if (old?.kind === "picture") for (const c of old.chunks) this.freeBatch(c.batch);
    else if (old) this.freeBatch(old.batch);
    else this.order.push(name);
    const empty = { vao: null!, buffer: null!, count: pictures.length, data: new Float32Array(0) };
    this.layers.set(name, { kind: "picture", batch: empty, chunks, arrays });
  }

  private freeBatch(batch: Batch) {
    if (batch.buffer) this.gl.deleteBuffer(batch.buffer);
    if (batch.vao) this.gl.deleteVertexArray(batch.vao);
  }

  /** Moves boxes in a layer without rebuilding it: one upload however many moved. */
  moveBoxes(name: string, indices: Iterable<number>, rect: (i: number) => { x: number; y: number; w: number; h: number }) {
    const layer = this.layers.get(name);
    if (!layer || layer.kind !== "box") return;
    const { data, buffer } = layer.batch;
    for (const i of indices) {
      const r = rect(i);
      data[i * BOX_STRIDE] = r.x;
      data[i * BOX_STRIDE + 1] = r.y;
      data[i * BOX_STRIDE + 2] = r.w;
      data[i * BOX_STRIDE + 3] = r.h;
    }
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, buffer);
    this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, data);
  }

  /** Fills the boxes of a layer anew, as lighting and fading do, without rebuilding it. */
  fillBoxes(name: string, fill: (i: number) => RGBA) {
    const layer = this.layers.get(name);
    if (!layer || layer.kind !== "box") return;
    const { data, buffer, count } = layer.batch;
    for (let i = 0; i < count; i++) data.set(fill(i), i * BOX_STRIDE + 4);
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, buffer);
    this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, data);
  }

  private setLayer(name: string, kind: "box" | "line", batch: Batch) {
    const old = this.layers.get(name);
    if (old?.kind === "picture") for (const c of old.chunks) this.freeBatch(c.batch);
    else if (old) this.freeBatch(old.batch);
    else this.order.push(name);
    this.layers.set(name, { kind, batch });
  }

  clearLayer(name: string) {
    this.setLines(name, []);
  }

  resize(): { width: number; height: number } {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (this.canvas.width !== Math.round(width * dpr) || this.canvas.height !== Math.round(height * dpr)) {
      this.canvas.width = Math.round(width * dpr);
      this.canvas.height = Math.round(height * dpr);
    }
    return { width, height };
  }

  draw(camera: Camera) {
    const gl = this.gl;
    const { width, height } = this.resize();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(...this.background);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const name of this.order) {
      const layer = this.layers.get(name)!;
      if (layer.batch.count === 0) continue;
      if (layer.kind === "picture") {
        if (!layer.arrays) continue;
        const program = this.pictureProgram;
        gl.useProgram(program);
        gl.uniform3f(gl.getUniformLocation(program, "cam"), camera.x, camera.y, camera.scale);
        gl.uniform2f(gl.getUniformLocation(program, "view"), width, height);
        gl.uniform1f(gl.getUniformLocation(program, "minPx"), this.pictureMinPx);
        gl.uniform1i(gl.getUniformLocation(program, "pics"), 0);
        gl.activeTexture(gl.TEXTURE0);
        for (const { chunk, batch } of layer.chunks) {
          gl.bindTexture(gl.TEXTURE_2D_ARRAY, layer.arrays.textures[chunk] ?? null);
          gl.bindVertexArray(batch.vao);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, batch.count);
        }
        continue;
      }
      const program = layer.kind === "box" ? this.boxProgram : this.lineProgram;
      gl.useProgram(program);
      gl.uniform3f(gl.getUniformLocation(program, "cam"), camera.x, camera.y, camera.scale);
      gl.uniform2f(gl.getUniformLocation(program, "view"), width, height);
      gl.bindVertexArray(layer.batch.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, layer.batch.count);
    }
    gl.bindVertexArray(null);
  }
}

/** "#rrggbb" to RGBA in 0..1. */
export function rgba(hex: string, alpha = 1): RGBA {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, alpha];
}
