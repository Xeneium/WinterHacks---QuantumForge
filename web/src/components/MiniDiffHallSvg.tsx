import React from "react";
import { TableDerived } from "../generated/types";
import { classifyTable, formatShortTableId, parseTableNumber, TableCategory } from "../lib/hallData";

export interface MiniMoveArrow {
  fromTableId: string;
  toTableId: string;
  count: number;
}

interface MiniDiffHallSvgProps {
  tables: TableDerived[];
  highlightTableIds: Set<string>;
  highlightCounts?: Map<string, number>;
  moveArrows?: MiniMoveArrow[];
}

const RING_COLOR: Record<TableCategory, string> = {
  warm: "#D98A2B",
  draughty: "#5B9BD5",
  accessible: "#4B7F52",
  normal: "#94A3B8",
};

export const MiniDiffHallSvg: React.FC<MiniDiffHallSvgProps> = ({
  tables,
  highlightTableIds,
  highlightCounts,
  moveArrows = [],
}) => {
  const vw = 700;
  const vh = 470;

  // Grid geometry inside ornate frame (7 rows x 8 cols)
  const startX = 112;
  const stepX = 72;
  const startY = 128;
  const stepY = 48;

  return (
    <div className="w-full overflow-hidden rounded-lg border border-ivory-300 bg-ivory-50 p-1.5">
      <svg
        viewBox={`0 0 ${vw} ${vh}`}
        className="w-full h-auto block"
        role="img"
        aria-label="56-table hall diff overview"
      >
        {/* Outer & Inner Ornate Frame */}
        <rect x="14" y="14" width={vw - 28} height={vh - 28} rx="12" fill="#FBF8F1" stroke="#D4B475" strokeWidth="1.5" />
        <rect x="22" y="22" width={vw - 44} height={vh - 44} rx="8" fill="none" stroke="#E6CFA3" strokeWidth="1" />

        {/* Small Lantern Ornaments on Left & Right Edges */}
        {[125, 345].map((ly) => (
          <g key={ly}>
            <rect x="14" y={ly - 8} width="12" height="16" rx="2" fill="#FDE68A" stroke="#C77A1A" strokeWidth="1.2" />
            <rect x={vw - 26} y={ly - 8} width="12" height="16" rx="2" fill="#FDE68A" stroke="#C77A1A" strokeWidth="1.2" />
          </g>
        ))}

        {/* Small Floral Cluster Ornaments on Left & Right Mid-Edges */}
        {[235].map((fy) => (
          <g key={fy}>
            <circle cx="20" cy={fy} r="5" fill="#4B7F52" opacity="0.7" />
            <circle cx="20" cy={fy - 4} r="3" fill="#FFFDF9" stroke="#D4B475" strokeWidth="0.8" />
            <circle cx={vw - 20} cy={fy} r="5" fill="#4B7F52" opacity="0.7" />
            <circle cx={vw - 20} cy={fy - 4} r="3" fill="#FFFDF9" stroke="#D4B475" strokeWidth="0.8" />
          </g>
        ))}

        {/* Stage Pill with Small Flower Ornaments at Top */}
        <g>
          <rect x="255" y="34" width="190" height="36" rx="8" fill="#F8F1E3" stroke="#C7A46B" strokeWidth="1.5" />
          <text x="350" y="57" textAnchor="middle" fontSize="16" fontWeight="600" fill="#1B2A4A" fontFamily="Playfair Display, Georgia, serif">
            Stage
          </text>
          {/* Left & Right Stage Florals */}
          <circle cx="248" cy="52" r="8" fill="#4B7F52" opacity="0.75" />
          <circle cx="244" cy="48" r="4" fill="#FFFDF9" />
          <circle cx="252" cy="56" r="3.5" fill="#FFFDF9" />
          <circle cx="452" cy="52" r="8" fill="#4B7F52" opacity="0.75" />
          <circle cx="456" cy="48" r="4" fill="#FFFDF9" />
          <circle cx="448" cy="56" r="3.5" fill="#FFFDF9" />
        </g>

        {/* Row Labels R1-R7 */}
        {Array.from({ length: 7 }, (_, r) => (
          <text
            key={r}
            x="58"
            y={startY + r * stepY + 5}
            textAnchor="middle"
            fontSize="14"
            fontWeight="600"
            fill="#64748B"
          >
            R{r + 1}
          </text>
        ))}

        {/* 56 Clean Circle Tables (No chairs, no spikes) */}
        {tables.map((t) => {
          const num = parseTableNumber(t.id);
          const idx = Math.max(0, Math.min(55, num - 1));
          const row = Math.floor(idx / 8);
          const col = idx % 8;
          const cx = startX + col * stepX;
          const cy = startY + row * stepY;

          const cat = classifyTable(t);
          const isChanged = highlightTableIds.has(t.id);
          const count = highlightCounts?.get(t.id) ?? 0;

          return (
            <g key={t.id}>
              <circle
                cx={cx}
                cy={cy}
                r={15.5}
                fill={t.closed ? "#FEE2E2" : isChanged ? "#FDE68A" : "#FFFDF9"}
                stroke={t.closed ? "#DC2626" : isChanged ? "#C77A1A" : RING_COLOR[cat]}
                strokeWidth={isChanged ? 3.5 : 1.7}
                strokeDasharray={t.closed ? "3 2" : undefined}
              />
              <text
                x={cx}
                y={cy + 5}
                textAnchor="middle"
                fontSize="15"
                fontWeight="700"
                fill={t.closed ? "#991B1B" : "#0F1B33"}
              >
                {formatShortTableId(t.id)}
              </text>
              {isChanged && count > 1 && (
                <g>
                  <circle cx={cx + 12} cy={cy - 12} r="7.5" fill="#C77A1A" />
                  <text
                    x={cx + 12}
                    y={cy - 8.5}
                    textAnchor="middle"
                    fontSize="9.5"
                    fontWeight="700"
                    fill="#FFFFFF"
                  >
                    {count}
                  </text>
                </g>
              )}
            </g>
          );
        })}

        {moveArrows.length > 0 && (
          <g aria-label="Relocation arrows" pointerEvents="none">
            <defs>
              <marker
                id="miniMoveArrowHead"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="5.5"
                markerHeight="5.5"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#B45309" />
              </marker>
            </defs>
            {moveArrows.map((arr, i) => {
              const pos = (tid: string) => {
                const idx = Math.max(0, Math.min(55, parseTableNumber(tid) - 1));
                return {
                  x: startX + (idx % 8) * stepX,
                  y: startY + Math.floor(idx / 8) * stepY,
                };
              };
              const p1 = pos(arr.fromTableId);
              const p2 = pos(arr.toTableId);
              const dx = p2.x - p1.x;
              const dy = p2.y - p1.y;
              const dist = Math.hypot(dx, dy) || 1;
              const curve = Math.min(34, Math.max(14, dist * 0.22));
              const mx = (p1.x + p2.x) / 2 - (dy / dist) * curve;
              const my = (p1.y + p2.y) / 2 + (dx / dist) * curve;
              return (
                <path
                  key={`${arr.fromTableId}-${arr.toTableId}-${i}`}
                  d={`M ${p1.x} ${p1.y} Q ${mx} ${my} ${p2.x} ${p2.y}`}
                  fill="none"
                  stroke="#B45309"
                  strokeWidth="2.4"
                  strokeDasharray="6 4"
                  markerEnd="url(#miniMoveArrowHead)"
                  className="shaadi-move-arrow"
                />
              );
            })}
          </g>
        )}
      </svg>
    </div>
  );
};
