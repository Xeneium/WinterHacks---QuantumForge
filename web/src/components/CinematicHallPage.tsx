import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Compass, Layers, RotateCcw, Sparkles } from "lucide-react";
import { SeatingPlan, SeatingProblem, TableDerived } from "../generated/types";
import { computeLegendCounts, TableCategory } from "../lib/hallData";
import { cn } from "../lib/utils";
import { Hall3DPreviewSidebar } from "./Hall3DPreviewSidebar";
import { PlateHallView } from "./PlateHallView";

interface Props {
  problem: SeatingProblem;
  derivedTables: TableDerived[];
  activePlan: SeatingPlan | null;
  selectedTableId: string | null;
  onSelectTable: (id: string) => void;
  onGo2D: () => void;
}

const categories: Array<{ id: TableCategory; label: string; color: string }> = [
  { id: "warm", label: "Warm", color: "#e3a14b" },
  { id: "draughty", label: "Draughty", color: "#89b7d8" },
  { id: "accessible", label: "Accessible", color: "#87b48b" },
  { id: "normal", label: "Regular", color: "#cabba4" },
];

const CinematicHallPage: React.FC<Props> = ({
  problem,
  derivedTables,
  activePlan,
  selectedTableId,
  onSelectTable,
  onGo2D,
}) => {
  const [filter, setFilter] = useState<TableCategory | "all">("all");
  const [viewKey, setViewKey] = useState(0);
  const frameRef = useRef<HTMLDivElement>(null);
  const [panelHeight, setPanelHeight] = useState<number | null>(null);
  const counts = useMemo(() => computeLegendCounts(derivedTables), [derivedTables]);
  const selectedIndex = derivedTables.findIndex((t) => t.id === selectedTableId);
  const selectedTable = derivedTables[selectedIndex >= 0 ? selectedIndex : 0] ?? null;

  const stepTable = useCallback((step: number) => {
    if (!derivedTables.length) return;
    const index = selectedIndex < 0 ? 0 : selectedIndex;
    onSelectTable(derivedTables[(index + step + derivedTables.length) % derivedTables.length].id);
  }, [derivedTables, selectedIndex, onSelectTable]);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const update = () => setPanelHeight(Math.ceil(frame.getBoundingClientRect().height + 40));
    update();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(frame);
    window.addEventListener("resize", update);
    return () => { observer?.disconnect(); window.removeEventListener("resize", update); };
  }, []);

  return (
    <div className="cinematic-hall min-h-[calc(100vh-72px)] bg-[#f7ead8] text-[#19253c]">
      <div className="cinematic-hall-toolbar flex flex-wrap items-center justify-between gap-4 border-b border-[#d9bf8d]/35 bg-[#fffbf4] px-5 py-4 text-[#19253c] lg:px-8">
        <div>
          <div className="flex items-center gap-2.5">
            <Sparkles className="h-5 w-5 text-[#b97d2e]" />
            <h2 className="font-serif text-2xl font-semibold tracking-tight lg:text-3xl">3D Hall Preview</h2>
          </div>
          <p className="mt-1 text-xs text-[#5f6570]">Step inside the winter hall. Click any table or chair to inspect guests, or switch to the 2D Seating Plan to move guests and handle late RSVPs.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-2 rounded-lg bg-[#f3dfbc] px-3.5 py-2 text-xs font-semibold text-[#6d431a]"><Compass className="h-4 w-4" /> Perspective</span>
          <button type="button" onClick={onGo2D} className="inline-flex items-center gap-2 rounded-lg border border-[#e4d4bb] bg-[#0F1B33] text-[#FEFCF9] px-3.5 py-2 text-xs font-semibold hover:bg-[#1B2A4A]"><Layers className="h-4 w-4" /> Go to 2D Plan &amp; Move Guests</button>
          <button type="button" onClick={() => setViewKey((key) => key + 1)} className="inline-flex items-center gap-2 rounded-lg border border-[#e4d4bb] bg-white px-3.5 py-2 text-xs font-semibold hover:bg-[#fbf1e3]"><RotateCcw className="h-4 w-4" /> Reset view</button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-[#17223b] px-5 py-3 lg:px-8">
        <div className="flex flex-wrap gap-2">
          {categories.map(({ id, label, color }) => (
            <button key={id} type="button" onClick={() => setFilter(filter === id ? "all" : id)}
              aria-pressed={filter === id}
              className={cn("inline-flex items-center gap-2 rounded-full border border-white/35 px-3 py-1.5 text-xs font-semibold text-[#fff9ef] transition-all hover:bg-white/15", filter !== "all" && filter !== id && "opacity-80", filter === id && "border-[#e9c781] bg-white/15 text-[#ffe0a4]")}>
              <span className="h-2.5 w-2.5 rounded-full ring-2 ring-white/25" style={{ backgroundColor: color }} />
              {label} ({counts[id]})
            </button>
          ))}
        </div>
        <span className="text-xs text-[#e3d6bb]">56 tables · 436 guest places <ArrowUpRight className="ml-1 inline h-3 w-3" /></span>
      </div>

      <div className="cinematic-hall-layout grid min-w-0 grid-cols-1 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="cinematic-hall-stage min-w-0 overflow-hidden p-2 sm:p-3">
          <div ref={frameRef} className="cinematic-hall-frame mx-auto w-full">
            <PlateHallView
              key={viewKey}
              variant="3d"
              tables={derivedTables}
              features={problem.venue.features}
              activePlan={activePlan}
              selectedTableId={selectedTable?.id ?? null}
              onSelectTable={onSelectTable}
              categoryFilter={filter}
              onChangeFilter={setFilter}
              showLegend={false}
            />
          </div>
          <p className="relative mt-3 text-center text-[11px] font-medium text-[#704e2d]">Architectural perspective · select a table or its chairs · use the controls to zoom</p>
        </div>
        <div className="cinematic-hall-details" style={panelHeight ? { height: panelHeight } : undefined}>
          <Hall3DPreviewSidebar
            table={selectedTable}
            problem={problem}
            activePlan={activePlan}
            snapshotUrl="/3d/table-detail-photo.webp"
            onPrevTable={() => stepTable(-1)}
            onNextTable={() => stepTable(1)}
          />
        </div>
      </div>
    </div>
  );
};

export default CinematicHallPage;
