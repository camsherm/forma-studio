import { environmentCrop, environmentURL } from './environments';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { loadDefaultScreens, type DefaultScreenKey } from './default-screens';
import { CinematicDepthOfField } from './cinematic-depth';
import { ScreenBlur } from './screen-blur';
import { lightingRig } from './lighting';
import {
  createHardwareCinemaEnvironment,
  hardwareCinemaRig,
  normalizeCameraOffset,
} from './hardware-cinema';
import { CinemaAreaLights } from './cinema-area-lights';
import { cinemaCameraRig } from './cinema-optics';
import { motionPose, normalizeView, wrapAngle } from './scene-motion';
import {
  currentDuoFoldAngle,
  computeDuoDisplayState,
  duoPose,
  screenMediaRegion,
  screenRotation,
} from './duo-motion';
import {
  superellipseLoft,
  curvedWatchDisplay,
  sportBandGeometry,
  knurledCrownGeometry,
  macKeyboardLayout,
  ipadSourceOrientation,
} from './hardware-geometry';
export { currentDuoFoldAngle } from './duo-motion';
import type {
  DeviceType,
  MediaSource,
  StudioConfig,
  StudioEngineAPI,
  StudioView,
  DuoManualTransition,
} from './types';

const TAU = Math.PI * 2;
const clamp = THREE.MathUtils.clamp;
const radians = THREE.MathUtils.degToRad;
const FINISHES = {
  titanium: { body: '#8c8b88', edge: '#a6a39e', rough: 0.27 },
  silver: { body: '#d9dce0', edge: '#e8eaed', rough: 0.2 },
  midnight: { body: '#25272b', edge: '#41454d', rough: 0.25 },
  glacier: { body: '#98b1be', edge: '#c1d3de', rough: 0.28 },
  burgundy: { body: '#613944', edge: '#8b5d66', rough: 0.3 },
  gold: { body: '#b9a48e', edge: '#d4c0a6', rough: 0.24 },
};

type DefaultScreen = DefaultScreenKey;
type Screen = {
  material: THREE.ShaderMaterial;
  aspect: number;
  start: number;
  span: number;
  secondary: boolean;
  rotation: number;
  cover?: boolean;
};
type Pointer = { x: number; y: number };

function roundShape(width: number, height: number, radius: number, outerSide?: 'left' | 'right') {
  const x = -width / 2,
    y = -height / 2;
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  const s = new THREE.Shape();
  const left = outerSide === 'right' ? 0 : r,
    right = outerSide === 'left' ? 0 : r;
  s.moveTo(x + left, y);
  s.lineTo(x + width - right, y);
  s.quadraticCurveTo(x + width, y, x + width, y + right);
  s.lineTo(x + width, y + height - right);
  s.quadraticCurveTo(x + width, y + height, x + width - right, y + height);
  s.lineTo(x + left, y + height);
  s.quadraticCurveTo(x, y + height, x, y + height - left);
  s.lineTo(x, y + left);
  s.quadraticCurveTo(x, y, x + left, y);
  return s;
}

export function roundGeometry(
  width: number,
  height: number,
  depth: number,
  radius: number,
  bevel = 0.025,
  outerSide?: 'left' | 'right',
) {
  // Tiny buttons/rails used to receive a bevel wider than the part itself,
  // creating negative-width paths and pinched, broken corner highlights.
  const b = Math.max(0, Math.min(bevel, depth / 2.2, radius * 0.45, width * 0.2, height * 0.2));
  const geometry = new THREE.ExtrudeGeometry(
    roundShape(width - 2 * b, height - 2 * b, radius - b, outerSide),
    {
      depth: depth - 2 * b,
      bevelEnabled: true,
      bevelSegments: 4,
      steps: 1,
      bevelSize: b,
      bevelThickness: b,
      curveSegments: 18,
    },
  );
  geometry.translate(0, 0, -depth / 2 + b);
  geometry.computeVertexNormals();
  return geometry;
}

function faceGeometry(width: number, height: number, radius: number, outerSide?: 'left' | 'right') {
  const geometry = new THREE.ShapeGeometry(roundShape(width, height, radius, outerSide), 30);
  const position = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < uv.count; i++)
    uv.setXY(i, position.getX(i) / width + 0.5, position.getY(i) / height + 0.5);
  return geometry;
}

function pendingScreen(device: DefaultScreen) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height =
    device === 'duo'
      ? 90
      : device === 'mac'
        ? 80
        : device === 'ipad'
          ? 171
          : device === 'watch'
            ? 156
            : 260;
  const context = canvas.getContext('2d')!;
  context.fillStyle = device === 'watch' ? '#101216' : '#f2f3f5';
  context.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Deterministic, exportable studio renderer. The application owns its clock. */
export class StudioEngine implements StudioEngineAPI {
  readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(33, 1, 0.1, 100);
  private stage = new THREE.Group();
  private model = new THREE.Group();
  private ipadPortrait = false;
  private studioLights?: {
    hemi: THREE.HemisphereLight;
    key: THREE.DirectionalLight;
    fill: THREE.DirectionalLight;
    rim: THREE.DirectionalLight;
  };
  private duoRig: THREE.Group | null = null;
  private leftHinge: THREE.Group | null = null;
  private rightHinge: THREE.Group | null = null;
  private duoHingeCover: THREE.Mesh | null = null;
  private lid: THREE.Group | null = null;
  private config: StudioConfig;
  private screens: Screen[] = [];
  private screenBlur: ScreenBlur | null = null;
  private coverScreenBlur: ScreenBlur | null = null;
  private mediaTexture: THREE.Texture | null = null;
  private secondaryTexture: THREE.Texture | null = null;
  private coverTexture: THREE.Texture | null = null;
  private media: MediaSource | null = null;
  private secondary: MediaSource | null = null;
  private cover: MediaSource | null = null;
  private mediaReady: Promise<void> = Promise.resolve();
  private mediaReadyFailed = false;
  private mediaWait: AbortController | null = null;
  private demos = new Map<DefaultScreen, THREE.Texture>();
  private defaultsReady: Promise<void>;
  private defaultsFailed = false;
  private cinematic: CinematicDepthOfField | null = null;
  private cinemaFocus: THREE.Vector3 | null = null;
  private cinemaCameraRestore: {
    near: number;
    far: number;
    filmGauge: number;
    zoom: number;
  } | null = null;
  private environmentTarget: THREE.WebGLRenderTarget;
  private cinemaEnvironmentTarget: THREE.WebGLRenderTarget | null = null;
  private cinemaEnvironmentFailed = false;
  private cinemaAreaLights: CinemaAreaLights | null = null;
  private cinemaStudioVisibility: Record<'key' | 'fill' | 'rim', boolean> | null = null;
  private modelTextures: THREE.Texture[] = [];
  private backgroundTexture: THREE.CanvasTexture;
  private photo?: THREE.Texture;
  private photoReady: Promise<void> = Promise.resolve();
  private photoVersion = 0;
  private shadow: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private transparent = false;
  private floatingShadow = false;
  private width = 1;
  private height = 1;
  private pixelRatio = 1;
  private disposed = false;
  private contextLost = false;
  private orbit = normalizeView();
  private dirty = true;
  private lastFrame: number[] = [];
  private pointers = new Map<number, Pointer>();
  private pinchDistance = 0;
  private dimensions = { width: 5.8, height: 5.5 };

