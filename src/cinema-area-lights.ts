import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { RectAreaLightTexturesLib } from 'three/addons/lights/RectAreaLightTexturesLib.js';
import { HARDWARE_CINEMA_FIXTURES, hardwareCinemaRig } from './hardware-cinema';

const names = ['LTC_FLOAT_1', 'LTC_FLOAT_2', 'LTC_HALF_1', 'LTC_HALF_2'] as const;
const sources = ['key', 'fill', 'rim'] as const;
const radiance = { key: 3, fill: 5, rim: 1.8 };
type LtcName = (typeof names)[number];
const uniforms = THREE.UniformsLib as typeof THREE.UniformsLib &
  Partial<Record<LtcName, THREE.DataTexture>>;
let users = 0,
  shared: THREE.DataTexture[] = [];
function acquireLtc(): readonly THREE.DataTexture[] {
  if (!users) {
    RectAreaLightUniformsLib.init();
    shared = names.map((name) => uniforms[name]!);
  }
  users++;
  return shared;
}
function releaseLtc() {
  if (!users || --users) return;
  shared.forEach((texture) => texture.dispose());
  shared = [];
  // Three .180 initializes fresh tables on the next acquire. Clear its static
  // references as well, so closing the final engine releases CPU and GPU data.
  for (const name of names) {
    Reflect.deleteProperty(uniforms, name);
    Reflect.set(RectAreaLightTexturesLib, name, null);
  }
}

/** Finite photographic emitters. Light size and distance participate in LTC
 * shading, so close-up reflections change through real spatial parallax.
 * There are no visible helper planes, per-frame allocations or wall clocks. */
export class CinemaAreaLights {
  readonly group = new THREE.Group();
  readonly lights: Record<'key' | 'fill' | 'rim', THREE.RectAreaLight>;
  readonly ltcTextures: readonly THREE.DataTexture[];
  private disposed = false;
  constructor(scene: THREE.Scene) {
    this.ltcTextures = acquireLtc();
    this.group.name = 'cinema-finite-softboxes';
    const result = {} as Record<'key' | 'fill' | 'rim', THREE.RectAreaLight>;
    for (const fixture of HARDWARE_CINEMA_FIXTURES) {
      if (!fixture.area) continue;
      const light = new THREE.RectAreaLight('#ffffff', 0, fixture.width, fixture.height);
      light.name = fixture.name;
      light.position.set(...fixture.position);
      light.lookAt(0, 0, 0);
      // Light emission points along -Z; the room's mesh faces +Z. Opposite local
      // roll preserves the exact same rectangle in world coordinates.
      light.rotateZ(-fixture.roll);
      result[fixture.area] = light;
      this.group.add(light);
    }
    this.lights = result;
    this.group.visible = false;
    scene.add(this.group);
  }
  update(rig: ReturnType<typeof hardwareCinemaRig>) {
    if (this.disposed) return;
    this.group.visible = true;
    this.group.rotation.set(0, rig.environmentRotation, 0);
    // LTC intensity is radiance, unlike a directional light's illuminance. These
    // gains retain a broad photographed highlight without a point-light spike.
    for (const key of sources) {
      const light = this.lights[key],
        source = rig[key];
      light.color.set(source.color);
      light.intensity = source.intensity * radiance[key];
    }
  }
  setActive(active: boolean) {
    if (!this.disposed) this.group.visible = active;
  }
  restore() {
    if (!this.disposed)
      this.ltcTextures.forEach((texture) => {
        texture.needsUpdate = true;
      });
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.group.removeFromParent();
    Object.values(this.lights).forEach((light) => light.dispose());
    this.group.clear();
    releaseLtc();
  }
}
