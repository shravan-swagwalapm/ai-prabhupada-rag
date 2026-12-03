"use client";

import { useMemo } from "react";
import {
  forceSimulation,
  forceCenter,
  forceCollide,
  forceManyBody,
  forceLink,
  type SimulationNodeDatum,
  type SimulationLinkDatum,
} from "d3-force";
import type { Passage } from "@/lib/api";
import { getScriptureShort, getScriptureSVGColor } from "@/lib/scriptures";

interface SourceGraphProps {
  passages: Passage[];
  question: string;
  selectedIndex: number | null;
  onCardTap: (index: number) => void;
  onCenterTap: () => void;
  compact?: boolean;
  instanceId?: string;
}

interface GraphNode extends SimulationNodeDatum {
  id: string;
  type: "center" | "passage";
  passageIndex?: number;
}

const CARD_W = 128;
const CARD_H = 72;
const COMPACT_SCALE = 0.88;

export default function SourceGraph({
  passages,
  question,
  selectedIndex,
  onCardTap,
  onCenterTap,
  compact = false,
  instanceId = "main",
}: SourceGraphProps) {
  const viewW = compact ? 400 : 480;
  const viewH = compact ? 290 : 360;
  const scale = compact ? COMPACT_SCALE : 1;
  const cardW = CARD_W * scale;
  const cardH = CARD_H * scale;

  const nodePositions = useMemo(() => {
    if (passages.length === 0) return [];

    const centerNode: GraphNode = { id: "center", type: "center", x: viewW / 2, y: viewH / 2 };
    const passageNodes: GraphNode[] = passages.map((_, i) => ({
      id: `p-${i}`,
      type: "passage" as const,
      passageIndex: i,
      x: viewW / 2 + Math.cos((2 * Math.PI * i) / passages.length - Math.PI / 2) * (viewW * 0.31),
      y: viewH / 2 + Math.sin((2 * Math.PI * i) / passages.length - Math.PI / 2) * (viewH * 0.31),
    }));

    const nodes = [centerNode, ...passageNodes];
    const links: SimulationLinkDatum<GraphNode>[] = passageNodes.map((pn) => ({
      source: centerNode,
      target: pn,
    }));

    const sim = forceSimulation(nodes)
      .force("center", forceCenter(viewW / 2, viewH / 2).strength(0.1))
      .force("collide", forceCollide<GraphNode>((d) => (d.type === "center" ? 26 : Math.max(cardW, cardH) * 0.62)))
      .force("charge", forceManyBody().strength(-90))
      .force("link", forceLink(links).distance(viewW * 0.29).strength(0.5))
      .stop();

    for (let i = 0; i < 120; i++) sim.tick();

    const pad = 10;
    for (const node of passageNodes) {
      node.x = Math.max(pad + cardW / 2, Math.min(viewW - pad - cardW / 2, node.x!));
      node.y = Math.max(pad + cardH / 2, Math.min(viewH - pad - cardH / 2, node.y!));
    }

    return passageNodes.map((n) => ({ x: n.x!, y: n.y! }));
  }, [passages, viewW, viewH, cardW, cardH]);

  if (passages.length === 0) return null;

  const cx = viewW / 2;
  const cy = viewH / 2;
  const fontSize = compact ? 13 : 15;
  const subFontSize = compact ? 10.5 : 11.5;
  const pctFontSize = compact ? 11 : 12;

  return (
    <div className="w-full flex justify-center">
      <svg
        viewBox={`0 0 ${viewW} ${viewH}`}
        preserveAspectRatio="xMidYMid meet"
        className="w-full h-auto"
        style={{ maxWidth: compact ? 400 : 500 }}
        aria-label={`Scripture source map for: ${question}`}
      >
        <defs>
          <radialGradient id={`sgGlow-${instanceId}`}>
            <stop offset="0%" stopColor="rgba(201,168,76,0.28)" />
            <stop offset="100%" stopColor="rgba(201,168,76,0)" />
          </radialGradient>
          <radialGradient id={`sgSolid-${instanceId}`}>
            <stop offset="0%" stopColor="#D8B659" />
            <stop offset="100%" stopColor="#9A7824" />
          </radialGradient>
        </defs>

        {/* Edge lines — warm antique gold visible on light parchment */}
        {nodePositions.map((pos, i) => (
          <line
            key={`edge-${i}`}
            x1={cx}
            y1={cy}
            x2={pos.x}
            y2={pos.y}
            stroke={selectedIndex === i ? "#1A3A6B" : "#C9A84C"}
            strokeWidth={selectedIndex === i ? 2 : 1.25}
            strokeOpacity={selectedIndex === i ? 0.85 : 0.45}
          />
        ))}

        {/* Center glow & ring */}
        <circle cx={cx} cy={cy} r={compact ? 36 : 46} fill={`url(#sgGlow-${instanceId})`} />
        <circle
          cx={cx}
          cy={cy}
          r={compact ? 19 : 23}
          fill="none"
          stroke="rgba(124,99,34,0.35)"
          strokeWidth={1}
          className="animate-pulse"
        />

        {/* Scripture cards — high-contrast Devotional Light */}
        {nodePositions.map((pos, i) => {
          const p = passages[i];
          if (!p) return null;
          const svgColor = getScriptureSVGColor(p.scripture);
          const shortName = getScriptureShort(p.scripture);
          const abbrev = p.scripture.toUpperCase();
          const matchPct = ((p.similarity || 0.5) * 100).toFixed(0);
          const isSelected = selectedIndex === i;

          return (
            <g
              key={`card-${i}`}
              className="graph-node-scripture"
              style={isSelected ? { filter: "drop-shadow(0 4px 12px rgba(26,58,107,0.2))" } : undefined}
              onClick={() => onCardTap(i)}
              role="button"
              tabIndex={0}
              aria-label={`${shortName}, ${matchPct}% match`}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onCardTap(i);
                }
              }}
            >
              <rect
                x={pos.x - cardW / 2}
                y={pos.y - cardH / 2}
                width={cardW}
                height={cardH}
                rx={10}
                fill={svgColor.fill}
                stroke={isSelected ? "#1A3A6B" : svgColor.stroke}
                strokeWidth={isSelected ? 2 : 1.1}
              />
              <text
                x={pos.x}
                y={pos.y - cardH / 6}
                textAnchor="middle"
                fill={svgColor.text}
                fontSize={fontSize}
                fontFamily="Georgia, serif"
                fontWeight="700"
              >
                {abbrev}
              </text>
              <text
                x={pos.x}
                y={pos.y + 3}
                textAnchor="middle"
                fill="#25406B"
                fontSize={subFontSize}
                fontFamily="Georgia, serif"
              >
                {shortName.length > 15 ? shortName.slice(0, 13) + "…" : shortName}
              </text>
              <text
                x={pos.x}
                y={pos.y + cardH / 3}
                textAnchor="middle"
                fill="#7C6322"
                fontSize={pctFontSize}
                fontFamily="-apple-system, sans-serif"
                fontWeight="700"
              >
                {matchPct}% match
              </text>
            </g>
          );
        })}

        {/* Center node */}
        <g
          style={{ cursor: "pointer" }}
          onClick={onCenterTap}
          role="button"
          tabIndex={0}
          aria-label="View all sources"
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onCenterTap();
            }
          }}
        >
          <circle cx={cx} cy={cy} r={compact ? 12 : 15} fill={`url(#sgSolid-${instanceId})`} />
          <circle cx={cx} cy={cy} r={compact ? 6 : 8} fill="#FAF6EF" />
          <text
            x={cx}
            y={cy + (compact ? 24 : 28)}
            textAnchor="middle"
            fill="#567093"
            fontSize={compact ? 10.5 : 11.5}
            fontWeight="600"
            fontFamily="-apple-system, sans-serif"
          >
            view all
          </text>
        </g>
      </svg>
    </div>
  );
}
