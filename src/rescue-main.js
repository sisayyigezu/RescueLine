import { RescueSimulation } from './rescue-physics.js';
import { createRescueScene } from './rescue-scene.js';
import './rescue-style.css';

const $ = (id) => document.getElementById(id);
const simulation = new RescueSimulation();
let view;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let paused = reducedMotion;
const movementKeys = new Set();
const movementPointers = new Map();
simulation.distress = !reducedMotion;
$('calm-motion').checked = reducedMotion;
let visualTime = 0;
let accumulator = 0;
let previousTime = 0;
let metricTime = 0;
let frames = 0;
let lastState;
let running = true;
const FIXED_DT = 1 / 120;

const messages = {
  ready: ['Make the connection.', 'The swimmer needs a lifeline. Aim the ring close enough for them to reach.', 'Ready when you are. Click the water to aim.'],
  flying: ['A lifeline in motion.', 'Gravity shapes the arc. Watch where the ring meets the water.', 'Ring away. Waiting for a connection…'],
  missed: ['A little closer next time.', 'The ring landed out of reach. Adjust your aim or power, then try again.', 'Out of reach. Re-aim and throw another lifeline.'],
  attached: ['You made the connection.', 'The swimmer has the ring. Reel in the line to bring them to the marked safe zone.', 'Ring secured. Select “Reel in the swimmer” to retrieve.'],
  rescued: ['Out of the water.', 'The swimmer is on the deck. Request emergency help and assess responsiveness and normal breathing; recovery is not assumed.', 'Extraction complete. Post-rescue assessment is still needed.'],
};

function updateMetrics() {
  $('rescue-time').textContent = simulation.elapsed.toFixed(1);
  $('throw-count').textContent = String(simulation.throws);
  $('closest-distance').textContent = Number.isFinite(simulation.closestDistance) ? simulation.closestDistance.toFixed(2) : '—';
  $('aim-value').textContent = `${simulation.aim.x.toFixed(1)}, ${simulation.aim.z.toFixed(1)} m`;
  $('rescuer-position').textContent = `X ${simulation.rescuer.x.toFixed(1)} · Z ${simulation.rescuer.z.toFixed(1)} m · ${simulation.rescuer.speed.toFixed(1)} m/s`;
  $('nearest-edge').textContent = simulation.autoMoving ? 'Moving… select to stop' : 'Move to nearest edge ↗';
}

function updateMission(force = false) {
  const state = simulation.state;
  const extracted = simulation.extractionProgress >= 1;
  const phase = `${state}/${extracted}/${simulation.careStage}`;
  if (!force && phase === lastState) return;
  lastState = phase;
  const [heading, description, status] = state === 'rescued' && !extracted
    ? ['Bringing them onto the deck.', 'The extraction animation is a simplified assisted lift, not a demonstration of a real rescue technique.', 'At the edge. Moving the swimmer onto the assessment mat…']
    : messages[state];
  $('mission-heading').textContent = heading;
  $('mission-description').textContent = description;
  $('rescue-status').textContent = status;
  $('rescue-status').className = `status-message${state === 'missed' ? ' warning' : ['attached', 'rescued'].includes(state) ? ' success' : ''}`;
  const canThrow = state === 'ready' || state === 'missed';
  $('throw-ring').disabled = !canThrow;
  $('throw-ring').textContent = state === 'missed' ? 'Try another throw ↗' : state === 'flying' ? 'Lifeline in flight…' : state === 'attached' || state === 'rescued' ? 'Lifeline connected ✓' : 'Throw the lifeline ↗';
  $('reel-in').disabled = state !== 'attached';
  $('aim-swimmer').disabled = !canThrow;
  $('throw-power').disabled = !canThrow;
  $('stage-aim').className = canThrow || state === 'flying' ? 'active' : 'complete';
  $('stage-reel').className = state === 'attached' ? 'active' : state === 'rescued' ? 'complete' : '';
  $('stage-safe').className = state === 'rescued' ? 'active complete' : '';
  $('success-banner').hidden = state !== 'rescued' || !extracted;
  $('throw-controls').hidden = state === 'rescued';
  $('care-panel').hidden = state !== 'rescued';
  $('nearest-edge').disabled = state === 'rescued';
  $('sprint-mode').disabled = state === 'rescued';
  document.querySelectorAll('[data-move]').forEach((button) => { button.disabled = state === 'rescued'; });
  $('assess-person').disabled = simulation.careStage !== 'ready';
  const careMessages = {
    none: 'Assisted extraction in progress. The swimmer is not assumed to have recovered.',
    ready: 'The swimmer is on the mat. Show the rescuer checking responsiveness and breathing.',
    checking: 'Illustrative assessment: the rescuer kneels beside the swimmer and checks for a response and normal breathing.',
    'awaiting-help': '',
  };
  $('care-status').textContent = careMessages[simulation.careStage];
  $('care-status').hidden = !careMessages[simulation.careStage];
  $('assess-person').textContent = simulation.careStage === 'checking' ? 'Assessment in progress…' : simulation.careStage === 'awaiting-help' ? 'Follow emergency-dispatcher guidance' : 'Show assessment sequence';
  if (state === 'rescued') {
    simulation.reeling = false;
    $('success-detail').textContent = `${simulation.elapsed.toFixed(1)} simulated seconds · ${simulation.throws} ${simulation.throws === 1 ? 'throw' : 'throws'} · medical assessment still needed.`;
  }
  updateReeling();
  updateMetrics();
}

