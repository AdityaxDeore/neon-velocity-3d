// Vehicle dynamics: bicycle model with tire slip, load-sensitive grip,
// longitudinal/lateral weight transfer, and spring-damper body motion
// (pitch / roll / heave). Custom lightweight solver — Rapier was evaluated
// and rejected for this game: the world streams past a fixed-origin car,
// so a full rigid-body world adds ~2 MB of WASM for contacts we model
// analytically (guardrails, traffic, destructible props in props.ts).

export interface VehicleParams {
  mass: number;        // kg
  power: number;       // game stat 0..100
  grip: number;        // game stat 0..100
  topSpeed: number;    // m/s
  wheelbase: number;   // m
}

export interface VehicleInput {
  throttle: number;    // 0..1
  brake: number;       // 0..1
  steer: number;       // -1..1 (left..right)
  nitro: boolean;
}

export interface VehicleState {
  x: number;           // lateral position on road (m)
  vx: number;          // forward speed (m/s)
  vy: number;          // lateral velocity in car frame (m/s)
  yaw: number;         // heading vs road direction (rad, + = nose right)
  yawRate: number;     // rad/s
  steerAngle: number;  // front wheel angle (rad)
  accelLong: number;   // m/s^2 (for weight transfer / pitch)
  accelLat: number;    // m/s^2
  loadFront: number;   // 0..1 share of weight on front axle
  loadLeft: number;    // 0..1 share on left side
  pitch: number; roll: number; heave: number;
  pitchVel: number; rollVel: number; heaveVel: number;
  wheelTravel: [number, number, number, number]; // FL FR RL RR suspension (m)
  drifting: boolean;
  slipRear: number;    // rear slip angle (rad)
}

export function createVehicle(): VehicleState {
  return {
    x: 0, vx: 0, vy: 0, yaw: 0, yawRate: 0, steerAngle: 0,
    accelLong: 0, accelLat: 0, loadFront: 0.45, loadLeft: 0.5,
    pitch: 0, roll: 0, heave: 0, pitchVel: 0, rollVel: 0, heaveVel: 0,
    wheelTravel: [0, 0, 0, 0], drifting: false, slipRear: 0,
  };
}

