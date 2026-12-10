// 후처리: 구석의 그늘(AO), 빛 번짐(블룸), 톤 매핑, 마지막 색 보정과 비네트.
// 포스터풍(기본)에서는 구석 그늘 대신 물체 경계에 잉크 선을 긋고 밝기를 몇 단계로 끊는다.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { CopyShader } from 'three/addons/shaders/CopyShader.js';

// 장면을 여러 번 겹쳐 찍는(MSAA) 전용 판에 그린 뒤, 한 번만 풀어서 다음 단계로 넘긴다.
// 후처리 판 전체를 MSAA 로 두면 단계마다 푸는 비용이 들어 내장 그래픽에서 매우 느리다.
class SceneRenderPass extends Pass {
  private readonly target: THREE.WebGLRenderTarget;
  private readonly copyMaterial: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;

  constructor(
    private readonly scene: THREE.Scene,
    public camera: THREE.Camera,
    samples: number,
  ) {
    super();
    this.target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples });
    this.copyMaterial = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(CopyShader.uniforms),
      vertexShader: CopyShader.vertexShader,
      fragmentShader: CopyShader.fragmentShader,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.copyMaterial);
    this.needsSwap = true;
  }

  override setSize(width: number, height: number): void {
    this.target.setSize(width, height);
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget): void {
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(this.scene, this.camera);
    this.copyMaterial.uniforms.tDiffuse.value = this.target.texture;
    this.copyMaterial.uniforms.opacity.value = 1;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
}

const QUAD_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// 아홉 칸짜리 가우스 흐림(이웃 두 칸을 한 번에 읽어 다섯 번만 읽는다).
const BLUR_FRAGMENT = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform vec2 step;
  varying vec2 vUv;
  void main() {
    float ao = texture2D(tDiffuse, vUv).r * 0.2270270270;
    ao += texture2D(tDiffuse, vUv + step * 1.3846153846).r * 0.3162162162;
    ao += texture2D(tDiffuse, vUv - step * 1.3846153846).r * 0.3162162162;
    ao += texture2D(tDiffuse, vUv + step * 3.2307692308).r * 0.0702702703;
    ao += texture2D(tDiffuse, vUv - step * 3.2307692308).r * 0.0702702703;
    gl_FragColor = vec4(vec3(ao), 1.0);
  }
`;

const MIX_FRAGMENT = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform sampler2D tAO;
  uniform float intensity;
  uniform vec3 tint;
  varying vec2 vUv;
  void main() {
    vec4 color = texture2D(tDiffuse, vUv);
    float shade = (1.0 - texture2D(tAO, vUv).r) * intensity;
    gl_FragColor = vec4(color.rgb * mix(vec3(1.0), tint, clamp(shade, 0.0, 1.0)), color.a);
  }
`;

