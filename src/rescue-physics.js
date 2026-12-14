const GRAVITY = 9.81;
const FIXED_STEP = 1 / 120;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/** Damped height-only water, in metres. Coordinates outside the pool sample its edge. */
export class HeightField {
  constructor({ columns = 65, rows = 49, width = 12, depth = 8 } = {}) {
    if (!Number.isInteger(columns) || columns < 2 || !Number.isInteger(rows) || rows < 2
      || !Number.isFinite(width) || width <= 0 || !Number.isFinite(depth) || depth <= 0) {
      throw new RangeError('HeightField requires at least 2 rows/columns and positive finite dimensions');
    }
    this.columns = columns;
    this.rows = rows;
    this.width = width;
    this.depth = depth;
    this.heights = new Float32Array(columns * rows);
    this._velocities = new Float32Array(columns * rows);
    this._dx = width / (columns - 1);
    this._dz = depth / (rows - 1);
    this._speed = 1.6;
    // Conservative 2D CFL limit for the semi-implicit finite-difference update.
    this._maxStep = Math.min(FIXED_STEP,
      0.65 / (this._speed * Math.hypot(1 / this._dx, 1 / this._dz)));
  }

  step(dt) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    const steps = Math.ceil(dt / this._maxStep);
    const h = dt / steps;
    const { columns, rows, heights, _velocities: velocities } = this;
    const ix = 1 / (this._dx * this._dx);
    const iz = 1 / (this._dz * this._dz);
    const c2 = this._speed * this._speed;
    const damping = Math.exp(-0.85 * h);
    for (let step = 0; step < steps; step++) {
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < columns; col++) {
          const i = row * columns + col;
          // Mirrored ghost cells impose zero normal slope (reflective pool walls).
          // Global velocity damping dissipates waves, including their reflections.
          const left = i + (col === 0 ? 1 : -1);
          const right = i + (col === columns - 1 ? -1 : 1);
          const up = i + (row === 0 ? columns : -columns);
          const down = i + (row === rows - 1 ? -columns : columns);
          const laplacian = (heights[left] + heights[right] - 2 * heights[i]) * ix
            + (heights[up] + heights[down] - 2 * heights[i]) * iz;
          velocities[i] = (velocities[i] + c2 * laplacian * h) * damping;
        }
      }
      for (let i = 0; i < heights.length; i++) heights[i] += velocities[i] * h;
    }
  }

  disturb(x, z, strength = 0.3, radius = 0.45) {
    if (![x, z, strength, radius].every(Number.isFinite) || radius <= 0) return;
    const inverse = 1 / (2 * radius * radius);
    for (let row = 0; row < this.rows; row++) {
      const dz = row * this._dz - this.depth / 2 - z;
      for (let col = 0; col < this.columns; col++) {
        const dx = col * this._dx - this.width / 2 - x;
        this.heights[row * this.columns + col] += strength * Math.exp(-(dx * dx + dz * dz) * inverse);
      }
    }
  }

  sample(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return 0;
    const u = clamp((x + this.width / 2) / this._dx, 0, this.columns - 1);
    const v = clamp((z + this.depth / 2) / this._dz, 0, this.rows - 1);
    const col = Math.min(Math.floor(u), this.columns - 2);
    const row = Math.min(Math.floor(v), this.rows - 2);
    const a = u - col;
    const b = v - row;
    const i = row * this.columns + col;
    return (this.heights[i] * (1 - a) + this.heights[i + 1] * a) * (1 - b)
      + (this.heights[i + this.columns] * (1 - a) + this.heights[i + this.columns + 1] * a) * b;
  }
}

/** Rescue gameplay with ballistic throws and a visual-only constrained Verlet rope. */
export class RescueSimulation {
  constructor() {
    this.water = new HeightField();
    this.poolDepth = 3.4;
    this.person = { x: 1.2, y: 0, z: -1.5 };
    this.rescuer = { x: 0, y: 0, z: 4.6 };
    this.ring = { x: 0, y: 1.1, z: 4.25 };
    this.aim = { x: 1.2, z: -1.5 };
    this.rope = new Float32Array(28 * 3);
    this._previousRope = new Float32Array(this.rope.length);
    this.reset();
  }

