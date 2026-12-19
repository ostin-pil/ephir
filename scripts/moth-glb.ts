// Builds a low-poly moth as a GLB, by hand (a JSON chunk and a binary chunk),
// to need nothing beyond Node. Every part is invented for ephir. The demo's one
// model and the scale demo's many both come from here.

type V = [number, number, number];
interface Part {
  name: string;
  colour: [number, number, number];
  doubleSided: boolean;
  triangles: [V, V, V][];
}
type RGB = [number, number, number];

const fan = (points: V[]): [V, V, V][] => points.slice(1, -1).map((p, i) => [points[0]!, p, points[i + 2]!]);
const mirror = (tris: [V, V, V][]): [V, V, V][] => tris.map(([a, b, c]) => [[-a[0], a[1], a[2]], [-c[0], c[1], c[2]], [-b[0], b[1], b[2]]]);

export interface MothShape {
  name: string;
  forewing: RGB;
  hindwing: RGB;
  /** How far the wings reach out, 1 as the demo's fogwing has them. */
  span?: number;
}

export function mothGlb(shape: MothShape): Buffer {
  const span = shape.span ?? 1;
  // The body: a ring of six points between a head and a tail.
  const ring = (z: number, r: number): V[] => Array.from({ length: 6 }, (_, i) => {
    const a = (i / 6) * Math.PI * 2;
    return [Math.cos(a) * r, Math.sin(a) * r * 0.9 + 0.02, z];
  });
  const head: V = [0, 0.03, 0.42];
  const tail: V = [0, 0, -0.62];
  const front = ring(0.12, 0.09);
  const back = ring(-0.2, 0.07);
  const body: [V, V, V][] = [];
  for (let i = 0; i < 6; i++) {
    const j = (i + 1) % 6;
    body.push([head, front[j]!, front[i]!]);
    body.push([front[i]!, front[j]!, back[j]!], [front[i]!, back[j]!, back[i]!]);
    body.push([back[i]!, back[j]!, tail]);
  }

  // Wings at rest, half open (as the demo's ruling D-004 has them), raised a little.
  const forewing = fan([[0.07, 0.05, 0.16], [0.42, 0.2, 0.42], [0.9 * span, 0.32, 0.24], [0.88 * span, 0.3, 0.02], [0.55, 0.2, -0.1], [0.07, 0.05, -0.04]]);
  const hindwing = fan([[0.06, 0.03, -0.04], [0.5, 0.12, -0.08], [0.62 * span, 0.1, -0.32], [0.4, 0.06, -0.5], [0.06, 0.02, -0.3]]);
  const antenna: [V, V, V][] = [[[0.02, 0.06, 0.38], [0.3, 0.2, 0.78], [0.04, 0.07, 0.4]]];

  const parts: Part[] = [
    { name: "body", colour: [0.29, 0.3, 0.32], doubleSided: false, triangles: body },
    { name: "forewings", colour: shape.forewing, doubleSided: true, triangles: [...forewing, ...mirror(forewing)] },
    { name: "hindwings", colour: shape.hindwing, doubleSided: true, triangles: [...hindwing, ...mirror(hindwing)] },
    { name: "antennae", colour: [0.2, 0.2, 0.22], doubleSided: true, triangles: [...antenna, ...mirror(antenna)] },
  ];

  // Flat shading: three vertices per triangle, each with the face's normal.
  function faceNormal([a, b, c]: [V, V, V]): V {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: V = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    const len = Math.hypot(...n) || 1;
    return [n[0] / len, n[1] / len, n[2] / len];
  }

  const chunks: Buffer[] = [];
  let offset = 0;
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  const primitives: object[] = [];
  const materials: object[] = [];

  for (const part of parts) {
    const pos: number[] = [];
    const nor: number[] = [];
    for (const tri of part.triangles) {
      const n = faceNormal(tri);
      for (const p of tri) {
        pos.push(...p);
        nor.push(...n);
      }
    }
    const attributes: Record<string, number> = {};
    for (const [key, data] of [["POSITION", pos], ["NORMAL", nor]] as const) {
      const bytes = Buffer.from(new Float32Array(data).buffer);
      chunks.push(bytes);
      bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target: 34962 });
      offset += bytes.length;
      const accessor: Record<string, unknown> = { bufferView: bufferViews.length - 1, componentType: 5126, count: data.length / 3, type: "VEC3" };
      if (key === "POSITION") {
        accessor.min = [0, 1, 2].map((i) => Math.min(...data.filter((_, k) => k % 3 === i)));
        accessor.max = [0, 1, 2].map((i) => Math.max(...data.filter((_, k) => k % 3 === i)));
      }
      accessors.push(accessor);
      attributes[key] = accessors.length - 1;
    }
    materials.push({
      name: part.name,
      doubleSided: part.doubleSided,
      pbrMetallicRoughness: { baseColorFactor: [...part.colour, 1], metallicFactor: 0, roughnessFactor: 0.9 },
    });
    primitives.push({ attributes, material: materials.length - 1 });
  }

  const gltf = {
    asset: { version: "2.0", generator: "ephir scripts/demo-model.ts" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: shape.name }],
    meshes: [{ name: shape.name, primitives }],
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: offset }],
  };

  const pad = (buf: Buffer, fill: number) => Buffer.concat([buf, Buffer.alloc((4 - (buf.length % 4)) % 4, fill)]);
  const json = pad(Buffer.from(JSON.stringify(gltf)), 0x20);
  const bin = pad(Buffer.concat(chunks), 0);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  const chunkHeader = (length: number, type: number) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(length, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  return Buffer.concat([header, chunkHeader(json.length, 0x4e4f534a), json, chunkHeader(bin.length, 0x004e4942), bin]);
}