// 빛 기둥, 선택 고리처럼 「덩어리가 아닌 것」은 그늘 계산에서 뺀다.
class RoomAOPass extends GTAOPass {
  hidden: THREE.Object3D[] = [];
  // 그늘은 흐릿해도 티가 덜 나므로 화면보다 낮은 해상도로 계산한다.
  resolutionScale = 1;
  // 켜면 그늘을 다시 계산하지 않고 지난 결과를 그대로 곱한다(장면이 거의 그대로일 때 쓴다).
  reuse = false;
  private hasResult = false;
  // 그늘진 곳을 물들이는 색. 회색으로 죽이지 않고 따뜻한 갈색 쪽으로 누른다.
  readonly tint = new THREE.Color(0x6b4a42);
  private readonly blurA = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: false });
  private readonly blurB = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: false });
  private readonly blurMaterial = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: null }, step: { value: new THREE.Vector2() } },
    vertexShader: QUAD_VERTEX,
    fragmentShader: BLUR_FRAGMENT,
    depthTest: false,
    depthWrite: false,
  });
  private readonly mixMaterial = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: null }, tAO: { value: null }, intensity: { value: 1 }, tint: { value: this.tint } },
    vertexShader: QUAD_VERTEX,
    fragmentShader: MIX_FRAGMENT,
    depthTest: false,
    depthWrite: false,
  });
  private readonly quad = new FullScreenQuad(this.blurMaterial);

  constructor(scene: THREE.Scene, camera: THREE.Camera) {
    super(scene, camera, 4, 4);
    // 기본 합성은 끄고, 한 번 더 흐린 뒤 직접 합성한다(낮은 해상도의 잔 무늬를 없앤다).
    this.output = GTAOPass.OUTPUT.Off;
  }

  override setSize(width: number, height: number): void {
    const w = Math.max(2, Math.round(width * this.resolutionScale));
    const h = Math.max(2, Math.round(height * this.resolutionScale));
    super.setSize(w, h);
    this.blurA.setSize(w, h);
    this.blurB.setSize(w, h);
    this.hasResult = false;
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime: number,
    maskActive: boolean,
  ): void {
    if (!this.reuse || !this.hasResult) {
      const restore: THREE.Object3D[] = [];
      for (const object of this.hidden) {
        if (object.visible) {
          object.visible = false;
          restore.push(object);
        }
      }
      super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
      for (const object of restore) object.visible = true;

      // 가로, 세로로 한 번씩 흐린다.
      const blur = this.blurMaterial.uniforms;
      this.quad.material = this.blurMaterial;
      blur.tDiffuse.value = this.pdRenderTarget.texture;
      blur.step.value.set(1 / this.blurA.width, 0);
      renderer.setRenderTarget(this.blurA);
      this.quad.render(renderer);
      blur.tDiffuse.value = this.blurA.texture;
      blur.step.value.set(0, 1 / this.blurA.height);
      renderer.setRenderTarget(this.blurB);
      this.quad.render(renderer);
      this.hasResult = true;
    }

    // 그림에 그늘을 곱해 넣는다.
    const mixUniforms = this.mixMaterial.uniforms;
    mixUniforms.tDiffuse.value = readBuffer.texture;
    mixUniforms.tAO.value = this.blurB.texture;
    mixUniforms.intensity.value = this.blendIntensity;
    this.quad.material = this.mixMaterial;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
}

