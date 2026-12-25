import React, { useEffect, useMemo, useRef, useState } from "react";

type NodeKind =
  | "client"
  | "lb"
  | "api"
  | "cache"
  | "queue"
  | "worker"
  | "db_primary"
  | "db_replica";

interface ArchNode {
  id: string;
  kind: NodeKind;
  label: string;
  x: number;
  y: number;
  instances: number;
  capacityPerInstance: number; // RPS
  baseLatencyMs: number;
  cacheHitRate?: number; // 0..1 for cache nodes
  alive: boolean;
}

interface ArchEdge {
  id: string;
  from: string;
  to: string;
}

interface NodeMetrics {
  incomingRps: number;
  outgoingRps: number;
  droppedRps: number;
  cacheHitsRps: number;
  utilization: number; // 0..inf
  latencyMs: number;
  queueDepth: number;
  status: "healthy" | "degraded" | "overloaded" | "down";
}

interface SimSnapshot {
  nodeMetrics: Record<string, NodeMetrics>;
  totalIncomingRps: number;
  servedRps: number;
  droppedRps: number;
  p95LatencyMs: number;
  errorRatePct: number;
  bottleneck: string | null;
}

interface Packet {
  id: number;
  edgeId: string;
  t: number; // 0..1
  speed: number;
  color: string;
}

const CANVAS_W = 860;
const CANVAS_H = 490;
const NODE_W = 148;
const NODE_H = 68;

const NODE_CATALOG: Record<
  Exclude<NodeKind, "client">,
  {
    label: string;
    short: string;
    color: string;
    capacityPerInstance: number;
    baseLatencyMs: number;
    defaultInstances: number;
    cacheHitRate?: number;
  }
> = {
  lb: {
    label: "Load Balancer",
    short: "LB",
    color: "#38bdf8",
    capacityPerInstance: 12000,
    baseLatencyMs: 3,
    defaultInstances: 1,
  },
  api: {
    label: "API Server",
    short: "API",
    color: "#818cf8",
    capacityPerInstance: 900,
    baseLatencyMs: 18,
    defaultInstances: 2,
  },
  cache: {
    label: "Redis Cache",
    short: "CACHE",
    color: "#f43f5e",
    capacityPerInstance: 15000,
    baseLatencyMs: 2,
    defaultInstances: 1,
    cacheHitRate: 0.78,
  },
  queue: {
    label: "Message Queue",
    short: "QUEUE",
    color: "#f59e0b",
    capacityPerInstance: 8000,
    baseLatencyMs: 6,
    defaultInstances: 1,
  },
  worker: {
    label: "Worker Pool",
    short: "WORK",
    color: "#a78bfa",
    capacityPerInstance: 750,
    baseLatencyMs: 24,
    defaultInstances: 2,
  },
  db_primary: {
    label: "Primary DB",
    short: "DB-W",
    color: "#10b981",
    capacityPerInstance: 650,
    baseLatencyMs: 28,
    defaultInstances: 1,
  },
  db_replica: {
    label: "Read Replica",
    short: "DB-R",
    color: "#2dd4bf",
    capacityPerInstance: 850,
    baseLatencyMs: 22,
    defaultInstances: 1,
  },
};

