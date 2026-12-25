import React, { useEffect, useRef, useState } from "react";

type Species = "prey" | "predator";

interface RayHit {
  angleOffset: number;
  targetDist: number; // 0..1 (1 = close, 0 = none)
  threatDist: number; // 0..1 (1 = close, 0 = none)
  hitX: number;
  hitY: number;
  hitType: "none" | "target" | "threat";
}

interface BrainSnapshot {
  inputs: number[];
  hidden: number[];
  outputs: number[];
  wIH: number[][];
  wHO: number[][];
}

interface Creature {
  id: number;
  species: Species;
  x: number;
  y: number;
  angle: number;
  speed: number;
  energy: number;
  age: number;
  generation: number;
  offspring: number;
  fitness: number;
  brain: NeuralNet;
  rays: RayHit[];
  trail: { x: number; y: number }[];
}

interface Food {
  x: number;
  y: number;
}

interface PopPoint {
  prey: number;
  predators: number;
  food: number;
}

interface HudStats {
  tick: number;
  preyCount: number;
  predatorCount: number;
  foodCount: number;
  maxPreyGen: number;
  maxPredGen: number;
  history: PopPoint[];
  selected: {
    id: number;
    species: Species;
    generation: number;
    energy: number;
    age: number;
    offspring: number;
    speed: number;
    snapshot: BrainSnapshot;
  } | null;
}

const WORLD_W = 860;
const WORLD_H = 520;
const RAY_COUNT = 5;
const RAY_ANGLES = [-0.85, -0.42, 0, 0.42, 0.85]; // radians
const INPUT_SIZE = RAY_COUNT * 2 + 2; // 5 target rays + 5 threat rays + energy + speed
const HIDDEN_SIZE = 8;
const OUTPUT_SIZE = 2; // [turn, thrust]

const INPUT_LABELS = [
  "R1 Tgt",
  "R2 Tgt",
  "R3 Tgt",
  "R4 Tgt",
  "R5 Tgt",
  "R1 Thr",
  "R2 Thr",
  "R3 Thr",
  "R4 Thr",
  "R5 Thr",
  "Energy",
  "Speed",
];

function randn(): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

class NeuralNet {
  wIH: number[][];
  bH: number[];
  wHO: number[][];
  bO: number[];
  lastInputs: number[];
  lastHidden: number[];
  lastOutputs: number[];

  constructor(cloneFrom?: NeuralNet) {
    if (cloneFrom) {
      this.wIH = cloneFrom.wIH.map((row) => [...row]);
      this.bH = [...cloneFrom.bH];
      this.wHO = cloneFrom.wHO.map((row) => [...row]);
      this.bO = [...cloneFrom.bO];
    } else {
      this.wIH = Array.from({ length: HIDDEN_SIZE }, () =>
        Array.from({ length: INPUT_SIZE }, () => randn() * 0.7)
      );
      this.bH = Array.from({ length: HIDDEN_SIZE }, () => randn() * 0.3);
      this.wHO = Array.from({ length: OUTPUT_SIZE }, () =>
        Array.from({ length: HIDDEN_SIZE }, () => randn() * 0.7)
      );
      this.bO = Array.from({ length: OUTPUT_SIZE }, () => randn() * 0.2);
    }
    this.lastInputs = new Array(INPUT_SIZE).fill(0);
    this.lastHidden = new Array(HIDDEN_SIZE).fill(0);
    this.lastOutputs = new Array(OUTPUT_SIZE).fill(0);
  }