// ---------- 포스터풍 ----------
// 장면을 한 번 더 「면의 방향」 색으로만 그려(깊이도 함께) 물체의 경계를 찾고, 거기에 잉크 선을 긋는다.
// 밝기는 몇 단계로 끊어 그늘이 면으로 나뉘어 보이게 한다. 색상은 그대로 둔다.
const POSTER_FRAGMENT = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform sampler2D tNormal;
  uniform sampler2D tDepth;
  uniform vec2 texel;
  uniform float width;
  uniform float steps;
  uniform float flatten;
  uniform vec3 ink;
  uniform float inkStrength;
  uniform float paint;
  varying vec2 vUv;

  void main() {
    vec3 col = texture2D(tDiffuse, vUv).rgb;
    // 그림 배경(시안): 캐릭터가 아닌 곳은 그림 그대로 둔다(단계 음영도 선도 넣지 않는다).
    if (paint > 0.5 && texture2D(tNormal, vUv).a < 0.5) {
      gl_FragColor = vec4(col, 1.0);
      return;
    }

    // 밝기를 단계로 끊는다(방 안만. 배경과 방 밑 그림자는 부드럽게 둔다). 단계 사이는 좁게 이어서 계단 가장자리가 지글거리지 않게 한다.
    float d = texture2D(tDepth, vUv).r;
    float luma = max(dot(col, vec3(0.299, 0.587, 0.114)), 1e-4);
    float scaled = luma * steps;
    float base = floor(scaled);
    float stepped = (base + smoothstep(0.35, 0.65, scaled - base)) / steps;
    col *= mix(1.0, max(stepped, 0.5 / steps) / luma, flatten * step(d, 0.9999));

    // 경계 찾기: 마주 보는 두 이웃과의 깊이 차를 더해, 기울어진 면(바닥)에서는 0 이 되고 끊긴 곳에서만 커지게 한다.
    vec2 o = texel * width;
    float dl = texture2D(tDepth, vUv - vec2(o.x, 0.0)).r;
    float dr = texture2D(tDepth, vUv + vec2(o.x, 0.0)).r;
    float du = texture2D(tDepth, vUv + vec2(0.0, o.y)).r;
    float dd = texture2D(tDepth, vUv - vec2(0.0, o.y)).r;
    // 가로와 세로 가운데 큰 쪽만 쓴다. 더하면 비스듬한 경계에서 화소마다 값이 한 배, 두 배로 번갈아 나와 선이 점선처럼 끊긴다.
    float depthEdge = max(abs(dl + dr - 2.0 * d), abs(du + dd - 2.0 * d));
    vec3 nl = texture2D(tNormal, vUv - vec2(o.x, 0.0)).rgb;
    vec3 nr = texture2D(tNormal, vUv + vec2(o.x, 0.0)).rgb;
    vec3 nu = texture2D(tNormal, vUv + vec2(0.0, o.y)).rgb;
    vec3 nd = texture2D(tNormal, vUv - vec2(0.0, o.y)).rgb;
    // 면의 방향은 마주 보는 두 이웃끼리 견준다. 가운데 화소와 견주면 얇은 매트의 옆면처럼 한 화소도 안 되는 면이 점점이 찍힌다.
    float normalNear = max(distance(nl, nr), distance(nu, nd));
    // 한 칸 더 바깥의 이웃끼리도 달라야 경계로 친다. 한 화소 폭으로 드문드문 비치는 옆면은 여기서 걸러진다.
    vec3 fl = texture2D(tNormal, vUv - vec2(o.x * 2.0, 0.0)).rgb;
    vec3 fr = texture2D(tNormal, vUv + vec2(o.x * 2.0, 0.0)).rgb;
    vec3 fu = texture2D(tNormal, vUv + vec2(0.0, o.y * 2.0)).rgb;
    vec3 fd = texture2D(tNormal, vUv - vec2(0.0, o.y * 2.0)).rgb;
    float normalEdge = min(normalNear, max(distance(fl, fr), distance(fu, fd)));
    float edge = max(smoothstep(0.0012, 0.0030, depthEdge), smoothstep(0.35, 0.60, normalEdge));

    col = mix(col, ink, edge * inkStrength);
    gl_FragColor = vec4(col, 1.0);
  }