function getPreset(name: "monolith" | "cached" | "async"): {
  nodes: ArchNode[];
  edges: ArchEdge[];
  defaultRps: number;
} {
  if (name === "monolith") {
    return {
      defaultRps: 1800,
      nodes: [
        {
          id: "client",
          kind: "client",
          label: "Users / Traffic",
          x: 34,
          y: 205,
          instances: 1,
          capacityPerInstance: 100000,
          baseLatencyMs: 0,
          alive: true,
        },
        {
          id: "api-1",
          kind: "api",
          label: "API Server",
          x: 320,
          y: 205,
          instances: 2,
          capacityPerInstance: 900,
          baseLatencyMs: 18,
          alive: true,
        },
        {
          id: "db-1",
          kind: "db_primary",
          label: "Primary DB",
          x: 620,
          y: 205,
          instances: 1,
          capacityPerInstance: 650,
          baseLatencyMs: 28,
          alive: true,
        },
      ],
      edges: [
        { id: "e-1", from: "client", to: "api-1" },
        { id: "e-2", from: "api-1", to: "db-1" },
      ],
    };
  }

  if (name === "async") {
    return {
      defaultRps: 3200,
      nodes: [
        {
          id: "client",
          kind: "client",
          label: "Users / Traffic",
          x: 24,
          y: 205,
          instances: 1,
          capacityPerInstance: 100000,
          baseLatencyMs: 0,
          alive: true,
        },
        {
          id: "lb-1",
          kind: "lb",
          label: "Load Balancer",
          x: 205,
          y: 205,
          instances: 1,
          capacityPerInstance: 12000,
          baseLatencyMs: 3,
          alive: true,
        },
        {
          id: "api-1",
          kind: "api",
          label: "API Server",
          x: 390,
          y: 105,
          instances: 4,
          capacityPerInstance: 900,
          baseLatencyMs: 16,
          alive: true,
        },
        {
          id: "queue-1",
          kind: "queue",
          label: "Kafka Queue",
          x: 390,
          y: 300,
          instances: 1,
          capacityPerInstance: 8000,
          baseLatencyMs: 5,
          alive: true,
        },
        {
          id: "worker-1",
          kind: "worker",
          label: "Worker Pool",
          x: 615,
          y: 300,
          instances: 3,
          capacityPerInstance: 750,
          baseLatencyMs: 22,
          alive: true,
        },
        {
          id: "db-1",
          kind: "db_primary",
          label: "Primary DB",
          x: 615,
          y: 105,
          instances: 2,
          capacityPerInstance: 750,
          baseLatencyMs: 26,
          alive: true,
        },
      ],
      edges: [
        { id: "e-1", from: "client", to: "lb-1" },
        { id: "e-2", from: "lb-1", to: "api-1" },
        { id: "e-3", from: "api-1", to: "queue-1" },
        { id: "e-4", from: "queue-1", to: "worker-1" },
        { id: "e-5", from: "worker-1", to: "db-1" },
      ],
    };
  }

  // "cached"
  return {
    defaultRps: 3600,
    nodes: [
      {
        id: "client",
        kind: "client",
        label: "Users / Traffic",
        x: 24,
        y: 205,
        instances: 1,
        capacityPerInstance: 100000,
        baseLatencyMs: 0,
        alive: true,
      },
      {
        id: "lb-1",
        kind: "lb",
        label: "Load Balancer",
        x: 200,
        y: 205,
        instances: 1,
        capacityPerInstance: 12000,
        baseLatencyMs: 3,
        alive: true,
      },
      {
        id: "api-1",
        kind: "api",
        label: "API Servers",
        x: 380,
        y: 205,
        instances: 5,
        capacityPerInstance: 900,
        baseLatencyMs: 18,
        alive: true,
      },
      {
        id: "cache-1",
        kind: "cache",
        label: "Redis Cache",
        x: 560,
        y: 75,
        instances: 1,
        capacityPerInstance: 15000,
        baseLatencyMs: 2,
        cacheHitRate: 0.8,
        alive: true,
      },
      {
        id: "db-r1",
        kind: "db_replica",
        label: "Read Replica",
        x: 685,
        y: 205,
        instances: 2,
        capacityPerInstance: 850,
        baseLatencyMs: 22,
        alive: true,
      },
      {
        id: "db-1",
        kind: "db_primary",
        label: "Primary DB",
        x: 560,
        y: 350,
        instances: 2,
        capacityPerInstance: 650,
        baseLatencyMs: 28,
        alive: true,
      },
    ],
    edges: [
      { id: "e-1", from: "client", to: "lb-1" },
      { id: "e-2", from: "lb-1", to: "api-1" },
      { id: "e-3", from: "api-1", to: "cache-1" },
      { id: "e-4", from: "cache-1", to: "db-r1" },
      { id: "e-5", from: "api-1", to: "db-1" },
    ],
  };
}