  reset() {
    this.water.heights.fill(0);
    this.water._velocities.fill(0);
    Object.assign(this.person, { x: 1.2, y: 0, z: -1.5 });
    Object.assign(this.rescuer, { x: 0, y: 0, z: 4.6, heading: Math.PI, speed: 0 });
    Object.assign(this.ring, { x: 0, y: 1.1, z: 4.25 });
    Object.assign(this.aim, { x: 1.2, z: -1.5 });
    this.state = 'ready';
    this.elapsed = 0;
    this.throws = 0;
    this.closestDistance = Infinity;
    this.power = 1;
    this.current = 0;
    this.reeling = false;
    this.distress = true;
    this.autoMoving = false;
    this._waypoints = [];
    this._movement = { x: 0, z: 0, sprint: false };
    this.rescueDeck = null;
    this.rescueTarget = null;
    this.extractionProgress = 0;
    this.careStage = 'none';
    this.careTime = 0;
    this._distressTime = 0;
    this._distressPulse = null;
    this._vx = this._vy = this._vz = 0;
    const hand = this.getLaunchPosition();
    const last = this.rope.length / 3 - 1;
    for (let i = 0; i <= last; i++) {
      const t = i / last;
      this.rope[i * 3] = hand.x + (this.ring.x - hand.x) * t;
      this.rope[i * 3 + 1] = 1.1 + (this.ring.y - 1.1) * t - 0.02 * Math.sin(Math.PI * t);
      this.rope[i * 3 + 2] = hand.z + (this.ring.z - hand.z) * t;
    }
    this._previousRope.set(this.rope);
  }

  getLaunchPosition() {
    const { x, z } = this.rescuer;
    const dx = clamp(x, -6, 6) - x;
    const dz = clamp(z, -4, 4) - z;
    const distance = Math.hypot(dx, dz);
    return {
      x: x + (distance ? dx / distance * 0.35 : 0), y: 1.1,
      z: z + (distance ? dz / distance * 0.35 : -0.35)
    };
  }

  getRescueTarget() {
    return this.rescueTarget ? { ...this.rescueTarget }
      : { x: clamp(this.rescuer.x, -5.5, 5.5), z: clamp(this.rescuer.z, -3.5, 3.5) };
  }

  setMovement(x, z, sprint = false) {
    this.autoMoving = false;
    this._waypoints = [];
    const length = Number.isFinite(x) && Number.isFinite(z) ? Math.hypot(x, z) : 0;
    this._movement = {
      x: length ? x / length : 0, z: length ? z / length : 0,
      sprint: Boolean(sprint)
    };
  }

  moveToNearestEdge() {
    if (this.state === 'rescued') return false;
    const a = 6.8;
    const b = 4.8;
    const perimeter = 4 * (a + b);
    const project = ({ x, z }) => {
      const candidates = [
        { x: clamp(x, -a, a), z: -b }, { x: a, z: clamp(z, -b, b) },
        { x: clamp(x, -a, a), z: b }, { x: -a, z: clamp(z, -b, b) },
      ];
      return candidates.reduce((best, p) =>
        Math.hypot(p.x - x, p.z - z) < Math.hypot(best.x - x, best.z - z) ? p : best);
    };
    const coordinate = ({ x, z }) => {
      if (z === -b) return x + a;
      if (x === a) return 2 * a + z + b;
      if (z === b) return 2 * a + 2 * b + a - x;
      return 4 * a + 2 * b + b - z;
    };
    const start = project(this.rescuer);
    const target = project(this.person);
    const from = coordinate(start);
    const to = coordinate(target);
    const clockwise = (to - from + perimeter) % perimeter;
    const direction = clockwise <= perimeter / 2 ? 1 : -1;
    const distance = direction === 1 ? clockwise : perimeter - clockwise;
    const corners = [
      { x: -a, z: -b }, { x: a, z: -b }, { x: a, z: b }, { x: -a, z: b },
    ].map(point => ({ point, distance: (direction * (coordinate(point) - from) + perimeter) % perimeter }))
      .filter(corner => corner.distance > 1e-8 && corner.distance < distance)
      .sort((left, right) => left.distance - right.distance);
    this._waypoints = [start, ...corners.map(corner => corner.point), target];
    this._movement = { x: 0, z: 0, sprint: false };
    this.autoMoving = true;
    return true;
  }

  beginAssessment() {
    if (this.state !== 'rescued' || this.extractionProgress < 1 || this.careStage !== 'ready') return false;
    this.careStage = 'checking';
    this.careTime = 0;
    return true;
  }

