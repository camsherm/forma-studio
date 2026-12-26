import * as THREE from 'three';

/** Small, separable screen-space filter. Hardware never enters this render target.
 * Downsampling first removes the repeated-edge artifacts of a wide sparse kernel
 * evaluated independently at every high-resolution output pixel. */
export class ScreenBlur {
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private targets = new Map<
    THREE.Texture,
    { a: THREE.WebGLRenderTarget; b: THREE.WebGLRenderTarget; c: THREE.WebGLRenderTarget }
  >();
  private material = new THREE.ShaderMaterial({
    uniforms: {
      map: { value: null },
      direction: { value: new THREE.Vector2() },
      decodeVideo: { value: false },
    },
    vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: `
      uniform sampler2D map;uniform vec2 direction;uniform bool decodeVideo;varying vec2 vUv;
      vec4 readColor(vec2 uv){vec4 color=texture2D(map,clamp(uv,0.,1.));return decodeVideo?sRGBTransferEOTF(color):color;}
      void main(){
        vec4 color=vec4(0.);float total=0.;
        for(int i=-6;i<=6;i++){
          float weight=exp(-float(i*i)/8.);
          color+=readColor(vUv+float(i)*direction)*weight;total+=weight;
        }
        gl_FragColor=color/total;
      }`,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  private quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
  constructor() {
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }
  texture(
    renderer: THREE.WebGLRenderer,
    source: THREE.Texture,
    aspect: number,
    strength: number,
    decodeVideo: boolean,
  ) {
    let entry = this.targets.get(source);
    if (!entry) {
      const h = 256,
        w = Math.max(64, Math.min(1024, Math.round(h * aspect)));
      const create = () =>
        new THREE.WebGLRenderTarget(w, h, {
          depthBuffer: false,
          stencilBuffer: false,
          minFilter: THREE.LinearFilter,
          magFilter: THREE.LinearFilter,
        });
      entry = { a: create(), b: create(), c: create() };
      this.targets.set(source, entry);
    }
    const previous = renderer.getRenderTarget();
    const u = this.material.uniforms;
    try {
      // Decode once into linear light. Following passes filter that linear texture.
      u.map.value = source;
      u.decodeVideo.value = decodeVideo;
      u.direction.value.set(0, 0);
      renderer.setRenderTarget(entry.a);
      renderer.render(this.scene, this.camera);
      u.decodeVideo.value = false;
      u.map.value = entry.a.texture;
      u.direction.value.set((0.012 * strength) / Math.max(aspect, 0.1), 0);
      renderer.setRenderTarget(entry.b);
      renderer.render(this.scene, this.camera);
      u.map.value = entry.b.texture;
      u.direction.value.set(0, 0.012 * strength);
      renderer.setRenderTarget(entry.c);
      renderer.render(this.scene, this.camera);
      return entry.c.texture;
    } finally {
      renderer.setRenderTarget(previous);
    }
  }
  dispose() {
    for (const entry of this.targets.values()) {
      entry.a.dispose();
      entry.b.dispose();
      entry.c.dispose();
    }
    this.targets.clear();
    this.quad.geometry.dispose();
    this.material.dispose();
  }
}