function evaluateArchitecture(
  nodes: ArchNode[],
  edges: ArchEdge[],
  targetRps: number,
  readRatio: number,
  prevQueues: Record<string, number>
): { snapshot: SimSnapshot; nextQueues: Record<string, number> } {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const outEdges = new Map<string, ArchEdge[]>();
  for (const e of edges) {
    const list = outEdges.get(e.from) || [];
    list.push(e);
    outEdges.set(e.from, list);
  }

  const incomingRead: Record<string, number> = {};
  const incomingWrite: Record<string, number> = {};
  for (const n of nodes) {
    incomingRead[n.id] = 0;
    incomingWrite[n.id] = 0;
  }

  const clientNode = nodes.find((n) => n.kind === "client");
  if (clientNode) {
    incomingRead[clientNode.id] = targetRps * readRatio;
    incomingWrite[clientNode.id] = targetRps * (1 - readRatio);
  }

  // Topological-ish BFS propagation (bounded depth to guard against user-drawn cycles)
  const queueIds: string[] = clientNode ? [clientNode.id] : [];
  const visits: Record<string, number> = {};
  const nodeMetrics: Record<string, NodeMetrics> = {};
  const nextQueues: Record<string, number> = { ...prevQueues };

  // Compute metrics in multiple passes so multi-parent merges settle cleanly
  const orderedIds: string[] = [];
  const seen = new Set<string>();
  while (queueIds.length > 0) {
    const curr = queueIds.shift()!;
    if (seen.has(curr)) continue;
    seen.add(curr);
    orderedIds.push(curr);
    for (const e of outEdges.get(curr) || []) {
      if (!seen.has(e.to)) queueIds.push(e.to);
    }
  }
  for (const n of nodes) {
    if (!seen.has(n.id)) orderedIds.push(n.id);
  }

  for (const id of orderedIds) {
    const node = nodeMap.get(id);
    if (!node) continue;
    visits[id] = (visits[id] || 0) + 1;

    const inR = incomingRead[id] || 0;
    const inW = incomingWrite[id] || 0;
    const totalIn = inR + inW;
    const totalCap = node.instances * node.capacityPerInstance;

    if (!node.alive) {
      nodeMetrics[id] = {
        incomingRps: totalIn,
        outgoingRps: 0,
        droppedRps: totalIn,
        cacheHitsRps: 0,
        utilization: 0,
        latencyMs: 0,
        queueDepth: 0,
        status: "down",
      };
      continue;
    }

    let dropped = 0;
    let cacheHits = 0;
    let forwardR = inR;
    let forwardW = inW;
    let queueDepth = nextQueues[id] || 0;

    if (node.kind === "cache") {
      const hitRate = node.cacheHitRate ?? 0.75;
      cacheHits = inR * hitRate;
      forwardR = inR - cacheHits;
    }

    if (node.kind === "queue") {
      // Queue buffers spikes and drains at downstream capacity
      const downstream = (outEdges.get(id) || [])
        .map((e) => nodeMap.get(e.to))
        .filter((d): d is ArchNode => Boolean(d && d.alive));
      const downCap =
        downstream.reduce((acc, d) => acc + d.instances * d.capacityPerInstance, 0) ||
        totalCap;
      const drainRate = Math.min(totalCap, downCap);
      const maxBuffer = 15000;
      const netDelta = (totalIn - drainRate) * 0.25; // per tick scale
      queueDepth = Math.max(0, queueDepth + netDelta);
      if (queueDepth > maxBuffer) {
        dropped = queueDepth - maxBuffer;
        queueDepth = maxBuffer;
      }
      nextQueues[id] = queueDepth;
      const effectiveOut = Math.min(totalIn + queueDepth * 0.4, drainRate);
      const ratio = totalIn > 0 ? effectiveOut / totalIn : 0;
      forwardR = inR * Math.min(1, ratio);
      forwardW = inW * Math.min(1, ratio);
    } else if (totalIn > totalCap && node.kind !== "client") {
      dropped = totalIn - totalCap;
      const passRatio = totalCap / totalIn;
      forwardR *= passRatio;
      forwardW *= passRatio;
    }

    const util = node.kind === "client" ? 0 : totalCap > 0 ? totalIn / totalCap : 99;
    let latencyMs = node.baseLatencyMs;
    if (node.kind === "queue") {
      latencyMs += Math.min(1800, (queueDepth / Math.max(1, totalCap)) * 450);
    } else if (node.kind !== "client") {
      // M/M/1-style latency curve
      const clampedRho = Math.min(0.96, util);
      latencyMs =
        util >= 1
          ? node.baseLatencyMs * 12 + (util - 1) * 350
          : node.baseLatencyMs / (1 - clampedRho * 0.85);
    }

    const status: NodeMetrics["status"] =
      util >= 0.95 || dropped > 5 || queueDepth > 3000
        ? "overloaded"
        : util >= 0.72 || queueDepth > 600
        ? "degraded"
        : "healthy";

    nodeMetrics[id] = {
      incomingRps: totalIn,
      outgoingRps: forwardR + forwardW,
      droppedRps: dropped,
      cacheHitsRps: cacheHits,
      utilization: util,
      latencyMs,
      queueDepth,
      status,
    };

    // Route traffic to downstream edges
    const children = (outEdges.get(id) || [])
      .map((e) => nodeMap.get(e.to))
      .filter((n): n is ArchNode => Boolean(n));

    if (children.length === 0) continue;

    // Smart routing: if node has both cache/replica AND primary DB as direct children,
    // send reads to cache/replicas and writes to primary DB!
    const readTargets = children.filter(
      (c) => c.kind === "cache" || c.kind === "db_replica"
    );
    const writeTargets = children.filter(
      (c) => c.kind === "db_primary" || c.kind === "queue"
    );

    if (readTargets.length > 0 && writeTargets.length > 0) {
      for (const rt of readTargets) {
        incomingRead[rt.id] = (incomingRead[rt.id] || 0) + forwardR / readTargets.length;
      }
      for (const wt of writeTargets) {
        incomingWrite[wt.id] = (incomingWrite[wt.id] || 0) + forwardW / writeTargets.length;
      }
    } else {
      const shareR = forwardR / children.length;
      const shareW = forwardW / children.length;
      for (const child of children) {
        incomingRead[child.id] = (incomingRead[child.id] || 0) + shareR;
        incomingWrite[child.id] = (incomingWrite[child.id] || 0) + shareW;
      }
    }
  }

  let totalDropped = 0;
  let totalLatency = 0;
  let worstNode: { label: string; reason: string; severity: number } | null = null;

  for (const n of nodes) {
    if (n.kind === "client") continue;
    const m = nodeMetrics[n.id];
    if (!m) continue;
    totalDropped += m.droppedRps;
    if (m.incomingRps > 0) {
      totalLatency += m.latencyMs * (m.incomingRps / Math.max(1, targetRps));
    }

    if (!n.alive && m.incomingRps > 0) {
      const sev = 1000 + m.incomingRps;
      if (!worstNode || sev > worstNode.severity) {
        worstNode = {
          label: n.label,
          reason: `${n.label} is DOWN — dropping ${Math.round(m.incomingRps)} RPS.`,
          severity: sev,
        };
      }
    } else if (m.utilization >= 0.95) {
      const sev = m.utilization * 100;
      if (!worstNode || sev > worstNode.severity) {
        const hint =
          n.kind === "db_primary"
            ? "Add a Redis Cache, Read Replica, or scale instances."
            : n.kind === "api"
            ? "Scale API Server instances or add a Load Balancer."
            : "Increase instances or place a Message Queue upstream.";
        worstNode = {
          label: n.label,
          reason: `${n.label} is saturated (${Math.round(m.utilization * 100)}% load). ${hint}`,
          severity: sev,
        };
      }
    } else if (m.queueDepth > 1200) {
      const sev = 85;
      if (!worstNode || sev > worstNode.severity) {
        worstNode = {
          label: n.label,
          reason: `${n.label} backlog growing (${Math.round(m.queueDepth)} queued) — scale downstream workers.`,
          severity: sev,
        };
      }
    }
  }

  const servedRps = Math.max(0, targetRps - totalDropped);
  const errorRatePct = targetRps > 0 ? Math.min(100, (totalDropped / targetRps) * 100) : 0;

  return {
    nextQueues,
    snapshot: {
      nodeMetrics,
      totalIncomingRps: targetRps,
      servedRps,
      droppedRps: Math.min(targetRps, totalDropped),
      p95LatencyMs: Math.round(totalLatency * 1.45),
      errorRatePct: Number(errorRatePct.toFixed(1)),
      bottleneck: worstNode ? worstNode.reason : null,
    },
  };
}