  _move(dt) {
    this.rescuer.speed = 0;
    if (this.state === 'rescued') return;
    let { x, z, sprint } = this._movement;
    let travel = (sprint ? 4 : 2.2) * dt;
    if (this.autoMoving) {
      while (this._waypoints.length && Math.hypot(
        this._waypoints[0].x - this.rescuer.x, this._waypoints[0].z - this.rescuer.z) < 1e-8) {
        this._waypoints.shift();
      }
      if (!this._waypoints.length) {
        this.autoMoving = false;
        return;
      }
      x = this._waypoints[0].x - this.rescuer.x;
      z = this._waypoints[0].z - this.rescuer.z;
      const distance = Math.hypot(x, z);
      travel = Math.min(travel, distance);
      x /= distance;
      z /= distance;
    }
    const oldX = this.rescuer.x;
    const oldZ = this.rescuer.z;
    const nextX = clamp(oldX + x * travel, -7.65, 7.65);
    if (!(Math.abs(nextX) < 6.35 && Math.abs(oldZ) < 4.35)) this.rescuer.x = nextX;
    const nextZ = clamp(oldZ + z * travel, -5.65, 5.65);
    if (!(Math.abs(this.rescuer.x) < 6.35 && Math.abs(nextZ) < 4.35)) this.rescuer.z = nextZ;
    const dx = this.rescuer.x - oldX;
    const dz = this.rescuer.z - oldZ;
    this.rescuer.speed = Math.hypot(dx, dz) / dt;
    if (dx || dz) this.rescuer.heading = Math.atan2(dx, dz);
    if (this.autoMoving && this._waypoints.length === 1
      && Math.hypot(this.rescuer.x - this._waypoints[0].x, this.rescuer.z - this._waypoints[0].z) < 1e-8) {
      this._waypoints = [];
      this.autoMoving = false;
    }
  }

  _stepDistress(dt) {
    const active = this.distress && this.state !== 'attached' && this.state !== 'rescued';
    this._distressTime += dt;
    if (this._distressPulse) {
      this._distressPulse.time += dt;
      if (!active || this._distressPulse.time >= 0.12) {
        const { x, z } = this._distressPulse;
        // Cancel at the original location even if the swimmer has drifted or attached.
        this.water.disturb(x, z, -0.09, 0.32);
        this._distressPulse = null;
      }
    }
    if (this._distressTime >= 0.7 - 1e-10) {
      this._distressTime = Math.max(0, this._distressTime - 0.7);
      if (active && !this._distressPulse) {
        const { x, z } = this.person;
        this.water.disturb(x, z, 0.09, 0.32);
        this._distressPulse = { x, z, time: 0 };
      }
    }
  }

  setAim(x, z) {
    if (Number.isFinite(x)) this.aim.x = clamp(x, -5.6, 5.6);
    if (Number.isFinite(z)) this.aim.z = clamp(z, -3.6, 3.6);
  }

  throwRing(power = 1) {
    if ((this.state !== 'ready' && this.state !== 'missed') || !Number.isFinite(power)) return false;
    this.power = clamp(power, 0.6, 1.4);
    this.setAim(this.aim.x, this.aim.z);
    Object.assign(this.ring, this.getLaunchPosition());
    const flight = 0.95;
    this._vx = (this.aim.x - this.ring.x) * this.power / flight;
    this._vz = (this.aim.z - this.ring.z) * this.power / flight;
    this._vy = (0.5 * GRAVITY * flight * flight - this.ring.y) / flight;
    this.state = 'flying';
    this.throws++;
    return true;
  }

