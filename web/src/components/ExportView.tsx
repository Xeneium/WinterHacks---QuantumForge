import React from "react";
import { Download, FileSpreadsheet, FileText, History, Printer } from "lucide-react";
import { SeatingPlan } from "../generated/types";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card";

interface ExportViewProps {
  versions: SeatingPlan[];
}

export const ExportView: React.FC<ExportViewProps> = ({ versions }) => {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-serif text-3xl font-semibold text-navy-900">Export &amp; Saved Plans</h1>
        <p className="text-sm text-navy-700/75">
          Download printable charts, caterer counts, usher sheets, and inspect saved plan versions.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-xl">Exports</CardTitle>
          <CardDescription>Generated directly from the active validated seating plan.</CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {[
            { href: "/api/exports/seating-chart.pdf", title: "Seating chart", detail: "Printable PDF for the venue", icon: FileText },
            { href: "/api/exports/caterer.csv", title: "Caterer counts", detail: "Meal and table counts · CSV", icon: FileSpreadsheet },
            { href: "/api/exports/usher.csv", title: "Usher sheet", detail: "Guest arrival lookup · CSV", icon: Download },
            { href: "/api/exports/table-cards.txt", title: "Table cards", detail: "Names grouped by table · TXT", icon: Printer },
          ].map(({ href, title, detail, icon: Icon }) => (
            <a key={href} href={href} download className="group flex min-h-40 flex-col justify-between rounded-2xl border border-[#DFD2BC] bg-gradient-to-br from-white to-[#FAF3E6] p-5 transition-all hover:-translate-y-0.5 hover:border-amberbrand-600 hover:shadow-[0_14px_28px_-14px_rgba(15,27,51,0.22)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amberbrand-600">
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#0F1B33] text-gold-300 shadow-sm"><Icon className="h-5 w-5" /></span>
              <span className="block"><strong className="block font-serif text-lg text-navy-900">{title}</strong><span className="text-xs text-navy-700/75">{detail}</span></span>
              <span className="text-xs font-semibold text-amberbrand-700 group-hover:underline">Download →</span>
            </a>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-xl">
            <History className="h-5 w-5 text-amberbrand-600" />
            Saved plan versions ({versions.length})
          </CardTitle>
          <CardDescription>
            Local FastAPI state is persisted to SQLite across restarts (AWS DynamoDB in Amplify mode). Export printable copies anytime.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2.5 text-xs">
          {versions.length === 0 ? (
            <p className="text-navy-700/70">No saved plan versions yet.</p>
          ) : (
            versions.map((v) => (
              <div
                key={v.planId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ivory-200 bg-ivory-50 px-4 py-3"
              >
                <div className="space-y-0.5">
                  <div className="font-semibold text-navy-900">
                    Version {v.versionNumber} · {v.source}
                  </div>
                  <div className="text-navy-700/70">
                    {Object.keys(v.assignments).length} seated · {v.wallTimeSeconds?.toFixed(2)} s ·{" "}
                    {v.warmRequestsUnmet ?? 0} warm requests unmet
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={v.status === "OPTIMAL" || v.status === "FEASIBLE" ? "success" : "danger"}>
                    {v.status}
                  </Badge>
                  <Badge variant="neutral">
                    {v.violations.filter((x) => x.severity === "HARD").length} conflicts
                  </Badge>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
};