`;

class PosterPass extends Pass {
  hidden: THREE.Object3D[] = [];
  // 그림 배경(시안): 가리기만 하는 것(방)과 아예 빼는 것(그림 판).
  occluders: THREE.Object3D[] | null = null;
  skipped: THREE.Object3D[] = [];
  private readonly normals = new THREE.WebGLRenderTarget(4, 4, { depthTexture: new THREE.DepthTexture(4, 4) });
  private readonly normalMaterial = new THREE.MeshNormalMaterial();
  private readonly material = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      tNormal: { value: this.normals.texture },
      tDepth: { value: this.normals.depthTexture },
      texel: { value: new THREE.Vector2() },
      width: { value: 1 },
      steps: { value: 5 },
      flatten: { value: 0.6 },
      ink: { value: new THREE.Color(0x2a2622) },
      inkStrength: { value: 0.9 },
      paint: { value: 0 },
    },
    vertexShader: QUAD_VERTEX,
    fragmentShader: POSTER_FRAGMENT,
    depthTest: false,
    depthWrite: false,
  });
  private readonly quad = new FullScreenQuad(this.material);
  private readonly clearColor = new THREE.Color();

  constructor(
    private readonly scene: THREE.Scene,
    public camera: THREE.Camera,
  ) {
    super();
    this.needsSwap = true;
  }

  override setSize(width: number, height: number): void {
    this.normals.setSize(width, height);
    this.material.uniforms.texel.value.set(1 / width, 1 / height);
  }

  // 선 굵기(그림 화소). 화소 배율이 낮아져도 화면에서 보이는 굵기가 비슷하게 따라간다.
  setLineWidth(pixels: number): void {
    this.material.uniforms.width.value = pixels;
  }

  // 밤에는 방이 어두워 선이 묻힌다. 선을 조금 옅게 해 덩어리지지 않게 한다.
  setNight(night: number): void {
    this.material.uniforms.inkStrength.value = 0.9 - night * 0.25;
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    const restore: THREE.Object3D[] = [];
    for (const object of this.occluders ? [...this.hidden, ...this.skipped] : this.hidden) {
      if (object.visible) {
        object.visible = false;
        restore.push(object);
      }
    }
    this.material.uniforms.paint.value = this.occluders ? 1 : 0;
    const background = this.scene.background;
    const shadows = renderer.shadowMap.autoUpdate;
    renderer.getClearColor(this.clearColor);
    const clearAlpha = renderer.getClearAlpha();
    this.scene.background = null;
    this.scene.overrideMaterial = this.normalMaterial;
    renderer.shadowMap.autoUpdate = false;
    renderer.setClearColor(0x8080ff, this.occluders ? 0 : 1);
    renderer.setRenderTarget(this.normals);
    renderer.clear();
    renderer.render(this.scene, this.camera);
    if (this.occluders) {
      // 깊이는 방까지 넣은 채로 두고, 색(면 방향)은 캐릭터만 다시 그린다. 알파가 0 인 곳이 그림이다.
      const auto = renderer.autoClear;
      renderer.clear(true, false, false);
      const shown = this.occluders.filter((object) => object.visible);
      for (const object of shown) object.visible = false;
      renderer.autoClear = false;
      renderer.render(this.scene, this.camera);
      renderer.autoClear = auto;
      for (const object of shown) object.visible = true;
    }
    this.scene.overrideMaterial = null;
    this.scene.background = background;
    renderer.shadowMap.autoUpdate = shadows;
    renderer.setClearColor(this.clearColor, clearAlpha);
    for (const object of restore) object.visible = true;

    this.material.uniforms.tDiffuse.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
}

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    vignette: { value: 0.22 },
    vignetteColor: { value: new THREE.Color(0x3a2418) },
    saturation: { value: 1.08 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float vignette;
    uniform vec3 vignetteColor;
    uniform float saturation;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
    }

    void main() {
      vec3 col = texture2D(tDiffuse, vUv).rgb;
      float luma = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(vec3(luma), col, saturation);
      // 아주 약한 S 곡선으로 대비를 살린다.
      col = mix(col, col * col * (3.0 - 2.0 * col), 0.16);
      // 밝은 곳은 따뜻하게, 어두운 곳은 살짝 차갑게.
      col += (luma - 0.5) * vec3(0.022, 0.004, -0.022);
      // 가장자리를 은은하게 누른다.
      vec2 d = (vUv - 0.5) * vec2(1.0, 1.12);
      float edge = smoothstep(0.38, 0.92, length(d) * 1.3);
      // 맨 윗줄은 누르지 않는다. 창 제목 줄을 이 색으로 칠하므로, 위쪽 끝이 한 색이어야 이어져 보인다.
      edge *= smoothstep(1.0, 0.72, vUv.y);
      col = mix(col, col * vignetteColor, edge * vignette);
      // 띠가 생기지 않게 잔 무늬를 섞는다.
      col += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }
  `,
};

export interface Post {
  // 포스터풍으로 그리는가.
  readonly poster: boolean;
  // `reuseAO` 면 구석 그늘을 다시 계산하지 않고 지난 것을 쓴다.
  render(dt: number, reuseAO?: boolean): void;
  // 지금 보이는 것 기준으로 그리기 프로그램을 뒤에서 미리 만든다(처음 그릴 때 멈칫하지 않게).
  // 장면은 화면이 아니라 중간 판에 그리므로, 같은 조건이 되게 중간 판을 걸고 만든다(조건이 다르면 다른 프로그램이 된다).
  precompile(): void;
  // 구석 그늘을 켜고 끈다(품질 조절기가 부른다).
  setAO(enabled: boolean): void;
  // 그리는 카메라를 바꾼다(위에서 보기 ↔ 안에서 보기).
  setCamera(camera: THREE.Camera): void;
  setSize(width: number, height: number, pixelRatio: number): void;
  setMood(bloom: number, night: number): void;
  // 그림 배경(시안): 가리기만 하는 것과 빼는 것을 알린다. null 이면 끈다.
  setPaint(occluders: THREE.Object3D[] | null, skipped?: THREE.Object3D[]): void;
  // 그늘 계산에서 뺄 것을 등록한다.
  excludeFromAO(objects: THREE.Object3D[]): void;
}

