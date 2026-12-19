import React, { useState } from "react";
import { Flame, Snowflake, Accessibility, Armchair, Lock } from "lucide-react";
import { Guest, SeatingPlan, TableDerived, VenueFeature } from "../generated/types";
import {
  classifyTable,
  computeLegendCounts,
  formatShortTableId,
  TableCategory,
} from "../lib/hallData";
import { cn } from "../lib/utils";

export interface MoveArrow {
  fromTableId: string;
  toTableId: string;
  count: number;
}

interface HallMap2DProps {
  tables: TableDerived[];
  features: VenueFeature[];
  guests: Guest[];
  activePlan: SeatingPlan | null;
  selectedTableId: string | null;
  onSelectTable: (tableId: string) => void;
  categoryFilter?: TableCategory | "all";
  onChangeFilter?: (cat: TableCategory | "all") => void;
  highlightTableIds?: Set<string>;
  highlightCounts?: Map<string, number>;
  conflictTableIds?: Set<string>;
  disruptedTableIds?: Set<string>;
  moveArrows?: MoveArrow[];
  compact?: boolean;
  showLegend?: boolean;
}

const CATEGORY_STYLE: Record<
  TableCategory,
  { fill: string; stroke: string; text: string; badge: string; label: string }
> = {
  warm: {
    fill: "#FDE8C8",
    stroke: "#C77A1A",
    text: "#7C4507",
    badge: "W",
    label: "Warm",
  },
  draughty: {
    fill: "#DCEEFB",
    stroke: "#2E75B6",
    text: "#15436B",
    badge: "D",
    label: "Draughty",
  },
  accessible: {
    fill: "#DCF2E2",
    stroke: "#3E7B50",
    text: "#1E4D2B",
    badge: "A",
    label: "Accessible",
  },
  normal: {
    fill: "#F7F2E7",
    stroke: "#B7A88E",
    text: "#334155",
    badge: "N",
    label: "Normal",
  },
};