  step(dt) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    const steps = Math.ceil(dt / FIXED_STEP);
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      this._move(h);
      if (this.state === 'ready') Object.assign(this.ring, this.getLaunchPosition());
      this._stepDistress(h);
      this.water.step(h);
      if (this.state === 'rescued') {
        this.extractionProgress = Math.min(1, this.extractionProgress + h / 2.5);
        if (this.extractionProgress >= 1 - 1e-10) {
          this.extractionProgress = 1;
          if (this.careStage === 'none') this.careStage = 'ready';
        }
        if (this.careStage === 'checking') {
          this.careTime = Math.min(4, this.careTime + h);
          if (this.careTime >= 4 - 1e-10) {
            this.careTime = 4;
            this.careStage = 'awaiting-help';
          }
        }
      }
      if (this.state === 'flying' || this.state === 'missed' || this.state === 'attached') {
        this.elapsed += h;
      }
      if (this.state !== 'rescued') {
        const current = Number.isFinite(this.current) ? clamp(this.current, -1, 1) : 0;
        this.person.x = clamp(this.person.x + current * 0.12 * h, -5.4, 5.4);
        this.person.z = clamp(this.person.z, -3.4, 3.5);
      }
      if (this.state === 'flying') this._fly(h);
      if (this.state === 'missed') {
        this.ring.y = this.water.sample(this.ring.x, this.ring.z);
        this._checkAttachment();
      }
      if (this.state === 'attached') {
        // Gameplay pull is explicit; rope constraints below do not transmit forces.
        if (this.reeling) {
          const target = this.getRescueTarget();
          const dx = target.x - this.person.x;
          const dz = target.z - this.person.z;
          const distance = Math.hypot(dx, dz);
          const travel = Math.min(distance, 1.6 * h);
          if (distance > 0) {
            this.person.x += dx / distance * travel;
            this.person.z += dz / distance * travel;
          }
          if (distance - travel <= 0.6) {
            this.state = 'rescued';
            this.rescueDeck = { x: this.rescuer.x, z: this.rescuer.z };
            this.rescueTarget = target;
            this.autoMoving = false;
            this._waypoints = [];
            this.rescuer.speed = 0;
          }
        }
        this.ring.x = this.person.x;
        this.ring.z = this.person.z;
      }
      this.person.y = this.water.sample(this.person.x, this.person.z);
      if (this.state === 'attached' || this.state === 'rescued') {
        this.ring.y = this.person.y;
      }
      this._stepRope(h);
    }
  }

  _fly(dt) {
    const { ring } = this;
    const oldX = ring.x;
    const oldY = ring.y;
    const oldZ = ring.z;
    ring.x += this._vx * dt;
    ring.z += this._vz * dt;
    ring.y += this._vy * dt - 0.5 * GRAVITY * dt * dt;
    this._vy -= GRAVITY * dt;
    const surface = this.water.sample(ring.x, ring.z);
    if (this._vy < 0 && ring.y <= surface) {
      // Interpolate contact within the last substep rather than overshooting aim.
      const fraction = clamp((oldY - surface) / (oldY - ring.y), 0, 1);
      ring.x = oldX + (ring.x - oldX) * fraction;
      ring.z = oldZ + (ring.z - oldZ) * fraction;
      // Walls retain overpowered throws instead of leaving an unreachable ring on deck.
      ring.x = clamp(ring.x, -5.85, 5.85);
      ring.z = clamp(ring.z, -3.85, 3.85);
      this.water.disturb(ring.x, ring.z);
      ring.y = this.water.sample(ring.x, ring.z);
      this.state = 'missed';
      this._checkAttachment();
    } else if (this._vy < 0 && ring.y - surface <= 0.25) {
      this.closestDistance = Math.min(this.closestDistance,
        Math.hypot(ring.x - this.person.x, ring.z - this.person.z));
    }
  }

  _checkAttachment() {
    const distance = Math.hypot(this.ring.x - this.person.x, this.ring.z - this.person.z);
    this.closestDistance = Math.min(this.closestDistance, distance);
    if (distance <= 1) this.state = 'attached';
  }

  _stepRope(dt) {
    const points = this.rope;
    const previous = this._previousRope;
    const last = points.length - 3;
    const hand = this.getLaunchPosition();
    const segment = Math.max(0.2, Math.hypot(this.ring.x - hand.x, this.ring.y - hand.y, this.ring.z - hand.z) * 1.06)
      / (points.length / 3 - 1);
    const drag = Math.exp(-3 * dt);
    for (let i = 3; i < last; i += 3) {
      for (let axis = 0; axis < 3; axis++) {
        const j = i + axis;
        const value = points[j];
        points[j] += (points[j] - previous[j]) * drag - (axis === 1 ? GRAVITY * dt * dt : 0);
        previous[j] = value;
      }
    }
    // Position-only visual solver: pinned hand/ring, slack, gravity, and a floor.
    // This is not a fully coupled rope/water/person dynamics simulation.
    for (let iteration = 0; iteration < 10; iteration++) {
      points[0] = hand.x;
      points[1] = hand.y;
      points[2] = hand.z;
      points[last] = this.ring.x;
      points[last + 1] = this.ring.y;
      points[last + 2] = this.ring.z;
      for (let i = 0; i < last; i += 3) {
        const j = i + 3;
        const dx = points[j] - points[i];
        const dy = points[j + 1] - points[i + 1];
        const dz = points[j + 2] - points[i + 2];
        const distance = Math.hypot(dx, dy, dz);
        if (distance === 0) continue;
        const correction = (distance - segment) / distance;
        const left = i === 0 ? 0 : j === last ? 1 : 0.5;
        const right = j === last ? 0 : i === 0 ? 1 : 0.5;
        points[i] += dx * correction * left;
        points[i + 1] += dy * correction * left;
        points[i + 2] += dz * correction * left;
        points[j] -= dx * correction * right;
        points[j + 1] -= dy * correction * right;
        points[j + 2] -= dz * correction * right;
      }
      for (let i = 3; i < last; i += 3) {
        const inPool = Math.abs(points[i]) <= 6 && Math.abs(points[i + 2]) <= 4;
        points[i + 1] = Math.max(inPool ? 0.03 : 0.08, points[i + 1]);
      }
    }
  }
}
