import * as THREE from 'three';
import { cinemaFocusDepth } from './cinema-optics';

/** Depth-aware, canvas-resident focus blur. It copies the resolved display color
 * before postprocessing so untone-mapped screens retain their original treatment. */
export class CinematicDepthOfField {
  private source: THREE.FramebufferTexture;
  private depthTarget: THREE.WebGLRenderTarget;
  private intermediate: THREE.WebGLRenderTarget;
  private blurred: THREE.WebGLRenderTarget;
  private depthMaterial = new THREE.MeshDepthMaterial({ colorWrite: false });
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private material: THREE.ShaderMaterial;
  private composite: THREE.ShaderMaterial;
  private quad: THREE.Mesh;
  private geometry = new THREE.BufferGeometry();
  private raycaster = new THREE.Raycaster();
  private size = new THREE.Vector2();
  private width = 1;
  private height = 1;
  private focusDepth = 1;

  constructor(private renderer: THREE.WebGLRenderer) {
    this.source = this.makeSource(1, 1);
    this.depthTarget = new THREE.WebGLRenderTarget(1, 1, {
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.depthTarget.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
    this.depthTarget.depthTexture.minFilter = this.depthTarget.depthTexture.magFilter =
      THREE.NearestFilter;
    this.intermediate = new THREE.WebGLRenderTarget(1, 1, {
      depthBuffer: false,
      type: renderer.extensions.has('EXT_color_buffer_float')
        ? THREE.HalfFloatType
        : THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    this.blurred = this.intermediate.clone();
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: this.source },
        tDepth: { value: this.depthTarget.depthTexture },
        texel: { value: new THREE.Vector2(1, 1) },
        direction: { value: new THREE.Vector2(1, 0) },
        nearClip: { value: 0.1 },
        farClip: { value: 100 },
        focusDepth: { value: 10 },
        maxRadius: { value: 0 },
        decodeInput: { value: 1 },
        encodeOutput: { value: 0 },
      },
      vertexShader:
        'varying vec2 vUv;void main(){vUv=position.xy*.5+.5;gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader: `
        uniform sampler2D tColor;
        uniform sampler2D tDepth;
        uniform vec2 texel;
        uniform vec2 direction;
        uniform float nearClip;
        uniform float farClip;
        uniform float focusDepth;
        uniform float maxRadius;
        uniform float decodeInput;
        uniform float encodeOutput;
        varying vec2 vUv;
        vec3 decodeSRGB(vec3 v){
          return mix(v/12.92,pow(max((v+.055)/1.055,vec3(0.)),vec3(2.4)),step(vec3(.04045),v));
        }
        vec3 encodeSRGB(vec3 v){
          v=max(v,vec3(0.));
          return mix(v*12.92,1.055*pow(v,vec3(1./2.4))-.055,step(vec3(.0031308),v));
        }
        vec4 readColor(vec2 uv){
          // The copied canvas is premultiplied in display space. Unpremultiply
          // before decoding, then filter premultiplied linear light to avoid halos.
          vec4 c=texture2D(tColor,clamp(uv,vec2(0.),vec2(1.)));
          if(decodeInput>.5)c.rgb=decodeSRGB(c.a>.00001?c.rgb/c.a:vec3(0.))*c.a;
          return c;
        }
        float viewDepth(vec2 uv){
          float d=texture2D(tDepth,clamp(uv,vec2(0.),vec2(1.))).x;
          return nearClip*farClip/(farClip-d*(farClip-nearClip));
        }
        float coc(float depth){return clamp(abs(depth-focusDepth)/max(.35,focusDepth*.075),0.,1.);}
        void main(){
          float centerDepth=viewDepth(vUv);
          float centerCoc=coc(centerDepth);
          float radius=centerCoc*maxRadius;
          vec4 result=readColor(vUv);
          float total=1.;
          for(int i=1;i<=6;i++){
            float fi=float(i);
            float gaussian=exp(-.5*pow(fi/2.6,2.));
            for(int side=-1;side<=1;side+=2){
              vec2 uv=vUv+direction*texel*(fi/6.)*radius*float(side);
              float sampleDepth=viewDepth(uv);
              float sampleCoc=coc(sampleDepth);
              // Keep an in-focus foreground surface crisp when gathering a
              // blurred background, while letting defocused silhouettes soften.
              float foreground=step(sampleDepth+max(.08,focusDepth*.012),centerDepth);
              float acceptance=mix(1.,smoothstep(.035,.32,sampleCoc),foreground);
              float weight=gaussian*acceptance;
              result+=readColor(uv)*weight;total+=weight;
            }
          }
          result/=total;
          if(encodeOutput>.5){
            vec3 straight=result.a>.00001?result.rgb/result.a:vec3(0.);
            result.rgb=encodeSRGB(straight)*result.a;
          }
          gl_FragColor=result;
        }`,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
      toneMapped: false,
    });
    this.composite = new THREE.ShaderMaterial({
      uniforms: {
        tSharp: { value: this.source },
        tBlur: { value: this.blurred.texture },
        tDepth: { value: this.depthTarget.depthTexture },
        nearClip: { value: 0.1 },
        farClip: { value: 100 },
        focusDepth: { value: 10 },
      },
      vertexShader: this.material.vertexShader,
      fragmentShader: `
        uniform sampler2D tSharp;uniform sampler2D tBlur;uniform sampler2D tDepth;
        uniform float nearClip;uniform float farClip;uniform float focusDepth;varying vec2 vUv;
        vec3 decodeSRGB(vec3 v){return mix(v/12.92,pow(max((v+.055)/1.055,vec3(0.)),vec3(2.4)),step(vec3(.04045),v));}
        vec3 encodeSRGB(vec3 v){v=max(v,vec3(0.));return mix(v*12.92,1.055*pow(v,vec3(1./2.4))-.055,step(vec3(.0031308),v));}
        void main(){
          vec4 sharp=texture2D(tSharp,vUv);
          sharp.rgb=decodeSRGB(sharp.a>.00001?sharp.rgb/sharp.a:vec3(0.))*sharp.a;
          float d=texture2D(tDepth,vUv).x;
          float depth=nearClip*farClip/(farClip-d*(farClip-nearClip));
          float coc=clamp(abs(depth-focusDepth)/max(.35,focusDepth*.075),0.,1.);
          vec4 color=mix(sharp,texture2D(tBlur,vUv),smoothstep(.025,.20,coc));
          color.rgb=encodeSRGB(color.a>.00001?color.rgb/color.a:vec3(0.))*color.a;
          gl_FragColor=color;
        }`,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
      toneMapped: false,
    });
    this.geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3),
    );
    this.quad = new THREE.Mesh(this.geometry, this.material);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  private makeSource(width: number, height: number) {
    const texture = new THREE.FramebufferTexture(width, height);
    texture.colorSpace = THREE.NoColorSpace;
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    return texture;
  }

  resize(width: number, height: number) {
    width = Math.max(1, Math.round(width));
    height = Math.max(1, Math.round(height));
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.source.dispose();
    this.source = this.makeSource(width, height);
    this.depthTarget.setSize(width, height);
    // Expensive blur passes are capped; the final composite keeps the focus plane
    // and all sharp source pixels at the full export resolution, including 4K.
    const scale = Math.min(1, 1600 / Math.max(width, height));
    const blurWidth = Math.max(1, Math.round(width * scale)),
      blurHeight = Math.max(1, Math.round(height * scale));
    this.intermediate.setSize(blurWidth, blurHeight);
    this.blurred.setSize(blurWidth, blurHeight);
    this.material.uniforms.texel.value.set(1 / width, 1 / height);
  }

  render(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    model: THREE.Object3D,
    point: { x: number; y: number },
    strength: number,
    focusSweep = 0,
    exclude?: THREE.Object3D,
    exactFocus?: THREE.Vector3,
  ) {
    this.renderer.getDrawingBufferSize(this.size);
    this.resize(this.size.x, this.size.y);
    // The caller has just rendered its ordinary, fully color-managed canvas.
    this.renderer.copyFramebufferToTexture(this.source);
    let focusPosition = exactFocus;
    if (!focusPosition) {
      this.raycaster.setFromCamera(new THREE.Vector2(point.x * 2 - 1, 1 - point.y * 2), camera);
      const hit = this.raycaster.intersectObject(model, true)[0];
      focusPosition = hit ? hit.point : model.getWorldPosition(new THREE.Vector3());
    }
    this.focusDepth = cinemaFocusDepth(focusPosition, camera, focusSweep);
    const previousBackground = scene.background,
      previousOverride = scene.overrideMaterial;
    const excludedVisible = exclude?.visible,
      previousTarget = this.renderer.getRenderTarget();
    const clearColor = this.renderer.getClearColor(new THREE.Color()),
      clearAlpha = this.renderer.getClearAlpha();
    const shadowAutoUpdate = this.renderer.shadowMap.autoUpdate;
    try {
      if (exclude) exclude.visible = false;
      scene.background = null;
      scene.overrideMaterial = this.depthMaterial;
      this.renderer.shadowMap.autoUpdate = false;
      this.renderer.setRenderTarget(this.depthTarget);
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.clear();
      this.renderer.render(scene, camera);
    } finally {
      scene.background = previousBackground;
      scene.overrideMaterial = previousOverride;
      if (exclude && excludedVisible !== undefined) exclude.visible = excludedVisible;
      this.renderer.shadowMap.autoUpdate = shadowAutoUpdate;
      this.renderer.setClearColor(clearColor, clearAlpha);
      this.renderer.setRenderTarget(previousTarget);
    }
    const uniforms = this.material.uniforms;
    uniforms.tDepth.value = this.depthTarget.depthTexture;
    uniforms.nearClip.value = camera.near;
    uniforms.farClip.value = camera.far;
    uniforms.focusDepth.value = this.focusDepth;
    uniforms.maxRadius.value =
      Math.min(this.width, this.height) * 0.028 * THREE.MathUtils.clamp(strength, 0, 1);
    uniforms.tColor.value = this.source;
    uniforms.direction.value.set(1, 0);
    this.quad.material = this.material;
    uniforms.decodeInput.value = 1;
    uniforms.encodeOutput.value = 0;
    this.renderer.setRenderTarget(this.intermediate);
    this.renderer.render(this.scene, this.camera);
    uniforms.tColor.value = this.intermediate.texture;
    uniforms.direction.value.set(0, 1);
    uniforms.decodeInput.value = 0;
    uniforms.encodeOutput.value = 0;
    this.renderer.setRenderTarget(this.blurred);
    this.renderer.render(this.scene, this.camera);
    const composite = this.composite.uniforms;
    composite.tSharp.value = this.source;
    composite.tBlur.value = this.blurred.texture;
    composite.tDepth.value = this.depthTarget.depthTexture;
    composite.nearClip.value = camera.near;
    composite.farClip.value = camera.far;
    composite.focusDepth.value = this.focusDepth;
    this.quad.material = this.composite;
    this.renderer.setRenderTarget(previousTarget);
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.source.dispose();
    this.depthTarget.dispose();
    this.intermediate.dispose();
    this.blurred.dispose();
    this.depthMaterial.dispose();
    this.material.dispose();
    this.composite.dispose();
    this.geometry.dispose();
    this.scene.clear();
  }
}