export const HallMap2D: React.FC<HallMap2DProps> = ({
  tables,
  features,
  activePlan,
  selectedTableId,
  onSelectTable,
  categoryFilter = "all",
  onChangeFilter,
  highlightTableIds,
  highlightCounts,
  conflictTableIds,
  disruptedTableIds,
  moveArrows = [],
  compact = false,
  showLegend = true,
}) => {
  const [hoveredTableId, setHoveredTableId] = useState<string | null>(null);
  const counts = computeLegendCounts(tables);
  const hoveredTable = hoveredTableId ? tables.find((t) => t.id === hoveredTableId) || null : null;

  // Count seated guests per table
  const seatedByTable = new Map<string, number>();
  if (activePlan) {
    for (const a of Object.values(activePlan.assignments)) {
      seatedByTable.set(a.tableId, (seatedByTable.get(a.tableId) || 0) + 1);
    }
  }

  // Coordinate space: 920 x 620
  const svgW = 920;
  const svgH = 620;

  // Map table coordinates (Winter Hall x: ~3.8..26.2, y: ~5..21.8) into SVG grid
  const minX = Math.min(...tables.map((t) => t.x), 3.8);
  const maxX = Math.max(...tables.map((t) => t.x), 26.2);
  const minY = Math.min(...tables.map((t) => t.y), 5.0);
  const maxY = Math.max(...tables.map((t) => t.y), 21.8);

  const mapX = (wx: number) => 130 + ((wx - minX) / Math.max(1, maxX - minX)) * 680;
  const mapY = (wy: number) => 148 + ((wy - minY) / Math.max(1, maxY - minY)) * 380;

  // Row labels R1-R7 from distinct Y rows
  const rowYs = Array.from(new Set(tables.map((t) => Math.round(t.y * 10) / 10))).sort((a, b) => a - b);

  const heaters = features.filter((f) => f.kind === "heater");
  const openDoors = features.filter((f) => f.kind === "door" && (f.isOpen ?? true));

  return (
    <div className="space-y-3">
      {showLegend && !compact && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter tables by category">
            <button
              type="button"
              onClick={() => onChangeFilter?.("all")}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                categoryFilter === "all"
                  ? "border-navy-900 bg-navy-900 text-ivory-50"
                  : "border-ivory-300 bg-white text-navy-800 hover:bg-ivory-100"
              )}
            >
              All ({counts.totalTables})
            </button>
            <button
              type="button"
              onClick={() => onChangeFilter?.("warm")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                categoryFilter === "warm"
                  ? "border-amberbrand-600 bg-amberbrand-600 text-white"
                  : "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
              )}
            >
              <Flame className="h-3.5 w-3.5" /> Warm ({counts.warm})
            </button>
            <button
              type="button"
              onClick={() => onChangeFilter?.("draughty")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                categoryFilter === "draughty"
                  ? "border-sky-700 bg-sky-700 text-white"
                  : "border-sky-300 bg-sky-50 text-sky-900 hover:bg-sky-100"
              )}
            >
              <Snowflake className="h-3.5 w-3.5" /> Draughty ({counts.draughty})
            </button>
            <button
              type="button"
              onClick={() => onChangeFilter?.("accessible")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                categoryFilter === "accessible"
                  ? "border-sage-600 bg-sage-600 text-white"
                  : "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
              )}
            >
              <Accessibility className="h-3.5 w-3.5" /> Accessible ({counts.accessible})
            </button>
            <button
              type="button"
              onClick={() => onChangeFilter?.("normal")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                categoryFilter === "normal"
                  ? "border-navy-700 bg-navy-700 text-white"
                  : "border-ivory-300 bg-ivory-100 text-navy-800 hover:bg-ivory-200"
              )}
            >
              <Armchair className="h-3.5 w-3.5" /> Normal ({counts.normal})
            </button>
          </div>
          {counts.closed > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-red-300 bg-red-50 px-2.5 py-0.5 text-xs font-medium text-red-800">
              <Lock className="h-3 w-3" /> {counts.closed} closed
            </span>
          )}
        </div>
      )}

      <div
        className={cn(
          "rounded-xl border border-ivory-300 bg-ivory-50",
          compact ? "p-1.5 overflow-hidden" : "p-2 sm:p-3 overflow-x-auto"
        )}
      >
        <svg
          viewBox={`0 0 ${svgW} ${svgH}`}
          className={cn("w-full h-auto block", !compact && "min-w-[540px]")}
          role="img"
          aria-label="Interactive 56-table winter wedding hall floor plan"
        >
          <defs>
            <radialGradient id="heaterGlow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#F59E0B" stopOpacity="0.32" />
              <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="draughtFlow" x1="0%" y1="100%" x2="0%" y2="0%">
              <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#38BDF8" stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* Outer Hall Perimeter */}
          <rect
            x="24"
            y="18"
            width={svgW - 48}
            height={svgH - 36}
            rx="16"
            fill="#FBF6EE"
            stroke="#D4B475"
            strokeWidth="2"
          />

          {/* Bar (North-West), Stage (North), Buffet (North-East) */}
          <rect x="44" y="32" width="165" height="44" rx="8" fill="#EFE4D2" stroke="#C7B293" />
          <text x="126" y="59" textAnchor="middle" fontSize="12" fontWeight="600" fill="#1B2A4A">
            Bar (NW)
          </text>

          <rect x="305" y="28" width="310" height="42" rx="10" fill="#F6E5C8" stroke="#C77A1A" strokeWidth="1.5" />
          <text x="460" y="54" textAnchor="middle" fontSize="14" fontWeight="700" fill="#7C4507">
            Wedding Stage (North)
          </text>

          <rect x="710" y="32" width="165" height="44" rx="8" fill="#EFE4D2" stroke="#C7B293" />
          <text x="792" y="59" textAnchor="middle" fontSize="12" fontWeight="600" fill="#1B2A4A">
            Buffet (NE)
          </text>

          {/* Dance Floor */}
          <rect
            x="330"
            y="78"
            width="260"
            height="34"
            rx="6"
            fill="#FFFDF9"
            stroke="#D4B475"
            strokeDasharray="4 3"
          />
          <text x="460" y="99" textAnchor="middle" fontSize="12" fontWeight="500" fill="#8A6826">
            Dance Floor
          </text>

          {/* North & East Heaters */}
          {heaters.length > 0 ? (
            <>
              <circle cx="265" cy="96" r="46" fill="url(#heaterGlow)" />
              <rect x="235" y="80" width="60" height="14" rx="4" fill="#F59E0B" />
              <text x="265" y="91" textAnchor="middle" fontSize="9" fontWeight="700" fill="#FFFFFF">
                HEATER N
              </text>

              <circle cx="868" cy="310" r="52" fill="url(#heaterGlow)" />
              <rect x="854" y="275" width="18" height="72" rx="4" fill="#F59E0B" />
              <text
                x="863"
                y="311"
                textAnchor="middle"
                fontSize="9"
                fontWeight="700"
                fill="#FFFFFF"
                transform="rotate(-90 863 311)"
              >
                HEATER E
              </text>
            </>
          ) : null}

          {/* Side Entrance Ramp & Dashed Green Step-Free Route (West wall) */}
          <rect x="24" y="270" width="38" height="90" rx="6" fill="#DCF2E2" stroke="#3E7B50" strokeWidth="1.5" />
          <text
            x="43"
            y="315"
            textAnchor="middle"
            fontSize="10"
            fontWeight="700"
            fill="#1E4D2B"
            transform="rotate(-90 43 315)"
          >
            Ramp (W)
          </text>
          <path
            d="M 62 315 L 86 315 L 86 274 L 228 274 L 228 398 L 86 398 L 86 558 L 365 558"
            fill="none"
            stroke="#3E7B50"
            strokeWidth="2.5"
            strokeDasharray="6 5"
          />
          <text x="155" y="551" textAnchor="middle" fontSize="10" fontWeight="600" fill="#1E4D2B">
            Step-free accessible route
          </text>

          {/* Main Entrance (South) + Draught Arrows */}
          {openDoors.length > 0 && (
            <rect x="360" y="520" width="200" height="60" fill="url(#draughtFlow)" />
          )}
          <rect x="380" y="576" width="160" height="24" rx="6" fill="#DCEEFB" stroke="#2E75B6" strokeWidth="1.5" />
          <text x="460" y="592" textAnchor="middle" fontSize="11" fontWeight="700" fill="#15436B">
            Main Entrance {openDoors.length > 0 ? "(Draught)" : "(Closed)"}
          </text>
          {openDoors.length > 0 && (
            <g stroke="#2E75B6" strokeWidth="1.5" fill="none" opacity="0.75">
              <path d="M 420 572 L 420 548 M 415 554 L 420 548 L 425 554" />
              <path d="M 460 572 L 460 544 M 455 550 L 460 544 L 465 550" />
              <path d="M 500 572 L 500 548 M 495 554 L 500 548 L 505 554" />
            </g>
          )}

          {/* Row Labels R1-R7 */}
          {rowYs.map((ry, idx) => (
            <g key={ry}>
              <rect x="68" y={mapY(ry) - 11} width="28" height="22" rx="6" fill="#EFE4D2" />
              <text
                x="82"
                y={mapY(ry) + 4}
                textAnchor="middle"
                fontSize="11"
                fontWeight="700"
                fill="#1B2A4A"
              >
                R{idx + 1}
              </text>
            </g>
          ))}

          {/* 56 Tables */}
          {tables.map((t) => {
            const cx = mapX(t.x);
            const cy = mapY(t.y);
            const cat = classifyTable(t);
            const style = CATEGORY_STYLE[cat];
            const isSelected = selectedTableId === t.id;
            const isHighlighted = highlightTableIds?.has(t.id);
            const hasConflict = conflictTableIds?.has(t.id);
            const dimmed = categoryFilter !== "all" && categoryFilter !== cat;
            const seatedCount = seatedByTable.get(t.id) || 0;

            return (
              <g
                key={t.id}
                onClick={() => onSelectTable(t.id)}
                onMouseEnter={() => setHoveredTableId(t.id)}
                onMouseLeave={() => setHoveredTableId((cur) => (cur === t.id ? null : cur))}
                style={{ cursor: "pointer", opacity: dimmed ? 0.25 : 1 }}
                role="button"
                tabIndex={0}
                aria-label={`${t.name}, ${style.label}, ${seatedCount} of ${t.capacity} seated${t.closed ? ", closed" : ""}`}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectTable(t.id);
                  }
                }}
              >
                <title>
                  {`${t.name} (${style.label}) · ${seatedCount}/${t.capacity} seated · Warmth ${t.warmth.toFixed(1)}/10`}
                </title>
                {/* Decorative chair dots around circle */}
                {Array.from({ length: Math.min(8, t.capacity) }).map((_, ci) => {
                  const ang = (ci / Math.min(8, t.capacity)) * Math.PI * 2;
                  return (
                    <circle
                      key={ci}
                      cx={cx + Math.cos(ang) * 26}
                      cy={cy + Math.sin(ang) * 26}
                      r="3"
                      fill={t.closed ? "#FCA5A5" : style.stroke}
                      opacity="0.45"
                    />
                  );
                })}

                {/* Disrupted live-physics pulse ring */}
                {disruptedTableIds?.has(t.id) && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r="28"
                    fill="none"
                    stroke={hasConflict ? "#DC2626" : "#D97706"}
                    strokeWidth="2.5"
                    strokeDasharray="5 3"
                    className="shaadi-disrupted-ring"
                  />
                )}

                {/* Selection / Highlight ring */}
                {(isSelected || isHighlighted || hasConflict) && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r="25"
                    fill="none"
                    stroke={hasConflict ? "#DC2626" : isSelected ? "#0F1B33" : "#C77A1A"}
                    strokeWidth={isSelected ? "3" : "2.5"}
                    strokeDasharray={isHighlighted && !isSelected ? "4 2" : undefined}
                  />
                )}

                {/* Table Circle */}
                <circle
                  cx={cx}
                  cy={cy}
                  r="20"
                  fill={t.closed ? "#FEE2E2" : isHighlighted ? "#FDE68A" : style.fill}
                  stroke={t.closed ? "#DC2626" : isHighlighted ? "#C77A1A" : style.stroke}
                  strokeWidth={isSelected || isHighlighted ? "2.8" : "1.8"}
                  strokeDasharray={t.closed ? "4 2" : undefined}
                />

                {/* Table Number */}
                <text
                  x={cx}
                  y={compact ? cy + 4 : cy - 1}
                  textAnchor="middle"
                  fontSize={compact ? "13" : "12"}
                  fontWeight="700"
                  fill={t.closed ? "#991B1B" : style.text}
                >
                  {formatShortTableId(t.id)}
                </text>

                {/* Non-color Type + Occupancy Sub-label */}
                {!compact && (
                  <text
                    x={cx}
                    y={cy + 11}
                    textAnchor="middle"
                    fontSize="8.5"
                    fontWeight="600"
                    fill={t.closed ? "#991B1B" : style.text}
                  >
                    {t.closed ? "CLOSED" : activePlan ? `${seatedCount}/${t.capacity}` : style.badge}
                  </text>
                )}

                {/* Changed-guest count badge on compact diff maps */}
                {compact && isHighlighted && (highlightCounts?.get(t.id) ?? 0) > 0 && (
                  <g>
                    <circle cx={cx + 16} cy={cy - 16} r="9" fill="#C77A1A" />
                    <text
                      x={cx + 16}
                      y={cy - 12.5}
                      textAnchor="middle"
                      fontSize="9"
                      fontWeight="700"
                      fill="#FFFFFF"
                    >
                      {highlightCounts?.get(t.id)}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Animated SVG Move Arrows for Pending / Active Repair Diffs */}
          {moveArrows.length > 0 && (() => {
            const tableById = new Map(tables.map((t) => [t.id, t]));
            return (
              <g aria-label="Guest relocation move arrows" pointerEvents="none">
                <defs>
                  <marker
                    id="shaadiMoveArrowHead"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#B45309" />
                  </marker>
                </defs>
                {moveArrows.map((arr, idx) => {
                  const src = tableById.get(arr.fromTableId);
                  const dst = tableById.get(arr.toTableId);
                  if (!src || !dst) return null;
                  const x1 = mapX(src.x);
                  const y1 = mapY(src.y);
                  const x2 = mapX(dst.x);
                  const y2 = mapY(dst.y);
                  const dx = x2 - x1;
                  const dy = y2 - y1;
                  const dist = Math.hypot(dx, dy) || 1;
                  const curve = Math.min(48, Math.max(18, dist * 0.22));
                  const mx = (x1 + x2) / 2 - (dy / dist) * curve;
                  const my = (y1 + y2) / 2 + (dx / dist) * curve;
                  const lx = 0.25 * x1 + 0.5 * mx + 0.25 * x2;
                  const ly = 0.25 * y1 + 0.5 * my + 0.25 * y2;
                  return (
                    <g key={`${arr.fromTableId}-${arr.toTableId}-${idx}`}>
                      <path
                        d={`M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`}
                        fill="none"
                        stroke="#FFFBEB"
                        strokeWidth="4"
                        opacity="0.55"
                      />
                      <path
                        d={`M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`}
                        fill="none"
                        stroke="#B45309"
                        strokeWidth="2.4"
                        strokeDasharray="7 5"
                        opacity="0.88"
                        markerEnd="url(#shaadiMoveArrowHead)"
                        className="shaadi-move-arrow"
                      />
                      <circle cx={lx} cy={ly} r="9.5" fill="#B45309" stroke="#FFFDF9" strokeWidth="1.5" />
                      <text
                        x={lx}
                        y={ly + 3.2}
                        textAnchor="middle"
                        fontSize="9.5"
                        fontWeight="700"
                        fill="#FFFFFF"
                      >
                        {arr.count}
                      </text>
                    </g>
                  );
                })}
              </g>
            );
          })()}
        </svg>
      </div>
      {!compact && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-navy-700/75">
          {hoveredTable ? (
            <span className="font-medium text-navy-900">
              {hoveredTable.name} · {CATEGORY_STYLE[classifyTable(hoveredTable)].label} ·{" "}
              {seatedByTable.get(hoveredTable.id) || 0}/{hoveredTable.capacity} seats · Cozy{" "}
              {hoveredTable.warmth.toFixed(1)}/10 — click to inspect
            </span>
          ) : (
            <span>Hover or click any table to inspect seats, warmth, and accessibility details.</span>
          )}
        </div>
      )}
    </div>
  );
};
