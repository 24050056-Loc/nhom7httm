import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const CONTAINER_ID = 'sim-3d-canvas';

const STATIONS = {
  paper:   { x: -2.4, z: 1.7,  servo: 1, color: 0x0284c7 },
  can:     { x: -0.3, z: 1.7,  servo: 2, color: 0xd97706 },
  plastic: { x: 1.8,  z: 1.7,  servo: 3, color: 0x10b981 },
  mixed:   { x: 4.7,  z: 0.0,  servo: 0, color: 0x9333ea }
};

function createBeltTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#27272a';
  ctx.fillRect(0, 0, 256, 128);

  // Subtle ribbed belt lines & directional chevrons
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
  ctx.lineWidth = 5;
  for (let x = -64; x < 320; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 12);
    ctx.lineTo(x + 26, 64);
    ctx.lineTo(x, 116);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(255,255,255,0.05)';
  for (let x = 0; x < 256; x += 32) {
    ctx.fillRect(x, 0, 2, 128);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createWasteMesh(key, colorHex) {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color: colorHex,
    roughness: key === 'can' ? 0.25 : 0.45,
    metalness: key === 'can' ? 0.72 : 0.1
  });

  if (key === 'can') {
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.42, 20), mat);
    body.rotation.z = Math.PI / 2;
    body.castShadow = true;
    const rim = new THREE.Mesh(
      new THREE.CylinderGeometry(0.185, 0.185, 0.04, 20),
      new THREE.MeshStandardMaterial({ color: 0xe4e4e7, metalness: 0.85, roughness: 0.2 })
    );
    rim.rotation.z = Math.PI / 2;
    rim.position.x = 0.2;
    group.add(body, rim);
  } else if (key === 'plastic') {
    const bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.17, 0.38, 16), mat);
    bottle.rotation.z = Math.PI / 2;
    bottle.castShadow = true;
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.07, 0.07, 0.1, 14),
      new THREE.MeshStandardMaterial({ color: 0x065f46, roughness: 0.35 })
    );
    cap.rotation.z = Math.PI / 2;
    cap.position.x = 0.22;
    group.add(bottle, cap);
  } else if (key === 'paper') {
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.16, 0.34), mat);
    box.castShadow = true;
    const fold = new THREE.Mesh(
      new THREE.BoxGeometry(0.36, 0.04, 0.28),
      new THREE.MeshStandardMaterial({ color: 0xe0f2fe, roughness: 0.7 })
    );
    fold.position.y = 0.09;
    group.add(box, fold);
  } else {
    const poly = new THREE.Mesh(new THREE.DodecahedronGeometry(0.22, 0), mat);
    poly.castShadow = true;
    group.add(poly);
  }
  return group;
}

