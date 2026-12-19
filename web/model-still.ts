// Models as pictures: one three.js renderer, off the page, turns a model to an
// angle and draws it, so the canvas can carry a still of every model card and
// a live turn of the one under the pointer, without a WebGL context per card.
// Loaded only when a card on screen has a model. It runs on the page for the
// live model and in a worker (web/still-worker.ts) for stills.

import { AmbientLight, Box3, Color, DirectionalLight, HemisphereLight, type Object3D, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

export class ModelStills {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera = new PerspectiveCamera(32, 1, 0.01, 1000);
  private loader = new GLTFLoader();
  private models = new Map<string, Promise<Object3D>>();
  private shown: Object3D | null = null;

  constructor(size: number, canvas?: OffscreenCanvas) {
    if (canvas) this.canvas = canvas;
    else {
      this.canvas = document.createElement("canvas");
      this.canvas.width = this.canvas.height = size;
    }
    this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(size, size, false);
    this.scene.add(new HemisphereLight(0xffffff, 0x8a8478, 1.4));
    this.scene.add(new AmbientLight(0xffffff, 0.35));
    const sun = new DirectionalLight(0xffffff, 1.6);
    sun.position.set(2, 3, 2);
    this.scene.add(sun);
  }

  /** Loads a model once, centred on the origin and scaled to a unit sphere. */
  load(url: string): Promise<Object3D> {
    let p = this.models.get(url);
    if (!p) {
      p = this.loader.loadAsync(url).then((gltf) => {
        const model = gltf.scene;
        const box = new Box3().setFromObject(model);
        const centre = box.getCenter(new Vector3());
        const radius = box.getSize(new Vector3()).length() / 2 || 1;
        model.position.sub(centre);
        const holder = new Scene();
        holder.add(model);
        holder.scale.setScalar(1 / radius);
        return holder;
      });
      this.models.set(url, p);
    }
    return p;
  }

  /**
   * Draws a loaded model at an angle (radians round the vertical) onto the
   * canvas. A background colour makes the canvas opaque; none leaves it clear.
   */
  draw(model: Object3D, angle: number, background: string | null = null) {
    if (this.shown !== model) {
      if (this.shown) this.scene.remove(this.shown);
      this.scene.add(model);
      this.shown = model;
    }
    model.rotation.y = angle;
    this.scene.background = background ? new Color(background) : null;
    // Three-quarters from above, far enough that the unit sphere fills the view.
    const distance = 1 / Math.sin((this.camera.fov * Math.PI) / 360) * 0.92;
    this.camera.position.set(0, distance * 0.45, distance * 0.89);
    this.camera.lookAt(0, 0, 0);
    this.renderer.render(this.scene, this.camera);
  }
}
