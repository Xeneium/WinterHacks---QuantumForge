import React, { Suspense, useCallback, useEffect, useState } from "react";
import { signOut } from "aws-amplify/auth";
import { apiClient, FullAppState, isAmplifyLive, subscribeAmplifySolveRun } from "./amplifyClient";
import { AppShell, QuickIntent, Screen } from "./components/AppShell";
import { ChangesView } from "./components/ChangesView";
import { ExportView } from "./components/ExportView";
import { GuestsView } from "./components/GuestsView";
import { LoginPage } from "./components/LoginPage";
import { OverviewAndVenue } from "./components/OverviewAndVenue";
import { SeatingPlanScreen } from "./components/SeatingPlanScreen";
import { Button } from "./components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card";
import { Lang } from "./i18n";

const Hall3DPreviewPage = React.lazy(() => import("./components/CinematicHallPage"));

export function App() {
  const isInitial3d = typeof window !== "undefined" && window.location.pathname === "/3d";
  const [appState, setAppState] = useState<FullAppState | null>(null);
  const [authenticated, setAuthenticated] = useState(isInitial3d);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>(isInitial3d ? "3d" : "overview");
  const [selectedTableId, setSelectedTableId] = useState<string | null>("T17");
  const [lang, setLang] = useState<Lang>("en");
  const [progress, setProgress] = useState<import("./amplifyClient").RunProgress | null>(null);
  useEffect(() => {
    const update = (e: Event) => setProgress((e as CustomEvent).detail);
    window.addEventListener("baithak-run", update);
    return () => window.removeEventListener("baithak-run", update);
  }, []);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [profileInput, setProfileInput] = useState("balanced");
  const [quickSignal, setQuickSignal] = useState<{ nonce: number; intent: QuickIntent } | null>(null);

  const navigateScreen = useCallback((next: Screen) => {
    setScreen(next);
    if (typeof window !== "undefined") {
      const targetPath = next === "3d" ? "/3d" : "/";
      if (window.location.pathname !== targetPath) {
        window.history.pushState({ screen: next }, "", targetPath);
      }
    }
  }, []);

  const handleQuickIntent = useCallback(
    (intent: QuickIntent) => {
      const nextSignal = { nonce: Date.now() + Math.random(), intent };
      setQuickSignal(nextSignal);
      if (intent === "add-guest") {
        navigateScreen("guests");
      } else if (intent === "rules") {
        navigateScreen("rules");
      } else if (intent === "move-guest" || intent === "test-surprise") {
        navigateScreen("plan");
      } else if (intent === "edit-hall") {
        navigateScreen("venue");
      } else if (intent === "tour-3d") {
        navigateScreen("3d");
      } else if (intent === "whatsapp-rsvp" || intent === "share-card") {
        navigateScreen("changes");
      } else {
        navigateScreen("export");
      }
    },
    [navigateScreen]
  );

  useEffect(() => {
    const onPop = () => {
      if (window.location.pathname === "/3d") {
        setAuthenticated(true);
        setScreen("3d");
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const next = await apiClient.getState();
      setAppState(next);
      setErrorMsg(null);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to load state from backend");
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!appState?.problem?.eventId) return;
    return subscribeAmplifySolveRun(appState.problem.eventId, () => {
      refresh();
    });
  }, [appState?.problem?.eventId, refresh]);

  const runAction = async (fn: () => Promise<FullAppState>): Promise<void> => {
    setProgress(null);
    setBusy(true);
    setErrorMsg(null);
    try {
      const next = await fn();
      setAppState(next);
    } catch (err: any) {
      setErrorMsg(err?.message || "Action failed");
    } finally {
      setBusy(false);
    }
  };

  if (!appState) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-ivory-100 p-6">
        <Card className="max-w-md w-full">
          <CardHeader>
            <CardTitle>Baithak · Shaadi Seating</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-navy-700/80">
            {errorMsg ? (
              <div className="space-y-3">
                <p className="text-red-700">{errorMsg}</p>
                <Button onClick={refresh} size="sm">Retry</Button>
              </div>
            ) : (
              "Loading winter wedding workspace..."
            )}
          </CardContent>
        </Card>
      </main>
    );
  }

  const guestCount = appState.problem.guests.length;
  const tableCount = appState.derivedTables.length;

  if (!authenticated) {
    return (
      <LoginPage
        tables={appState.derivedTables}
        onExploreDemo={() => {
          setUserEmail(null);
          setAuthenticated(true);
          navigateScreen("overview");
        }}
        onExplore3D={() => {
          setUserEmail(null);
          setAuthenticated(true);
          navigateScreen("3d");
        }}
        onSignedIn={(email) => {
          setUserEmail(email);
          setAuthenticated(true);
          navigateScreen("overview");
        }}
      />
    );
  }

  const hasRules =
    (appState.problem.rules.keepApart?.length ?? 0) > 0 ||
    (appState.problem.rules.mustSitTogether?.length ?? 0) > 0 ||
    (appState.problem.rules.pins?.length ?? 0) > 0;

  const solvePlan = async () => {
    await runAction(async () => {
      const result = await apiClient.solve(profileInput, false);
      return result;
    });
  };

  const attending = appState.problem.guests.length;
  const seated = Object.keys(appState.activePlan?.assignments || {}).length;
  const unseated = Math.max(0, attending - seated);
  const hardConflicts = appState.activePlan?.violations.filter((v) => v.severity === "HARD").length ?? 0;

  const totalCapacity = appState.derivedTables.reduce((sum, t) => sum + t.capacity, 0);

  return (
    <AppShell
      screen={screen}
      onNavigate={navigateScreen}
      onQuickIntent={handleQuickIntent}
      eventName={appState.problem.eventName}
      guestCount={guestCount}
      tableCount={tableCount}
      totalCapacity={totalCapacity}
      hasActivePlan={Boolean(appState.activePlan)}
      planStatus={appState.activePlan?.status ?? null}
      planVersion={appState.activePlan?.versionNumber ?? null}
      hardConflicts={hardConflicts}
      activeDisruptionsCount={(appState.activeDisruptions || []).length}
      hasPendingChange={Boolean(appState.pendingRepair)}
      hasSavedVersions={appState.versions.length > 0}
      hasRules={hasRules}
      isAmplify={isAmplifyLive()}
      userEmail={userEmail}
      lang={lang}
      onToggleLang={() => setLang((l) => (l === "en" ? "hi" : "en"))}
      onSignOut={async () => {
        if (isAmplifyLive() && userEmail) {
          try { await signOut(); } catch (err: any) { setErrorMsg(err?.message || "Could not sign out"); return; }
        }
        setAuthenticated(false);
        setUserEmail(null);
      }}
    >
      {appState.activePlan?.precomputedBaseline && (
        <div className="mb-3 text-sm font-semibold">Demo data · Precomputed baseline · {Object.keys(appState.activePlan.assignments).length} guests</div>
      )}
      {progress && <div role="status" className="mb-3 rounded-xl bg-slate-900 px-4 py-3 text-white">
        {progress.status} · {progress.seconds}s · {progress.detail} <small>{progress.runId}</small>
      </div>}
      {errorMsg && (
        <div role="alert" className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {errorMsg}
        </div>
      )}

      {screen === "overview" && (
        <OverviewAndVenue
          mode="overview"
          problem={appState.problem}
          derivedTables={appState.derivedTables}
          activePlan={appState.activePlan}
          pendingDiagnosis={appState.pendingDiagnosis}
          runState={appState.runState}
          busy={busy}
          selectedTableId={selectedTableId}
          onSelectTable={setSelectedTableId}
          onSolve={solvePlan}
          onSaveVenue={(v) => runAction(() => apiClient.updateVenue(v))}
          onApplyRelaxation={(kind, params) => runAction(() => apiClient.applyRelaxation(kind, params))}
          onNavigate={navigateScreen}
          onQuickIntent={handleQuickIntent}
          hasPendingChange={Boolean(appState.pendingRepair)}
        />
      )}

      {screen === "3d" && (
        <Suspense
          fallback={
            <div className="flex h-[calc(100vh-88px)] items-center justify-center bg-navy-950 text-ivory-100 text-sm">
              Loading 3D Hall Preview...
            </div>
          }
        >
          <Hall3DPreviewPage
            problem={appState.problem}
            derivedTables={appState.derivedTables}
            activePlan={appState.activePlan}
            selectedTableId={selectedTableId}
            onSelectTable={setSelectedTableId}
            onGo2D={() => navigateScreen("plan")}
          />
        </Suspense>
      )}

      {(screen === "guests" || screen === "rules") && (
        <GuestsView
          problem={appState.problem}
          derivedTables={appState.derivedTables}
          activePlan={appState.activePlan}
          busy={busy}
          subTab={screen === "rules" ? "rules" : "guests"}
          onChangeSubTab={(t) => navigateScreen(t === "rules" ? "rules" : "guests")}
          quickSignal={quickSignal}
          onContinueToPlan={() => navigateScreen("plan")}
          onImportCsv={(file) => runAction(() => apiClient.importGuestsCsv(file))}
          onAddKeepApart={(rule) => runAction(() => apiClient.addKeepApart(rule))}
          onDeleteKeepApart={(id) => runAction(() => apiClient.deleteKeepApart(id))}
          onPinGuest={(gid, tid) => runAction(() => apiClient.setPin(gid, tid))}
          onParseNatural={(text) => apiClient.parseNaturalRules(text)}
        />
      )}

      {(screen === "plan" || screen === "venue") && (
        <SeatingPlanScreen
          problem={appState.problem}
          derivedTables={appState.derivedTables}
          activePlan={appState.activePlan}
          pendingRepair={appState.pendingRepair}
          activeDisruptions={appState.activeDisruptions || []}
          busy={busy}
          initialRoomMode={screen === "venue" ? "edit" : "2d"}
          quickSignal={quickSignal}
          onSaveVenue={(v) => runAction(() => apiClient.updateVenue(v))}
          onOpenFull3D={() => navigateScreen("3d")}
          onNextToChanges={() => navigateScreen("changes")}
          onSolve={solvePlan}
          onValidateEdit={(gid, tid) => apiClient.validateEdit(gid, tid)}
          onCommitEdit={(gid, tid) => runAction(() => apiClient.commitEdit(gid, tid))}
          onDisruption={(kind, targetId) => runAction(() => apiClient.triggerDisruption(kind, targetId))}
          onRebalanceDisruption={() => runAction(() => apiClient.rebalanceDisruption())}
          onDecideRepair={(approved) => runAction(() => apiClient.decideRsvp(approved))}
        />
      )}

      {screen === "changes" && (
        <ChangesView
          problem={appState.problem}
          derivedTables={appState.derivedTables}
          activePlan={appState.activePlan}
          pendingRepair={appState.pendingRepair}
          pendingDiagnosis={appState.pendingDiagnosis}
          runState={appState.runState}
          busy={busy}
          quickSignal={quickSignal}
          onSubmitRsvp={(ch) => runAction(() => apiClient.submitRsvp(ch))}
          onDecideRsvp={(approved) => runAction(() => apiClient.decideRsvp(approved))}
          onCloseTableAndRepair={(venue) =>
            runAction(async () => {
              await apiClient.updateVenue(venue);
              return apiClient.solve(profileInput, false);
            })
          }
          onApplyRelaxation={(kind, params) => runAction(() => apiClient.applyRelaxation(kind, params))}
          onParseWhatsapp={(message) => apiClient.parseWhatsappRsvp(message)}
          onLoadFamilyCard={(partyId, cardLang, usePending) =>
            apiClient.getFamilyShareCard(partyId, cardLang, usePending)
          }
        />
      )}

      {screen === "export" && (
        <ExportView
          versions={appState.versions}
          hasActivePlan={Boolean(appState.activePlan)}
        />
      )}
    </AppShell>
  );
}

export default App;