export const SystemDesignSimulator: React.FC = () => {
  const initial = useMemo(() => getPreset("cached"), []);
  const [nodes, setNodes] = useState<ArchNode[]>(initial.nodes);
  const [edges, setEdges] = useState<ArchEdge[]>(initial.edges);
  const [baseRps, setBaseRps] = useState(initial.defaultRps);
  const [readRatio, setReadRatio] = useState(0.8);
  const [spikeActive, setSpikeActive] = useState(false);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>("api-1");
  const [connectFromId, setConnectFromId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const dragOffsetRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const svgRef = useRef<SVGSVGElement | null>(null);

  const queuesRef = useRef<Record<string, number>>({});
  const [sim, setSim] = useState<SimSnapshot>(() =>
    evaluateArchitecture(initial.nodes, initial.edges, initial.defaultRps, 0.8, {}).snapshot
  );
  const [packets, setPackets] = useState<Packet[]>([]);
  const packetIdRef = useRef(1);

  const effectiveRps = spikeActive ? Math.min(12000, baseRps * 3) : baseRps;

  // Keep latest state in refs for smooth animation loop
  const stateRef = useRef({ nodes, edges, effectiveRps, readRatio, sim });
  stateRef.current = { nodes, edges, effectiveRps, readRatio, sim };

  // Simulation math tick (5Hz)
  useEffect(() => {
    const timer = window.setInterval(() => {
      const { nodes: curNodes, edges: curEdges, effectiveRps: rps, readRatio: rr } =
        stateRef.current;
      const { snapshot, nextQueues } = evaluateArchitecture(
        curNodes,
        curEdges,
        rps,
        rr,
        queuesRef.current
      );
      queuesRef.current = nextQueues;
      setSim(snapshot);
    }, 200);
    return () => window.clearInterval(timer);
  }, []);

  // Animated packets loop (30fps)
  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();

    const animate = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      const { edges: curEdges, sim: curSim } = stateRef.current;
      setPackets((prev) => {
        const next: Packet[] = [];
        for (const p of prev) {
          const nt = p.t + p.speed * dt;
          if (nt < 1) next.push({ ...p, t: nt });
        }

        // Spawn new packets proportional to active edge traffic
        for (const e of curEdges) {
          const srcM = curSim.nodeMetrics[e.from];
          const dstM = curSim.nodeMetrics[e.to];
          if (!srcM || srcM.outgoingRps <= 5) continue;
          const spawnProb = Math.min(0.45, (srcM.outgoingRps / 3500) * 0.35);
          if (Math.random() < spawnProb && next.length < 110) {
            let color = "#38bdf8";
            if (dstM?.status === "down" || dstM?.status === "overloaded") {
              color = "#f43f5e";
            } else if (dstM?.status === "degraded") {
              color = "#fbbf24";
            } else if (srcM.cacheHitsRps > 0) {
              color = "#34d399";
            }
            next.push({
              id: packetIdRef.current++,
              edgeId: e.id,
              t: 0,
              speed: 0.55 + Math.random() * 0.45,
              color,
            });
          }
        }
        return next;
      });

      rafId = requestAnimationFrame(animate);
    };

    rafId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const loadPreset = (presetName: "monolith" | "cached" | "async") => {
    const p = getPreset(presetName);
    queuesRef.current = {};
    setNodes(p.nodes);
    setEdges(p.edges);
    setBaseRps(p.defaultRps);
    setSpikeActive(false);
    setConnectFromId(null);
    setSelectedNodeId(p.nodes[1]?.id ?? null);
  };

  const triggerSpike = () => {
    if (spikeActive) return;
    setSpikeActive(true);
    window.setTimeout(() => setSpikeActive(false), 8000);
  };

  const addNode = (kind: Exclude<NodeKind, "client">) => {
    const spec = NODE_CATALOG[kind];
    const id = `${kind}-${Date.now().toString().slice(-4)}`;
    const newNode: ArchNode = {
      id,
      kind,
      label: spec.label,
      x: 180 + Math.round(Math.random() * 440),
      y: 70 + Math.round(Math.random() * 310),
      instances: spec.defaultInstances,
      capacityPerInstance: spec.capacityPerInstance,
      baseLatencyMs: spec.baseLatencyMs,
      cacheHitRate: spec.cacheHitRate,
      alive: true,
    };
    setNodes((prev) => [...prev, newNode]);
    setSelectedNodeId(id);
  };

  const deleteNode = (id: string) => {
    if (id === "client") return;
    setNodes((prev) => prev.filter((n) => n.id !== id));
    setEdges((prev) => prev.filter((e) => e.from !== id && e.to !== id));
    if (selectedNodeId === id) setSelectedNodeId(null);
    if (connectFromId === id) setConnectFromId(null);
  };

  const updateSelectedNode = (patch: Partial<ArchNode>) => {
    if (!selectedNodeId) return;
    setNodes((prev) =>
      prev.map((n) => (n.id === selectedNodeId ? { ...n, ...patch } : n))
    );
  };

  const handleNodeMouseDown = (
    e: React.MouseEvent<SVGGElement>,
    node: ArchNode
  ) => {
    e.stopPropagation();

    // If we are in Connect mode, create an edge
    if (connectFromId) {
      if (connectFromId !== node.id) {
        const exists = edges.some(
          (ed) => ed.from === connectFromId && ed.to === node.id
        );
        if (!exists) {
          setEdges((prev) => [
            ...prev,
            { id: `e-${Date.now()}`, from: connectFromId, to: node.id },
          ]);
        }
      }
      setConnectFromId(null);
      setSelectedNodeId(node.id);
      return;
    }

    setSelectedNodeId(node.id);
    if (!svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * CANVAS_W;
    const my = ((e.clientY - rect.top) / rect.height) * CANVAS_H;
    dragOffsetRef.current = { dx: mx - node.x, dy: my - node.y };
    setDraggingId(node.id);
  };

  const handleSvgMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!draggingId || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * CANVAS_W;
    const my = ((e.clientY - rect.top) / rect.height) * CANVAS_H;
    const nx = Math.max(10, Math.min(CANVAS_W - NODE_W - 10, mx - dragOffsetRef.current.dx));
    const ny = Math.max(10, Math.min(CANVAS_H - NODE_H - 10, my - dragOffsetRef.current.dy));

    setNodes((prev) =>
      prev.map((n) => (n.id === draggingId ? { ...n, x: nx, y: ny } : n))
    );
  };

  const handleSvgMouseUp = () => {
    setDraggingId(null);
  };

  const selectedNode = nodes.find((n) => n.id === selectedNodeId) || null;
  const selectedMetrics = selectedNode ? sim.nodeMetrics[selectedNode.id] : null;
  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const getEdgePath = (from: ArchNode, to: ArchNode) => {
    const x1 = from.x + NODE_W;
    const y1 = from.y + NODE_H / 2;
    const x2 = to.x;
    const y2 = to.y + NODE_H / 2;
    const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
    return {
      x1,
      y1,
      cx1: x1 + dx,
      cy1: y1,
      cx2: x2 - dx,
      cy2: y2,
      x2,
      y2,
      d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
    };
  };

  const evalBezier = (
    p: ReturnType<typeof getEdgePath>,
    t: number
  ): { x: number; y: number } => {
    const mt = 1 - t;
    const x =
      mt * mt * mt * p.x1 +
      3 * mt * mt * t * p.cx1 +
      3 * mt * t * t * p.cx2 +
      t * t * t * p.x2;
    const y =
      mt * mt * mt * p.y1 +
      3 * mt * mt * t * p.cy1 +
      3 * mt * t * t * p.cy2 +
      t * t * t * p.y2;
    return { x, y };
  };

  return (
    <div className="sys-container">
      <div className="sys-header">
        <span className="eyebrow">SYSTEM DESIGN · QUEUEING THEORY · CHAOS ENGINEERING</span>
        <h2>Interactive System Design Traffic Simulator</h2>
        <p className="subtitle">
          Drag components, wire traffic paths, scale replicas, and inject traffic spikes to spot
          bottlenecks before they hit production.
        </p>
      </div>

      {/* Presets & Traffic Controls */}
      <div className="card sys-toolbar">
        <div className="sys-group">
          <span className="sys-group-label">Presets:</span>
          <button type="button" className="tab-btn" onClick={() => loadPreset("monolith")}>
            Monolith Bottleneck
          </button>
          <button type="button" className="tab-btn" onClick={() => loadPreset("cached")}>
            Cached Web Scale
          </button>
          <button type="button" className="tab-btn" onClick={() => loadPreset("async")}>
            Event-Driven Queue
          </button>
        </div>

        <div className="sys-sliders">
          <label className="sys-slider">
            <span>
              Traffic: <strong>{effectiveRps.toLocaleString()} RPS</strong>
            </span>
            <input
              type="range"
              min={200}
              max={8000}
              step={100}
              value={baseRps}
              onChange={(e) => setBaseRps(Number(e.target.value))}
            />
          </label>

          <label className="sys-slider">
            <span>
              Reads / Writes: <strong>{Math.round(readRatio * 100)}% / {Math.round((1 - readRatio) * 100)}%</strong>
            </span>
            <input
              type="range"
              min={0.1}
              max={0.95}
              step={0.05}
              value={readRatio}
              onChange={(e) => setReadRatio(Number(e.target.value))}
            />
          </label>
        </div>

        <button
          type="button"
          className={`sys-spike-btn ${spikeActive ? "active" : ""}`}
          onClick={triggerSpike}
        >
          {spikeActive ? "3× Spike Active (8s)..." : "Trigger 3× Spike"}
        </button>
      </div>

      {/* Component Palette */}
      <div className="sys-palette">
        <span className="sys-group-label">Add Node:</span>
        {(Object.keys(NODE_CATALOG) as Exclude<NodeKind, "client">[]).map((kind) => (
          <button
            key={kind}
            type="button"
            className="sys-add-chip"
            onClick={() => addNode(kind)}
            style={{ borderColor: NODE_CATALOG[kind].color }}
          >
            + {NODE_CATALOG[kind].label}
          </button>
        ))}
        {connectFromId && (
          <span className="sys-connect-banner">
            Click a destination node to connect from <strong>{nodeMap.get(connectFromId)?.label}</strong>
            <button type="button" className="ghost-btn" onClick={() => setConnectFromId(null)}>
              Cancel
            </button>
          </span>
        )}
      </div>

      {/* Global Telemetry Strip */}
      <div className="sys-kpi-row">
        <div className="sys-kpi">
          <span className="sys-kpi-label">Served Throughput</span>
          <strong className="sys-kpi-val">{Math.round(sim.servedRps).toLocaleString()} RPS</strong>
        </div>
        <div className="sys-kpi">
          <span className="sys-kpi-label">Estimated p95 Latency</span>
          <strong
            className={`sys-kpi-val ${
              sim.p95LatencyMs > 250 ? "text-red" : sim.p95LatencyMs > 110 ? "text-amber" : "text-green"
            }`}
          >
            {sim.p95LatencyMs} ms
          </strong>
        </div>
        <div className="sys-kpi">
          <span className="sys-kpi-label">5xx Error / Drop Rate</span>
          <strong
            className={`sys-kpi-val ${
              sim.errorRatePct > 5 ? "text-red" : sim.errorRatePct > 0.5 ? "text-amber" : "text-green"
            }`}
          >
            {sim.errorRatePct}%
          </strong>
        </div>
        <div className="sys-kpi">
          <span className="sys-kpi-label">Dropped Traffic</span>
          <strong className="sys-kpi-val">{Math.round(sim.droppedRps).toLocaleString()} RPS</strong>
        </div>
      </div>

      {sim.bottleneck && <div className="sys-alert">Bottleneck Detected: {sim.bottleneck}</div>}

      {/* Main Workspace: Canvas + Inspector */}
      <div className="sys-workspace">
        <div className="card sys-canvas-card">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
            className="sys-svg"
            onMouseMove={handleSvgMouseMove}
            onMouseUp={handleSvgMouseUp}
            onMouseLeave={handleSvgMouseUp}
            onClick={() => {
              if (connectFromId) setConnectFromId(null);
            }}
          >
            <defs>
              <pattern id="sys-grid" width="32" height="32" patternUnits="userSpaceOnUse">
                <path
                  d="M 32 0 L 0 0 0 32"
                  fill="none"
                  stroke="rgba(30, 41, 59, 0.55)"
                  strokeWidth="1"
                />
              </pattern>
              <marker
                id="sys-arrow"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b" />
              </marker>
            </defs>

            <rect width={CANVAS_W} height={CANVAS_H} fill="#050914" />
            <rect width={CANVAS_W} height={CANVAS_H} fill="url(#sys-grid)" />

            {/* Edges */}
            {edges.map((edge) => {
              const from = nodeMap.get(edge.from);
              const to = nodeMap.get(edge.to);
              if (!from || !to) return null;
              const geom = getEdgePath(from, to);
              const dstM = sim.nodeMetrics[to.id];
              const stroke =
                dstM?.status === "down" || dstM?.status === "overloaded"
                  ? "#f43f5e"
                  : dstM?.status === "degraded"
                  ? "#f59e0b"
                  : "#475569";

              return (
                <g key={edge.id}>
                  <path
                    d={geom.d}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={2}
                    strokeOpacity={0.85}
                    markerEnd="url(#sys-arrow)"
                  />
                  {/* Invisible wider hitbox to click-to-remove edge */}
                  <path
                    d={geom.d}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={14}
                    style={{ cursor: "pointer" }}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setEdges((prev) => prev.filter((item) => item.id !== edge.id));
                    }}
                  >
                    <title>Click connection to remove</title>
                  </path>
                </g>
              );
            })}

            {/* Animated Packets */}
            {packets.map((pkt) => {
              const edge = edges.find((e) => e.id === pkt.edgeId);
              if (!edge) return null;
              const from = nodeMap.get(edge.from);
              const to = nodeMap.get(edge.to);
              if (!from || !to) return null;
              const pos = evalBezier(getEdgePath(from, to), pkt.t);
              return (
                <circle
                  key={pkt.id}
                  cx={pos.x}
                  cy={pos.y}
                  r={3.5}
                  fill={pkt.color}
                  opacity={0.9}
                  pointerEvents="none"
                />
              );
            })}

            {/* Nodes */}
            {nodes.map((node) => {
              const m = sim.nodeMetrics[node.id];
              const isSelected = node.id === selectedNodeId;
              const isClient = node.kind === "client";
              const accent =
                node.kind === "client"
                  ? "#e2e8f0"
                  : NODE_CATALOG[node.kind].color;
              const border = !node.alive
                ? "#ef4444"
                : m?.status === "overloaded"
                ? "#f43f5e"
                : m?.status === "degraded"
                ? "#f59e0b"
                : isSelected
                ? "#f8fafc"
                : accent;

              const loadPct = m ? Math.min(100, Math.round(m.utilization * 100)) : 0;

              return (
                <g
                  key={node.id}
                  transform={`translate(${node.x}, ${node.y})`}
                  onMouseDown={(ev) => handleNodeMouseDown(ev, node)}
                  style={{ cursor: connectFromId ? "crosshair" : "grab" }}
                >
                  <rect
                    width={NODE_W}
                    height={NODE_H}
                    rx={11}
                    fill={!node.alive ? "#1f1218" : "#0f172a"}
                    stroke={border}
                    strokeWidth={isSelected ? 2.4 : 1.6}
                  />

                  <text x={11} y={20} fill="#f8fafc" fontSize="12.5" fontWeight="700">
                    {node.label}
                  </text>

                  {!isClient && (
                    <text
                      x={NODE_W - 10}
                      y={20}
                      textAnchor="end"
                      fill={accent}
                      fontSize="10.5"
                      fontWeight="700"
                      fontFamily="ui-monospace, monospace"
                    >
                      {node.instances}×
                    </text>
                  )}

                  <text
                    x={11}
                    y={38}
                    fill="#94a3b8"
                    fontSize="10.5"
                    fontFamily="ui-monospace, monospace"
                  >
                    {!node.alive
                      ? "OFFLINE (DOWN)"
                      : isClient
                      ? `${Math.round(effectiveRps)} RPS out`
                      : `${Math.round(m?.incomingRps || 0)} RPS · ${Math.round(m?.latencyMs || 0)}ms`}
                  </text>

                  {/* Utilization Bar */}
                  {!isClient && node.alive && (
                    <>
                      <rect
                        x={11}
                        y={49}
                        width={NODE_W - 22}
                        height={7}
                        rx={3.5}
                        fill="#1e293b"
                      />
                      <rect
                        x={11}
                        y={49}
                        width={((NODE_W - 22) * loadPct) / 100}
                        height={7}
                        rx={3.5}
                        fill={
                          m?.status === "overloaded"
                            ? "#f43f5e"
                            : m?.status === "degraded"
                            ? "#f59e0b"
                            : "#10b981"
                        }
                      />
                    </>
                  )}
                </g>
              );
            })}
          </svg>
          <div className="sys-canvas-hint">
            Tip: Drag nodes to reposition · Click any edge line to disconnect · Use the Inspector
            to scale replicas or connect nodes.
          </div>
        </div>

        {/* Right Side Inspector */}
        <div className="card sys-inspector">
          <h3>Node Inspector</h3>
          {selectedNode && selectedMetrics ? (
            <div className="sys-inspector-body">
              <div className="sys-inspector-title">
                <strong>{selectedNode.label}</strong>
                <span className={`sys-status-pill status-${selectedMetrics.status}`}>
                  {selectedMetrics.status.toUpperCase()}
                </span>
              </div>

              <div className="sys-stat-grid">
                <div>
                  <span className="muted">Incoming</span>
                  <div>
                    <strong>{Math.round(selectedMetrics.incomingRps)} RPS</strong>
                  </div>
                </div>
                <div>
                  <span className="muted">Capacity</span>
                  <div>
                    <strong>
                      {selectedNode.kind === "client"
                        ? "∞"
                        : `${(
                            selectedNode.instances * selectedNode.capacityPerInstance
                          ).toLocaleString()} RPS`}
                    </strong>
                  </div>
                </div>
                <div>
                  <span className="muted">Utilization</span>
                  <div>
                    <strong>{Math.round(selectedMetrics.utilization * 100)}%</strong>
                  </div>
                </div>
                <div>
                  <span className="muted">Latency</span>
                  <div>
                    <strong>{Math.round(selectedMetrics.latencyMs)} ms</strong>
                  </div>
                </div>
                {selectedNode.kind === "cache" && (
                  <div>
                    <span className="muted">Cache Hits</span>
                    <div>
                      <strong>{Math.round(selectedMetrics.cacheHitsRps)} RPS</strong>
                    </div>
                  </div>
                )}
                {selectedNode.kind === "queue" && (
                  <div>
                    <span className="muted">Queue Depth</span>
                    <div>
                      <strong>{Math.round(selectedMetrics.queueDepth)} msgs</strong>
                    </div>
                  </div>
                )}
              </div>

              {selectedNode.kind !== "client" && (
                <>
                  <label className="sys-slider">
                    <span>
                      Instances / Replicas: <strong>{selectedNode.instances}×</strong>
                    </span>
                    <input
                      type="range"
                      min={1}
                      max={12}
                      step={1}
                      value={selectedNode.instances}
                      onChange={(e) =>
                        updateSelectedNode({ instances: Number(e.target.value) })
                      }
                    />
                  </label>

                  {selectedNode.kind === "cache" && (
                    <label className="sys-slider">
                      <span>
                        Cache Hit Rate:{" "}
                        <strong>{Math.round((selectedNode.cacheHitRate ?? 0.75) * 100)}%</strong>
                      </span>
                      <input
                        type="range"
                        min={0.1}
                        max={0.98}
                        step={0.02}
                        value={selectedNode.cacheHitRate ?? 0.75}
                        onChange={(e) =>
                          updateSelectedNode({ cacheHitRate: Number(e.target.value) })
                        }
                      />
                    </label>
                  )}
                </>
              )}

              <div className="sys-inspector-actions">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => setConnectFromId(selectedNode.id)}
                >
                  Connect Output →
                </button>

                {selectedNode.kind !== "client" && (
                  <>
                    <button
                      type="button"
                      className="tab-btn"
                      onClick={() => updateSelectedNode({ alive: !selectedNode.alive })}
                    >
                      {selectedNode.alive ? "Kill Node (Chaos)" : "Revive Node"}
                    </button>
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() => deleteNode(selectedNode.id)}
                    >
                      Delete Node
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="empty-state">
              Click any node on the canvas to scale instances, inspect utilization, or wire new
              connections.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};