  forward(inputs: number[]): [number, number] {
    this.lastInputs = inputs;
    const hidden = new Array<number>(HIDDEN_SIZE);
    for (let h = 0; h < HIDDEN_SIZE; h++) {
      let sum = this.bH[h];
      const row = this.wIH[h];
      for (let i = 0; i < INPUT_SIZE; i++) {
        sum += row[i] * inputs[i];
      }
      hidden[h] = Math.tanh(sum);
    }
    this.lastHidden = hidden;

    const outputs = new Array<number>(OUTPUT_SIZE);
    for (let o = 0; o < OUTPUT_SIZE; o++) {
      let sum = this.bO[o];
      const row = this.wHO[o];
      for (let h = 0; h < HIDDEN_SIZE; h++) {
        sum += row[h] * hidden[h];
      }
      outputs[o] = Math.tanh(sum);
    }
    this.lastOutputs = outputs;
    return [outputs[0], (outputs[1] + 1) * 0.5]; // turn [-1,1], thrust [0,1]
  }

  mutate(rate: number, strength = 0.35): NeuralNet {
    const child = new NeuralNet(this);
    const tweak = (w: number) => (Math.random() < rate ? w + randn() * strength : w);
    child.wIH = child.wIH.map((r) => r.map(tweak));
    child.bH = child.bH.map(tweak);
    child.wHO = child.wHO.map((r) => r.map(tweak));
    child.bO = child.bO.map(tweak);
    return child;
  }

  snapshot(): BrainSnapshot {
    return {
      inputs: [...this.lastInputs],
      hidden: [...this.lastHidden],
      outputs: [...this.lastOutputs],
      wIH: this.wIH.map((r) => [...r]),
      wHO: this.wHO.map((r) => [...r]),
    };
  }
}

function createCreature(
  id: number,
  species: Species,
  x?: number,
  y?: number,
  brain?: NeuralNet,
  generation = 1
): Creature {
  return {
    id,
    species,
    x: x ?? 40 + Math.random() * (WORLD_W - 80),
    y: y ?? 40 + Math.random() * (WORLD_H - 80),
    angle: Math.random() * Math.PI * 2,
    speed: 1.5,
    energy: species === "prey" ? 100 : 130,
    age: 0,
    generation,
    offspring: 0,
    fitness: 0,
    brain: brain ?? new NeuralNet(),
    rays: [],
    trail: [],
  };
}

