import React, { useState } from "react";
import { AlertCircle, Download, FileSpreadsheet, FileText, History, Loader2, Printer } from "lucide-react";
import { apiClient, isAmplifyLive } from "../amplifyClient";
import { SeatingPlan } from "../generated/types";
import { Badge } from "./ui/badge";

interface ExportViewProps {
  versions: SeatingPlan[];
  hasActivePlan?: boolean;
}

type ExportKey = "pdf" | "caterer" | "usher" | "cards";

export const ExportView: React.FC<ExportViewProps> = ({ versions, hasActivePlan = true }) => {
  const [busyKey, setBusyKey] = useState<ExportKey | null>(null);
  const [exportErr, setExportErr] = useState<string | null>(null);
  const amplifyMode = isAmplifyLive();

  const exportsList: Array<{
    key: ExportKey;
    href: string;
    title: string;
    detail: string;
    icon: typeof FileText;
  }> = [
    {
      key: "pdf",
      href: "/api/exports/seating-chart.pdf",
      title: "Hall Seating Chart",
      detail: "Printable visual hall & table guide (PDF)",
      icon: FileText,
    },
    {
      key: "caterer",
      href: "/api/exports/caterer.csv",
      title: "Kitchen & Catering Sheet",
      detail: "Meal types & guest counts per table (CSV)",
      icon: FileSpreadsheet,
    },
    {
      key: "usher",
      href: "/api/exports/usher.csv",
      title: "Welcome Desk Lookup",
      detail: "Alphabetical guest-to-table usher sheet (CSV)",
      icon: Download,
    },
    {
      key: "cards",
      href: "/api/exports/table-cards.txt",
      title: "Printable Table Cards",
      detail: "Guest names grouped by table number (TXT)",
      icon: Printer,
    },
  ];

  const handleCloudExport = async (key: ExportKey) => {
    setExportErr(null);
    setBusyKey(key);
    try {
      const res = await apiClient.exportPlan(key);
      const a = document.createElement("a");
      a.href = res.url;
      a.download = res.filename;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (err: any) {
      setExportErr(err?.message || "Could not generate cloud export link.");
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-serif text-3xl font-semibold tracking-tight text-navy-900">
          Exports &amp; Plan History
        </h1>
        <p className="mt-1 text-sm text-navy-700/75">
          Download ready-to-print guides for your venue team, ushers, and caterers.
          {amplifyMode ? " Generated on AWS Lambda and served via private 5-minute S3 links." : ""}
        </p>
      </div>

      {!hasActivePlan && (
        <div className="flex items-center gap-2.5 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-900">
          <AlertCircle className="h-4 w-4 shrink-0 text-amberbrand-700" />
          Generate a seating plan on Overview first to unlock your printable downloads.
        </div>
      )}

      {exportErr && (
        <div className="flex items-center gap-2.5 rounded-2xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-900">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-700" />
          {exportErr}
        </div>
      )}

      <section className="overflow-hidden rounded-3xl border border-[#DFD2BC] bg-white shadow-[0_14px_38px_-18px_rgba(15,27,51,0.14)]">
        <div className="border-b border-[#EFE5D5] bg-[#FAF5EC] px-5 py-3.5">
          <h2 className="font-serif text-xl font-semibold text-navy-900">Day-of Downloads</h2>
          <p className="text-xs text-navy-700/65">
            Always matches your latest verified seating plan.
          </p>
        </div>
        <div className="p-5 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {exportsList.map(({ key, href, title, detail, icon: Icon }) =>
            hasActivePlan ? (
              amplifyMode ? (
                <button
                  key={key}
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => handleCloudExport(key)}
                  className="group flex min-h-40 flex-col justify-between rounded-2xl border border-[#DFD2BC] bg-gradient-to-br from-white to-[#FAF3E6] p-5 text-left transition-all hover:-translate-y-0.5 hover:border-amberbrand-600 hover:shadow-[0_14px_28px_-14px_rgba(15,27,51,0.22)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amberbrand-600 disabled:opacity-60"
                >
                  <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#0F1B33] text-gold-300 shadow-sm">
                    {busyKey === key ? <Loader2 className="h-5 w-5 animate-spin" /> : <Icon className="h-5 w-5" />}
                  </span>
                  <span className="block">
                    <strong className="block font-serif text-lg text-navy-900">{title}</strong>
                    <span className="text-xs text-navy-700/75">{detail}</span>
                  </span>
                  <span className="text-xs font-semibold text-amberbrand-700 group-hover:underline">
                    {busyKey === key ? "Generating link..." : "Download (S3) →"}
                  </span>
                </button>
              ) : (
                <a
                  key={href}
                  href={href}
                  download
                  className="group flex min-h-40 flex-col justify-between rounded-2xl border border-[#DFD2BC] bg-gradient-to-br from-white to-[#FAF3E6] p-5 transition-all hover:-translate-y-0.5 hover:border-amberbrand-600 hover:shadow-[0_14px_28px_-14px_rgba(15,27,51,0.22)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amberbrand-600"
                >
                  <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#0F1B33] text-gold-300 shadow-sm">
                    <Icon className="h-5 w-5" />
                  </span>
                  <span className="block">
                    <strong className="block font-serif text-lg text-navy-900">{title}</strong>
                    <span className="text-xs text-navy-700/75">{detail}</span>
                  </span>
                  <span className="text-xs font-semibold text-amberbrand-700 group-hover:underline">
                    Download →
                  </span>
                </a>
              )
            ) : (
              <div
                key={href}
                className="flex min-h-40 flex-col justify-between rounded-2xl border border-[#E6DAC8] bg-ivory-50/70 p-5 opacity-60"
              >
                <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-navy-900/20 text-navy-700">
                  <Icon className="h-5 w-5" />
                </span>
                <span className="block">
                  <strong className="block font-serif text-lg text-navy-900">{title}</strong>
                  <span className="text-xs text-navy-700/75">{detail}</span>
                </span>
                <span className="text-xs font-medium text-navy-700/60">Waiting for seating plan</span>
              </div>
            )
          )}
        </div>
      </section>

      <section className="overflow-hidden rounded-3xl border border-[#DFD2BC] bg-white shadow-[0_14px_38px_-18px_rgba(15,27,51,0.14)]">
        <div className="border-b border-[#EFE5D5] bg-[#FAF5EC] px-5 py-3.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="h-5 w-5 text-amberbrand-600" />
            <h2 className="font-serif text-xl font-semibold text-navy-900">
              Saved Plan History ({versions.length})
            </h2>
          </div>
          <span className="text-xs text-navy-700/65">Saved automatically after every approval</span>
        </div>
        <div className="p-5 space-y-2.5 text-xs">
          {versions.length === 0 ? (
            <p className="text-navy-700/70">No saved versions yet — generate your first plan on Overview.</p>
          ) : (
            versions.map((v) => {
              const conflicts = v.violations.filter((x) => x.severity === "HARD").length;
              return (
                <div
                  key={v.planId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#EFE5D5] bg-[#FAF5EC] px-4 py-3"
                >
                  <div className="space-y-0.5">
                    <div className="font-semibold text-navy-900">
                      Version {v.versionNumber} ·{" "}
                      {v.source === "SOLVE"
                        ? "Initial Seating"
                        : v.source === "REPAIR"
                        ? "Gentle Update"
                        : "Manual Adjustment"}
                    </div>
                    <div className="text-navy-700/75 tabular-nums">
                      {Object.keys(v.assignments).length} seated · {v.wallTimeSeconds?.toFixed(2)}s
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant={v.status === "OPTIMAL" || v.status === "FEASIBLE" ? "success" : "danger"}>
                      {conflicts === 0 ? "Verified" : "Needs attention"}
                    </Badge>
                    <Badge variant="neutral">{conflicts} conflicts</Badge>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
};
