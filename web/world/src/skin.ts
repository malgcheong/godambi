import * as THREE from 'three';

// 그림 질감(시안): 주소에 `?paint=3d` 를 붙이면 수영장의 벽·바닥·안쪽 타일·물에 받은 그림을 질감으로 붙인다.
// 방은 3D 그대로라 어느 자리에서 봐도 된다.
export const SKIN = new URLSearchParams(location.search).get('paint') === '3d';

// 이음매가 덜 보이게 거울처럼 뒤집어 되풀이한다.
export function skinTexture(name: 'floor' | 'wall' | 'basin' | 'water'): THREE.Texture {
  // 면마다 되풀이 수가 달라 따로 읽는다(파일은 브라우저가 한 번만 받는다).
  const texture = new THREE.TextureLoader().load(`./paint/tex-${name}.jpg`);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.wrapS = THREE.MirroredRepeatWrapping;
  texture.wrapT = THREE.MirroredRepeatWrapping;
  return texture;
}

// 벽 재질: 도형마다 무늬 좌표가 달라, 놓인 자리(세계 좌표)로 그림을 입힌다. size 는 그림 한 장이 덮는 길이.
export function skinWall(size: number): THREE.MeshStandardMaterial {
  const map = skinTexture('wall');
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.skinMap = { value: map };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSkinPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvSkinPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSkinPos;\nuniform sampler2D skinMap;')
      .replace(
        '#include <map_fragment>',
        `vec3 skinN = normalize(cross(dFdx(vSkinPos), dFdy(vSkinPos)));
        vec2 skinUv = abs(skinN.x) > 0.7 ? vSkinPos.zy : vec2(vSkinPos.x, vSkinPos.y + vSkinPos.z);
        vec3 skinTexel = texture2D(skinMap, skinUv / ${size.toFixed(2)}).rgb;
        diffuseColor.rgb *= skinTexel;`,
      )
      // 스스로 내는 밝기에도 그림을 곱한다(곱하지 않으면 그림이 뿌옇게 뜬다).
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= skinTexel;');
  };
  return material;
}