function BrainVisualizer({
  snapshot,
  species,
}: {
  snapshot: BrainSnapshot;
  species: Species;
}) {
  const width = 340;
  const height = 250;
  const colX = [62, 185, 290];

  const inputY = (i: number) => 16 + i * ((height - 32) / (INPUT_SIZE - 1));
  const hiddenY = (h: number) => 28 + h * ((height - 56) / (HIDDEN_SIZE - 1));
  const outputY = (o: number) => 85 + o * 80;

  return (
    <svg width="100%" viewBox={`0 0 ${width} ${height}`} className="evo-brain-svg">
      {/* Input -> Hidden weights */}
      {snapshot.wIH.map((row, h) =>
        row.map((w, i) => {
          if (Math.abs(w) < 0.28) return null;
          const strength = Math.min(1, Math.abs(w) / 2.2);
          return (
            <line
              key={`ih-${i}-${h}`}
              x1={colX[0]}
              y1={inputY(i)}
              x2={colX[1]}
              y2={hiddenY(h)}
              stroke={w > 0 ? "#38bdf8" : "#f43f5e"}
              strokeOpacity={0.18 + strength * 0.55}
              strokeWidth={0.6 + strength * 1.4}
            />
          );
        })
      )}

      {/* Hidden -> Output weights */}
      {snapshot.wHO.map((row, o) =>
        row.map((w, h) => {
          const strength = Math.min(1, Math.abs(w) / 2.2);
          return (
            <line
              key={`ho-${h}-${o}`}
              x1={colX[1]}
              y1={hiddenY(h)}
              x2={colX[2]}
              y2={outputY(o)}
              stroke={w > 0 ? "#38bdf8" : "#f43f5e"}
              strokeOpacity={0.22 + strength * 0.65}
              strokeWidth={0.8 + strength * 1.6}
            />
          );
        })
      )}

      {/* Input nodes */}
      {snapshot.inputs.map((val, i) => {
        const active = Math.min(1, Math.abs(val));
        return (
          <g key={`in-${i}`}>
            <text
              x={colX[0] - 10}
              y={inputY(i) + 3}
              textAnchor="end"
              fill="#94a3b8"
              fontSize="8.5"
              fontFamily="ui-monospace, monospace"
            >
              {INPUT_LABELS[i]}
            </text>
            <circle
              cx={colX[0]}
              cy={inputY(i)}
              r={4.5}
              fill={val > 0.05 ? `rgba(52, 211, 153, ${0.25 + active * 0.75})` : "#0f172a"}
              stroke="#64748b"
              strokeWidth="1"
            />
          </g>
        );
      })}

      {/* Hidden nodes */}
      {snapshot.hidden.map((val, h) => {
        const active = Math.min(1, Math.abs(val));
        return (
          <circle
            key={`hid-${h}`}
            cx={colX[1]}
            cy={hiddenY(h)}
            r={6.5}
            fill={
              val >= 0
                ? `rgba(56, 189, 248, ${0.2 + active * 0.8})`
                : `rgba(244, 63, 94, ${0.2 + active * 0.8})`
            }
            stroke="#cbd5e1"
            strokeWidth="1"
          />
        );
      })}

      {/* Output nodes */}
      {["Turn", "Thrust"].map((label, o) => {
        const val = snapshot.outputs[o] ?? 0;
        const active = Math.min(1, Math.abs(val));
        const accent = species === "prey" ? "56, 189, 248" : "251, 113, 133";
        return (
          <g key={`out-${o}`}>
            <circle
              cx={colX[2]}
              cy={outputY(o)}
              r={8}
              fill={`rgba(${accent}, ${0.2 + active * 0.8})`}
              stroke="#f8fafc"
              strokeWidth="1.2"
            />
            <text
              x={colX[2] + 13}
              y={outputY(o) + 3}
              fill="#e2e8f0"
              fontSize="10"
              fontWeight="600"
            >
              {label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function PopulationChart({ history }: { history: PopPoint[] }) {
  const width = 340;
  const height = 105;
  if (history.length < 2) {
    return <div className="evo-chart-empty">Collecting population waves...</div>;
  }

  const maxVal = Math.max(
    30,
    ...history.map((p) => Math.max(p.prey, p.predators * 2))
  );

  const toPath = (getter: (p: PopPoint) => number) =>
    history
      .map((p, idx) => {
        const x = (idx / (history.length - 1)) * width;
        const y = height - 8 - (getter(p) / maxVal) * (height - 16);
        return `${idx === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(" ");

  return (
    <svg width="100%" viewBox={`0 0 ${width} ${height}`} className="evo-chart-svg">
      <path d={toPath((p) => p.prey)} fill="none" stroke="#38bdf8" strokeWidth="2" />
      <path
        d={toPath((p) => p.predators * 2)}
        fill="none"
        stroke="#fb7185"
        strokeWidth="2"
      />
    </svg>
  );
}

export const EvolutionSimulator: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [running, setRunning] = useState(true);
  const [speedMult, setSpeedMult] = useState(1);
  const [mutationRate, setMutationRate] = useState(0.15);
  const [foodRate, setFoodRate] = useState(0.35);
  const [showAllRays, setShowAllRays] = useState(false);
  const [showTrails, setShowTrails] = useState(true);

  const settingsRef = useRef({
    running,
    speedMult,
    mutationRate,
    foodRate,
    showAllRays,
    showTrails,
  });
  settingsRef.current = {
    running,
    speedMult,
    mutationRate,
    foodRate,
    showAllRays,
    showTrails,
  };

  const worldRef = useRef<{
    nextId: number;
    tick: number;
    creatures: Creature[];
    foods: Food[];
    selectedId: number | null;
    bestPreyBrain: NeuralNet;
    bestPredBrain: NeuralNet;
    maxPreyGen: number;
    maxPredGen: number;
    history: PopPoint[];
  } | null>(null);

  const [hud, setHud] = useState<HudStats>({
    tick: 0,
    preyCount: 0,
    predatorCount: 0,
    foodCount: 0,
    maxPreyGen: 1,
    maxPredGen: 1,
    history: [],
    selected: null,
  });

  const initWorld = () => {
    let nextId = 1;
    const creatures: Creature[] = [];
    for (let i = 0; i < 34; i++) {
      creatures.push(createCreature(nextId++, "prey"));
    }
    for (let i = 0; i < 8; i++) {
      creatures.push(createCreature(nextId++, "predator"));
    }
    const foods: Food[] = Array.from({ length: 75 }, () => ({
      x: 20 + Math.random() * (WORLD_W - 40),
      y: 20 + Math.random() * (WORLD_H - 40),
    }));

    worldRef.current = {
      nextId,
      tick: 0,
      creatures,
      foods,
      selectedId: creatures[0].id,
      bestPreyBrain: new NeuralNet(),
      bestPredBrain: new NeuralNet(),
      maxPreyGen: 1,
      maxPredGen: 1,
      history: [{ prey: 34, predators: 8, food: 75 }],
    };
  };

  if (!worldRef.current) {
    initWorld();
  }

  const spawnBatch = (species: Species, count: number) => {
    const world = worldRef.current;
    if (!world) return;
    for (let i = 0; i < count; i++) {
      const template =
        species === "prey" ? world.bestPreyBrain : world.bestPredBrain;
      world.creatures.push(
        createCreature(
          world.nextId++,
          species,
          undefined,
          undefined,
          template.mutate(settingsRef.current.mutationRate),
          species === "prey" ? world.maxPreyGen : world.maxPredGen
        )
      );
    }
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const world = worldRef.current;
    if (!canvas || !world) return;

    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * WORLD_W;
    const y = ((e.clientY - rect.top) / rect.height) * WORLD_H;

    if (e.shiftKey) {
      for (let i = 0; i < 6; i++) {
        world.foods.push({
          x: Math.min(WORLD_W - 10, Math.max(10, x + randn() * 14)),
          y: Math.min(WORLD_H - 10, Math.max(10, y + randn() * 14)),
        });
      }
      return;
    }

    let closest: Creature | null = null;
    let bestDist = 26;
    for (const c of world.creatures) {
      const d = Math.hypot(c.x - x, c.y - y);
      if (d < bestDist) {
        bestDist = d;
        closest = c;
      }
    }
    world.selectedId = closest ? closest.id : null;
  };

  useEffect(() => {
    let rafId = 0;
    let frameCount = 0;

    const stepSimulation = () => {
      const world = worldRef.current;
      if (!world) return;
      const { mutationRate: mutRate, foodRate: fRate } = settingsRef.current;
      world.tick += 1;

      // Spawn food
      if (world.foods.length < 130 && Math.random() < fRate) {
        world.foods.push({
          x: 18 + Math.random() * (WORLD_W - 36),
          y: 18 + Math.random() * (WORLD_H - 36),
        });
      }

      const newborns: Creature[] = [];
      const deadIds = new Set<number>();

      for (const c of world.creatures) {
        if (deadIds.has(c.id)) continue;

        const visionRange = c.species === "prey" ? 135 : 170;
        const fovHalf = 0.22; // angular half-width per ray
        const targetInputs: number[] = [];
        const threatInputs: number[] = [];
        const rays: RayHit[] = [];

        for (let r = 0; r < RAY_COUNT; r++) {
          const rayAngle = c.angle + RAY_ANGLES[r];
          const cosA = Math.cos(rayAngle);
          const sinA = Math.sin(rayAngle);

          let minTarget = visionRange;
          let minThreat = visionRange;

          if (c.species === "prey") {
            // Targets = food
            for (let f = 0; f < world.foods.length; f++) {
              const dx = world.foods[f].x - c.x;
              const dy = world.foods[f].y - c.y;
              const dist = Math.hypot(dx, dy);
              if (dist < minTarget && dist > 0.001) {
                const dot = (dx * cosA + dy * sinA) / dist;
                if (dot > Math.cos(fovHalf)) minTarget = dist;
              }
            }
            // Threats = predators
            for (let o = 0; o < world.creatures.length; o++) {
              const other = world.creatures[o];
              if (other.species !== "predator" || deadIds.has(other.id)) continue;
              const dx = other.x - c.x;
              const dy = other.y - c.y;
              const dist = Math.hypot(dx, dy);
              if (dist < minThreat && dist > 0.001) {
                const dot = (dx * cosA + dy * sinA) / dist;
                if (dot > Math.cos(fovHalf)) minThreat = dist;
              }
            }
          } else {
            // Predator: targets = prey, threats = other predators (spacing)
            for (let o = 0; o < world.creatures.length; o++) {
              const other = world.creatures[o];
              if (other.id === c.id || deadIds.has(other.id)) continue;
              const dx = other.x - c.x;
              const dy = other.y - c.y;
              const dist = Math.hypot(dx, dy);
              if (dist > visionRange || dist < 0.001) continue;
              const dot = (dx * cosA + dy * sinA) / dist;
              if (dot <= Math.cos(fovHalf)) continue;
              if (other.species === "prey" && dist < minTarget) {
                minTarget = dist;
              } else if (other.species === "predator" && dist < minThreat) {
                minThreat = dist;
              }
            }
          }

          const tNorm = minTarget < visionRange ? 1 - minTarget / visionRange : 0;
          const thNorm = minThreat < visionRange ? 1 - minThreat / visionRange : 0;
          targetInputs.push(tNorm);
          threatInputs.push(thNorm);

          const closest = Math.min(minTarget, minThreat);
          const hitType =
            closest >= visionRange
              ? "none"
              : minThreat < minTarget
              ? "threat"
              : "target";
          rays.push({
            angleOffset: RAY_ANGLES[r],
            targetDist: tNorm,
            threatDist: thNorm,
            hitX: c.x + cosA * closest,
            hitY: c.y + sinA * closest,
            hitType,
          });
        }

        c.rays = rays;
        const maxSpeed = c.species === "prey" ? 2.75 : 3.05;
        const inputs = [
          ...targetInputs,
          ...threatInputs,
          Math.min(1, c.energy / 200),
          c.speed / maxSpeed,
        ];

        const [turn, thrust] = c.brain.forward(inputs);
        c.angle += turn * 0.14;
        c.speed = 0.75 + thrust * (maxSpeed - 0.75);
        c.x += Math.cos(c.angle) * c.speed;
        c.y += Math.sin(c.angle) * c.speed;

        // Wrap softly with bounce at borders so creatures learn wall avoidance
        if (c.x < 10) {
          c.x = 10;
          c.angle = Math.PI - c.angle;
        } else if (c.x > WORLD_W - 10) {
          c.x = WORLD_W - 10;
          c.angle = Math.PI - c.angle;
        }
        if (c.y < 10) {
          c.y = 10;
          c.angle = -c.angle;
        } else if (c.y > WORLD_H - 10) {
          c.y = WORLD_H - 10;
          c.angle = -c.angle;
        }

        if (world.tick % 2 === 0) {
          c.trail.push({ x: c.x, y: c.y });
          if (c.trail.length > 14) c.trail.shift();
        }

        c.age += 1;
        c.fitness += 0.1;
        const metabolism = c.species === "prey" ? 0.14 : 0.21;
        c.energy -= metabolism + thrust * 0.09;

        // Feeding
        if (c.species === "prey") {
          for (let f = world.foods.length - 1; f >= 0; f--) {
            if (Math.hypot(world.foods[f].x - c.x, world.foods[f].y - c.y) < 12) {
              world.foods.splice(f, 1);
              c.energy = Math.min(220, c.energy + 42);
              c.fitness += 25;
              break;
            }
          }
        } else {
          for (let o = 0; o < world.creatures.length; o++) {
            const other = world.creatures[o];
            if (other.species !== "prey" || deadIds.has(other.id)) continue;
            if (Math.hypot(other.x - c.x, other.y - c.y) < 13) {
              deadIds.add(other.id);
              c.energy = Math.min(260, c.energy + 85);
              c.fitness += 60;
              break;
            }
          }
        }

        // Reproduction
        const reproThreshold = c.species === "prey" ? 165 : 210;
        const cap = c.species === "prey" ? 85 : 26;
        const currentSpeciesCount = world.creatures.filter(
          (x) => x.species === c.species && !deadIds.has(x.id)
        ).length;

        if (c.energy >= reproThreshold && currentSpeciesCount + newborns.length < cap) {
          c.energy *= 0.52;
          c.offspring += 1;
          const nextGen = c.generation + 1;
          const child = createCreature(
            world.nextId++,
            c.species,
            c.x + randn() * 8,
            c.y + randn() * 8,
            c.brain.mutate(mutRate),
            nextGen
          );
          child.energy = c.energy;
          newborns.push(child);

          if (c.species === "prey") {
            world.bestPreyBrain = new NeuralNet(c.brain);
            if (nextGen > world.maxPreyGen) world.maxPreyGen = nextGen;
          } else {
            world.bestPredBrain = new NeuralNet(c.brain);
            if (nextGen > world.maxPredGen) world.maxPredGen = nextGen;
          }
        }

        if (c.energy <= 0) {
          deadIds.add(c.id);
        }
      }

      world.creatures = world.creatures
        .filter((c) => !deadIds.has(c.id))
        .concat(newborns);

      // Keep both species alive via Hall-of-Fame re-seeding
      const preyCount = world.creatures.filter((c) => c.species === "prey").length;
      const predCount = world.creatures.length - preyCount;

      if (preyCount < 10) {
        for (let i = 0; i < 6; i++) {
          world.creatures.push(
            createCreature(
              world.nextId++,
              "prey",
              undefined,
              undefined,
              world.bestPreyBrain.mutate(mutRate * 1.4),
              world.maxPreyGen
            )
          );
        }
      }
      if (predCount < 3) {
        for (let i = 0; i < 3; i++) {
          world.creatures.push(
            createCreature(
              world.nextId++,
              "predator",
              undefined,
              undefined,
              world.bestPredBrain.mutate(mutRate * 1.4),
              world.maxPredGen
            )
          );
        }
      }

      // Record history every 25 ticks
      if (world.tick % 25 === 0) {
        const p = world.creatures.filter((c) => c.species === "prey").length;
        world.history.push({
          prey: p,
          predators: world.creatures.length - p,
          food: world.foods.length,
        });
        if (world.history.length > 90) world.history.shift();
      }
    };

    const drawWorld = () => {
      const canvas = canvasRef.current;
      const world = worldRef.current;
      if (!canvas || !world) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      // Background + subtle grid
      ctx.fillStyle = "#050914";
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);

      ctx.strokeStyle = "rgba(30, 41, 59, 0.45)";
      ctx.lineWidth = 1;
      for (let gx = 40; gx < WORLD_W; gx += 40) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, WORLD_H);
        ctx.stroke();
      }
      for (let gy = 40; gy < WORLD_H; gy += 40) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(WORLD_W, gy);
        ctx.stroke();
      }

      // Food pellets
      for (const f of world.foods) {
        ctx.fillStyle = "#34d399";
        ctx.beginPath();
        ctx.arc(f.x, f.y, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Creatures
      const { showAllRays: allRays, showTrails: trails } = settingsRef.current;
      for (const c of world.creatures) {
        const isSelected = c.id === world.selectedId;

        // Motion trail
        if (trails && c.trail.length > 1) {
          ctx.beginPath();
          ctx.moveTo(c.trail[0].x, c.trail[0].y);
          for (let i = 1; i < c.trail.length; i++) {
            ctx.lineTo(c.trail[i].x, c.trail[i].y);
          }
          ctx.strokeStyle =
            c.species === "prey"
              ? "rgba(56, 189, 248, 0.22)"
              : "rgba(251, 113, 133, 0.25)";
          ctx.lineWidth = isSelected ? 2 : 1.2;
          ctx.stroke();
        }

        // Vision rays
        if (isSelected || allRays) {
          for (const ray of c.rays) {
            ctx.beginPath();
            ctx.moveTo(c.x, c.y);
            ctx.lineTo(ray.hitX, ray.hitY);
            if (ray.hitType === "target") {
              ctx.strokeStyle = "rgba(52, 211, 153, 0.65)";
            } else if (ray.hitType === "threat") {
              ctx.strokeStyle = "rgba(244, 63, 94, 0.7)";
            } else {
              ctx.strokeStyle = isSelected
                ? "rgba(148, 163, 184, 0.24)"
                : "rgba(148, 163, 184, 0.08)";
            }
            ctx.lineWidth = isSelected ? 1.2 : 0.7;
            ctx.stroke();
          }
        }

        // Selection ring
        if (isSelected) {
          ctx.beginPath();
          ctx.arc(c.x, c.y, 14, 0, Math.PI * 2);
          ctx.strokeStyle = "#f8fafc";
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }

        // Body triangle
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(c.angle);

        const size = c.species === "prey" ? 7.5 : 10;
        ctx.beginPath();
        ctx.moveTo(size, 0);
        ctx.lineTo(-size * 0.75, size * 0.62);
        ctx.lineTo(-size * 0.35, 0);
        ctx.lineTo(-size * 0.75, -size * 0.62);
        ctx.closePath();

        ctx.fillStyle = c.species === "prey" ? "#38bdf8" : "#fb7185";
        ctx.fill();
        ctx.strokeStyle = "#0f172a";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
    };

    const loop = () => {
      if (settingsRef.current.running) {
        const steps = settingsRef.current.speedMult;
        for (let s = 0; s < steps; s++) {
          stepSimulation();
        }
      }
      drawWorld();

      frameCount += 1;
      if (frameCount % 6 === 0 && worldRef.current) {
        const w = worldRef.current;
        const preyCount = w.creatures.filter((c) => c.species === "prey").length;
        const selected = w.creatures.find((c) => c.id === w.selectedId) || null;
        setHud({
          tick: w.tick,
          preyCount,
          predatorCount: w.creatures.length - preyCount,
          foodCount: w.foods.length,
          maxPreyGen: w.maxPreyGen,
          maxPredGen: w.maxPredGen,
          history: [...w.history],
          selected: selected
            ? {
                id: selected.id,
                species: selected.species,
                generation: selected.generation,
                energy: Math.round(selected.energy),
                age: Math.round(selected.age / 60),
                offspring: selected.offspring,
                speed: Number(selected.speed.toFixed(2)),
                snapshot: selected.brain.snapshot(),
              }
            : null,
        });
      }

      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, []);

  return (
    <div className="evo-container">
      <div className="evo-header">
        <span className="eyebrow">NEUROEVOLUTION · RAY-CAST VISION · REAL-TIME CANVAS</span>
        <h2>Neural Ecosystem Evolution Simulator</h2>
        <p className="subtitle">
          Autonomous prey and predators evolve steering &amp; hunting strategies from scratch—no
          hardcoded AI. Click any creature to inspect its live neural network, or Shift+Click to
          drop food.
        </p>
      </div>

      {/* Top Controls */}
      <div className="card evo-toolbar">
        <div className="evo-btn-group">
          <button
            type="button"
            className="btn-primary"
            onClick={() => setRunning((r) => !r)}
          >
            {running ? "Pause" : "Resume"}
          </button>

          {[1, 2, 5, 10].map((mult) => (
            <button
              key={mult}
              type="button"
              className={`tab-btn ${speedMult === mult ? "active" : ""}`}
              onClick={() => setSpeedMult(mult)}
            >
              {mult}×
            </button>
          ))}
        </div>

        <div className="evo-sliders">
          <label className="evo-slider-label">
            <span>Mutation: {Math.round(mutationRate * 100)}%</span>
            <input
              type="range"
              min={0.02}
              max={0.4}
              step={0.02}
              value={mutationRate}
              onChange={(e) => setMutationRate(Number(e.target.value))}
            />
          </label>

          <label className="evo-slider-label">
            <span>Food Rate: {Math.round(foodRate * 100)}%</span>
            <input
              type="range"
              min={0.05}
              max={0.85}
              step={0.05}
              value={foodRate}
              onChange={(e) => setFoodRate(Number(e.target.value))}
            />
          </label>
        </div>

        <div className="evo-btn-group">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={showAllRays}
              onChange={(e) => setShowAllRays(e.target.checked)}
            />
            <span>All Rays</span>
          </label>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={showTrails}
              onChange={(e) => setShowTrails(e.target.checked)}
            />
            <span>Trails</span>
          </label>
          <button type="button" className="tab-btn" onClick={() => spawnBatch("prey", 8)}>
            +8 Prey
          </button>
          <button type="button" className="tab-btn" onClick={() => spawnBatch("predator", 3)}>
            +3 Predators
          </button>
          <button type="button" className="ghost-btn" onClick={initWorld}>
            Reset World
          </button>
        </div>
      </div>

      {/* Main Layout */}
      <div className="evo-grid">
        {/* Simulation Canvas */}
        <div className="card evo-canvas-card">
          <div className="evo-metrics-strip">
            <span className="stat-chip">
              Tick: <strong>{hud.tick}</strong>
            </span>
            <span className="stat-chip evo-chip-prey">
              Prey: <strong>{hud.preyCount}</strong> (Gen {hud.maxPreyGen})
            </span>
            <span className="stat-chip evo-chip-pred">
              Predators: <strong>{hud.predatorCount}</strong> (Gen {hud.maxPredGen})
            </span>
            <span className="stat-chip evo-chip-food">
              Food: <strong>{hud.foodCount}</strong>
            </span>
          </div>

          <canvas
            ref={canvasRef}
            width={WORLD_W}
            height={WORLD_H}
            onClick={handleCanvasClick}
            className="evo-canvas"
          />
        </div>

        {/* Right Side: Population Waves + Brain Inspector */}
        <div className="evo-side-col">
          <div className="card">
            <div className="card-header">
              <h3>Population Waves</h3>
              <div className="evo-mini-legend">
                <span className="evo-dot-prey">Prey</span>
                <span className="evo-dot-pred">Predators (×2)</span>
              </div>
            </div>
            <PopulationChart history={hud.history} />
          </div>

          <div className="card">
            <div className="card-header">
              <h3>Live Brain Inspector</h3>
              {hud.selected && (
                <span
                  className={`evo-species-pill ${
                    hud.selected.species === "prey" ? "pill-prey" : "pill-pred"
                  }`}
                >
                  {hud.selected.species.toUpperCase()} #{hud.selected.id} · Gen{" "}
                  {hud.selected.generation}
                </span>
              )}
            </div>

            {hud.selected ? (
              <>
                <div className="evo-creature-stats">
                  <span>Energy: <strong>{hud.selected.energy}</strong></span>
                  <span>Age: <strong>{hud.selected.age}s</strong></span>
                  <span>Offspring: <strong>{hud.selected.offspring}</strong></span>
                  <span>Speed: <strong>{hud.selected.speed}</strong></span>
                </div>
                <BrainVisualizer
                  snapshot={hud.selected.snapshot}
                  species={hud.selected.species}
                />
                <p className="evo-brain-hint">
                  Cyan edges = excitatory weights · Rose edges = inhibitory weights.
                </p>
              </>
            ) : (
              <div className="empty-state">
                Click any creature in the arena to inspect its live neural network activations.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};