function initTwin3D() {
  const host = document.getElementById(CONTAINER_ID);
  const stage = document.getElementById('sim-stage');
  if (!host || !stage) return;

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch {
    return;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  host.appendChild(renderer.domElement);
  stage.classList.add('has-3d');

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 2, 0.1, 60);
  camera.position.set(1.2, 5.4, 7.6);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.target.set(0.6, 0.35, 0.35);
  controls.minDistance = 4.2;
  controls.maxDistance = 14.5;
  controls.maxPolarAngle = Math.PI / 2 - 0.05;

  // Studio Lighting
  const hemi = new THREE.HemisphereLight(0xffffff, 0xd4d4d8, 1.05);
  scene.add(hemi);

  const dirLight = new THREE.DirectionalLight(0xffffff, 1.35);
  dirLight.position.set(5, 9, 6);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.set(1024, 1024);
  dirLight.shadow.camera.near = 1;
  dirLight.shadow.camera.far = 25;
  dirLight.shadow.camera.left = -7;
  dirLight.shadow.camera.right = 7;
  dirLight.shadow.camera.top = 5;
  dirLight.shadow.camera.bottom = -5;
  dirLight.shadow.bias = -0.0005;
  scene.add(dirLight);

  const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.55);
  rimLight.position.set(-6, 4, -5);
  scene.add(rimLight);

  // Floor & subtle grid
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 16),
    new THREE.ShadowMaterial({ opacity: 0.12 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.65;
  floor.receiveShadow = true;
  scene.add(floor);

  const grid = new THREE.GridHelper(18, 24, 0xcbd5e1, 0xe2e8f0);
  grid.position.y = -0.652;
  scene.add(grid);

  // Conveyor Belt Assembly
  const conveyorGroup = new THREE.Group();
  scene.add(conveyorGroup);

  const beltTex = createBeltTexture();
  const beltMesh = new THREE.Mesh(
    new THREE.BoxGeometry(8.4, 0.12, 1.24),
    new THREE.MeshStandardMaterial({ map: beltTex, roughness: 0.65, metalness: 0.12 })
  );
  beltMesh.position.y = 0.2;
  beltMesh.receiveShadow = true;
  conveyorGroup.add(beltMesh);

  const railMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.65, roughness: 0.3 });
  for (const zSign of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(8.5, 0.18, 0.08), railMat);
    rail.position.set(0, 0.22, zSign * 0.66);
    rail.castShadow = true;
    rail.receiveShadow = true;
    conveyorGroup.add(rail);
  }

  // Support legs
  const legMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.55, roughness: 0.35 });
  for (const lx of [-3.6, 0, 3.6]) {
    for (const lz of [-0.58, 0.58]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.85, 10), legMat);
      leg.position.set(lx, -0.22, lz);
      leg.castShadow = true;
      conveyorGroup.add(leg);
    }
  }

  // Rollers
  const rollers = [];
  const rollerMat = new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.7, roughness: 0.28 });
  for (const rx of [-4.15, -1.4, 1.4, 4.15]) {
    const roller = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 1.36, 16), rollerMat);
    roller.rotation.x = Math.PI / 2;
    roller.position.set(rx, 0.18, 0);
    roller.castShadow = true;
    conveyorGroup.add(roller);
    rollers.push(roller);
  }

  // Proximity Sensor (TC1) at x = -2.4
  const proxLedMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, emissive: 0x000000 });
  const proxBox = new THREE.Mesh(
    new THREE.BoxGeometry(0.18, 0.14, 0.14),
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4 })
  );
  proxBox.position.set(-2.4, 0.28, 0.74);
  const proxLed = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 12), proxLedMat);
  proxLed.position.set(-2.4, 0.37, 0.74);
  scene.add(proxBox, proxLed);

  // AI Camera Gantry above x = -2.4
  const camGroup = new THREE.Group();
  camGroup.position.set(-2.4, 0, 0);
  scene.add(camGroup);

  const postMat = new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.6, roughness: 0.35 });
  const camPost = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 2.25, 12), postMat);
  camPost.position.set(0, 0.48, -0.78);
  camPost.castShadow = true;
  const camArm = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, 0.85), postMat);
  camArm.position.set(0, 1.58, -0.38);
  camArm.castShadow = true;

  const camBody = new THREE.Mesh(
    new THREE.BoxGeometry(0.42, 0.24, 0.32),
    new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3, metalness: 0.2 })
  );
  camBody.position.set(0, 1.52, 0);
  camBody.castShadow = true;

  const camLens = new THREE.Mesh(
    new THREE.CylinderGeometry(0.09, 0.11, 0.1, 18),
    new THREE.MeshStandardMaterial({ color: 0x0284c7, emissive: 0x0369a1, emissiveIntensity: 0.4, metalness: 0.8, roughness: 0.15 })
  );
  camLens.position.set(0, 1.37, 0);

  const camLedMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, emissive: 0x000000 });
  const camLed = new THREE.Mesh(new THREE.SphereGeometry(0.038, 10, 10), camLedMat);
  camLed.position.set(0.14, 1.56, 0.16);

  const beamMat = new THREE.MeshBasicMaterial({
    color: 0x0ea5e9,
    transparent: true,
    opacity: 0.09,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  const camBeam = new THREE.Mesh(new THREE.ConeGeometry(0.68, 1.15, 24, 1, true), beamMat);
  camBeam.position.set(0, 0.82, 0);
  camGroup.add(camPost, camArm, camBody, camLens, camLed, camBeam);

  // 3 Servos along back rail
  const servoArms = {};
  const servoConfigs = [
    { num: 1, x: STATIONS.paper.x,   color: STATIONS.paper.color },
    { num: 2, x: STATIONS.can.x,     color: STATIONS.can.color },
    { num: 3, x: STATIONS.plastic.x, color: STATIONS.plastic.color }
  ];
  for (const sc of servoConfigs) {
    const housing = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.24, 0.26),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4 })
    );
    housing.position.set(sc.x, 0.42, -0.82);
    housing.castShadow = true;
    scene.add(housing);

    const accent = new THREE.Mesh(
      new THREE.BoxGeometry(0.33, 0.05, 0.27),
      new THREE.MeshStandardMaterial({ color: sc.color, roughness: 0.35 })
    );
    accent.position.set(sc.x, 0.55, -0.82);
    scene.add(accent);

    const pivot = new THREE.Group();
    pivot.position.set(sc.x, 0.36, -0.68);
    const armMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.5, roughness: 0.35 });
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.14, 0.72), armMat);
    arm.position.set(0, 0, 0.34);
    arm.castShadow = true;
    pivot.add(arm);
    pivot.rotation.y = 0.35;
    scene.add(pivot);

    servoArms[sc.num] = { pivot, armMat, targetAngle: 0.35, currentAngle: 0.35, timer: null };
  }

  // 4 Sorting Bins
  const binGroups = {};
  for (const [key, st] of Object.entries(STATIONS)) {
    const bin = new THREE.Group();
    bin.position.set(st.x, -0.35, st.z);

    const binMat = new THREE.MeshStandardMaterial({
      color: st.color,
      roughness: 0.4,
      metalness: 0.08,
      transparent: true,
      opacity: 0.88
    });
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.56, 0.92), binMat);
    base.castShadow = true;
    base.receiveShadow = true;

    const rim = new THREE.Mesh(
      new THREE.BoxGeometry(1.12, 0.07, 0.98),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 })
    );
    rim.position.y = 0.28;
    rim.castShadow = true;

    bin.add(base, rim);
    scene.add(bin);
    binGroups[key] = { group: bin, baseY: -0.35, hitTimer: 0 };
  }

  // Runtime state
  const runtime = {
    conveyorRunning: false,
    scanning: false,
    items: []
  };

  function resize() {
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }
  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();

  let lastTime = performance.now();
  function animate(now) {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    if (runtime.conveyorRunning) {
      beltTex.offset.x -= dt * 1.45;
      for (const r of rollers) r.rotation.y -= dt * 5.2;
    }

    if (runtime.scanning) {
      beamMat.opacity = 0.22 + 0.16 * Math.sin(now * 0.015);
    }

    // Smooth servo arm motion
    for (const s of Object.values(servoArms)) {
      s.currentAngle += (s.targetAngle - s.currentAngle) * Math.min(1, dt * 16);
      s.pivot.rotation.y = s.currentAngle;
    }

    // Bin bounce animation
    for (const b of Object.values(binGroups)) {
      if (b.hitTimer > 0) {
        b.hitTimer = Math.max(0, b.hitTimer - dt);
        const s = 1 + Math.sin((b.hitTimer / 0.4) * Math.PI) * 0.09;
        b.group.scale.set(s, 1 / Math.sqrt(s), s);
      } else {
        b.group.scale.set(1, 1, 1);
      }
    }

    // Update waste items in 3D
    for (let i = runtime.items.length - 1; i >= 0; i--) {
      const it = runtime.items[i];
      if (it.phase === 'moving') {
        if (runtime.conveyorRunning) {
          it.mesh.position.x += dt * 2.1;
          it.mesh.rotation.y += dt * 0.6;
        }
        if (it.mesh.position.x >= it.target.x) {
          it.mesh.position.x = it.target.x;
          it.phase = 'diverting';
          it.vy = 1.1;
          if (it.servo) window.EcoSortTwin3D.triggerServo(it.servo);
        }
      } else if (it.phase === 'diverting') {
        const dz = it.target.z - it.mesh.position.z;
        const dx = it.target.x - it.mesh.position.x;
        it.mesh.position.z += Math.sign(dz) * Math.min(Math.abs(dz), dt * 3.8);
        it.mesh.position.x += Math.sign(dx) * Math.min(Math.abs(dx), dt * 2.2);
        it.vy -= dt * 9.8;
        it.mesh.position.y += it.vy * dt;
        it.mesh.rotation.x += dt * 4.5;
        if (it.mesh.position.y <= -0.25) {
          window.EcoSortTwin3D.hitBin(it.key);
          scene.remove(it.mesh);
          runtime.items.splice(i, 1);
          continue;
        }
      }
    }

    controls.update();
    renderer.render(scene, camera);
  }
  requestAnimationFrame(animate);

  window.EcoSortTwin3D = {
    setConveyorRunning(running) {
      runtime.conveyorRunning = Boolean(running);
    },
    setProxActive(active) {
      proxLedMat.color.setHex(active ? 0x10b981 : 0x94a3b8);
      proxLedMat.emissive.setHex(active ? 0x10b981 : 0x000000);
      proxLedMat.emissiveIntensity = active ? 1.2 : 0;
    },
    setCameraScanning(scanning) {
      runtime.scanning = Boolean(scanning);
      camLedMat.color.setHex(scanning ? 0xef4444 : 0x94a3b8);
      camLedMat.emissive.setHex(scanning ? 0xef4444 : 0x000000);
      camLedMat.emissiveIntensity = scanning ? 1.4 : 0;
      if (!scanning) beamMat.opacity = 0.08;
    },
    triggerServo(num) {
      const s = servoArms[num];
      if (!s) return;
      s.targetAngle = -0.85;
      s.armMat.color.setHex(0x9333ea);
      clearTimeout(s.timer);
      s.timer = setTimeout(() => {
        s.targetAngle = 0.35;
        s.armMat.color.setHex(0x64748b);
      }, 520);
    },
    hitBin(key) {
      const b = binGroups[key];
      if (b) b.hitTimer = 0.4;
    },
    spawnWaste(info) {
      const target = STATIONS[info.key] || STATIONS.mixed;
      const mesh = createWasteMesh(info.key, target.color);
      mesh.position.set(STATIONS.paper.x - 0.1, 0.46, 0);
      scene.add(mesh);
      runtime.items.push({
        key: info.key,
        servo: info.servo,
        target,
        mesh,
        phase: info.servo === 1 ? 'diverting' : 'moving',
        vy: 0.9
      });
      if (info.servo === 1) this.triggerServo(1);
    },
    setView(preset) {
      if (preset === 'top') {
        camera.position.set(0.6, 8.8, 0.01);
        controls.target.set(0.6, 0.2, 0.35);
      } else if (preset === 'front') {
        camera.position.set(0.6, 2.1, 8.2);
        controls.target.set(0.6, 0.3, 0.35);
      } else {
        camera.position.set(1.2, 5.4, 7.6);
        controls.target.set(0.6, 0.35, 0.35);
      }
      controls.update();
    }
  };
}

initTwin3D();
