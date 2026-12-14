import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// An original analytic water approximation, not ray-traced reflection/refraction.
const waterVertex = `
  varying vec3 vWorld;
  varying vec3 vNormal;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;
const caustics = `
  float caustic(vec2 p, float t) {
    vec2 q = p * 3.8;
    q += 0.55 * vec2(sin(q.y * 0.72 + t * 0.7), cos(q.x * 0.81 - t * 0.6));
    float a = abs(sin(q.x + q.y + t * 0.45));
    float b = abs(sin(q.x - q.y * 1.13 - t * 0.38));
    return pow(1.0 - min(a, b), 9.0);
  }
`;
const waterFragment = `
  uniform float uTime;
  uniform float uPoolDepth;
  varying vec3 vWorld;
  varying vec3 vNormal;
  ${caustics}
  void main() {
    vec3 eye = normalize(cameraPosition - vWorld);
    vec2 fine = vec2(
      cos(vWorld.x * 5.1 + vWorld.z * 3.7 + uTime * 1.2),
      sin(vWorld.z * 5.7 - vWorld.x * 2.9 - uTime)
    ) * 0.026;
    fine += 0.025 * vec2(sin(vWorld.z * 1.7 + uTime * 0.8), cos(vWorld.x * 1.5 - uTime * 0.7));
    // Emphasize the simulated surface slope without displacing floating objects.
        vec3 surfaceNormal = normalize(vNormal);
        vec3 n = normalize(vec3(surfaceNormal.x * 2.4, surfaceNormal.y, surfaceNormal.z * 2.4)
          + vec3(fine.x, 0.0, fine.y));
    if (n.y < 0.0) n = -n;
    float fresnel = 0.025 + 0.975 * pow(1.0 - max(dot(n, eye), 0.0), 5.0);
    vec3 reflected = reflect(-eye, n);
    vec3 sky = mix(vec3(0.48, 0.72, 0.80), vec3(0.13, 0.38, 0.57),
      smoothstep(0.0, 1.0, reflected.y));
    vec3 sun = normalize(vec3(-0.45, 0.88, 0.35));
    float glint = pow(max(dot(reflected, sun), 0.0), 90.0);
    vec3 ray = refract(-eye, n, 1.0 / 1.333);
    // Intersect the pool's analytic floor/walls; no scene color capture is needed.
    float travel = (-uPoolDepth - vWorld.y) / min(ray.y, -0.001);
    float tx = (sign(ray.x) * 6.0 - vWorld.x) / (abs(ray.x) < 0.001 ? 0.001 : ray.x);
    float tz = (sign(ray.z) * 4.0 - vWorld.z) / (abs(ray.z) < 0.001 ? 0.001 : ray.z);
    if (tx > 0.0) travel = min(travel, tx);
    if (tz > 0.0) travel = min(travel, tz);
    vec3 hit = vWorld + ray * travel;
    vec2 tileUV = hit.xz;
    if (abs(hit.x) > 5.99) tileUV = hit.zy;
    else if (abs(hit.z) > 3.99) tileUV = hit.xy;
    vec2 cell = abs(fract(tileUV * 4.0) - 0.5);
    float grout = smoothstep(0.455, 0.49, max(cell.x, cell.y));
    vec3 tile = mix(vec3(0.18, 0.55, 0.67), vec3(0.06, 0.29, 0.41), grout * 0.65);
    // Animated caustic-like illumination: an approximation, not photon transport.
    tile += vec3(0.30, 0.40, 0.28) * caustic(hit.xz, uTime) * 0.48;
    vec3 transmission = exp(-vec3(0.58, 0.22, 0.12) * max(travel, 0.0));
    vec3 below = tile * transmission * 0.72 + vec3(0.008, 0.14, 0.23) * (1.0 - transmission);
    vec3 color = mix(below, sky, fresnel) + glint * vec3(1.0, 0.94, 0.74) * 1.5;
        // Crest sheen follows actual heightfield ridges, rather than painted ripples.
        float crestSheen = smoothstep(0.012, 0.09, vWorld.y)
          * smoothstep(0.025, 0.18, length(surfaceNormal.xz));
        color += vec3(0.16, 0.25, 0.22) * crestSheen;
    float edge = min(6.0 - abs(vWorld.x), 4.0 - abs(vWorld.z));
    float waterline = 1.0 - smoothstep(0.012, 0.055, edge);
    color = mix(color, vec3(0.34, 0.68, 0.70), waterline * 0.35);
    // Partial coverage preserves the real submerged limbs and pool geometry.
    gl_FragColor = vec4(color, mix(0.70, 0.93, fresnel));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Read-only visualization. The caller owns simulation stepping and the render loop. */
export function createRescueScene(host, simulation, { onAim = () => { }, onRipple = () => { } } = {}) {
  // Let WebGL construction failures propagate to the application's fallback UI.
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  const canvas = renderer.domElement;
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  canvas.style.touchAction = 'none';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'RescueLine water rescue simulation. Drag to orbit; click or tap the water to aim; Shift-click to make a ripple.');
  host.appendChild(canvas);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#b8d4db');
  scene.fog = new THREE.Fog('#b8d4db', 32, 70);
  const camera = new THREE.PerspectiveCamera(43, 1, 0.1, 100);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = 7;
  controls.maxDistance = 32;
  controls.maxPolarAngle = Math.PI * 0.485;
  let disposed = false;
  let view = 'perspective';
  function resetCamera() {
    if (disposed) return;
    controls.stopListenToKeyEvents();
    controls.target.set(0, 0, 0);
    camera.position.set(...(view === 'top' ? [0, 21, 0.001] : [12, 11, 15]));
    // Reset also clears any accumulated damping from the previous view.
    controls.saveState();
    controls.reset();
    controls.update();
  }
  function setView(mode) {
    if (mode !== 'perspective' && mode !== 'top') return;
    view = mode;
    controls.enableRotate = mode !== 'top';
    resetCamera();
  }
  resetCamera();

  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  const geo = (geometry) => { geometries.add(geometry); return geometry; };
  const mat = (material) => { materials.add(material); return material; };
  const standard = (color, options = {}) => mat(new THREE.MeshStandardMaterial({ color, roughness: 0.7, ...options }));
  function mesh(geometry, material, parent = scene) {
    const object = new THREE.Mesh(geometry, material);
    object.castShadow = true;
    object.receiveShadow = true;
    parent.add(object);
    return object;
  }
  const unitBox = geo(new THREE.BoxGeometry(1, 1, 1));
  function box(w, h, d, x, y, z, material) {
    const object = mesh(unitBox, material);
    object.scale.set(w, h, d);
    object.position.set(x, y, z);
    return object;
  }

  scene.add(new THREE.HemisphereLight('#e5f6ff', '#6c8580', 2.2));
  const sun = new THREE.DirectionalLight('#fff2d8', 3.2);
  sun.position.set(-7, 14, 8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -10, right: 10, top: 9, bottom: -9, near: 1, far: 35 });
  sun.shadow.normalBias = 0.025;
  sun.shadow.bias = -0.0003;
  scene.add(sun);

  function tileMaterial(width, height, deck = false) {
    const image = document.createElement('canvas');
    image.width = image.height = 128;
    const context = image.getContext('2d');
    if (!context) throw new Error('RescueLine requires a 2D canvas for procedural pool tiles.');
    context.fillStyle = deck ? '#c3c5b9' : '#5197a8';
    context.fillRect(0, 0, 128, 128);
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        context.fillStyle = deck
          ? ((row + col) % 2 ? '#e1dfd0' : '#d8d8ca')
          : ((row + col) % 3 ? '#a3dce0' : '#b4e4e5');
        context.fillRect(col * 32 + 1, row * 32 + 1, 30, 30);
      }
    }
    const texture = new THREE.CanvasTexture(image);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(width / (deck ? 2 : 1), height / (deck ? 2 : 1));
    texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    textures.add(texture);
    return standard('#ffffff', { map: texture, roughness: 0.8, side: THREE.DoubleSide });
  }
  function tiledPlane(w, h, position, rotation, deck = false) {
    const object = mesh(geo(new THREE.PlaneGeometry(w, h)), tileMaterial(w, h, deck));
    object.position.set(...position);
    object.rotation.set(...rotation);
    return object;
  }
  const halfPi = Math.PI / 2;
  const poolDepth = simulation.poolDepth;
  const wallHeight = poolDepth + 0.12;
  const wallCenter = (0.12 - poolDepth) / 2;
  tiledPlane(12, 8, [0, -poolDepth, 0], [-halfPi, 0, 0]);
  tiledPlane(12, wallHeight, [0, wallCenter, -4], [0, 0, 0]);
  tiledPlane(12, wallHeight, [0, wallCenter, 4], [0, Math.PI, 0]);
  tiledPlane(8, wallHeight, [-6, wallCenter, 0], [0, halfPi, 0]);
  tiledPlane(8, wallHeight, [6, wallCenter, 0], [0, -halfPi, 0]);
  // Four separate deck strips leave the pool opening genuinely unobstructed.
  tiledPlane(16, 2, [0, 0.12, 5], [-halfPi, 0, 0], true);
  tiledPlane(16, 2, [0, 0.12, -5], [-halfPi, 0, 0], true);
  tiledPlane(2, 8, [-7, 0.12, 0], [-halfPi, 0, 0], true);
  tiledPlane(2, 8, [7, 0.12, 0], [-halfPi, 0, 0], true);
  const coping = standard('#f4efdc');
  for (const z of [-4.08, 4.08]) box(12.32, 0.12, 0.16, 0, 0.10, z, coping);
  for (const x of [-6.08, 6.08]) box(0.16, 0.12, 8, x, 0.10, 0, coping);
  box(16.1, 0.35, 12.1, 0, -poolDepth - 0.18, 0, standard('#647e83'));
  const lane = standard('#23798b');
  for (const x of [-3, 0, 3]) {
    box(0.065, 0.005, 6, x, -poolDepth + 0.005, 0, lane);
    for (const z of [-3, 3]) box(0.8, 0.005, 0.07, x, -poolDepth + 0.01, z, lane);
  }
  const green = standard('#4bdca0', { emissive: '#138552', emissiveIntensity: 0.22 });
  const rescueZone = new THREE.Group();
  scene.add(rescueZone);
  for (const z of [-0.28, 0.28]) {
    const stripe = mesh(unitBox, green, rescueZone);
    stripe.scale.set(1.4, 0.012, 0.045);
    stripe.position.z = z;
    stripe.castShadow = false;
    stripe.renderOrder = 4;
  }
  for (const x of [-0.7, 0.7]) {
    const stripe = mesh(unitBox, green, rescueZone);
    stripe.scale.set(0.045, 0.012, 0.6);
    stripe.position.x = x;
    stripe.castShadow = false;
    stripe.renderOrder = 4;
  }
  // Procedural signage, wet coping and drains need no external textures.
  const signCanvas = document.createElement('canvas');
  signCanvas.width = 512;
  signCanvas.height = 128;
  const signContext = signCanvas.getContext('2d');
  signContext.fillStyle = '#f5efda';
  signContext.fillRect(0, 0, 512, 128);
  signContext.fillStyle = '#153d51';
  signContext.font = 'bold 72px sans-serif';
  signContext.textAlign = 'center';
  signContext.fillText(`${poolDepth.toFixed(1)} M`, 256, 91);
  const depthTexture = new THREE.CanvasTexture(signCanvas);
  depthTexture.colorSpace = THREE.SRGBColorSpace;
  textures.add(depthTexture);
  const signMaterial = standard('#ffffff', { map: depthTexture, side: THREE.DoubleSide });
  const wet = standard('#628e94', { roughness: 0.19, metalness: 0.08 });
  const drain = standard('#627778');
  for (const side of [-1, 1]) {
    box(11.8, 0.008, 0.20, 0, 0.126, side * 4.27, wet);
    box(0.20, 0.008, 7.8, side * 6.27, 0.126, 0, wet);
    const deckSign = mesh(geo(new THREE.PlaneGeometry(1.2, 0.3)), signMaterial);
    deckSign.rotation.set(-halfPi, 0, side < 0 ? Math.PI : 0);
    deckSign.position.set(-3.8, 0.135, side * 4.65);
    const wallSign = mesh(geo(new THREE.PlaneGeometry(1.2, 0.3)), signMaterial);
    wallSign.position.set(-3.8, -0.35, side * 3.99);
    wallSign.rotation.y = side > 0 ? Math.PI : 0;
    for (let i = -22; i <= 22; i++) {
      box(0.022, 0.006, 0.12, i * 0.25, 0.135, side * 4.45, drain).castShadow = false;
    }
  }
  const recoveryArea = new THREE.Group();
  scene.add(recoveryArea);
  const recoveryMat = mesh(unitBox, standard('#43817c'), recoveryArea);
  recoveryMat.scale.set(1.0, 0.055, 2.25);
  recoveryMat.position.y = 0.16;
  const kit = mesh(unitBox, standard('#f4ead5'), recoveryArea);
  kit.scale.set(0.30, 0.23, 0.26);
  kit.position.set(0.60, 0.25, -0.8);
  const kitCross = mesh(unitBox, green, recoveryArea);
  kitCross.scale.set(0.17, 0.012, 0.055);
  kitCross.position.set(0.60, 0.371, -0.8);
  const kitCrossUpright = mesh(unitBox, green, recoveryArea);
  kitCrossUpright.scale.set(0.055, 0.012, 0.17);
  kitCrossUpright.position.copy(kitCross.position);

  // A cheap floor light overlay makes caustic-like highlights visible through water.
  const causticMaterial = mat(new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: waterVertex,
    fragmentShader: `uniform float uTime; varying vec3 vWorld; ${caustics}
      void main() {
        gl_FragColor = vec4(0.55, 0.95, 0.80, caustic(vWorld.xz, uTime) * 0.22);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1,
  }));
  const lightPattern = mesh(geo(new THREE.PlaneGeometry(12, 8)), causticMaterial);
  lightPattern.rotation.x = -halfPi;
  lightPattern.position.y = -poolDepth + 0.015;
  lightPattern.castShadow = false;
  lightPattern.renderOrder = 1;

  const columns = 65;
  const rows = 49;
  const waterGeometry = geo(new THREE.BufferGeometry());
  const waterPositions = new Float32Array(columns * rows * 3);
  const waterIndices = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const i = row * columns + col;
      waterPositions[i * 3] = col / (columns - 1) * 12 - 6;
      waterPositions[i * 3 + 2] = row / (rows - 1) * 8 - 4;
      if (row < rows - 1 && col < columns - 1) {
        waterIndices.push(i, i + columns, i + 1, i + 1, i + columns, i + columns + 1);
      }
    }
  }
  waterGeometry.setAttribute('position', new THREE.BufferAttribute(waterPositions, 3).setUsage(THREE.DynamicDrawUsage));
  waterGeometry.setIndex(waterIndices);
  waterGeometry.computeVertexNormals();
  waterGeometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 8);
  const waterMaterial = mat(new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uPoolDepth: { value: poolDepth } },
    vertexShader: waterVertex, fragmentShader: waterFragment,
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  }));
  const water = mesh(waterGeometry, waterMaterial);
  water.castShadow = false;
  water.renderOrder = 3;

  const skin = standard('#dca17d', { roughness: 0.64 });
  const hair = standard('#343139');
  const red = standard('#ed4c4d');
  const navy = standard('#203b57');
  const blue = standard('#1979c4');
  const white = standard('#fff5dd');
  const sphere = geo(new THREE.SphereGeometry(1, 16, 12));
  const cylinder = geo(new THREE.CylinderGeometry(1, 1, 1, 10));
  const up = new THREE.Vector3(0, 1, 0);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  function segment(object, start, end, radius) {
    a.set(...start);
    b.set(...end);
    object.position.copy(a).add(b).multiplyScalar(0.5);
    b.sub(a);
    object.scale.set(radius, b.length(), radius);
    object.quaternion.setFromUnitVectors(up, b.normalize());
  }
  function human(shirt, shorts) {
    const group = new THREE.Group();
    scene.add(group);
    const head = mesh(sphere, skin, group);
    head.scale.set(0.18, 0.22, 0.18);
    const cap = mesh(sphere, hair, head);
    cap.scale.set(1.025, 0.42, 1.025);
    cap.position.y = 0.74;
    const nose = mesh(sphere, skin, head);
    nose.scale.set(0.21, 0.20, 0.25);
    nose.position.set(0, -0.03, -0.94);
    const trunk = mesh(geo(new THREE.CapsuleGeometry(0.21, 0.30, 4, 12)), shirt, group);
    trunk.scale.z = 0.7;
    const hips = mesh(sphere, shorts, group);
    hips.scale.set(0.225, 0.16, 0.15);
    const limbs = [];
    for (let i = 0; i < 8; i++) limbs.push(mesh(cylinder, i >= 4 && i % 2 === 0 ? shorts : skin, group));
    const hands = [mesh(sphere, skin, group), mesh(sphere, skin, group)];
    hands.forEach((hand) => hand.scale.setScalar(0.065));
    const feet = [mesh(sphere, skin, group), mesh(sphere, skin, group)];
    feet.forEach((foot) => foot.scale.set(0.085, 0.06, 0.15));
    return { group, head, trunk, hips, limbs, hands, feet };
  }
  const rescuer = human(red, navy);
  const person = human(blue, blue);
  // A white cross on the red shirt makes the standing rescuer easy to identify.
  const cross1 = mesh(unitBox, white, rescuer.trunk);
  cross1.position.set(0, 0.01, -0.225);
  cross1.scale.set(0.075, 0.24, 0.018);
  const cross2 = mesh(unitBox, white, rescuer.trunk);
  cross2.position.copy(cross1.position);
  cross2.scale.set(0.20, 0.075, 0.02);

  function poseHuman(humanObject, mode, time, activity = 0, handAnchor = null, transfer = 0) {
    const { head, trunk, hips, limbs, hands, feet } = humanObject;
    const swimming = mode === 'swim' || mode === 'transfer';
    const kneeling = mode === 'kneel';
    const supine = mode === 'supine';
    const hipY = swimming ? -0.51 : kneeling ? 0.48 : 0.86;
    const shoulderY = swimming ? -0.04 : kneeling ? 0.94 - activity * 0.12 : 1.36;
    const lean = kneeling ? -0.18 - activity * 0.17 : 0;
    head.position.set(0, swimming ? 0.24 : kneeling ? 1.18 - activity * 0.16 : 1.62, lean);
    head.rotation.x = kneeling ? -0.24 - activity * 0.2 : swimming ? -0.12 : 0;
    trunk.position.set(0, swimming ? -0.22 : kneeling ? 0.76 - activity * 0.05 : 1.19, lean * 0.55);
    trunk.rotation.x = kneeling ? -0.32 - activity * 0.2 : 0;
    hips.position.set(0, hipY, 0.025);
    if (transfer > 0) {
      head.position.y = THREE.MathUtils.lerp(head.position.y, 1.62, transfer);
      trunk.position.y = THREE.MathUtils.lerp(trunk.position.y, 1.19, transfer);
      hips.position.y = THREE.MathUtils.lerp(hipY, 0.86, transfer);
    }
    for (let side = 0; side < 2; side++) {
      const s = side === 0 ? -1 : 1;
      const irregular = Math.sin(time * 4.7 + side * 2.3)
        + 0.43 * Math.sin(time * 8.3 + side) + 0.24 * Math.sin(time * 2.17 + 1.9);
      const stride = Math.sin(time + side * Math.PI) * activity;
      const shoulder = [s * 0.22, shoulderY, lean * 0.7];
      let elbow;
      let hand;
      if (swimming) {
        elbow = [s * (0.40 + 0.10 * irregular * activity), -0.16 + 0.24 * irregular * activity, -0.12];
        hand = [s * (0.48 + 0.16 * irregular * activity), 0.02 + activity * (0.23 + 0.38 * irregular), -0.33 - activity * 0.14 * irregular];
      } else if (kneeling) {
        elbow = [s * 0.28, 0.63, -0.28 - activity * 0.15];
        hand = [s * 0.19, 0.38 + activity * 0.08, -0.48 - activity * 0.11];
      } else {
        elbow = [s * 0.29, 1.06, supine ? 0.015 : stride * 0.28];
        hand = [s * 0.26, 0.86, supine ? 0.015 : stride * 0.48 - 0.06];
      }
      if (transfer > 0) {
        shoulder[1] = THREE.MathUtils.lerp(shoulder[1], 1.36, transfer);
        elbow[0] = THREE.MathUtils.lerp(elbow[0], s * 0.29, transfer);
        elbow[1] = THREE.MathUtils.lerp(elbow[1], 1.06, transfer);
        elbow[2] = THREE.MathUtils.lerp(elbow[2], 0.015, transfer);
        hand[0] = THREE.MathUtils.lerp(hand[0], s * 0.26, transfer);
        hand[1] = THREE.MathUtils.lerp(hand[1], 0.86, transfer);
        hand[2] = THREE.MathUtils.lerp(hand[2], 0.015, transfer);
      }
      if (handAnchor && side === 1) {
        hand = handAnchor;
        elbow = [(shoulder[0] + hand[0]) * 0.5 + 0.12,
        (shoulder[1] + hand[1]) * 0.5 - 0.10, (shoulder[2] + hand[2]) * 0.5];
      }
      segment(limbs[side * 2], shoulder, elbow, 0.066);
      segment(limbs[side * 2 + 1], elbow, hand, 0.052);
      hands[side].position.set(...hand);
      const hip = [s * 0.12, hipY, 0.02];
      const kick = swimming ? Math.sin(time * 5.3 + side * 2.7) * activity : stride;
      const knee = [s * (swimming ? 0.16 + kick * 0.10 : 0.15),
      swimming ? -0.85 + Math.abs(kick) * 0.12 : kneeling ? 0.10 : 0.48 + Math.abs(kick) * 0.10,
      swimming ? 0.12 + kick * 0.23 : kneeling ? -0.15 : -kick * 0.28];
      const ankle = [s * (swimming ? 0.19 + kick * 0.16 : 0.17),
      swimming ? -1.22 + Math.abs(kick) * 0.20 : kneeling ? 0.08 : 0.10 + Math.max(0, kick) * 0.16,
      swimming ? 0.20 - kick * 0.32 : kneeling ? 0.27 : -kick * 0.50];
      if (transfer > 0) {
        hip[1] = THREE.MathUtils.lerp(hip[1], 0.86, transfer);
        knee[1] = THREE.MathUtils.lerp(knee[1], 0.48, transfer);
        knee[2] = THREE.MathUtils.lerp(knee[2], 0.015, transfer);
        ankle[1] = THREE.MathUtils.lerp(ankle[1], 0.10, transfer);
        ankle[2] = THREE.MathUtils.lerp(ankle[2], 0.015, transfer);
      }
      segment(limbs[4 + side * 2], hip, knee, 0.09);
      segment(limbs[5 + side * 2], knee, ankle, 0.065);
      feet[side].position.set(ankle[0], ankle[1] - 0.025, ankle[2] - 0.06);
    }
  }

  const ringGroup = new THREE.Group();
  scene.add(ringGroup);
  const ringMaterials = [standard('#ff4a3f', { roughness: 0.38 }), white];
  for (let i = 0; i < 8; i++) {
    const section = mesh(geo(new THREE.TorusGeometry(0.40, 0.105, 10, 12, Math.PI / 4)), ringMaterials[Math.floor(i / 2) % 2], ringGroup);
    section.rotation.x = halfPi;
    section.rotation.z = i * Math.PI / 4;
  }
  const ropeGeometry = geo(new THREE.BufferGeometry());
  // BufferAttribute directly references the physics rope; never integrate it here.
  ropeGeometry.setAttribute('position', new THREE.BufferAttribute(simulation.rope, 3).setUsage(THREE.DynamicDrawUsage));
  const rope = new THREE.Line(ropeGeometry, mat(new THREE.LineBasicMaterial({ color: '#ffe1a0' })));
  rope.frustumCulled = false;
  scene.add(rope);

  function circle(radius, color, opacity = 1) {
    const object = mesh(geo(new THREE.RingGeometry(radius - 0.015, radius + 0.015, 64)),
      mat(new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false })));
    object.rotation.x = -halfPi;
    object.castShadow = false;
    object.renderOrder = 4;
    return object;
  }
  const aimMarker = new THREE.Group();
  scene.add(aimMarker);
  const aimCircle = circle(0.27, '#fff7cc');
  aimMarker.add(aimCircle);
  const aimMaterial = mat(new THREE.MeshBasicMaterial({ color: '#fff7cc', depthWrite: false }));
  for (const axis of [0, 1]) {
    const tick = mesh(unitBox, aimMaterial, aimMarker);
    tick.scale.set(axis ? 0.025 : 0.75, 0.012, axis ? 0.75 : 0.025);
    tick.castShadow = false;
    tick.renderOrder = 4;
  }
  const target = circle(0.95, '#82f8c9', 0.6);
  const arcPositions = new Float32Array(49 * 3);
  const arcGeometry = geo(new THREE.BufferGeometry());
  arcGeometry.setAttribute('position', new THREE.BufferAttribute(arcPositions, 3).setUsage(THREE.DynamicDrawUsage));
  const arc = new THREE.Line(arcGeometry, mat(new THREE.LineDashedMaterial({ color: '#fff1bd', dashSize: 0.055, gapSize: 0.13, transparent: true, opacity: 0.8 })));
  arc.frustumCulled = false;
  scene.add(arc);

  // Recycled visual droplets, not a fluid solver. One GPU Points draw, fixed storage.
  const dropletCount = 192;
  const dropletPositions = new Float32Array(dropletCount * 3);
  const dropletVelocities = new Float32Array(dropletCount * 3);
  const dropletLife = new Float32Array(dropletCount);
  const dropletGeometry = geo(new THREE.BufferGeometry());
  dropletGeometry.setAttribute('position', new THREE.BufferAttribute(dropletPositions, 3).setUsage(THREE.DynamicDrawUsage));
  dropletGeometry.setAttribute('life', new THREE.BufferAttribute(dropletLife, 1).setUsage(THREE.DynamicDrawUsage));
  const dropletMaterial = mat(new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uPixelRatio: { value: renderer.getPixelRatio() } },
    vertexShader: `attribute float life; varying float vLife; uniform float uPixelRatio;
      void main() {
        vLife = life;
        vec4 p = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(62.0 * uPixelRatio / max(1.0, -p.z), 1.5, 9.0);
        gl_Position = projectionMatrix * p;
      }`,
    fragmentShader: `varying float vLife;
      void main() {
        float r = length(gl_PointCoord - 0.5);
        if (vLife <= 0.0 || r > 0.5) discard;
        gl_FragColor = vec4(0.73, 0.95, 1.0, (1.0 - smoothstep(0.22, 0.5, r)) * min(0.8, vLife * 3.0));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  const droplets = new THREE.Points(dropletGeometry, dropletMaterial);
  droplets.frustumCulled = false;
  droplets.renderOrder = 5;
  scene.add(droplets);
  let dropletCursor = 0;
  let dropletSeed = 17;
  function random() {
    dropletSeed = (Math.imul(dropletSeed, 1664525) + 1013904223) >>> 0;
    return dropletSeed / 4294967296;
  }
  function splash(x, z, count, strength) {
    for (let j = 0; j < count; j++) {
      const i = dropletCursor;
      dropletCursor = (dropletCursor + 1) % dropletCount;
      const angle = random() * Math.PI * 2;
      const speed = (0.3 + random() * 0.9) * strength;
      dropletPositions[i * 3] = x + Math.cos(angle) * 0.12;
      dropletPositions[i * 3 + 1] = simulation.water.sample(x, z) + 0.035;
      dropletPositions[i * 3 + 2] = z + Math.sin(angle) * 0.12;
      dropletVelocities[i * 3] = Math.cos(angle) * speed;
      dropletVelocities[i * 3 + 1] = (0.7 + random() * 1.4) * strength;
      dropletVelocities[i * 3 + 2] = Math.sin(angle) * speed;
      dropletLife[i] = 0.4 + random() * 0.5;
    }
  }

  const smooth = (a, b, x) => THREE.MathUtils.smoothstep(x, a, b);
  let clock = 0;
  let gait = 0;
  let throwAge = 10;
  let previousState = simulation.state;
  let previousThrows = simulation.throws;
  let splashBudget = 0;
  function update(dt = 0, time) {
    if (disposed) return;
    const step = Number.isFinite(dt) ? Math.max(0, dt) : 0;
    clock = Number.isFinite(time) ? time : clock + step;
    waterMaterial.uniforms.uTime.value = clock;
    causticMaterial.uniforms.uTime.value = clock;
    const field = simulation.water;
    const direct = field.columns === columns && field.rows === rows && field.width === 12 && field.depth === 8;
    for (let i = 0; i < columns * rows; i++) {
      waterPositions[i * 3 + 1] = direct ? field.heights[i] : field.sample(waterPositions[i * 3], waterPositions[i * 3 + 2]);
    }
    waterGeometry.attributes.position.needsUpdate = true;
    waterGeometry.computeVertexNormals();
    ropeGeometry.attributes.position.needsUpdate = true;
    const { state } = simulation;
    const launch = simulation.getLaunchPosition();
    const rescueTarget = simulation.getRescueTarget();
    const movingSpeed = Math.max(0, simulation.rescuer.speed || 0);
    const distressed = simulation.distress && state !== 'attached' && state !== 'rescued';
    if (simulation.throws < previousThrows || (state === 'ready' && previousState !== 'ready')) {
      dropletLife.fill(0);
      splashBudget = gait = 0;
      throwAge = 10;
    }
    if (simulation.throws > previousThrows) throwAge = 0;
    throwAge += step;
    previousThrows = simulation.throws;
    gait += step * movingSpeed * 4.4;
    const gaitStrength = Math.min(1, movingSpeed / 3.5);
    const idleYaw = Math.atan2(simulation.rescuer.x - simulation.person.x, simulation.rescuer.z - simulation.person.z);
    const rescuerYaw = movingSpeed > 0.03 ? simulation.rescuer.heading + Math.PI : idleYaw;
    rescuer.group.rotation.set(0, rescuerYaw, 0);
    rescuer.group.position.set(simulation.rescuer.x, 0.12 + Math.abs(Math.sin(gait)) * 0.055 * gaitStrength, simulation.rescuer.z);
    // Convert the physics hand anchor to this character's local frame.
    const dx = launch.x - rescuer.group.position.x;
    const dz = launch.z - rescuer.group.position.z;
    const hand = [Math.cos(rescuerYaw) * dx - Math.sin(rescuerYaw) * dz,
    launch.y - rescuer.group.position.y, Math.sin(rescuerYaw) * dx + Math.cos(rescuerYaw) * dz];
    if (throwAge < 0.65) {
      const follow = Math.sin(Math.min(1, throwAge / 0.65) * Math.PI);
      hand[1] += follow * 0.38;
      hand[2] -= follow * 0.28;
    }
    poseHuman(rescuer, 'stand', gait, gaitStrength, hand);
    const wobble = distressed ? Math.sin(clock * 3.1) * 0.15 + Math.sin(clock * 7.7 + 0.6) * 0.07 : 0;
    person.group.position.set(simulation.person.x,
      simulation.person.y - 0.09 + (distressed ? Math.sin(clock * 4.2) * 0.075 + Math.sin(clock * 7.1) * 0.025 : 0.025),
      simulation.person.z);
    person.group.rotation.set(distressed ? 0.13 + Math.sin(clock * 2.7) * 0.22 : -0.10,
      Math.atan2(simulation.person.x - simulation.rescuer.x, simulation.person.z - simulation.rescuer.z), wobble, 'YXZ');
    poseHuman(person, 'swim', distressed ? clock : 0, distressed ? 1 : 0);
    recoveryArea.visible = state === 'rescued';
    if (state === 'rescued' && simulation.rescueDeck) {
      const deck = simulation.rescueDeck;
      // The body lies along the edge, wholly within a two-metre deck strip.
      const sideEdge = Math.abs(deck.x) - 6 > Math.abs(deck.z) - 4;
      const nx = sideEdge ? Math.sign(deck.x) : 0;
      const nz = sideEdge ? 0 : Math.sign(deck.z);
      const tx = nz;
      const tz = -nx;
      const cx = sideEdge ? nx * 7 : THREE.MathUtils.clamp(deck.x, -4.7, 4.7);
      const cz = sideEdge ? THREE.MathUtils.clamp(deck.z, -2.7, 2.7) : nz * 5;
      const lyingYaw = Math.atan2(tx, tz);
      recoveryArea.position.set(cx, 0, cz);
      recoveryArea.rotation.y = lyingYaw;
      const p = THREE.MathUtils.clamp(simulation.extractionProgress, 0, 1);
      const reach = smooth(0, 0.25, p);
      const lift = smooth(0.22, 0.65, p);
      const settle = smooth(0.55, 1, p);
      const edgeX = sideEdge ? nx * 5.85 : rescueTarget.x;
      const edgeZ = sideEdge ? rescueTarget.z : nz * 3.85;
      const waterX = THREE.MathUtils.lerp(simulation.person.x, edgeX, reach);
      const waterZ = THREE.MathUtils.lerp(simulation.person.z, edgeZ, reach);
      person.group.position.set(
        THREE.MathUtils.lerp(waterX, cx - tx * 0.85, lift),
        THREE.MathUtils.lerp(simulation.person.y - 0.065, 0.39, lift) + Math.sin(Math.PI * lift) * 0.38,
        THREE.MathUtils.lerp(waterZ, cz - tz * 0.85, lift));
      const facingEdge = Math.atan2(-nx, -nz);
      const yawDelta = Math.atan2(Math.sin(lyingYaw - facingEdge), Math.cos(lyingYaw - facingEdge));
      person.group.rotation.set(halfPi * smooth(0.32, 0.93, p), facingEdge + yawDelta * lift,
        Math.sin(Math.PI * settle) * 0.18, 'YXZ');
      poseHuman(person, 'transfer', 0, 0, null, lift);
      const assist = smooth(0, 0.35, p);
      const assistX = cx + tx * 0.65 + nx * 0.64;
      const assistZ = cz + tz * 0.65 + nz * 0.64;
      rescuer.group.position.set(THREE.MathUtils.lerp(deck.x, assistX, assist), 0.12,
        THREE.MathUtils.lerp(deck.z, assistZ, assist));
      rescuer.group.rotation.set(0, Math.atan2(nx, nz), 0);
      const checking = simulation.careStage === 'checking';
      // Checking responsiveness/breathing only: no compressions or outcome claim.
      const lean = p < 1 ? 0.75 : checking ? 0.55 + 0.30 * Math.sin(Math.PI * Math.min(1, simulation.careTime / 4)) : 0.10;
      poseHuman(rescuer, 'kneel', 0, lean);
    }
    if (step > 0) {
      if (distressed) {
        splashBudget += step * (13 + 9 * Math.max(0, Math.sin(clock * 5.3)));
        const count = Math.min(16, Math.floor(splashBudget));
        splashBudget -= count;
        if (count) splash(simulation.person.x + Math.sin(clock * 4.7) * 0.45,
          simulation.person.z - 0.22, count, 0.65);
      } else splashBudget = 0;
      if (previousState === 'flying' && (state === 'missed' || state === 'attached' || state === 'rescued')) {
        splash(simulation.ring.x, simulation.ring.z, 38, 1.1);
      } else if (state === 'attached' && previousState !== 'attached') {
        splash(simulation.person.x, simulation.person.z, 16, 0.7);
      }
      for (let i = 0; i < dropletCount; i++) {
        if (dropletLife[i] <= 0) continue;
        dropletLife[i] = Math.max(0, dropletLife[i] - step);
        dropletPositions[i * 3] += dropletVelocities[i * 3] * step;
        dropletPositions[i * 3 + 1] += dropletVelocities[i * 3 + 1] * step - 4.905 * step * step;
        dropletVelocities[i * 3 + 1] -= 9.81 * step;
        dropletPositions[i * 3 + 2] += dropletVelocities[i * 3 + 2] * step;
        if (dropletPositions[i * 3 + 1] < 0 || Math.abs(dropletPositions[i * 3]) > 6 || Math.abs(dropletPositions[i * 3 + 2]) > 4) dropletLife[i] = 0;
      }
      previousState = state;
    }
    dropletGeometry.attributes.position.needsUpdate = true;
    dropletGeometry.attributes.life.needsUpdate = true;
    ringGroup.visible = rope.visible = state !== 'rescued' || simulation.extractionProgress < 0.3;
    ringGroup.position.set(simulation.ring.x, simulation.ring.y + 0.055, simulation.ring.z);
    ringGroup.rotation.set(state === 'flying' ? Math.sin(clock * 9) * 0.25 : 0, state === 'flying' ? clock * 5 : 0, 0);
    rescueZone.position.set(rescueTarget.x, field.sample(rescueTarget.x, rescueTarget.z) + 0.065, rescueTarget.z);
    rescueZone.rotation.y = Math.abs(rescueTarget.x) / 5.5 > Math.abs(rescueTarget.z) / 3.5 ? halfPi : 0;
    rescueZone.visible = state !== 'rescued';
    const aiming = state === 'ready' || state === 'missed';
    aimMarker.visible = arc.visible = aiming;
    aimMarker.position.set(simulation.aim.x, field.sample(simulation.aim.x, simulation.aim.z) + 0.05, simulation.aim.z);
    target.visible = state !== 'rescued';
    target.position.set(simulation.person.x, simulation.person.y + 0.04, simulation.person.z);
    target.material.opacity = state === 'attached' ? 0.8 : 0.4 + Math.sin(clock * 2) * 0.1;
    if (aiming) {
      // Identical launch point, flight time, power clamp, and gravity to throwRing().
      const flight = 0.95;
      const power = THREE.MathUtils.clamp(Number.isFinite(simulation.power) ? simulation.power : 1, 0.6, 1.4);
      const vx = (THREE.MathUtils.clamp(simulation.aim.x, -5.6, 5.6) - launch.x) * power / flight;
      const vz = (THREE.MathUtils.clamp(simulation.aim.z, -3.6, 3.6) - launch.z) * power / flight;
      const vy = (0.5 * 9.81 * flight * flight - launch.y) / flight;
      for (let i = 0; i < 49; i++) {
        const t = i / 48 * flight;
        arcPositions[i * 3] = launch.x + vx * t;
        arcPositions[i * 3 + 1] = launch.y + vy * t - 0.5 * 9.81 * t * t;
        arcPositions[i * 3 + 2] = launch.z + vz * t;
      }
      arcGeometry.attributes.position.needsUpdate = true;
      arc.computeLineDistances();
    }
    controls.update();
  }

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hit = new THREE.Vector3();
  const pointers = new Set();
  let press = null;
  function pointerDown(event) {
    pointers.add(event.pointerId);
    if (pointers.size !== 1) { press = null; return; }
    if (event.button !== 0) return;
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false };
  }
  function pointerMove(event) {
    if (press && press.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) >= 6) press.dragged = true;
  }
  function pointerUp(event) {
    pointers.delete(event.pointerId);
    const start = press;
    if (!start || start.id !== event.pointerId) return;
    press = null;
    if (start.dragged || Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 6) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
    camera.updateMatrixWorld();
    raycaster.setFromCamera(pointer, camera);
    if (!raycaster.ray.intersectPlane(plane, hit) || Math.abs(hit.x) > 6 || Math.abs(hit.z) > 4) return;
    // Normal clicks only aim; main owns any accompanying water disturbance.
    if (event.shiftKey) onRipple(hit.x, hit.z);
    else onAim(hit.x, hit.z);
  }
  function pointerCancel(event) {
    pointers.delete(event.pointerId);
    press = null;
  }
  canvas.addEventListener('pointerdown', pointerDown);
  canvas.addEventListener('pointermove', pointerMove);
  canvas.addEventListener('pointerup', pointerUp);
  canvas.addEventListener('pointercancel', pointerCancel);
  canvas.addEventListener('lostpointercapture', pointerCancel);

  function resize() {
    if (disposed) return;
    const { width, height } = host.getBoundingClientRect();
    if (width <= 0 || height <= 0) return;
    camera.aspect = width / height;
    // A portrait viewport needs a wider field of view to keep the pool in frame.
    camera.fov = camera.aspect < 1 ? 54 : 43;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
    renderer.setSize(width, height, false);
    dropletMaterial.uniforms.uPixelRatio.value = renderer.getPixelRatio();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  resize();
  update(0, 0);

  return {
    update,
    render() { if (!disposed) renderer.render(scene, camera); },
    resetCamera,
    setView,
    setWireframe(value) { waterMaterial.wireframe = Boolean(value); },
    dispose() {
      if (disposed) return;
      disposed = true;
      observer.disconnect();
      canvas.removeEventListener('pointerdown', pointerDown);
      canvas.removeEventListener('pointermove', pointerMove);
      canvas.removeEventListener('pointerup', pointerUp);
      canvas.removeEventListener('pointercancel', pointerCancel);
      canvas.removeEventListener('lostpointercapture', pointerCancel);
      pointers.clear();
      controls.dispose();
      geometries.forEach((geometry) => geometry.dispose());
      materials.forEach((material) => material.dispose());
      textures.forEach((texture) => texture.dispose());
      scene.clear();
      renderer.dispose();
      canvas.remove();
    },
    renderer,
    camera,
  };
}
