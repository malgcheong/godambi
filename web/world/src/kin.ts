// 복제 묶음 잇기: 원본과 복제한 세션 사이 바닥에 점선을 놓는다.
// 평소에는 옅고, 묶음 가운데 하나를 고르거나 가리키면 진해진다. 서로 옆자리면 그리지 않는다.

import * as THREE from 'three';

export interface KinLink {
  // 복제한 세션의 id.
  id: string;
  // 원본과 복제가 서 있는 곳.
  from: [number, number];
  to: [number, number];
  // 원본의 색.
  color: number;
  strong: boolean;
}

const DOT_GAP = 0.22;
const DOT_RADIUS = 0.045;
// 캐릭터 발밑은 비운다.
const FOOT = 0.34;
const MAX_DOTS = 96;
const FAINT = 0.55;
const STRONG = 0.95;
const LIFT = 0.035;

interface Line {
  mesh: THREE.InstancedMesh;
  material: THREE.MeshBasicMaterial;
  shown: number;
}

export class KinLines {
  readonly group = new THREE.Group();
  private readonly dot = new THREE.CircleGeometry(DOT_RADIUS, 12).rotateX(-Math.PI / 2);
  private readonly lines = new Map<string, Line>();
  private readonly at = new THREE.Matrix4();

  // 이번 프레임의 이음을 그린다. 진하기가 아직 바뀌는 중이면 true.
  update(links: KinLink[], dt: number): boolean {
    let moving = false;
    const seen = new Set<string>();
    for (const link of links) {
      seen.add(link.id);
      let line = this.lines.get(link.id);
      if (!line) {
        const material = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
        const mesh = new THREE.InstancedMesh(this.dot, material, MAX_DOTS);
        mesh.frustumCulled = false;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.userData.noAO = true;
        mesh.renderOrder = 2;
        line = { mesh, material, shown: 0 };
        this.lines.set(link.id, line);
        this.group.add(mesh);
      }
      const dx = link.to[0] - link.from[0];
      const dz = link.to[1] - link.from[1];
      const length = Math.hypot(dx, dz);
      const span = length - FOOT * 2;
      const count = span < DOT_GAP ? 0 : Math.min(MAX_DOTS, Math.floor(span / DOT_GAP) + 1);
      const step = count > 1 ? span / (count - 1) : 0;
      for (let i = 0; i < count; i++) {
        const t = (FOOT + step * i) / length;
        this.at.makeTranslation(link.from[0] + dx * t, LIFT, link.from[1] + dz * t);
        line.mesh.setMatrixAt(i, this.at);
      }
      line.mesh.count = count;
      line.mesh.instanceMatrix.needsUpdate = true;
      line.material.color.setHex(link.color);
      const want = link.strong ? STRONG : FAINT;
      if (Math.abs(want - line.shown) > 0.004) {
        line.shown += (want - line.shown) * (1 - Math.exp(-dt * 10));
        moving = true;
      } else {
        line.shown = want;
      }
      line.material.opacity = line.shown;
    }
    for (const [id, line] of this.lines) {
      if (seen.has(id)) continue;
      this.group.remove(line.mesh);
      line.mesh.dispose();
      line.material.dispose();
      this.lines.delete(id);
      moving = true;
    }
    return moving;
  }
}