export interface PostOptions {
  ao: boolean;
  bloom: boolean;
  msaa: number;
  fxaa: boolean;
  aoSamples: number;
  aoScale: number;
  // 포스터풍: 구석 그늘을 끄고 잉크 선과 단계 음영을 넣는다.
  poster: boolean;
}

export function createPost(renderer: THREE.WebGLRenderer, scene: THREE.Scene, firstCamera: THREE.Camera, options: PostOptions): Post {
  let camera = firstCamera;
  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
  const composer = new EffectComposer(renderer, target);
  const scenePass = options.msaa > 0 ? new SceneRenderPass(scene, camera, options.msaa) : new RenderPass(scene, camera);
  composer.addPass(scenePass);

  const ao = new RoomAOPass(scene, camera);
  ao.updateGtaoMaterial({ radius: 0.5, distanceExponent: 1.4, thickness: 1.3, scale: 1.2, samples: options.aoSamples, distanceFallOff: 1, screenSpaceRadius: false });
  ao.resolutionScale = options.aoScale;
  ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 8, radiusExponent: 1.2, rings: 2, samples: 16 });
  ao.blendIntensity = 1.0;
  if (options.ao && !options.poster) composer.addPass(ao);

  const bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), 0.35, 0.75, 0.95);
  if (options.bloom) composer.addPass(bloom);
  composer.addPass(new OutputPass());
  // 겹쳐 찍기를 끈 경우에는 값싼 가장자리 다듬기로 대신한다.
  // 포스터풍의 선은 여기서 그으므로 겹쳐 찍기를 켠 경우에도 다듬기를 한 번 거친다.
  const poster = options.poster ? new PosterPass(scene, camera) : null;
  if (poster) composer.addPass(poster);
  if ((options.msaa === 0 || poster) && options.fxaa) composer.addPass(new FXAAPass());
  const grade = new ShaderPass(GradeShader);
  composer.addPass(grade);

  return {
    poster: options.poster,
    render(dt, reuseAO = false) {
      ao.reuse = reuseAO;
      composer.render(dt);
    },
    precompile() {
      const was = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      void renderer.compileAsync(scene, camera).catch(() => undefined);
      renderer.setRenderTarget(was);
    },
    setSize(width, height, pixelRatio) {
      composer.setPixelRatio(pixelRatio);
      composer.setSize(width, height);
      poster?.setLineWidth(Math.max(0.5, pixelRatio * 0.55));
    },
    setMood(bloomStrength, night) {
      bloom.strength = bloomStrength;
      bloom.threshold = 1.0 - night * 0.12;
      // 포스터풍에서는 낮에 가장자리를 누르지 않는다(면이 고르게 보여야 한다).
      grade.uniforms.vignette.value = poster ? night * 0.3 : 0.1 + night * 0.4;
      poster?.setNight(night);
      grade.uniforms.saturation.value = 1.08 + night * 0.04;
    },
    setCamera(next) {
      camera = next;
      scenePass.camera = next;
      if (poster) poster.camera = next;
      ao.camera = next;
      ao.gtaoMaterial.defines.PERSPECTIVE_CAMERA = (next as THREE.PerspectiveCamera).isPerspectiveCamera ? 1 : 0;
      ao.gtaoMaterial.needsUpdate = true;
    },
    setPaint(occluders, skipped = []) {
      if (!poster) return;
      poster.occluders = occluders;
      poster.skipped = skipped;
    },
    setAO(enabled) {
      ao.enabled = enabled && options.ao && !options.poster;
    },
    excludeFromAO(objects) {
      ao.hidden = objects;
      if (poster) poster.hidden = objects;
    },
  };
}
