// The canvas renderer: raw WebGL2, two instanced draws. Boxes (frames and
// cards) are rounded rectangles with a border and a kind stripe; links are
// screen-width quads, solid, dashed or dotted. Geometry is uploaded once;
// panning and zooming only change two uniforms, so a frame costs the same
// whatever the camera does.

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

const BOX_VS = `#version 300 es
layout(location=0) in vec2 corner;
layout(location=1) in vec4 rect;
layout(location=2) in vec4 fill;
layout(location=3) in vec4 border;
layout(location=4) in vec4 stripe;
layout(location=5) in float radius;
uniform vec3 cam;   // x, y, scale
uniform vec2 view;  // css pixels
out vec2 vPx;       // fragment position from the box centre, in screen px
out vec2 vHalf;     // half size in screen px
out vec4 vFill; out vec4 vBorder; out vec4 vStripe; out float vRadius;
void main() {
  vec2 world = rect.xy + corner * rect.zw;
  vec2 screen = (world - cam.xy) * cam.z;
  gl_Position = vec4(screen / view * 2.0 - 1.0, 0.0, 1.0);
  gl_Position.y = -gl_Position.y;
  vHalf = rect.zw * cam.z * 0.5;
  vPx = (corner - 0.5) * rect.zw * cam.z;
  vFill = fill; vBorder = border; vStripe = stripe; vRadius = radius;
}`;

const BOX_FS = `#version 300 es
precision highp float;
in vec2 vPx; in vec2 vHalf; in vec4 vFill; in vec4 vBorder; in vec4 vStripe; in float vRadius;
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
  // A one-pixel border.
  if (vBorder.a > 0.0 && d > -1.0) c = mix(c, vBorder, vBorder.a);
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
const BOX_STRIDE = 4 + 4 + 4 + 4 + 1;
const LINE_STRIDE = 4 + 4 + 2;

export class GLRenderer {
  readonly gl: WebGL2RenderingContext;
  private boxProgram: WebGLProgram;
  private lineProgram: WebGLProgram;
  private quad: WebGLBuffer;
  /** Layers draw in order: each is either boxes or lines. */
  private layers = new Map<string, { kind: "box" | "line"; batch: Batch }>();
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
      data.set([b.x, b.y, b.w, b.h, ...b.fill, ...b.border, ...b.stripe, b.radius], i * BOX_STRIDE);
    });
    this.setLayer(name, "box", this.makeBatch(BOX_STRIDE, [[1, 4], [2, 4], [3, 4], [4, 4], [5, 1]], data));
  }

  setLines(name: string, lines: LineInstance[]) {
    const data = new Float32Array(lines.length * LINE_STRIDE);
    lines.forEach((l, i) => data.set([l.ax, l.ay, l.bx, l.by, ...l.colour, l.style, l.width], i * LINE_STRIDE));
    this.setLayer(name, "line", this.makeBatch(LINE_STRIDE, [[1, 4], [2, 4], [3, 2]], data));
  }

  /** Changes the fill and border alpha of boxes in a layer, as fading does, without rebuilding it. */
  setBoxAlpha(name: string, alpha: (i: number) => number) {
    const layer = this.layers.get(name);
    if (!layer || layer.kind !== "box") return;
    const { data, buffer, count } = layer.batch;
    for (let i = 0; i < count; i++) {
      const a = alpha(i);
      data[i * BOX_STRIDE + 7] = a; // fill alpha
      data[i * BOX_STRIDE + 11] = a; // border alpha
      data[i * BOX_STRIDE + 15] = a; // stripe alpha
    }
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, buffer);
    this.gl.bufferSubData(this.gl.ARRAY_BUFFER, 0, data);
  }

  private setLayer(name: string, kind: "box" | "line", batch: Batch) {
    const old = this.layers.get(name);
    if (old) {
      this.gl.deleteBuffer(old.batch.buffer);
      this.gl.deleteVertexArray(old.batch.vao);
    } else this.order.push(name);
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