const G = 9.81;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export function stepVehicle(s: VehicleState, input: VehicleInput, p: VehicleParams, dt: number, time: number) {
  dt = Math.min(dt, 1 / 30);
  const a = p.wheelbase * 0.46;          // CG to front axle
  const b = p.wheelbase - a;             // CG to rear axle
  const hCG = 0.42;                      // CG height (m)
  const track = 1.62;
  const mu = 0.92 + p.grip / 100 * 0.55; // tire friction coefficient

  // ---- steering: max angle shrinks with speed, rate-limited rack
  const maxSteer = 0.55 / (1 + s.vx * 0.34);
  const targetSteer = input.steer * maxSteer;
  const rackRate = 3.4; // rad/s
  s.steerAngle += clamp(targetSteer - s.steerAngle, -rackRate * dt, rackRate * dt);

  // ---- longitudinal forces
  const topSpeed = p.topSpeed * (input.nitro ? 1.13 : 1);
  const engineAccel = (7.5 + p.power * 0.115) * (input.nitro ? 1.5 : 1);
  let accel = 0;
  if (input.throttle > 0) {
    // power-limited curve: strong launch, tapering to top speed
    accel += engineAccel * input.throttle * clamp(1 - s.vx / (topSpeed * 1.18), 0, 1);
  }
  accel -= input.brake * 13.5;                       // brakes
  accel -= 0.00042 * s.vx * s.vx;                    // aero drag
  accel -= 0.14;                                     // rolling resistance
  if (s.vx <= 0.01 && input.throttle === 0) accel = Math.max(accel, 0);
  const prevVx = s.vx;
  s.vx = clamp(s.vx + accel * dt, 0, topSpeed * 1.02);
  s.accelLong = dt > 0 ? (s.vx - prevVx) / dt : 0;

  // ---- weight transfer (axle loads)
  const staticFront = b / p.wheelbase;
  s.loadFront = clamp(staticFront - (s.accelLong * hCG) / (G * p.wheelbase), 0.18, 0.82);
  s.loadLeft = clamp(0.5 - (s.accelLat * hCG) / (G * track), 0.15, 0.85);
  const FzF = p.mass * G * s.loadFront;
  const FzR = p.mass * G * (1 - s.loadFront);

  // ---- bicycle model lateral dynamics
  const vxSafe = Math.max(s.vx, 2.2);
  const alphaF = Math.atan2(s.vy + a * s.yawRate, vxSafe) - s.steerAngle;
  const alphaR = Math.atan2(s.vy - b * s.yawRate, vxSafe);
  s.slipRear = alphaR;
  // cornering stiffness (N/rad), load-sensitive, saturated at mu*Fz (Pacejka-lite)
  const Cf = 66000 * (0.75 + p.grip / 200);
  const Cr = 73000 * (0.75 + p.grip / 200);
  const tireForce = (alpha: number, C: number, Fz: number) => {
    const lin = -C * alpha;
    const cap = mu * Fz;
    return cap * Math.tanh(lin / cap); // smooth saturation -> progressive breakaway
  };
  let FyF = tireForce(alphaF, Cf, FzF);
  let FyR = tireForce(alphaR, Cr, FzR);
  // handbrake/brake while steering unloads rear -> rotation
  if (input.brake > 0.4 && Math.abs(s.steerAngle) > 0.05) FyR *= 0.72;
  const ay = (FyF + FyR) / p.mass;
  s.accelLat = ay;
  const Iz = p.mass * a * b * 1.55;
  const yawAccel = (a * FyF - b * FyR) / Iz;
  s.yawRate += yawAccel * dt;
  s.yawRate *= Math.exp(-dt * (s.vx < 3 ? 6 : 1.15)); // yaw damping
  s.vy += (ay - s.vx * s.yawRate) * dt;
  s.vy *= Math.exp(-dt * 0.4);
  s.yaw += s.yawRate * dt;
  // gentle self-centering so the car tracks the road when inputs release
  if (Math.abs(input.steer) < 0.05) s.yaw *= Math.exp(-dt * 1.7);
  s.yaw = clamp(s.yaw, -0.62, 0.62);
  s.drifting = Math.abs(alphaR) > 0.11 && s.vx > 14;

  // ---- integrate lateral position (road frame)
  s.x += (Math.sin(s.yaw) * s.vx + Math.cos(s.yaw) * s.vy) * dt;

  // ---- suspension / body motion: spring-damper toward load targets
  const bump = Math.sin(time * (9 + s.vx * 0.55)) * 0.0035 * clamp(s.vx / 40, 0, 1)
             + Math.sin(time * 23.7) * 0.0018 * clamp(s.vx / 60, 0, 1);
  const pitchTarget = clamp(-s.accelLong * 0.0042, -0.035, 0.045);
  const rollTarget = clamp(s.accelLat * 0.0058, -0.055, 0.055);
  const spring = (cur: number, vel: number, target: number, k: number, c: number) => {
    const acc = (target - cur) * k - vel * c;
    vel += acc * dt;
    return [cur + vel * dt, vel] as const;
  };
  [s.pitch, s.pitchVel] = spring(s.pitch, s.pitchVel, pitchTarget, 42, 9.5);
  [s.roll, s.rollVel] = spring(s.roll, s.rollVel, rollTarget, 48, 10.5);
  [s.heave, s.heaveVel] = spring(s.heave, s.heaveVel, bump, 90, 13);
  // per-wheel travel from pitch/roll/heave (visual suspension compression)
  const pT = s.pitch * a, rT = s.roll * track * 0.5;
  s.wheelTravel = [
    s.heave + pT - rT, s.heave + pT + rT,
    s.heave - pT - rT, s.heave - pT + rT,
  ];
  return s;
}

/** Guardrail contact: returns impact strength 0..1 (0 = no contact). */
export function guardrailContact(s: VehicleState, halfRoad: number): number {
  if (Math.abs(s.x) <= halfRoad) return 0;
  const side = Math.sign(s.x);
  const impact = clamp(Math.abs(Math.sin(s.yaw) * s.vx + s.vy) / 14, 0.15, 1);
  s.x = side * halfRoad;
  s.vy = -s.vy * 0.35 - side * 0.6;         // bounce off rail
  s.yaw = -s.yaw * 0.45 - side * 0.03;      // nose deflects back to road
  s.yawRate -= side * 0.35 * impact;
  s.vx *= 1 - 0.16 * impact;                // scrub speed
  return impact;
}