function updateReeling() {
  $('reel-in').setAttribute('aria-pressed', String(simulation.reeling));
  $('reel-in').textContent = simulation.reeling ? 'Ⅱ Stop reeling' : 'Reel in the swimmer ←';
  if (simulation.state === 'attached' && simulation.reeling) $('rescue-status').textContent = 'Retrieving the swimmer. Follow the line to the safe zone.';
}

function setPaused(value) {
  paused = value;
  if (paused) stopMovement();
  accumulator = 0;
  $('pause-rescue').textContent = paused ? '▶ Resume' : 'Ⅱ Pause';
  $('pause-rescue').setAttribute('aria-pressed', String(paused));
  $('pause-overlay').hidden = !paused;
  $('live-dot').classList.toggle('paused', paused);
  $('live-label').textContent = paused ? 'SIMULATION PAUSED' : 'LIVE SIMULATION';
}

function syncRange(input) {
  input.style.setProperty('--fill', `${(Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min)) * 100}%`);
}

$('throw-power').addEventListener('input', (event) => {
  simulation.power = Number(event.target.value) / 100;
  $('power-value').textContent = `${event.target.value}%`;
  syncRange(event.target);
});
$('current').addEventListener('input', (event) => {
  simulation.current = Number(event.target.value) / 100;
  $('current-value').textContent = `${(simulation.current * 0.12).toFixed(2)} m/s`;
  syncRange(event.target);
});
$('throw-ring').addEventListener('click', () => {
  if (simulation.throwRing(Number($('throw-power').value) / 100)) {
    setPaused(false);
    updateMission();
  }
});
$('reel-in').addEventListener('click', () => {
  if (simulation.state !== 'attached') return;
  simulation.reeling = !simulation.reeling;
  if (simulation.reeling) setPaused(false);
  updateMission(true);
});
$('aim-swimmer').addEventListener('click', () => {
  simulation.setAim(simulation.person.x, simulation.person.z);
  updateMetrics();
});
$('pause-rescue').addEventListener('click', () => setPaused(!paused));
function reset() {
  stopMovement();
  simulation.reset();
  simulation.distress = !$('calm-motion').checked;
  $('sprint-mode').checked = false;
  visualTime = accumulator = 0;
  $('throw-power').value = '100';
  $('power-value').textContent = '100%';
  $('current').value = '0';
  $('current-value').textContent = '0.00 m/s';
  syncRange($('throw-power'));
  syncRange($('current'));
  updateMission(true);
}
$('reset-rescue').addEventListener('click', reset);
$('reset-view').addEventListener('click', () => {
  if (view) view.setView('perspective');
  markView('perspective');
});
function markView(mode) {
  for (const name of ['perspective', 'top']) {
    $(`${name}-view`).classList.toggle('active', mode === name);
    $(`${name}-view`).setAttribute('aria-pressed', String(mode === name));
  }
}
for (const mode of ['perspective', 'top']) {
  $(`${mode}-view`).addEventListener('click', () => { if (view) view.setView(mode); markView(mode); });
}
$('water-mesh').addEventListener('change', (event) => view?.setWireframe(event.target.checked));
$('ripple-mode').addEventListener('change', (event) => {
  $('interaction-hint').textContent = event.target.checked ? 'Tap water for ripples · Drag to orbit' : 'Click water to aim · Drag to orbit · Scroll to zoom';
});
function splash(x, z) { simulation.water.disturb(x, z, 0.48, 0.45); }
$('splash-water').addEventListener('click', () => splash(simulation.aim.x, simulation.aim.z));
const movementCodes = new Map([
  ['KeyW', [0, -1]], ['ArrowUp', [0, -1]], ['KeyS', [0, 1]], ['ArrowDown', [0, 1]],
  ['KeyA', [-1, 0]], ['ArrowLeft', [-1, 0]], ['KeyD', [1, 0]], ['ArrowRight', [1, 0]],
]);
function updateMovement() {
  let x = 0;
  let z = 0;
  for (const code of movementKeys) {
    const direction = movementCodes.get(code);
    if (direction) { x += direction[0]; z += direction[1]; }
  }
  for (const direction of movementPointers.values()) { x += direction[0]; z += direction[1]; }
  simulation.setMovement(x, z, $('sprint-mode').checked || movementKeys.has('ShiftLeft') || movementKeys.has('ShiftRight'));
}
function stopMovement() {
  movementKeys.clear();
  movementPointers.clear();
  document.querySelectorAll('[data-move]').forEach((button) => button.classList.remove('held'));
  simulation.setMovement(0, 0);
}
$('sprint-mode').addEventListener('change', updateMovement);
$('calm-motion').addEventListener('change', (event) => { simulation.distress = !event.target.checked; });
$('nearest-edge').addEventListener('click', () => {
  if (simulation.autoMoving) stopMovement();
  else {
    stopMovement();
    if (simulation.moveToNearestEdge()) setPaused(false);
  }
  updateMetrics();
  view?.renderer.domElement.focus({ preventScroll: true });
});
$('assess-person').addEventListener('click', () => {
  if (simulation.beginAssessment()) { setPaused(false); updateMission(true); }
});
for (const button of document.querySelectorAll('[data-move]')) {
  button.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || simulation.state === 'rescued') return;
    event.preventDefault();
    button.setPointerCapture(event.pointerId);
    movementPointers.set(event.pointerId, button.dataset.move.split(',').map(Number));
    button.classList.add('held');
    setPaused(false);
    updateMovement();
  });
  const release = (event) => {
    if (!movementPointers.delete(event.pointerId)) return;
    button.classList.remove('held');
    updateMovement();
  };
  button.addEventListener('pointerup', release);
  button.addEventListener('pointercancel', release);
  button.addEventListener('lostpointercapture', release);
  button.addEventListener('keydown', (event) => {
    if ((event.code === 'Space' || event.code === 'Enter') && !event.repeat) {
      event.preventDefault();
      movementPointers.set('keyboard', button.dataset.move.split(',').map(Number));
      button.classList.add('held'); setPaused(false); updateMovement();
    }
  });
  button.addEventListener('keyup', (event) => {
    if (event.code === 'Space' || event.code === 'Enter') {
      event.preventDefault(); movementPointers.delete('keyboard'); button.classList.remove('held'); updateMovement();
    }
  });
  button.addEventListener('blur', () => {
    if (movementPointers.delete('keyboard')) { button.classList.remove('held'); updateMovement(); }
  });
}
window.addEventListener('keydown', (event) => {
  if (event.target.closest('input, select, button, textarea, a, [contenteditable]') || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
  if (movementCodes.has(event.code) || event.code === 'ShiftLeft' || event.code === 'ShiftRight') {
    event.preventDefault(); movementKeys.add(event.code);
    if (movementCodes.has(event.code)) setPaused(false);
    updateMovement(); return;
  }
  if (event.code === 'Space') { event.preventDefault(); setPaused(!paused); }
  if (event.key.toLowerCase() === 'r') reset();
  if (event.key.toLowerCase() === 'e' && simulation.state === 'attached') $('reel-in').click();
});
window.addEventListener('keyup', (event) => { if (movementKeys.delete(event.code)) { event.preventDefault(); updateMovement(); } });
window.addEventListener('blur', stopMovement);
document.addEventListener('visibilitychange', () => { stopMovement(); previousTime = accumulator = metricTime = frames = 0; });

function animate(now) {
  if (!running) return;
  requestAnimationFrame(animate);
  const elapsed = previousTime ? (now - previousTime) / 1000 : 0;
  previousTime = now;
  if (!paused) {
    // Bound catch-up work: under load simulated time lags wall time rather than
    // making unstable large physics steps. The displayed rescue timer is simulated.
    accumulator += Math.min(elapsed, 1 / 15);
    while (accumulator >= FIXED_DT) {
      simulation.step(FIXED_DT);
      visualTime += FIXED_DT;
      accumulator -= FIXED_DT;
    }
  }
  view.update(paused ? 0 : Math.min(elapsed, 1 / 15), visualTime);
  view.render();
  updateMission();
  frames++;
  metricTime += elapsed;
  if (metricTime >= 0.4) {
    $('rescue-fps').textContent = String(Math.round(frames / metricTime));
    updateMetrics();
    metricTime = frames = 0;
  }
}

syncRange($('throw-power'));
syncRange($('current'));
$('current-value').textContent = '0.00 m/s';
$('water-node-count').textContent = simulation.water.heights.length.toLocaleString();
$('pool-depth').textContent = simulation.poolDepth.toFixed(1);
setPaused(paused);
updateMission(true);
try {
  view = createRescueScene($('rescue-scene'), simulation, {
    onAim: (x, z) => {
      if ($('ripple-mode').checked) splash(x, z);
      else if (simulation.state === 'ready' || simulation.state === 'missed') {
        simulation.setAim(x, z);
        updateMetrics();
      }
    },
    onRipple: splash,
  });
  view.renderer.domElement.tabIndex = 0;
  view.renderer.domElement.addEventListener('pointerdown', () => view.renderer.domElement.focus({ preventScroll: true }));
  view.renderer.domElement.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    running = false;
    $('scene-error').textContent = 'The graphics context was lost. Reload this page to restart the experiment.';
    $('scene-error').hidden = false;
  });
  requestAnimationFrame(animate);
} catch (error) {
  running = false;
  console.error(error);
  $('scene-error').textContent = 'The 3D scene could not start. Use a browser with WebGL 2 and hardware acceleration enabled. Check the console for details.';
  $('scene-error').hidden = false;
}
