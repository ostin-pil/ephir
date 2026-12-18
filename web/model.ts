// A model that turns: three.js, loaded only when an entry has a model, so the
// index never pays for it. Drag to turn it, scroll to zoom; it turns by itself
// until touched, and holds still for anyone who asks for reduced motion.

import {
  AmbientLight,
  Box3,
  Color,
  DirectionalLight,
  HemisphereLight,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

export interface Viewer {
  dispose(): void;
}

export async function mountModel(host: HTMLElement, url: string): Promise<Viewer> {
  const width = host.clientWidth || 480;
  const height = host.clientHeight || 360;
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const scene = new Scene();
  scene.background = new Color(dark ? 0x26252b : 0xf1efe9);
  scene.add(new HemisphereLight(0xffffff, 0x8a8478, 1.4));
  scene.add(new AmbientLight(0xffffff, 0.35));
  const sun = new DirectionalLight(0xffffff, 1.6);
  sun.position.set(2, 3, 2);
  scene.add(sun);

  const camera = new PerspectiveCamera(35, width / height, 0.01, 1000);
  const renderer = new WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(width, height);
  host.replaceChildren(renderer.domElement);

  const gltf = await new GLTFLoader().loadAsync(url);
  const model = gltf.scene;
  scene.add(model);

  // Frame the model whatever its size: centre it, then back the camera off
  // until its bounding sphere fits.
  const box = new Box3().setFromObject(model);
  const centre = box.getCenter(new Vector3());
  const radius = box.getSize(new Vector3()).length() / 2 || 1;
  model.position.sub(centre);
  // A bounding sphere overstates a flat model, so come in a little past it.
  const distance = (radius / Math.sin((camera.fov * Math.PI) / 360)) * 0.72;
  camera.position.set(distance * 0.55, distance * 0.45, distance * 0.7);
  camera.near = distance / 100;
  camera.far = distance * 100;
  camera.updateProjectionMatrix();

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.autoRotate = !still;
  controls.autoRotateSpeed = 1.5;
  controls.addEventListener("start", () => (controls.autoRotate = false));

  let frame = 0;
  const tick = () => {
    controls.update();
    renderer.render(scene, camera);
    frame = requestAnimationFrame(tick);
  };
  tick();

  const resize = new ResizeObserver(() => {
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  });
  resize.observe(host);

  return {
    dispose() {
      cancelAnimationFrame(frame);
      resize.disconnect();
      controls.dispose();
      renderer.dispose();
    },
  };
}