  constructor(
    canvas: HTMLCanvasElement,
    config: StudioConfig,
    private onViewChange?: (view: StudioView) => void,
  ) {
    this.canvas = canvas;
    this.config = structuredClone(config);
    this.orbit = normalizeView(config.view);
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setClearColor(0x000000, 0);
    this.environmentTarget = this.createEnvironment();
    this.scene.environment = this.environmentTarget.texture;
    this.scene.environmentIntensity = 0.76;
    const hemi = new THREE.HemisphereLight('#ffffff', '#b8b3ad', 1.2);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight('#fffaf4', 3.2);
    key.position.set(-5, 8, 10);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -8;
    key.shadow.camera.right = 8;
    key.shadow.camera.top = 8;
    key.shadow.camera.bottom = -8;
    key.shadow.normalBias = 0.035;
    key.shadow.bias = -0.00015;
    key.shadow.radius = 5;
    this.scene.add(key);
    const fill = new THREE.DirectionalLight('#e6ecff', 1.4);
    fill.position.set(6, 2, 5);
    this.scene.add(fill);
    const rim = new THREE.DirectionalLight('#ffffff', 2.4);
    rim.position.set(2, 4, -7);
    this.scene.add(rim);
    this.studioLights = { hemi, key, fill, rim };
    this.stage.add(this.model);
    this.scene.add(this.stage);
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 16;
    bgCanvas.height = 512;
    this.backgroundTexture = new THREE.CanvasTexture(bgCanvas);
    this.backgroundTexture.colorSpace = THREE.SRGBColorSpace;
    const shadowCanvas = document.createElement('canvas');
    shadowCanvas.width = 256;
    shadowCanvas.height = 256;
    const sc = shadowCanvas.getContext('2d')!;
    const sg = sc.createRadialGradient(128, 128, 0, 128, 128, 128);
    sg.addColorStop(0, '#1418208c');
    sg.addColorStop(0.22, '#14182063');
    sg.addColorStop(0.54, '#14182023');
    sg.addColorStop(1, '#14182000');
    sc.fillStyle = sg;
    sc.fillRect(0, 0, 256, 256);
    const shadowTexture = new THREE.CanvasTexture(shadowCanvas);
    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: shadowTexture,
        transparent: true,
        depthWrite: false,
        opacity: 0.4,
        toneMapped: false,
      }),
    );
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.y = -3.25;
    this.shadow.scale.set(9, 5, 1);
    this.scene.add(this.shadow);
    this.buildDevice();
    this.updateBackground();
    this.resize(
      canvas.clientWidth || 1000,
      canvas.clientHeight || 650,
      Math.min(window.devicePixelRatio || 1, 2),
    );
    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    this.defaultsReady = this.loadDefaults();
    void this.defaultsReady.catch(() => {});
  }

  private createEnvironment() {
    const room = new RoomEnvironment();
    const generator = new THREE.PMREMGenerator(this.renderer);
    try {
      return generator.fromScene(room, 0.035);
    } finally {
      room.dispose();
      generator.dispose();
    }
  }
  private metal(edge = false) {
    const finish = FINISHES[this.config.finish];
    return new THREE.MeshStandardMaterial({
      color: edge ? finish.edge : finish.body,
      metalness: edge ? 0.94 : 0.88,
      roughness: edge ? Math.max(0.19, finish.rough - 0.015) : finish.rough + 0.07,
      envMapIntensity: 0.96,
    });
  }
  private mesh(
    geometry: THREE.BufferGeometry,
    material: THREE.Material | THREE.Material[],
    parent: THREE.Object3D,
    x = 0,
    y = 0,
    z = 0,
  ) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }
  private slab(
    parent: THREE.Object3D,
    w: number,
    h: number,
    t: number,
    r: number,
    x = 0,
    y = 0,
    z = 0,
    material?: THREE.Material,
    outerSide?: 'left' | 'right',
  ) {
    return this.mesh(
      roundGeometry(w, h, t, r, 0.025, outerSide),
      material || this.metal(),
      parent,
      x,
      y,
      z,
    );
  }
  private black(color = '#080a0d', roughness = 0.24) {
    return new THREE.MeshStandardMaterial({
      color,
      metalness: 0.08,
      roughness,
      envMapIntensity: 0.45,
    });
  }
  private circle(
    parent: THREE.Object3D,
    r: number,
    z: number,
    x: number,
    y: number,
    material: THREE.Material,
  ) {
    return this.mesh(
      new THREE.CylinderGeometry(r, r, 0.018, 40).rotateX(Math.PI / 2),
      material,
      parent,
      x,
      y,
      z,
    );
  }
  private screen(
    parent: THREE.Object3D,
    w: number,
    h: number,
    r: number,
    x: number,
    y: number,
    z: number,
    start = 0,
    span = 1,
    secondary = false,
    aspect = w / h,
    geometry?: THREE.BufferGeometry,
  ) {
    const material = new THREE.ShaderMaterial({
      uniforms: {
        map: { value: this.getDemo() },
        blurMap: { value: this.getDemo() },
        decodeVideo: { value: false },
        sourceAspect: { value: 1 },
        targetAspect: { value: aspect },
        fitContain: { value: 0 },
        crop: { value: new THREE.Vector3(0.5, 0.5, 1) },
        region: { value: new THREE.Vector4(start, 0, span, 1) },
        mediaRotation: {
          value: this.config.device === 'duo' ? screenRotation(this.config.foldDirection) : 0,
        },
        reflectionStrength: { value: this.config.reflection },
        foldBlur: { value: 0 },
        displayOpacity: { value: 1 },
        innerReveal: { value: 1 },
        isMoving: { value: 0 },
        isCover: { value: 0 },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vWorldPosition;
        varying vec3 vWorldNormal;
        void main(){
          vUv=uv;
          vec4 world=modelMatrix*vec4(position,1.);
          vWorldPosition=world.xyz;
          vWorldNormal=normalize(mat3(modelMatrix)*normal);
          gl_Position=projectionMatrix*viewMatrix*world;
        }`,
      fragmentShader: `
        uniform sampler2D map;
        uniform sampler2D blurMap;
        uniform bool decodeVideo;
        uniform float sourceAspect;
        uniform float targetAspect;
        uniform float fitContain;
        uniform float reflectionStrength;
        uniform float foldBlur;
        uniform float displayOpacity;
        uniform float innerReveal;
        uniform float isMoving;
        uniform float isCover;
        uniform vec3 crop;
        uniform vec4 region;
        uniform float mediaRotation;
        varying vec2 vUv;
        varying vec3 vWorldPosition;
        varying vec3 vWorldNormal;
        vec4 readScreen(vec2 uv){
          vec4 color=texture2D(map,clamp(uv,0.,1.));
          return decodeVideo?sRGBTransferEOTF(color):color;
        }
        void main(){
          vec2 orientedUv=vUv;
          if(mediaRotation>.5&&mediaRotation<1.5)orientedUv=vec2(1.-vUv.y,vUv.x);
          else if(mediaRotation>1.5&&mediaRotation<2.5)orientedUv=vec2(1.-vUv.x,1.-vUv.y);
          else if(mediaRotation>2.5)orientedUv=vec2(vUv.y,1.-vUv.x);
          vec2 uv=region.xy+orientedUv*region.zw;
          vec2 factor=vec2(1.);
          float ratio=sourceAspect/targetAspect;
          if(fitContain>.5){if(ratio>1.)factor.y=ratio;else factor.x=1./ratio;}
          else{if(ratio>1.)factor.x=1./ratio;else factor.y=ratio;}
          factor/=max(crop.z,.1);
          uv=(uv-.5)*factor+.5+(crop.xy-.5)*(1.-factor);
          vec4 source=readScreen(uv);
          if(foldBlur>.001){
            // Filtering stays in linear light and affects only this display's
            // optical state; the rigid hardware never enters the screen filter.
            float softness=smoothstep(0.,.18,foldBlur);
            source=mix(source,texture2D(blurMap,clamp(uv,0.,1.)),softness);
          }
          // Screen power is opaque black, rather than transparent geometry.
          // Only the canonical moving region receives the short content reveal.
          source.rgb*=displayOpacity*(isMoving>.5?innerReveal:1.);
          float inside=step(0.,uv.x)*step(uv.x,1.)*step(0.,uv.y)*step(uv.y,1.);
          vec3 color=mix(vec3(.002),source.rgb,inside);
          // A broad studio softbox reflected by the glass, calculated in the same
          // pass as the display. At zero reflection the source color is unchanged.
          vec3 viewDirection=normalize(cameraPosition-vWorldPosition);
          vec3 surfaceNormal=normalize(vWorldNormal);
          vec3 reflected=reflect(-viewDirection,surfaceNormal);
          float boxX=abs((reflected.x+.35)/.65);
          float boxY=abs((reflected.y-.38)/.16);
          float softbox=exp(-pow(boxX,6.)-pow(boxY,4.));
          float fresnel=pow(1.-max(dot(surfaceNormal,viewDirection),0.),4.);
          vec2 glassUv=region.xy+orientedUv*region.zw;
          float perimeter=pow(max(abs(glassUv.x-.5),abs(glassUv.y-.5))*2.,18.);
          float glass=clamp(reflectionStrength,0.,1.)*(softbox*.065+fresnel*.10+perimeter*.012);
          gl_FragColor=vec4(mix(color,vec3(.94,.965,1.),clamp(glass,0.,.18)),1.);
          #include <colorspace_fragment>
        }`,
      toneMapped: false,
      side: THREE.FrontSide,
    });
    const mesh = this.mesh(
      geometry ||
        faceGeometry(w, h, r, span === 0.5 ? (start === 0 ? 'left' : 'right') : undefined),
      material,
      parent,
      x,
      y,
      z,
    );
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    this.screens.push({
      material,
      aspect,
      start,
      span,
      secondary,
      rotation: this.config.device === 'duo' ? screenRotation(this.config.foldDirection) : 0,
    });
    return mesh;
  }
  private getDemo(device: DefaultScreen = this.config.device) {
    let texture = this.demos.get(device);
    if (!texture) {
      texture = new THREE.CanvasTexture(pendingScreen(device));
      texture.colorSpace = THREE.SRGBColorSpace;
      this.demos.set(device, texture);
    }
    return texture;
  }
  private loadDefaults() {
    this.defaultsFailed = false;
    return loadDefaultScreens()
      .then((images: Record<DefaultScreen, HTMLImageElement>) => {
        if (this.disposed) return;
        for (const key of [
          'iphone',
          'duo',
          'duo-cover',
          'duo-wallpaper',
          'duo-cover-wallpaper',
          'ipad',
          'mac',
          'watch',
        ] as DefaultScreen[]) {
          const image = images[key];
          if (!image || !image.complete || !image.naturalWidth)
            throw new Error(`The ${key} default screen could not be decoded.`);
          const texture = new THREE.Texture(image);
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.anisotropy = Math.min(this.renderer.capabilities.getMaxAnisotropy(), 8);
          texture.minFilter = THREE.LinearMipmapLinearFilter;
          texture.needsUpdate = true;
          this.demos.get(key)?.dispose();
          this.demos.set(key, texture);
        }
        this.applyMedia();
      })
      .catch((error: unknown) => {
        this.defaultsFailed = true;
        throw new Error(
          `Default screens could not be prepared. ${error instanceof Error ? error.message : 'Please retry loading the studio.'}`,
        );
      });
  }
  whenReady(): Promise<void> {
    if (this.defaultsFailed) {
      this.defaultsReady = this.loadDefaults();
      void this.defaultsReady.catch(() => {});
    }
    if (this.mediaReadyFailed) this.prepareMedia();
    const { defaultsReady, mediaReady, photoReady } = this;
    return Promise.all([photoReady, defaultsReady, mediaReady]).then(() =>
      photoReady === this.photoReady &&
      mediaReady === this.mediaReady &&
      defaultsReady === this.defaultsReady
        ? undefined
        : this.whenReady(),
    );
  }
  private awaitMedia(media: MediaSource | null, label: string, signal: AbortSignal): Promise<void> {
    if (!media) return Promise.resolve();
    if (!(media instanceof HTMLVideoElement)) {
      if (media.complete && media.naturalWidth > 0) return Promise.resolve();
      return media.decode().catch((cause: unknown) => {
        throw new Error(`${label} image could not be decoded.`, { cause });
      });
    }
    if (media.readyState >= 2) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        media.removeEventListener('loadeddata', ready);
        media.removeEventListener('error', failed);
        signal.removeEventListener('abort', aborted);
      };
      const ready = () => {
        cleanup();
        resolve();
      };
      const failed = () => {
        cleanup();
        reject(new Error(`${label} video could not produce a frame.`));
      };
      const aborted = () => {
        cleanup();
        reject(new Error('Screen selection changed while preparing media.'));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`${label} video is not ready. Wait for a frame and try again.`));
      }, 15_000);
      media.addEventListener('loadeddata', ready, { once: true });
      media.addEventListener('error', failed, { once: true });
      signal.addEventListener('abort', aborted, { once: true });
      if (signal.aborted) aborted();
      else if (media.readyState >= 2) ready();
    });
  }
  private prepareMedia() {
    this.mediaWait?.abort();
    const controller = new AbortController();
    this.mediaWait = controller;
    this.mediaReadyFailed = false;
    this.mediaReady = Promise.all([
      this.awaitMedia(this.media, 'Primary screen', controller.signal),
      this.awaitMedia(this.secondary, 'Second inner screen', controller.signal),
      this.awaitMedia(this.cover, 'Exterior cover', controller.signal),
    ])
      .then(() => {})
      .catch((error: unknown) => {
        if (this.mediaWait === controller && !this.disposed) this.mediaReadyFailed = true;
        throw error;
      });
    void this.mediaReady.catch(() => {});
  }
  private buttons(parent: THREE.Object3D, w: number, h: number, t: number) {
    const material = this.metal(true);
    this.slab(parent, 0.035, h * 0.13, t * 0.53, 0.016, w / 2 + 0.007, h * 0.18, 0, material);
    this.slab(parent, 0.035, h * 0.08, t * 0.5, 0.016, -w / 2 - 0.007, h * 0.19, 0, material);
    this.slab(parent, 0.035, h * 0.08, t * 0.5, 0.016, -w / 2 - 0.007, h * 0.07, 0, material);
    this.slab(parent, 0.032, h * 0.035, t * 0.45, 0.014, -w / 2 - 0.007, h * 0.34, 0, material);
    const seamMat = new THREE.MeshStandardMaterial({ color: '#676b70', roughness: 0.65 });
    for (const x of [-w / 2 - 0.001, w / 2 + 0.001])
      for (const y of [-h * 0.33, h * 0.34])
        this.slab(parent, 0.038, 0.018, t * 0.85, 0.005, x, y, 0, seamMat);
  }
  /** A dark recessed connector with a separate metal rim, oriented to an edge. */
  private connector(
    parent: THREE.Object3D,
    width: number,
    height: number,
    x: number,
    y: number,
    z: number,
    axis: 'bottom' | 'left' | 'right',
  ) {
    const socket = new THREE.Group();
    socket.position.set(x, y, z);
    if (axis === 'bottom') socket.rotation.x = Math.PI / 2;
    else {
      socket.rotation.y = axis === 'left' ? -Math.PI / 2 : Math.PI / 2;
      socket.rotateZ(Math.PI / 2);
    }
    parent.add(socket);
    this.slab(socket, width, height, 0.012, height * 0.46, 0, 0, 0, this.metal(true));
    this.slab(
      socket,
      width - 0.025,
      height - 0.025,
      0.014,
      height * 0.35,
      0,
      0,
      0.009,
      this.black('#040609', 0.8),
    );
    this.slab(socket, width * 0.67, 0.015, 0.009, 0.006, 0, 0, 0.019, this.black('#4b5059', 0.7));
  }
  private backGlass(
    parent: THREE.Object3D,
    w: number,
    h: number,
    r: number,
    x: number,
    y: number,
    z: number,
    outerSide?: 'left' | 'right',
  ) {
    const color = {
      titanium: '#b3b0a8',
      silver: '#e9e9e5',
      midnight: '#222932',
      gold: '#d4c2ab',
      glacier: '#bdd1da',
      burgundy: '#68414b',
    }[this.config.finish];
    return this.slab(
      parent,
      w,
      h,
      0.018,
      r,
      x,
      y,
      z,
      new THREE.MeshPhysicalMaterial({
        color,
        metalness: 0.12,
        roughness: 0.38,
        clearcoat: 0.55,
        clearcoatRoughness: 0.22,
      }),
      outerSide,
    );
  }
  private phone() {
    const w = 2.65,
      h = (w * 150) / 71.9,
      t = (w * 8.75) / 71.9;
    const rail = new THREE.MeshStandardMaterial({
      color: FINISHES[this.config.finish].body,
      metalness: 0.78,
      roughness: 0.31,
      envMapIntensity: 0.7,
    });
    this.slab(this.model, w, h, t, 0.56, 0, 0, 0, rail);
    this.backGlass(this.model, w - 0.14, h - 1.72, 0.49, 0, -0.82, -t / 2 - 0.004);
    this.slab(
      this.model,
      (w * 69.45) / 71.9,
      (w * 147.61) / 71.9,
      0.022,
      0.508,
      0,
      0,
      t / 2 + 0.006,
      new THREE.MeshBasicMaterial({ color: '#08090b', toneMapped: false }),
    );
    const displayW = (w * 66.5) / 71.9,
      displayH = (displayW * 2622) / 1206;
    this.screen(this.model, displayW, displayH, 0.447, 0, 0, t / 2 + 0.021);
    if (this.config.screenSensor !== 'source') {
      this.slab(
        this.model,
        (w * 15.684) / 71.9,
        (w * 6.072) / 71.9,
        0.01,
        0.112,
        0,
        h / 2 - (w * 7.994) / 71.9,
        t / 2 + 0.03,
        new THREE.MeshBasicMaterial({ color: '#020304', toneMapped: false }),
      );
      this.circle(
        this.model,
        0.035,
        t / 2 + 0.04,
        0.195,
        h / 2 - (w * 7.994) / 71.9,
        new THREE.MeshPhysicalMaterial({
          color: '#08111e',
          roughness: 0.12,
          metalness: 0.18,
          clearcoat: 1,
        }),
      );
    }
    this.slab(
      this.model,
      0.43,
      0.012,
      0.007,
      0.006,
      0,
      h / 2 - 0.034,
      t / 2 + 0.026,
      this.black('#030405', 0.9),
    );
    this.buttons(this.model, w, h, t);
    this.slab(
      this.model,
      0.032,
      0.35,
      t * 0.46,
      0.014,
      w / 2 + 0.009,
      -h * 0.24,
      0,
      this.metal(true),
    );
    this.slab(this.model, w - 0.055, 1.56, 0.125, 0.53, 0, h / 2 - 0.8, -t / 2 - 0.052, rail);
    for (const [x, y] of [
      [0.79, h / 2 - 0.47],
      [0.79, h / 2 - 1.15],
      [0.095, h / 2 - 0.81],
    ])
      this.backCamera(this.model, x, y, -t / 2 - 0.15, 0.292);
    this.circle(
      this.model,
      0.087,
      -t / 2 - 0.125,
      -0.86,
      h / 2 - 0.47,
      new THREE.MeshStandardMaterial({ color: '#e9dfc9', roughness: 0.55, metalness: 0.1 }),
    );
    this.circle(
      this.model,
      0.08,
      -t / 2 - 0.125,
      -0.86,
      h / 2 - 1.13,
      new THREE.MeshBasicMaterial({ color: '#0a0b0e', toneMapped: false }),
    );
    this.circle(
      this.model,
      0.017,
      -t / 2 - 0.128,
      -0.86,
      h / 2 - 0.8,
      new THREE.MeshBasicMaterial({ color: '#030405', toneMapped: false }),
    );
    this.connector(this.model, 0.33, 0.105, 0, -h / 2 - 0.003, 0, 'bottom');
    for (const sign of [-1, 1])
      for (let i = 0; i < 5; i++)
        this.mesh(
          new THREE.CylinderGeometry(0.022, 0.022, 0.012, 12),
          this.black('#08090b', 0.85),
          this.model,
          sign * (0.49 + i * 0.11),
          -h / 2 - 0.004,
          0,
        );

    this.dimensions = { width: 3.5, height: 5.8 };
  }
  private backCamera(parent: THREE.Object3D, x: number, y: number, z: number, r: number) {
    // Rolled metal collar, a recessed black optical barrel and layered lens glass.
    this.circle(parent, r + 0.028, z, x, y, this.metal(true));
    this.circle(
      parent,
      r + 0.008,
      z - 0.012,
      x,
      y,
      new THREE.MeshStandardMaterial({
        color: '#17191e',
        metalness: 0.72,
        roughness: 0.23,
        envMapIntensity: 0.6,
      }),
    );
    this.circle(
      parent,
      r * 0.91,
      z - 0.023,
      x,
      y,
      new THREE.MeshBasicMaterial({ color: '#05070b', toneMapped: false }),
    );
    this.circle(
      parent,
      r * 0.65,
      z - 0.031,
      x,
      y,
      new THREE.MeshPhysicalMaterial({
        color: '#09111c',
        metalness: 0.23,
        roughness: 0.1,
        clearcoat: 1,
        clearcoatRoughness: 0.06,
        envMapIntensity: 0.45,
      }),
    );
    this.circle(
      parent,
      r * 0.36,
      z - 0.043,
      x,
      y,
      new THREE.MeshBasicMaterial({ color: '#020409', toneMapped: false }),
    );
    this.mesh(
      new THREE.TorusGeometry(r + 0.012, 0.01, 12, 64),
      this.metal(true),
      parent,
      x,
      y,
      z - 0.021,
    );
    this.mesh(
      new THREE.TorusGeometry(r * 0.67, 0.006, 8, 64),
      this.black('#26303e', 0.18),
      parent,
      x,
      y,
      z - 0.042,
    );
    this.circle(
      parent,
      r * 0.075,
      z - 0.054,
      x - r * 0.19,
      y + r * 0.22,
      new THREE.MeshBasicMaterial({ color: '#52637c', toneMapped: false }),
    );
  }
  private duo() {
    const w = 2.76,
      h = (w * 117.8) / 82.3,
      t = (w * 5.2) / 82.3;
    const displayW = w - 0.075,
      displayH = (2 * displayW * 1878) / 2670;
    const pose = duoPose('left', 180);
    this.duoRig = new THREE.Group();
    this.model.add(this.duoRig);
    this.leftHinge = new THREE.Group();
    this.rightHinge = new THREE.Group();
    this.leftHinge.name = 'duo-moving-hinge';
    this.rightHinge.name = 'duo-fixed-hinge';
    this.duoRig.add(this.leftHinge, this.rightHinge);
    const leaves = new Map<number, THREE.Group>();
    for (const [hinge, sign] of [
      [this.leftHinge, -1],
      [this.rightHinge, 1],
    ] as [THREE.Group, number][]) {
      const leaf = new THREE.Group();
      leaf.name = sign < 0 ? 'duo-cover-leaf' : 'duo-camera-leaf';
      hinge.add(leaf);
      leaves.set(sign, leaf);
      if (sign === pose.movingSide) {
        hinge.position.z = pose.hingeSurfaceZ;
        leaf.position.z = -pose.hingeSurfaceZ;
      }
      const outerSide = sign < 0 ? 'left' : 'right';
      this.slab(leaf, w, h, t, 0.5, (sign * w) / 2, 0, 0, undefined, outerSide);
      this.backGlass(leaf, w - 0.04, h - 0.04, 0.48, (sign * w) / 2, 0, -t / 2 + 0.008, outerSide);
      this.slab(
        leaf,
        w - 0.022,
        h - 0.025,
        0.012,
        0.48,
        (sign * w) / 2,
        0,
        0.089,
        this.black('#07080a', 0.16),
        outerSide,
      );
      this.screen(
        leaf,
        displayW,
        displayH,
        0.415,
        sign * (displayW / 2),
        0,
        0.0965,
        sign < 0 ? 0 : 0.5,
        0.5,
        sign > 0,
        2670 / 1878,
      );
      const outerX = sign * (w + 0.012);
      this.slab(
        leaf,
        0.035,
        sign < 0 ? 0.44 : 0.64,
        t * 0.56,
        0.016,
        outerX,
        0.72,
        0,
        this.metal(true),
      );
      if (sign < 0)
        this.slab(leaf, 0.035, 0.44, t * 0.56, 0.016, outerX, 0.15, 0, this.metal(true));
    }
    this.mesh(
      new THREE.CylinderGeometry(0.042, 0.042, h - 0.035, 48),
      this.metal(true),
      this.duoRig,
      0,
      0,
      0.045,
    );
    this.duoHingeCover = this.slab(
      this.duoRig,
      0.065,
      h - 0.035,
      t,
      0.022,
      0,
      0,
      0,
      new THREE.MeshStandardMaterial({
        color: this.config.finish === 'midnight' ? '#30353c' : '#858b92',
        metalness: 0.92,
        roughness: 0.24,
        envMapIntensity: 0.8,
      }),
    );
    // Opaque gasket under the shared display edge, including the two hinge
    // endpoints: antialiasing must never reveal the background through it.
    this.slab(this.duoRig, 0.07, h - 0.012, 0.012, 0.006, 0, 0, 0.087, this.black('#08090b', 0.35));
    const coverGroup = new THREE.Group();
    coverGroup.name = 'duo-exterior-display';
    coverGroup.rotation.y = Math.PI;
    coverGroup.position.set((pose.movingSide * w) / 2, 0, -t / 2 - 0.002);
    leaves.get(pose.movingSide)!.add(coverGroup);
    const coverSide = pose.movingSide < 0 ? 'right' : 'left';
    this.slab(
      coverGroup,
      w - 0.065,
      h - 0.07,
      0.014,
      0.44,
      0,
      0,
      0,
      this.black('#08090b', 0.16),
      coverSide,
    );
    this.screen(
      coverGroup,
      w - 0.13,
      ((w - 0.13) * 2034) / 1398,
      0.38,
      0,
      0,
      0.009,
      0,
      1,
      false,
      1398 / 2034,
      faceGeometry(w - 0.13, ((w - 0.13) * 2034) / 1398, 0.38, coverSide),
    );
    this.screens[this.screens.length - 1].cover = true;
    this.circle(
      coverGroup,
      0.065,
      0.021,
      -pose.movingSide * (w / 2 - 0.29),
      h / 2 - 0.3,
      this.black('#020305', 0.12),
    );
    const back = leaves.get(-pose.movingSide)!,
      backSign = -pose.movingSide;

    const cameraX = (backSign * w) / 2;
    this.slab(back, 1.88, 0.8, 0.075, 0.36, cameraX, h / 2 - 0.55, -0.136, this.metal());
    this.backGlass(back, 1.85, 0.77, 0.35, cameraX, h / 2 - 0.55, -0.176);
    for (const x of [cameraX + 0.48, cameraX - 0.15])
      this.backCamera(back, x, h / 2 - 0.55, -0.216, 0.245);
    this.circle(
      back,
      0.065,
      -0.18,
      cameraX - 0.65,
      h / 2 - 0.48,
      new THREE.MeshStandardMaterial({ color: '#f0e8d5', roughness: 0.4 }),
    );
    this.circle(back, 0.017, -0.18, cameraX - 0.65, h / 2 - 0.67, this.black());

    this.connector(back, 0.34, 0.085, (backSign * w) / 2, -h / 2 - 0.002, 0, 'bottom');
    for (const sign of [-1, 1])
      for (let i = 0; i < 4; i++)
        this.mesh(
          new THREE.CylinderGeometry(0.019, 0.019, 0.01, 12),
          this.black(),
          back,
          (backSign * w) / 2 + sign * (0.43 + i * 0.1),
          -h / 2 - 0.003,
          0,
        );
    this.dimensions = ['up', 'down'].includes(this.config.foldDirection)
      ? { width: 4.8, height: 6.3 }
      : { width: 6.3, height: 4.8 };
  }
  private ipad() {
    const w = 5.91,
      h = (w * 177.5) / 249.7,
      t = (w * 5.3) / 249.7;
    const aluminum = new THREE.MeshStandardMaterial({
      color: FINISHES[this.config.finish].body,
      metalness: 0.76,
      roughness: 0.34,
      envMapIntensity: 0.65,
    });
    this.slab(this.model, w, h, t, 0.4, 0, 0, 0, aluminum);

    this.slab(
      this.model,
      w - 0.023,
      h - 0.023,
      0.019,
      0.3885,
      0,
      0,
      t / 2 + 0.006,
      new THREE.MeshBasicMaterial({ color: '#08090b', toneMapped: false }),
    );
    // 2420 px at 264 ppi, relative to the 249.7 mm landscape enclosure.
    const displayW = (w * ((2420 / 264) * 25.4)) / 249.7,
      displayH = (displayW * 1668) / 2420;
    this.screen(this.model, displayW, displayH, 0.17, 0, 0, t / 2 + 0.018);
    this.circle(
      this.model,
      0.031,
      t / 2 + 0.03,
      0,
      h / 2 - 0.089,
      new THREE.MeshPhysicalMaterial({
        color: '#08121f',
        metalness: 0.2,
        roughness: 0.12,
        clearcoat: 1,
        envMapIntensity: 0.45,
      }),
    );
    this.circle(
      this.model,
      0.01,
      t / 2 + 0.04,
      -0.008,
      h / 2 - 0.079,
      new THREE.MeshBasicMaterial({ color: '#26394f', toneMapped: false }),
    );

    this.slab(
      this.model,
      0.027,
      0.29,
      0.09,
      0.012,
      -w / 2 - 0.009,
      h / 2 - 0.52,
      0,
      this.metal(true),
    );
    for (const x of [-w / 2 + 0.65, -w / 2 + 1.01])
      this.slab(this.model, 0.27, 0.028, 0.085, 0.012, x, h / 2 + 0.008, 0, this.metal(true));
    this.connector(this.model, 0.28, 0.075, w / 2 + 0.003, 0, 0, 'right');
    for (const sign of [-1, 1])
      for (const end of [-1, 1])
        for (let i = 0; i < 7; i++)
          this.mesh(
            new THREE.CylinderGeometry(0.016, 0.016, 0.01, 12).rotateZ(Math.PI / 2),
            this.black('#101216', 0.9),
            this.model,
            sign * (w / 2 + 0.003),
            end * (0.92 + i * 0.092),
            0,
          );
    for (const y of [-0.17, 0, 0.17])
      this.circle(this.model, 0.038, -t / 2 - 0.012, w / 2 - 0.33, y, this.metal(true));
    this.slab(
      this.model,
      1.45,
      0.018,
      0.07,
      0.008,
      0.35,
      h / 2 + 0.003,
      0,
      new THREE.MeshStandardMaterial({ color: '#8e9196', roughness: 0.75 }),
    );
    this.slab(
      this.model,
      0.73,
      0.73,
      0.085,
      0.18,
      -w / 2 + 0.52,
      h / 2 - 0.52,
      -t / 2 - 0.033,
      aluminum,
    );
    this.slab(
      this.model,
      0.67,
      0.67,
      0.018,
      0.15,
      -w / 2 + 0.52,
      h / 2 - 0.52,
      -t / 2 - 0.082,
      this.black('#101217', 0.34),
    );

    const cameraX = -w / 2 + 0.52,
      cameraY = h / 2 - 0.52;
    this.backCamera(this.model, cameraX - 0.15, cameraY + 0.15, -t / 2 - 0.105, 0.16);
    this.circle(
      this.model,
      0.092,
      -t / 2 - 0.107,
      cameraX + 0.16,
      cameraY + 0.15,
      new THREE.MeshBasicMaterial({ color: '#101216', toneMapped: false }),
    );
    this.circle(
      this.model,
      0.058,
      -t / 2 - 0.107,
      cameraX,
      cameraY - 0.18,
      new THREE.MeshStandardMaterial({ color: '#e9dfc8', roughness: 0.5 }),
    );
    this.circle(
      this.model,
      0.035,
      -t / 2 - 0.107,
      cameraX - 0.21,
      cameraY - 0.18,
      new THREE.MeshBasicMaterial({ color: '#07090c', toneMapped: false }),
    );
    this.circle(
      this.model,
      0.014,
      -t / 2 - 0.107,
      cameraX + 0.21,
      cameraY - 0.18,
      new THREE.MeshBasicMaterial({ color: '#020305', toneMapped: false }),
    );
    this.dimensions = { width: 6.45, height: 4.75 };
  }
  private mac() {
    const w = 7.7,
      depth = (w * 221.2) / 312.6,
      lidH = depth,
      baseY = -1.65;
    const caseColor =
      this.config.finish === 'silver' ? '#b9bfc6' : FINISHES[this.config.finish].body;
    const aluminum = new THREE.MeshStandardMaterial({
      color: caseColor,
      metalness: 0.78,
      roughness: 0.36,
      envMapIntensity: 0.68,
    });
    const base = new THREE.Group();
    base.position.set(0, baseY, 0.45);
    base.rotation.x = -Math.PI / 2;
    this.model.add(base);
    // Two chamfered shells, a shallow keyboard well, and a distinct front lip.
    this.mesh(roundGeometry(w, depth, 0.245, 0.21, 0.04), aluminum, base, 0, 0, -0.02);
    this.slab(base, w - 0.035, depth - 0.035, 0.024, 0.192, 0, 0, 0.11, aluminum);
    this.slab(
      base,
      6.29,
      2.27,
      0.018,
      0.105,
      0,
      0.87,
      0.128,
      new THREE.MeshBasicMaterial({ color: '#07090d', toneMapped: false }),
    );
    const layout = macKeyboardLayout();
    // The full-height function row has a wider Esc key and a balanced power
    // end key; the previous 1-unit/2-unit ends shifted every function key left.
    layout
      .filter((key) => Math.abs(key.y - 1.76) < 0.001)
      .forEach((key) => {
        key.height = 0.31;
        if (key.legend === 'esc') {
          key.x += 0.10125;
          key.width = 0.5725;
        } else if (key.round) {
          key.x += 0.10125;
          key.width = 0.5725;
        } else key.x += 0.2025;
      });
    const sideMaterial = new THREE.MeshStandardMaterial({
      color: '#06070a',
      roughness: 0.9,
      metalness: 0,
      envMapIntensity: 0.05,
    });
    const keyGeometry = roundGeometry(1, 1, 0.028, 0.1, 0.008),
      topGeometry = faceGeometry(1, 1, 0.09);
    const keys = new THREE.InstancedMesh(keyGeometry, sideMaterial, layout.length);
    const tops = new THREE.InstancedMesh(
      topGeometry,
      new THREE.MeshBasicMaterial({ color: '#181a1e', toneMapped: false }),
      layout.length,
    );
    const matrix = new THREE.Matrix4();
    layout.forEach((key, i) => {
      matrix.makeScale(key.width, key.height, 1);
      matrix.setPosition(key.x, key.y, 0.153);
      keys.setMatrixAt(i, matrix);
      matrix.makeScale(key.width - 0.022, key.height - 0.022, 1);
      matrix.setPosition(key.x, key.y, 0.169);
      tops.setMatrixAt(i, matrix);
    });
    keys.castShadow = true;
    base.add(keys, tops);
    const touchID = layout.find((key) => key.round)!;
    this.circle(base, 0.109, 0.178, touchID.x, touchID.y, this.black('#080a0d', 0.35));
    this.mesh(
      new THREE.TorusGeometry(0.114, 0.006, 8, 48),
      this.metal(true),
      base,
      touchID.x,
      touchID.y,
      0.188,
    );
    const atlas = document.createElement('canvas');
    atlas.width = 2560;
    atlas.height = 1000;
    const context = atlas.getContext('2d')!;
    context.fillStyle = '#dfe3e9';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    layout.forEach((key) => {
      if (key.round) return;
      context.font = `${key.legend.length > 2 ? 19 : 26}px -apple-system, BlinkMacSystemFont, sans-serif`;
      context.fillText(
        key.legend,
        ((key.x + 3.135) / 6.27) * atlas.width,
        ((1.995 - key.y) / 2.25) * atlas.height,
      );
    });
    const legendsTexture = new THREE.CanvasTexture(atlas);
    legendsTexture.colorSpace = THREE.SRGBColorSpace;
    legendsTexture.anisotropy = Math.min(this.renderer.capabilities.getMaxAnisotropy(), 8);
    this.modelTextures.push(legendsTexture);
    const legends = this.mesh(
      new THREE.PlaneGeometry(6.27, 2.25),
      new THREE.MeshBasicMaterial({
        map: legendsTexture,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      }),
      base,
      0,
      0.87,
      0.174,
    );
    legends.castShadow = false;
    legends.receiveShadow = false;
    // The large haptic trackpad is taller than a generic laptop pad and has a
    // fine dark reveal rather than a bright raised second metal rectangle.
    this.slab(base, 3.3, 1.99, 0.004, 0.105, 0, -1.25, 0.12, this.black('#55585c', 0.8));
    this.slab(
      base,
      3.275,
      1.965,
      0.002,
      0.092,
      0,
      -1.25,
      0.1225,
      new THREE.MeshStandardMaterial({
        color: caseColor,
        metalness: 0.78,
        roughness: 0.43,
        envMapIntensity: 0.68,
      }),
    );
    this.slab(
      base,
      1.05,
      0.05,
      0.1,
      0.024,
      0,
      -depth / 2 - 0.001,
      0.069,
      new THREE.MeshStandardMaterial({
        color: FINISHES[this.config.finish].edge,
        metalness: 0.75,
        roughness: 0.37,
      }),
    );
    this.slab(
      base,
      0.97,
      0.019,
      0.042,
      0.009,
      0,
      -depth / 2 - 0.013,
      0.067,
      this.black('#35383e', 0.85),
    );
    const speakers = new THREE.InstancedMesh(
      new THREE.CircleGeometry(0.009, 5),
      this.black('#31343a', 0.85),
      320,
    );
    let dot = 0;
    for (const sign of [-1, 1])
      for (let col = 0; col < 5; col++)
        for (let row = 0; row < 32; row++) {
          matrix.makeTranslation(sign * (3.33 + col * 0.055), 1.91 - row * 0.064, 0.133);
          speakers.setMatrixAt(dot++, matrix);
        }
    base.add(speakers);
    // Port layout: MagSafe, two USB-C and audio left; HDMI, USB-C and SD right.
    for (const [sign, y] of [
      [-1, 1.24],
      [-1, 0.78],
      [1, 1.1],
    ])
      this.connector(base, 0.235, 0.087, sign * (w / 2 + 0.003), y, 0, sign < 0 ? 'left' : 'right');
    this.connector(base, 0.38, 0.075, -w / 2 - 0.003, 1.91, 0, 'left');
    this.connector(base, 0.39, 0.12, w / 2 + 0.003, 1.85, 0, 'right');
    this.slab(base, 0.018, 0.6, 0.039, 0.009, w / 2 + 0.005, 0.39, 0, this.black('#080a0e', 0.8));
    this.mesh(
      new THREE.CylinderGeometry(0.044, 0.044, 0.018, 32).rotateZ(Math.PI / 2),
      this.black('#090a0c', 0.5),
      base,
      -w / 2 - 0.008,
      0.24,
      0,
    );
    for (const x of [-3.15, 3.15])
      for (const y of [-2.05, 2.05])
        this.circle(
          base,
          0.145,
          -0.16,
          x,
          y,
          new THREE.MeshStandardMaterial({ color: '#25282d', roughness: 0.94 }),
        );
    for (const x of [-3.48, 3.48])
      for (const y of [-2.28, 2.28]) this.circle(base, 0.021, -0.149, x, y, this.metal(true));
    const hinge = this.mesh(
      new THREE.CylinderGeometry(0.09, 0.09, w - 0.52, 48).rotateZ(Math.PI / 2),
      this.black('#15171a', 0.5),
      this.model,
      0,
      baseY + 0.14,
      -depth / 2 + 0.51,
    );
    hinge.castShadow = true;
    this.lid = new THREE.Group();
    this.lid.position.set(0, baseY + 0.25, -depth / 2 + 0.51);
    this.model.add(this.lid);
    this.slab(this.lid, w - 0.035, lidH, 0.115, 0.2, 0, lidH / 2, 0, aluminum);
    this.slab(
      this.lid,
      w - 0.07,
      lidH - 0.03,
      0.018,
      0.182,
      0,
      lidH / 2,
      0.065,
      new THREE.MeshBasicMaterial({ color: '#06080b', toneMapped: false }),
    );
    const displayW = w - 0.255,
      displayH = (displayW * 1964) / 3024,
      displayY = lidH - 0.135 - displayH / 2;
    this.screen(this.lid, displayW, displayH, 0.105, 0, displayY, 0.078);
    this.slab(
      this.lid,
      0.745,
      0.145,
      0.008,
      0.04,
      0,
      lidH - 0.175,
      0.085,
      new THREE.MeshBasicMaterial({ color: '#020305', toneMapped: false }),
    );
    this.circle(
      this.lid,
      0.02,
      0.098,
      0,
      lidH - 0.165,
      new THREE.MeshPhysicalMaterial({
        color: '#0b1521',
        roughness: 0.12,
        metalness: 0.2,
        clearcoat: 1,
        envMapIntensity: 0.4,
      }),
    );

    this.lid.rotation.x = radians(-22);
    // A raised studio camera reveals the real keyboard deck, trackpad and
    // rounded front enclosure while preserving the lid's 112-degree hinge.
    this.model.rotation.x = radians(34);
    this.model.updateMatrixWorld(true);
    const center = new THREE.Box3().setFromObject(this.model).getCenter(new THREE.Vector3());
    this.model.position.y = -center.y;
    this.model.position.z = -center.z;
    this.dimensions = { width: 8.25, height: 7.6 };
  }
  private watch() {
    const w = 2.8,
      h = 3.34;
    const bandColor =
      this.config.finish === 'midnight'
        ? '#343c43'
        : this.config.finish === 'gold'
          ? '#bfb4a0'
          : '#b8beb6';
    const bandMaterial = new THREE.MeshStandardMaterial({
      color: bandColor,
      roughness: 0.87,
      metalness: 0,
      envMapIntensity: 0.15,
    });
    this.mesh(sportBandGeometry(), bandMaterial, this.model);
    for (const sign of [-1, 1]) {
      this.slab(this.model, 2.04, 0.115, 0.22, 0.055, 0, sign * 1.57, -0.16, this.metal());
      this.slab(this.model, 1.84, 0.09, 0.18, 0.04, 0, sign * 1.64, -0.19, bandMaterial);
    }
    this.mesh(
      superellipseLoft(w, h, [
        { z: -0.3, scale: 0.82 },
        { z: -0.285, scale: 0.93 },
        { z: -0.2, scale: 0.99 },
        { z: 0.025, scale: 1 },
        { z: 0.16, scale: 0.99 },
        { z: 0.25, scale: 0.94 },
      ]),
      this.metal(),
      this.model,
    );
    this.mesh(
      superellipseLoft(
        w - 0.07,
        h - 0.08,
        [
          { z: 0.19, scale: 0.94 },
          { z: 0.26, scale: 1 },
          { z: 0.32, scale: 0.99 },
          { z: 0.37, scale: 0.95 },
        ],
        4.5,
      ),
      new THREE.MeshPhysicalMaterial({
        color: '#080b0f',
        roughness: 0.16,
        metalness: 0.07,
        clearcoat: 1,
        clearcoatRoughness: 0.08,
      }),
      this.model,
    );
    this.screen(
      this.model,
      2.48,
      3.0,
      0.6,
      0,
      0,
      0.36,
      0,
      1,
      false,
      2.48 / 3.0,
      curvedWatchDisplay(2.48, 3.0),
    );
    this.mesh(
      knurledCrownGeometry(0.19, 0.17),
      this.metal(true),
      this.model,
      w / 2 + 0.075,
      0.4,
      0.045,
    );
    this.mesh(
      new THREE.TorusGeometry(0.146, 0.008, 8, 64).rotateY(Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: '#91554b', metalness: 0.45, roughness: 0.4 }),
      this.model,
      w / 2 + 0.165,
      0.4,
      0.045,
    );
    this.mesh(
      new THREE.CylinderGeometry(0.135, 0.135, 0.013, 48).rotateZ(Math.PI / 2),
      this.metal(),
      this.model,
      w / 2 + 0.169,
      0.4,
      0.045,
    );
    this.slab(this.model, 0.06, 0.52, 0.165, 0.025, w / 2 + 0.011, -0.39, -0.005, this.metal(true));
    this.mesh(
      new THREE.CylinderGeometry(0.026, 0.026, 0.013, 20).rotateZ(Math.PI / 2),
      this.black('#080a0e', 0.8),
      this.model,
      w / 2 + 0.004,
      -0.05,
      0.025,
    );
    for (const sign of [-1, 1])
      this.slab(
        this.model,
        0.74,
        0.1,
        0.022,
        0.047,
        0,
        sign * 1.3,
        -0.29,
        this.black('#43464b', 0.55),
      );
    for (let i = 0; i < 3; i++)
      this.slab(
        this.model,
        0.024,
        0.25,
        0.035,
        0.009,
        -w / 2 - 0.003,
        -0.15 + i * 0.32,
        0.025,
        this.black('#0b0e12', 0.9),
      );
    this.circle(
      this.model,
      0.75,
      -0.304,
      0,
      0,
      new THREE.MeshPhysicalMaterial({
        color: '#131920',
        metalness: 0.25,
        roughness: 0.16,
        clearcoat: 1,
      }),
    );
    this.circle(
      this.model,
      0.52,
      -0.323,
      0,
      0,
      new THREE.MeshPhysicalMaterial({
        color: '#090f15',
        metalness: 0.15,
        roughness: 0.12,
        clearcoat: 1,
      }),
    );
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * TAU;
      this.circle(
        this.model,
        0.105,
        -0.339,
        Math.cos(a) * 0.285,
        Math.sin(a) * 0.285,
        new THREE.MeshPhysicalMaterial({
          color: i % 2 ? '#112f29' : '#111a26',
          metalness: 0.3,
          roughness: 0.08,
          clearcoat: 1,
        }),
      );
    }
    this.circle(this.model, 0.11, -0.343, 0, 0, this.black('#080d12', 0.12));
    for (let i = 0; i < 6; i++) {
      const a = 4.96 + i * 0.11,
        normal = new THREE.Vector3(0, 1.13 * Math.sin(a), 2.72 * Math.cos(a)).normalize();
      const hole = this.mesh(
        new THREE.CircleGeometry(0.048, 24),
        new THREE.MeshStandardMaterial({ color: '#59615a', roughness: 0.98 }),
        this.model,
        0,
        2.72 * Math.sin(a) + normal.y * 0.079,
        -1.13 + 1.13 * Math.cos(a) + normal.z * 0.079,
      );
      hole.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
      hole.castShadow = false;
    }
    // Metal pin at the band closure; the lower band overlaps with a soft seam.
    this.circle(this.model, 0.075, -2.35, 0, -0.3, this.metal(true));
    this.model.position.z = 0.65;
    this.dimensions = { width: 4.6, height: 6.2 };
  }
  private clearModel() {
    this.screenBlur?.dispose();
    this.screenBlur = null;
    this.coverScreenBlur?.dispose();
    this.coverScreenBlur = null;
    this.ipadPortrait = false;
    this.model.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        if (object instanceof THREE.InstancedMesh) object.dispose();
        object.geometry.dispose();
        const mats = Array.isArray(object.material) ? object.material : [object.material];
        mats.forEach((material) => material.dispose());
      }
    });
    this.modelTextures.forEach((texture) => texture.dispose());
    this.modelTextures = [];
    this.model.clear();
    this.model.position.set(0, 0, 0);
    this.model.rotation.set(0, 0, 0);
    this.duoRig = null;
    this.leftHinge = null;
    this.rightHinge = null;
    this.duoHingeCover = null;
    this.lid = null;
    this.screens = [];
  }
  private buildDevice() {
    this.clearModel();
    switch (this.config.device) {
      case 'duo':
        this.duo();
        break;
      case 'iphone':
        this.phone();
        break;
      case 'ipad':
        this.ipad();
        break;
      case 'watch':
        this.watch();
        break;
      case 'mac':
        this.mac();
        break;
    }
    this.applyLighting();
    this.applyMedia();
    this.frameCamera();
  }
  private applyLighting() {
    const lights = this.studioLights;
    if (!lights) return;
    if (this.config.cinemaLighting) {
      this.applyCinemaLighting(0);
      return;
    }
    this.cinemaAreaLights?.setActive(false);
    if (this.cinemaStudioVisibility) {
      for (const name of ['key', 'fill', 'rim'] as const)
        lights[name].visible = this.cinemaStudioVisibility[name];
      this.cinemaStudioVisibility = null;
    }
    const rig = lightingRig(
      this.config.device,
      this.config.lightingStyle,
      this.config.lightingDirection,
    );
    if (
      this.environmentTarget &&
      this.cinemaEnvironmentTarget &&
      this.scene.environment === this.cinemaEnvironmentTarget.texture
    )
      this.scene.environment = this.environmentTarget.texture;
    this.scene.environmentRotation?.set(0, 0, 0);
    this.renderer.toneMappingExposure = rig.exposure;
    this.scene.environmentIntensity = rig.environmentIntensity;
    lights.hemi.color.set(rig.hemi.sky);
    lights.hemi.groundColor.set(rig.hemi.ground);
    lights.hemi.intensity = rig.hemi.intensity;
    for (const name of ['key', 'fill', 'rim'] as const) {
      const light = lights[name],
        source = rig[name];
      light.color.set(source.color);
      light.intensity = source.intensity;
      light.position.set(...source.position);
    }
  }
  private applyCinemaLighting(time: number) {
    const mode = this.config.cinemaLighting,
      lights = this.studioLights;
    if (!mode || !lights) return;
    this.cinemaAreaLights ??= new CinemaAreaLights(this.scene);
    this.cinemaStudioVisibility ??= {
      key: lights.key.visible,
      fill: lights.fill.visible,
      rim: lights.rim.visible,
    };
    if (!this.cinemaEnvironmentTarget && !this.cinemaEnvironmentFailed) {
      try {
        this.cinemaEnvironmentTarget = createHardwareCinemaEnvironment(this.renderer);
      } catch (error) {
        this.cinemaEnvironmentFailed = true;
        console.warn(
          'Cinematic reflection environment unavailable; retaining studio environment.',
          error,
        );
      }
    }
    const rig = hardwareCinemaRig(mode, time, this.config.duration, this.config.lightingDirection, {
      intensity: this.config.cinemaIntensity,
      angle: this.config.cinemaLightAngle,
    });
    this.scene.environment =
      this.cinemaEnvironmentTarget?.texture ??
      (this.scene.environment === null ? null : this.environmentTarget.texture);
    this.scene.environmentRotation.set(0, rig.environmentRotation, 0);
    this.scene.environmentIntensity = rig.environmentIntensity;
    this.renderer.toneMappingExposure = rig.exposure;
    lights.hemi.color.set(rig.hemi.sky);
    lights.hemi.groundColor.set(rig.hemi.ground);
    lights.hemi.intensity = rig.hemi.intensity;
    this.cinemaAreaLights.update(rig);
    for (const name of ['key', 'fill', 'rim'] as const) {
      lights[name].visible = false;
      lights[name].intensity = 0;
    }
  }
  private invalidateCinemaEnvironment() {
    this.cinemaEnvironmentTarget?.dispose();
    this.cinemaEnvironmentTarget = null;
    this.cinemaEnvironmentFailed = false;
  }
  private applyMedia() {
    this.dirty = true;
    let rotation = this.config.device === 'duo' ? screenRotation(this.config.foldDirection) : 0;
    const demo = this.getDemo(
      this.config.device === 'duo' && this.config.duoTheme === 'wallpaper'
        ? 'duo-wallpaper'
        : this.config.device,
    );
    if (this.config.device === 'ipad') {
      const source = (this.mediaTexture || demo).image as {
        width?: number;
        height?: number;
        videoWidth?: number;
        videoHeight?: number;
      };
      const pose = ipadSourceOrientation(
        source?.videoWidth || source?.width || 0,
        source?.videoHeight || source?.height || 0,
        { width: 6.45, height: 4.75 },
      );
      const changed = pose.portrait !== this.ipadPortrait;
      this.ipadPortrait = pose.portrait;
      this.model.rotation.z = pose.rotationZ;
      this.dimensions = pose.dimensions;
      rotation = pose.screenRotation;
      if (changed) this.frameCamera();
    }
    for (const screen of this.screens) {
      const secondary = !screen.cover && screen.secondary && !!this.secondaryTexture;
      const texture = screen.cover
        ? this.coverTexture ||
          this.getDemo(this.config.duoTheme === 'wallpaper' ? 'duo-cover-wallpaper' : 'duo-cover')
        : secondary
          ? this.secondaryTexture!
          : this.mediaTexture || demo;
      const image = texture.image as {
        width?: number;
        height?: number;
        videoWidth?: number;
        videoHeight?: number;
      };
      const width = image?.videoWidth || image?.width || 1,
        height = image?.videoHeight || image?.height || 1;
      const separate = !!this.secondaryTexture && screen.span === 0.5;
      screen.rotation = rotation;
      const u = screen.material.uniforms;
      u.map.value = texture;
      u.blurMap.value = texture;
      u.mediaRotation.value = rotation;
      u.decodeVideo.value =
        (texture as THREE.VideoTexture).isVideoTexture === true &&
        texture.colorSpace === THREE.SRGBColorSpace;
      u.sourceAspect.value = width / height;
      const mapping = screenMediaRegion(
        rotation,
        screen.aspect,
        screen.start,
        screen.span,
        separate,
      );
      u.targetAspect.value = mapping.aspect;
      u.region.value.set(...mapping.region);
      const fit = screen.cover
        ? this.config.coverFit
        : secondary
          ? this.config.secondaryFit
          : this.config.fit;
      const crop = screen.cover
        ? this.config.coverCrop
        : secondary
          ? this.config.secondaryCrop
          : this.config.crop;
      u.fitContain.value = fit === 'contain' ? 1 : 0;
      u.crop.value.set(crop.x / 100, 1 - crop.y / 100, crop.zoom);
      u.reflectionStrength.value = this.config.reflection;
    }
  }
  private fitEnvironment() {
    if (!this.photo) return;
    const { u, v, x, y } = environmentCrop(this.width, this.height);
    this.photo.repeat.set(u, v);
    this.photo.offset.set(x, y);
    this.photo.updateMatrix();
  }
  private updateBackground() {
    const revision = ++this.photoVersion;
    this.photo?.dispose();
    this.photo = undefined;
    const id = this.config.environment;
    this.photoReady = Promise.resolve();
    if (id) {
      const image = new Image();
      image.decoding = 'async';
      image.src = environmentURL(id);
      this.photoReady = image
        .decode()
        .then(() => {
          if (this.disposed || revision !== this.photoVersion) return;
          this.photo = new THREE.Texture(image);
          this.photo.colorSpace = THREE.SRGBColorSpace;
          this.photo.needsUpdate = true;
          this.fitEnvironment();
          if (!this.transparent) this.scene.background = this.photo;
          this.dirty = true;
        })
        .catch(() => {
          if (!this.disposed && revision === this.photoVersion)
            throw new Error(
              'The environment could not load. Choose another backdrop or try again.',
            );
        });
      void this.photoReady.catch(() => {});
    }
    const c = this.backgroundTexture.image as HTMLCanvasElement,
      ctx = c.getContext('2d')!;
    const base = new THREE.Color(this.config.background);
    const top = base.clone().lerp(new THREE.Color('#ffffff'), 0.28);
    const bottom = base.clone().lerp(new THREE.Color('#767087'), 0.1);
    if (this.config.backgroundStyle === 'gradient') {
      const gradient = ctx.createLinearGradient(0, 0, 0, c.height);
      gradient.addColorStop(0, '#' + top.getHexString());
      gradient.addColorStop(0.57, this.config.background);
      gradient.addColorStop(1, '#' + bottom.getHexString());
      ctx.fillStyle = gradient;
    } else ctx.fillStyle = this.config.background;
    ctx.fillRect(0, 0, c.width, c.height);
    this.backgroundTexture.needsUpdate = true;
    this.scene.background = this.transparent ? null : this.backgroundTexture;
  }
  private frameCamera() {
    const aspect = this.width / this.height;
    this.camera.aspect = aspect;
    if (this.applyCinemaCamera()) return;
    this.cinemaFocus = null;
    if (this.cinemaCameraRestore) {
      Object.assign(this.camera, this.cinemaCameraRestore);
      this.cinemaCameraRestore = null;
    }
    if (this.config.device === 'duo') {
      // Keep the open and closed framing stable as the hinge turns.
      const distance = 13.4;
      const pixelsPerUnit = Math.min(this.width / 8.4, this.height / 5.7);
      this.camera.fov = THREE.MathUtils.radToDeg(
        2 * Math.atan(this.height / pixelsPerUnit / 2 / distance),
      );
      this.camera.position.set(0, 0, distance);
      this.camera.lookAt(0, 0, 0.09);
      this.camera.updateProjectionMatrix();
      this.applyCameraOffset();
      return;
    }
    this.camera.fov = 33;
    const tangent = Math.tan(radians(this.camera.fov / 2));
    // Keep framing stable across presets while allowing every family a complete turn.
    const rotationMargin = { iphone: 1, duo: 1, ipad: 1.15, mac: 1.3, watch: 1 }[
      this.config.device
    ];
    const verticalFit = this.dimensions.height / (2 * tangent),
      horizontalFit = this.dimensions.width / (2 * tangent * aspect);
    const padding = 1.28 * rotationMargin;
    // The tablet needs vertical room for its near edge during a
    // full spin, but does not need that same allowance on a narrow canvas.
    const distance = Math.max(
      verticalFit * padding,
      horizontalFit * (this.config.device === 'ipad' ? 1.22 : padding),
    );
    this.camera.position.set(0, 0.12, distance);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateProjectionMatrix();
    this.applyCameraOffset();
  }
  private applyCinemaCamera() {
    const controls = this.config.cinemaLighting && this.config.cinemaCamera;
    if (!controls) return false;
    this.cinemaCameraRestore ??= {
      near: this.camera.near,
      far: this.camera.far,
      filmGauge: this.camera.filmGauge,
      zoom: this.camera.zoom,
    };
    this.model.updateWorldMatrix(true, false);
    const rig = cinemaCameraRig(controls, {
      aspect: this.width / this.height,
      dimensions: this.dimensions,
      scale: this.config.scale,
      zoom: this.orbit.zoom,
      modelMatrix: this.model.matrixWorld,
    });
    this.camera.aspect = this.width / this.height;
    this.camera.filmGauge = rig.filmGauge;
    this.camera.zoom = 1;
    this.camera.near = rig.near;
    this.camera.far = rig.far;
    this.camera.setFocalLength(rig.focalLength);
    this.camera.position.copy(rig.position);
    this.camera.lookAt(rig.target);
    this.camera.updateProjectionMatrix();
    this.applyCameraOffset();
    this.camera.updateMatrixWorld(true);
    this.cinemaFocus = rig.focus;
    return true;
  }
  private applyCameraOffset() {
    const { x, y } = normalizeCameraOffset(this.config.cameraOffset);
    if (x || y)
      this.camera.setViewOffset(
        this.width,
        this.height,
        x * this.width,
        y * this.height,
        this.width,
        this.height,
      );
    else if (this.camera.view?.enabled) this.camera.clearViewOffset();
  }
  update(config: StudioConfig) {
    if (this.disposed) return;
    const rebuild =
      config.device !== this.config.device ||
      config.finish !== this.config.finish ||
      config.screenSensor !== this.config.screenSensor;
    const reorient = config.device === 'duo' && config.foldDirection !== this.config.foldDirection;
    const background =
      config.environment !== this.config.environment ||
      config.background !== this.config.background ||
      config.backgroundStyle !== this.config.backgroundStyle;
    const lighting =
      config.lightingStyle !== this.config.lightingStyle ||
      config.lightingDirection !== this.config.lightingDirection ||
      config.cinemaLighting !== this.config.cinemaLighting ||
      config.cinemaIntensity !== this.config.cinemaIntensity ||
      config.cinemaLightAngle !== this.config.cinemaLightAngle;
    const optics =
      !!(config.cinemaLighting && config.cinemaCamera) ||
      !!(this.config.cinemaLighting && this.config.cinemaCamera);
    const cameraOffset =
      config.cameraOffset?.x !== this.config.cameraOffset?.x ||
      config.cameraOffset?.y !== this.config.cameraOffset?.y;
    this.config = structuredClone(config);
    this.orbit = normalizeView(config.view);
    this.dirty = true;
    if (rebuild) {
      this.buildDevice();
    } else this.applyMedia();
    if (reorient) {
      this.dimensions = ['up', 'down'].includes(config.foldDirection)
        ? { width: 4.8, height: 6.3 }
        : { width: 6.3, height: 4.8 };
      this.frameCamera();
    }
    if (background) this.updateBackground();
    if (lighting && !rebuild) this.applyLighting();
    if (optics && !rebuild && !reorient) this.frameCamera();
    if (cameraOffset && !rebuild && !reorient) this.applyCameraOffset();
  }
  setMedia(
    source: MediaSource | null,
    secondary: MediaSource | null = null,
    cover: MediaSource | null = null,
  ) {
    if (this.disposed) return;
    const make = (media: MediaSource | null) => {
      if (!media) return null;
      const texture =
        media instanceof HTMLVideoElement
          ? new THREE.VideoTexture(media)
          : new THREE.Texture(media);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = Math.min(this.renderer.capabilities.getMaxAnisotropy(), 8);
      const video = media instanceof HTMLVideoElement;
      texture.minFilter = video ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.generateMipmaps = !video;
      texture.needsUpdate = true;
      return texture;
    };
    const innerChanged = source !== this.media || secondary !== this.secondary,
      coverChanged = cover !== this.cover;
    if (source !== this.media) {
      this.mediaTexture?.dispose();
      this.media = source;
      this.mediaTexture = make(source);
    }
    if (secondary !== this.secondary) {
      this.secondaryTexture?.dispose();
      this.secondary = secondary;
      this.secondaryTexture = make(secondary);
    }
    if (coverChanged) {
      this.coverTexture?.dispose();
      this.cover = cover;
      this.coverTexture = make(cover);
    }
    if (innerChanged) {
      this.screenBlur?.dispose();
      this.screenBlur = null;
    }
    if (coverChanged) {
      this.coverScreenBlur?.dispose();
      this.coverScreenBlur = null;
    }
    if (innerChanged || coverChanged) this.prepareMedia();
    this.applyMedia();
    this.dirty = true;
  }
  render(time: number, foldTransition: DuoManualTransition | number = 0) {
    if (this.disposed || this.contextLost) return;
    const manual = typeof foldTransition === 'object' ? foldTransition : null;
    const frame = [
      this.config.motion === 'still' && !this.config.cinemaLighting ? 0 : time,

      this.media instanceof HTMLVideoElement ? this.media.currentTime : -1,
      this.secondary instanceof HTMLVideoElement ? this.secondary.currentTime : -1,
      this.cover instanceof HTMLVideoElement ? this.cover.currentTime : -1,
    ];
    if (!this.dirty && frame.every((value, index) => value === this.lastFrame[index])) return;
    const c = this.config,
      duration = Math.max(c.duration, 1);
    if (c.cinemaLighting) this.applyCinemaLighting(time);
    const loopTime = (((Number.isFinite(time) ? time : 0) % duration) + duration) % duration;
    const phase = (loopTime / duration) * TAU;
    const reveal = (1 - Math.cos(phase)) * 0.5;
    const easedReveal = reveal * reveal * (3 - 2 * reveal);
    const pose = motionPose(c, time),
      y = pose.elevation + this.orbit.elevation;
    this.stage.rotation.set(
      radians(c.rotateX) + this.orbit.x + pose.x,
      radians(c.rotateY) + this.orbit.y + pose.y,
      this.orbit.z + pose.z,
    );
    this.stage.position.y = y + (c.device === 'duo' ? 0 : 0.12);
    const physicalCamera = !!(c.cinemaLighting && c.cinemaCamera);
    this.stage.scale.setScalar(c.scale * (physicalCamera ? 1 : this.orbit.zoom));
    let foldForShadow = 0;
    if (this.duoRig && this.leftHinge && this.rightHinge) {
      const pose = duoPose(c.foldDirection, currentDuoFoldAngle(c, time));
      foldForShadow = pose.fold;
      // Media coordinates stay upright independently of the physical hinge axis.
      this.model.rotation.set(0, 0, pose.orientationZ);
      this.duoRig.position.set(pose.centerX, 0, pose.centerZ);
      this.leftHinge.rotation.y = pose.movingSide < 0 ? pose.movingRotationY : 0;
      this.rightHinge.rotation.y = pose.movingSide > 0 ? pose.movingRotationY : 0;
      if (this.duoHingeCover) {
        const closure = pose.fold / (Math.PI / 2);
        this.duoHingeCover.scale.z = 1 + 1.1 * closure;
        this.duoHingeCover.position.z = 0.099 * closure;
      }
    }
    if (this.lid) {
      const angle = c.motion === 'unfold' ? 112 * easedReveal : 112;
      this.lid.rotation.x = radians(90 - angle);
    }
    if (physicalCamera) this.applyCinemaCamera();
    this.shadow.visible = (!this.transparent || this.floatingShadow) && c.shadow > 0;
    this.shadow.material.opacity = c.shadow * (0.5 - y * 0.8);
    const footprint =
      c.device === 'mac'
        ? 10
        : c.device === 'duo'
          ? ['up', 'down'].includes(c.foldDirection)
            ? 6.3
            : 4.4 + 3.6 * Math.cos(foldForShadow)
          : c.device === 'ipad'
            ? 7
            : 6.2;
    const shadowScale =
      c.scale * (physicalCamera ? 1 : this.orbit.zoom) * (1 + Math.max(y, 0) * 0.7);
    this.shadow.scale.set(
      footprint * shadowScale * (0.84 + 0.16 * Math.abs(Math.cos(this.stage.rotation.y))),
      4.3 * shadowScale,
      1,
    );
    this.shadow.position.x = Math.sin(this.stage.rotation.y) * 0.22;
    // Explicitly upload the current frame, including paused videos that were seeked for export.
    let videoReady = false;
    if (this.media instanceof HTMLVideoElement && this.media.readyState >= 2) {
      if (this.mediaTexture) this.mediaTexture.needsUpdate = true;
      videoReady = true;
    }
    if (this.secondary instanceof HTMLVideoElement && this.secondary.readyState >= 2) {
      if (this.secondaryTexture) this.secondaryTexture.needsUpdate = true;
      videoReady = true;
    }
    if (this.cover instanceof HTMLVideoElement && this.cover.readyState >= 2) {
      if (this.coverTexture) this.coverTexture.needsUpdate = true;
      videoReady = true;
    }
    if (videoReady) this.applyMedia();
    const optical = computeDuoDisplayState(c, time, manual);
    const blurredInner = new Map<THREE.Texture, THREE.Texture>(),
      blurredCover = new Map<THREE.Texture, THREE.Texture>();
    const filter = (
      source: THREE.Texture,
      aspect: number,
      strength: number,
      decode: boolean,
      cover: boolean,
    ) => {
      const cache = cover ? blurredCover : blurredInner;
      let result = cache.get(source);
      if (!result) {
        if (cover) this.coverScreenBlur ??= new ScreenBlur();
        else this.screenBlur ??= new ScreenBlur();
        result = (cover ? this.coverScreenBlur! : this.screenBlur!).texture(
          this.renderer,
          source,
          aspect,
          strength,
          decode,
        );
        cache.set(source, result);
      }
      return result;
    };
    for (const screen of this.screens) {
      const u = screen.material.uniforms;
      const duo = c.device === 'duo',
        moving = duo && !screen.cover && screen.span === 0.5 && screen.start === 0;
      const blur = duo ? (screen.cover ? optical.coverBlur : moving ? optical.innerBlur : 0) : 0;
      u.foldBlur.value = blur;
      u.isMoving.value = moving ? 1 : 0;
      u.isCover.value = screen.cover ? 1 : 0;
      u.displayOpacity.value = duo
        ? screen.cover
          ? optical.coverOpacity
          : optical.innerOpacity
        : 1;
      u.innerReveal.value = moving ? optical.innerReveal : 1;
      if (blur > 0.001)
        u.blurMap.value = filter(
          u.map.value,
          u.sourceAspect.value,
          blur,
          u.decodeVideo.value,
          !!screen.cover,
        );
    }
    this.renderer.render(this.scene, this.camera);
    if ((c.depthOfField || c.motion === 'focus') && c.blurStrength > 0) {
      this.cinematic ??= new CinematicDepthOfField(this.renderer);
      this.cinematic.render(
        this.scene,
        this.camera,
        this.model,
        c.focusPoint,
        c.blurStrength,
        c.motion === 'focus' ? Math.sin(phase) * 0.85 : 0,
        this.shadow,
        physicalCamera ? (this.cinemaFocus ?? undefined) : undefined,
      );
    }
    this.dirty = false;
    this.lastFrame = frame;
  }
  resize(width: number, height: number, pixelRatio = Math.min(window.devicePixelRatio || 1, 2)) {
    if (this.disposed) return;
    this.dirty = true;
    this.width = Math.max(1, Math.round(width));
    this.height = Math.max(1, Math.round(height));
    this.pixelRatio = clamp(pixelRatio, 0.25, 4);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(this.width, this.height, false);
    this.cinematic?.resize(this.canvas.width, this.canvas.height);
    this.fitEnvironment();
    this.frameCamera();
  }
  resetView() {
    this.orbit = normalizeView();
    this.dirty = true;
    this.pointers.clear();
    this.pinchDistance = 0;
    this.canvas.style.cursor = 'grab';
  }
  getSize() {
    return { width: this.width, height: this.height, pixelRatio: this.pixelRatio };
  }
  setTransparent(transparent: boolean, floatingShadow = false) {
    this.dirty = true;
    this.transparent = transparent;
    this.floatingShadow = transparent && floatingShadow;
    this.scene.background = transparent ? null : (this.photo ?? this.backgroundTexture);
  }
  getTransparent() {
    return this.transparent;
  }
  getFloatingShadow() {
    return this.floatingShadow;
  }
  private onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    this.canvas.setPointerCapture(event.pointerId);
    this.canvas.style.cursor = 'grabbing';
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
    }
  };
  private onPointerMove = (event: PointerEvent) => {
    const old = this.pointers.get(event.pointerId);
    if (!old) return;
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.pinchDistance)
        this.orbit.zoom = clamp((this.orbit.zoom * distance) / this.pinchDistance, 0.45, 2.1);
      this.pinchDistance = distance;
    } else {
      this.orbit.y = wrapAngle(this.orbit.y + (event.clientX - old.x) * 0.006);
      this.orbit.x = clamp(this.orbit.x + (event.clientY - old.y) * 0.004, -1.1, 1.1);
    }
    this.dirty = true;
    this.onViewChange?.({ ...this.orbit });
  };
  private onPointerUp = (event: PointerEvent) => {
    this.pointers.delete(event.pointerId);
    this.pinchDistance = 0;
    if (this.canvas.hasPointerCapture(event.pointerId))
      this.canvas.releasePointerCapture(event.pointerId);
    if (!this.pointers.size) this.canvas.style.cursor = 'grab';
  };
  private onWheel = (event: WheelEvent) => {
    event.preventDefault();
    const delta =
      event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.height : 1);
    this.orbit.zoom = clamp(this.orbit.zoom * Math.exp(-delta * 0.001), 0.45, 2.1);
    this.dirty = true;
    this.onViewChange?.({ ...this.orbit });
  };
  private onContextLost = (event: Event) => {
    event.preventDefault();
    this.contextLost = true;
  };
  private onContextRestored = () => {
    if (this.disposed) return;
    // PMREM is generated on the GPU, so its contents must be rebuilt after context loss.
    this.invalidateCinemaEnvironment();
    this.cinemaAreaLights?.restore();
    try {
      const replacement = this.createEnvironment();
      this.environmentTarget.dispose();
      this.environmentTarget = replacement;
      this.scene.environment = replacement.texture;
    } catch (error) {
      this.scene.environment = null;
      console.warn('Studio environment restoration failed; using scene lights.', error);
    }
    this.applyLighting();
    this.demos.forEach((texture) => (texture.needsUpdate = true));
    this.modelTextures.forEach((texture) => (texture.needsUpdate = true));
    this.backgroundTexture.needsUpdate = true;
    if (this.photo) this.photo.needsUpdate = true;
    if (this.shadow.material.map) this.shadow.material.map.needsUpdate = true;
    if (this.mediaTexture) this.mediaTexture.needsUpdate = true;
    if (this.secondaryTexture) this.secondaryTexture.needsUpdate = true;
    if (this.coverTexture) this.coverTexture.needsUpdate = true;
    this.screenBlur?.dispose();
    this.screenBlur = null;
    this.coverScreenBlur?.dispose();
    this.coverScreenBlur = null;
    this.cinematic?.dispose();
    this.cinematic = null;
    this.contextLost = false;
    this.dirty = true;
  };
  dispose(releaseContext = false) {
    if (this.disposed) return;
    this.disposed = true;
    this.mediaWait?.abort();
    this.cinemaAreaLights?.dispose();
    this.cinemaAreaLights = null;
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.cinematic?.dispose();
    this.clearModel();
    this.mediaTexture?.dispose();
    this.secondaryTexture?.dispose();
    this.coverTexture?.dispose();
    this.demos.forEach((t) => t.dispose());
    this.environmentTarget.dispose();
    this.cinemaEnvironmentTarget?.dispose();
    this.cinemaEnvironmentTarget = null;
    this.photo?.dispose();
    this.backgroundTexture.dispose();
    this.shadow.material.map?.dispose();
    this.shadow.geometry.dispose();
    this.shadow.material.dispose();
    this.renderer.dispose();
    this.scene.clear();
    // Modal viewers own short-lived contexts. Renderer.dispose releases Three
    // objects but leaves the WebGL context allocated until browser collection.
    // Listeners are already removed, so only this retired surface is lost.
    if (releaseContext) this.renderer.forceContextLoss();
  }
}
