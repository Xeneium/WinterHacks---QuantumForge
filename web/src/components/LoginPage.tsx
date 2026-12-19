import React, { useEffect, useMemo, useRef, useState } from "react";
import { confirmSignUp, resendSignUpCode, resetPassword, signIn, signUp } from "aws-amplify/auth";
import {
  AlertCircle,
  ArrowRight,
  CalendarSync,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Eye,
  EyeOff,
  HeartHandshake,
  LayoutTemplate,
  Lock,
  Mail,
} from "lucide-react";
import { isAmplifyLive } from "../amplifyClient";
import { TableDerived } from "../generated/types";
import { buildLockedHallTables, classifyTable, computeLegendCounts, parseTableNumber } from "../lib/hallData";
import { cn } from "../lib/utils";
import { BrandLogo, BrandMark } from "./BrandLogo";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { SaathiWelcome } from "./SaathiWelcome";

interface LoginPageProps {
  tables?: TableDerived[];
  onExploreDemo: () => void;
  onExplore3D?: () => void;
  onSignedIn: (email: string) => void;
}

const GoldStar: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    className={cn("h-5 w-5 text-[#D9A441]", className)}
    fill="currentColor"
  >
    <path d="M12 0 L13.8 8.2 L20.5 3.5 L15.8 10.2 L24 12 L15.8 13.8 L20.5 20.5 L13.8 15.8 L12 24 L10.2 15.8 L3.5 20.5 L8.2 13.8 L0 12 L8.2 10.2 L3.5 3.5 L10.2 8.2 Z" />
  </svg>
);

const LeafSpray: React.FC<{ className?: string; flip?: boolean }> = ({ className, flip }) => (
  <svg
    aria-hidden="true"
    viewBox="0 0 120 48"
    className={cn("w-24 h-10 text-[#6F8266]/55", flip && "-scale-x-100", className)}
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
  >
    <path d="M6 38 Q45 24 110 12" />
    <path d="M24 31 C22 20, 32 16, 36 27" fill="currentColor" fillOpacity="0.22" />
    <path d="M48 25 C46 14, 57 11, 60 22" fill="currentColor" fillOpacity="0.22" />
    <path d="M74 19 C72 8, 83 6, 86 16" fill="currentColor" fillOpacity="0.22" />
    <path d="M36 30 C44 37, 50 32, 44 26" fill="currentColor" fillOpacity="0.18" />
    <path d="M62 24 C70 31, 76 26, 70 20" fill="currentColor" fillOpacity="0.18" />
  </svg>
);

const HallPreview: React.FC<{ tables: TableDerived[] }> = ({ tables }) => (
  <div className="rounded-2xl border border-[#d9c7a8] bg-[#f6eee2] p-3 shadow-[0_18px_45px_rgba(38,29,18,.16)] sm:p-5">
    <div className="rounded-xl border-2 border-[#bd9c71] bg-[#fffaf3] p-3 shadow-inner sm:p-5">
      <div className="mx-auto mb-3 w-1/2 rounded-b-xl border border-t-0 border-[#b99261] bg-[#f3dfbd] py-1.5 text-center font-serif text-xs font-semibold tracking-[.18em] text-[#5b3e27] sm:text-sm">STAGE</div>
      <div className="mx-auto mb-3 h-7 w-20 rounded-full border border-[#d4b475] bg-[#f9ead5] text-center text-[9px] leading-7 tracking-widest text-[#7d5b30] sm:h-9 sm:w-28 sm:leading-9">DANCE FLOOR</div>
      <div className="grid grid-cols-8 gap-x-1 gap-y-2 sm:gap-x-2 sm:gap-y-3" aria-label="Winter Hall: 56 tables in seven rows of eight">
        {tables.slice().sort((a, b) => parseTableNumber(a.id) - parseTableNumber(b.id)).map((table) => {
          const category = classifyTable(table);
          const color = category === "warm" ? "border-[#c58138] bg-[#f5d5ac] text-[#6a3b13]" : category === "accessible" ? "border-[#68967a] bg-[#d8ead8] text-[#31573c]" : category === "draughty" ? "border-[#779db7] bg-[#d9e8f2] text-[#315777]" : "border-[#c2b8a7] bg-[#eee9df] text-[#504a42]";
          return <div key={table.id} title={`${table.name} · ${category}`} className={`mx-auto flex aspect-square w-full max-w-11 items-center justify-center rounded-full border-2 font-semibold text-[9px] shadow-[0_2px_4px_rgba(40,26,9,.12)] sm:text-xs ${color}`}>{parseTableNumber(table.id)}</div>;
        })}
      </div>
      <div className="mx-auto mt-4 w-28 rounded-t-lg border border-b-0 border-[#b99261] bg-[#f2e3ce] py-1 text-center text-[9px] font-semibold tracking-widest text-[#5b3e27] sm:w-40 sm:text-[10px]">MAIN ENTRANCE</div>
    </div>
  </div>
);

export const LoginPage: React.FC<LoginPageProps> = ({
  tables,
  onExploreDemo,
  onExplore3D,
  onSignedIn,
}) => {
  const hallTables = useMemo(
    () => (tables && tables.length > 0 ? tables : buildLockedHallTables()),
    [tables]
  );
  const counts = useMemo(() => computeLegendCounts(hallTables), [hallTables]);

  const [scrolled, setScrolled] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [confirmationCode, setConfirmationCode] = useState("");
  const [authMode, setAuthMode] = useState<"signin" | "signup" | "confirm">("signin");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [infoModal, setInfoModal] = useState<"about" | "privacy" | null>(null);

  const emailInputRef = useRef<HTMLInputElement>(null);
  const amplifyLive = isAmplifyLive();

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 36);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const scrollToId = (id: string, focusEmail = false) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
    if (focusEmail) {
      window.setTimeout(() => emailInputRef.current?.focus(), 420);
    }
  };

  const validateEmail = (val: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val.trim());

  const switchAuthMode = (mode: "signin" | "signup") => {
    setAuthMode(mode);
    setErrorMsg(null);
    setInfoMsg(null);
    scrollToId("signin-card", true);
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    if (!validateEmail(email)) { setErrorMsg("Please enter a valid email address."); return; }
    if (password.length < 8) { setErrorMsg("Use a password with at least 8 characters."); return; }
    if (password !== confirmPassword) { setErrorMsg("Passwords do not match."); return; }
    if (!amplifyLive) { setErrorMsg("Account creation needs the AWS Cognito configuration. This local demo has no account service connected yet."); return; }
    setBusy(true);
    try {
      const result = await signUp({ username: email.trim(), password, options: { userAttributes: { email: email.trim() } } });
      if (result.isSignUpComplete) {
        setAuthMode("signin");
        setInfoMsg("Account created. Sign in with your email and password.");
      } else {
        setAuthMode("confirm");
        setInfoMsg("We sent a confirmation code to your email. Enter it below to finish creating your account.");
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not create your account.");
    } finally { setBusy(false); }
  };

  const handleConfirmSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!confirmationCode.trim()) { setErrorMsg("Enter the confirmation code from your email."); return; }
    setBusy(true);
    try {
      await confirmSignUp({ username: email.trim(), confirmationCode: confirmationCode.trim() });
      setAuthMode("signin");
      setConfirmationCode("");
      setInfoMsg("Your email is confirmed. Sign in to your workspace.");
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not confirm your account.");
    } finally { setBusy(false); }
  };

  const handleResendCode = async () => {
    setErrorMsg(null);
    if (!amplifyLive) { setErrorMsg("Email confirmation is unavailable in this local demo."); return; }
    setBusy(true);
    try {
      await resendSignUpCode({ username: email.trim() });
      setInfoMsg("A new confirmation code has been sent to your email.");
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not resend the confirmation code.");
    } finally { setBusy(false); }
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    if (!email.trim()) {
      setErrorMsg("Please enter your email address.");
      return;
    }
    if (!validateEmail(email)) {
      setErrorMsg("Please enter a valid email address (for example, host@example.com).");
      return;
    }
    if (!password) {
      setErrorMsg("Please enter your password.");
      return;
    }

    if (!amplifyLive) {
      setErrorMsg("Sign-in is not configured in this environment. Use \"Explore demo\" below.");
      return;
    }

    setBusy(true);
    try {
      const res = await signIn({ username: email.trim(), password });
      if (res.isSignedIn) {
        onSignedIn(email.trim());
      } else {
        setInfoMsg(`Additional sign-in step required: ${res.nextStep.signInStep}`);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Incorrect email or password. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleForgotPassword = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    if (!amplifyLive) {
      setInfoMsg("Password reset is not available in this environment.");
      return;
    }
    if (!validateEmail(email)) {
      setErrorMsg("Enter your valid email address first, then click Forgot password.");
      return;
    }
    setBusy(true);
    try {
      await resetPassword({ username: email.trim() });
      setInfoMsg("Password reset instructions have been sent to your email.");
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not start password reset.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen w-full overflow-x-hidden bg-[#FBF6EE] text-[#0F1B33] font-sans">
      {/* Sticky Top Navbar */}
      <header
        className={cn(
          "fixed top-0 inset-x-0 z-50 transition-colors duration-300 border-b",
          scrolled
            ? "bg-[#0F1B33] border-gold-400/20 shadow-md"
            : "bg-[#0F1B33]/80 backdrop-blur-md border-white/10"
        )}
      >
        <div className="mx-auto max-w-[1360px] px-4 sm:px-8 h-16 flex items-center justify-between gap-4">
          <a
            href="#hero"
            onClick={(e) => {
              e.preventDefault();
              scrollToId("hero");
            }}
            className="flex items-center text-ivory-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D9A441] rounded-xl"
          >
            <BrandLogo name="Baithak" tagline="Shaadi Seating" size="sm" tone="light" />
          </a>

          <nav aria-label="Landing sections" className="hidden md:flex items-center gap-7 text-sm text-ivory-100/90">
            <a
              href="#how-it-works"
              onClick={(e) => {
                e.preventDefault();
                scrollToId("how-it-works");
              }}
              className="hover:text-[#E6CFA3] transition-colors"
            >
              How it works
            </a>
            <a
              href="#explore-the-hall"
              onClick={(e) => {
                e.preventDefault();
                scrollToId("explore-the-hall");
              }}
              className="hover:text-[#E6CFA3] transition-colors"
            >
              Explore the hall
            </a>
            <a
              href="#features"
              onClick={(e) => {
                e.preventDefault();
                scrollToId("features");
              }}
              className="hover:text-[#E6CFA3] transition-colors"
            >
              Features
            </a>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => switchAuthMode("signin")}
              className="whitespace-nowrap rounded-lg border border-white/40 px-3 sm:px-3.5 py-1.5 text-xs sm:text-sm font-medium text-ivory-50 hover:bg-white/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D9A441]"
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => switchAuthMode("signup")}
              className="hidden sm:inline-flex whitespace-nowrap rounded-lg border border-white/40 px-3 py-1.5 text-xs sm:text-sm font-medium text-ivory-50 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D9A441]"
            >
              Create account
            </button>
            <button
              type="button"
              onClick={onExploreDemo}
              className="whitespace-nowrap rounded-lg bg-gradient-to-b from-[#D9A441] to-[#B98024] px-3 sm:px-4 py-1.5 text-xs sm:text-sm font-semibold text-navy-950 shadow-sm hover:brightness-105 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              Try the demo
            </button>
          </div>
        </div>
      </header>

      {/* SECTION 1 — HERO (mock1-hero.png) */}
      <section
        id="hero"
        className="relative min-h-screen w-full flex items-center bg-[#0B1528] pt-16 overflow-hidden"
      >
        <div className="pointer-events-none absolute inset-0">
          <img
            src="/login/hero-photo-hd.webp"
            width={1672}
            height={941}
            alt="Winter wedding reception hall with crystal chandeliers, arched windows, and floral stage"
            className="h-full w-full object-cover object-center"
          />
        </div>

        {/* Dark left & bottom legibility gradients */}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-r from-[#0B1528]/90 via-[#0B1528]/40 to-transparent lg:from-[#0B1528]/75 lg:via-[#0B1528]/20"
        />
        <div
          aria-hidden="true"
          className="absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-[#0B1528]/75 to-transparent"
        />

        {/* Foreground left railing roses crop */}
        <img
          src="/login/hero-flowers-left.webp"
          width={175}
          height={185}
          alt=""
          aria-hidden="true"
          className="pointer-events-none hidden sm:block absolute left-0 bottom-12 w-44 opacity-90"
        />

        <div className="relative z-10 mx-auto max-w-[1380px] w-full px-6 sm:px-14 py-16">
          <div className="max-w-2xl motion-safe:animate-[fadeIn_400ms_ease-out]">
            <h1 className="font-serif text-5xl sm:text-7xl lg:text-[96px] font-semibold tracking-tight leading-[1.01] bg-gradient-to-r from-[#FBF6EE] via-[#F4E3C1] to-[#D9A441] bg-clip-text text-transparent">
              A place for
              <br />
              everyone.
            </h1>
            <p className="mt-5 text-base sm:text-xl text-ivory-100/95 leading-relaxed max-w-md lg:max-w-xl">
              Seat 400 winter wedding guests in seconds — keeping elders near heaters, reserving wheelchair routes, and adjusting late WhatsApp RSVPs without shuffling everyone.
            </p>
            <div className="mt-4 flex flex-wrap gap-2 text-xs font-medium text-ivory-100">
              <span className="rounded-full border border-white/20 bg-white/10 px-3 py-1 backdrop-blur-xs">1 · Set guests &amp; family rules</span>
              <span className="rounded-full border border-white/20 bg-white/10 px-3 py-1 backdrop-blur-xs">2 · Auto-arrange 56 tables (2D &amp; 3D)</span>
              <span className="rounded-full border border-white/20 bg-white/10 px-3 py-1 backdrop-blur-xs">3 · Adapt late RSVPs &amp; share Hindi cards</span>
            </div>
            <div className="mt-7 flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={onExploreDemo}
                className="rounded-xl bg-gradient-to-b from-[#D9A441] to-[#B98024] px-7 py-3.5 text-base font-semibold text-navy-950 shadow-lg hover:brightness-105 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                Explore the demo
              </button>
              <button
                type="button"
                onClick={() => scrollToId("how-it-works")}
                className="rounded-xl border border-ivory-100/65 bg-navy-950/45 px-7 py-3.5 text-base font-medium text-ivory-50 backdrop-blur-xs hover:bg-white/15 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D9A441]"
              >
                See how it works
              </button>
            </div>
          </div>
        </div>

        {/* Scroll to discover */}
        <SaathiWelcome
          onTourHall={onExplore3D || onExploreDemo}
          onHowItWorks={() => scrollToId("how-it-works")}
          onExploreDemo={onExploreDemo}
        />
        <button
          type="button"
          onClick={() => scrollToId("how-it-works")}
          className="absolute bottom-14 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center gap-1 text-xs italic text-ivory-100/90 hover:text-white"
        >
          <span>Scroll to discover</span>
          <ChevronDown className="h-4 w-4 motion-safe:animate-bounce" />
        </button>

        {/* Cream Wave Divider with Leaves & Gold Star */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10">
          <div className="relative mx-auto max-w-[1360px] flex justify-between px-8 translate-y-4">
            <LeafSpray />
            <LeafSpray flip />
          </div>
          <svg viewBox="0 0 1440 72" className="w-full h-12 sm:h-16 block" preserveAspectRatio="none">
            <path d="M0,24 C360,72 1080,-12 1440,36 L1440,72 L0,72 Z" fill="#FBF6EE" />
            <path d="M0,24 C360,72 1080,-12 1440,36" fill="none" stroke="#D4B475" strokeWidth="1.5" />
          </svg>
          <div className="absolute left-1/2 bottom-4 -translate-x-1/2">
            <GoldStar className="h-5 w-5" />
          </div>
        </div>
      </section>

      {/* SECTION 2 — HOW IT WORKS + EXPLORE THE HALL (mock2-how.png) */}
      <section
        id="how-it-works"
        className="scroll-mt-16 relative bg-[#FBF6EE] pt-8 pb-20 sm:pt-12 sm:pb-24 overflow-hidden"
      >
        {/* Corner Branch Ornaments cropped from Mockup 2 */}
        <img
          src="/login/orn-mock2-tl.webp"
          loading="lazy"
          width={250}
          height={210}
          alt=""
          aria-hidden="true"
          className="pointer-events-none hidden lg:block absolute left-0 top-0 w-60 opacity-95"
        />
        <img
          src="/login/orn-mock2-tr.webp"
          loading="lazy"
          width={282}
          height={95}
          alt=""
          aria-hidden="true"
          className="pointer-events-none hidden lg:block absolute right-0 top-0 w-64 opacity-95"
        />
        <img
          src="/login/orn-mock2-br.webp"
          loading="lazy"
          width={242}
          height={135}
          alt=""
          aria-hidden="true"
          className="pointer-events-none hidden lg:block absolute right-0 bottom-10 w-56 opacity-95"
        />

        <div id="explore-the-hall" className="scroll-mt-16 relative z-10 mx-auto max-w-[1380px] px-5 sm:px-10">
          {/* Thin Gold Flourish + Header */}
          <div className="flex items-center justify-center gap-3 mb-3">
            <span className="h-px w-24 sm:w-44 bg-gradient-to-r from-transparent to-[#D4B475]" />
            <GoldStar className="h-4 w-4" />
            <span className="h-px w-24 sm:w-44 bg-gradient-to-l from-transparent to-[#D4B475]" />
          </div>
          <div className="text-center max-w-5xl mx-auto">
            <h2 className="font-serif text-3xl sm:text-4xl lg:text-[44px] font-semibold text-navy-900 leading-tight">
              From a beautiful room to a thoughtful plan.
            </h2>
            <p className="mt-2.5 text-sm sm:text-lg text-navy-700/80">
              Make every table work for the people who will gather around it.
            </p>
          </div>

          {/* 2-column grid: Cropped Top-down Hall (left) + 01/02/03 Steps (right) */}
          <div className="mt-8 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
            {/* Left: Cropped Top-down Hall + Compass + Caption + Real Computed Legend */}
            <div className="lg:col-span-6 space-y-3">
              <div className="relative mx-auto max-w-[640px]">
                {/* Compass N */}
                <div
                  aria-hidden="true"
                  className="absolute -right-5 top-2 z-20 hidden sm:flex flex-col items-center text-[11px] font-bold text-navy-900"
                >
                  <span>N</span>
                  <svg viewBox="0 0 16 20" className="h-4 w-3.5 fill-navy-900">
                    <polygon points="8,0 15,18 8,14 1,18" />
                  </svg>
                </div>

                <HallPreview tables={hallTables} />
              </div>

              <p className="text-center text-[11px] italic text-navy-700/70">
                Winter Hall · 56 tables · {counts.totalCapacity} guest places
              </p>

              {/* Computed Legend (12 / 30 / 6 / 8) */}
              <div
                aria-label="Hall table legend"
                className="mx-auto max-w-[560px] grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs text-navy-800 pt-1"
              >
                <div className="flex items-center gap-2">
                  <span className="h-4 w-4 rounded-full border-2 border-[#C77A1A] bg-amber-100 shrink-0" />
                  <span>
                    <strong>Warm table ({counts.warm})</strong>
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="h-4 w-4 rounded-full border-2 border-[#B7A88E] bg-ivory-50 shrink-0" />
                  <span>
                    <strong>Regular table ({counts.normal})</strong>
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="h-4 w-4 rounded-full border-2 border-[#3E7B50] bg-emerald-100 shrink-0" />
                  <span>
                    <strong>Accessible table ({counts.accessible})</strong>, near ramp, wider spacing
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="h-4 w-4 rounded-full border-2 border-[#2E75B6] bg-sky-100 shrink-0" />
                  <span>
                    <strong>Draught-aware table ({counts.draughty})</strong>, cooler zone
                  </span>
                </div>
              </div>
            </div>

            {/* Right: 01 / 02 / 03 Steps (exact wording from mock2-how.png) */}
            <div className="lg:col-span-6 divide-y divide-gold-300/70">
              <div className="py-6 flex items-start gap-5">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center text-[#6F7D63]">
                  <LayoutTemplate className="h-11 w-11 stroke-[1.4]" />
                </span>
                <div className="border-l border-gold-300/60 pl-5">
                  <div className="flex items-baseline gap-3">
                    <span className="font-serif italic text-2xl text-[#B98024]">01</span>
                    <h3 className="font-serif text-2xl sm:text-[26px] font-semibold text-navy-900">Know your hall</h3>
                  </div>
                  <p className="mt-1.5 text-sm sm:text-[15px] text-navy-700/80 leading-relaxed">
                    Understand your space — capacities, warmth and access — before you seat a single guest.
                  </p>
                </div>
              </div>

              <div className="py-6 flex items-start gap-5">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center text-[#6F7D63]">
                  <HeartHandshake className="h-11 w-11 stroke-[1.4]" />
                </span>
                <div className="border-l border-gold-300/60 pl-5">
                  <div className="flex items-baseline gap-3">
                    <span className="font-serif italic text-2xl text-[#B98024]">02</span>
                    <h3 className="font-serif text-2xl sm:text-[26px] font-semibold text-navy-900">Seat with care</h3>
                  </div>
                  <p className="mt-1.5 text-sm sm:text-[15px] text-navy-700/80 leading-relaxed">
                    Keep families, friends and special guest needs thoughtfully together.
                  </p>
                </div>
              </div>

              <div className="py-6 flex items-start gap-5">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center text-[#6F7D63]">
                  <CalendarSync className="h-11 w-11 stroke-[1.4]" />
                </span>
                <div className="border-l border-gold-300/60 pl-5">
                  <div className="flex items-baseline gap-3">
                    <span className="font-serif italic text-2xl text-[#B98024]">03</span>
                    <h3 className="font-serif text-2xl sm:text-[26px] font-semibold text-navy-900">Adapt gracefully</h3>
                  </div>
                  <p className="mt-1.5 text-sm sm:text-[15px] text-navy-700/80 leading-relaxed">
                    Adjust for late RSVPs or last-minute changes with the fewest moves.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Navy Wave into Section 3 */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0">
          <svg viewBox="0 0 1440 64" className="w-full h-12 block" preserveAspectRatio="none">
            <path d="M0,16 C420,64 1020,-8 1440,28 L1440,64 L0,64 Z" fill="#0F1B33" />
            <path d="M0,16 C420,64 1020,-8 1440,28" fill="none" stroke="#D4B475" strokeWidth="1.2" />
          </svg>
        </div>
      </section>

      {/* SECTION 3 — 3D INVITATION + SIGN IN (mock3-signin.png) */}
      <section id="features" className="scroll-mt-16 bg-[#0F1B33] text-ivory-50 relative overflow-hidden">
          {/* Subtle hall backdrop */}
        <img
          src="/login/hero-photo-hd.webp"
          loading="lazy"
          width={1672}
          height={941}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-15"
        />

        <div className="relative z-10 mx-auto max-w-[1380px] px-6 sm:px-10 py-10 sm:py-14 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          <div className="lg:col-span-5 space-y-4">
            <p className="text-sm font-medium text-[#E6CFA3]">
              See it in 3D before the big day.
            </p>
            <h2 className="font-serif text-4xl sm:text-[48px] font-semibold leading-[1.08] text-ivory-50">
              See the celebration before it begins.
            </h2>
            <p className="text-sm sm:text-base text-ivory-200/85 max-w-lg leading-relaxed">
              Explore your hall in a realistic 3D layout, refine seating, and feel the flow of your big day.
            </p>
            <div className="pt-1">
              <button
                type="button"
                onClick={onExplore3D || onExploreDemo}
                className="inline-flex items-center gap-2 rounded-full border border-[#D9A441] px-6 py-2.5 text-sm font-medium text-[#F4E3C1] hover:bg-[#D9A441]/15 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D9A441]"
              >
                Explore 3D hall <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="lg:col-span-7 flex justify-center lg:justify-end">
            <img
              src="/login/hall-iso-hd.webp"
              loading="lazy"
              width={1672}
              height={941}
              alt="Decorative isometric 3D cutaway illustration of a winter wedding hall"
              style={{
                maskImage: "radial-gradient(ellipse at center, black 64%, transparent 97%)",
                WebkitMaskImage: "radial-gradient(ellipse at center, black 64%, transparent 97%)",
              }}
              className="w-full max-w-[780px] drop-shadow-[0_14px_40px_rgba(217,164,65,0.25)]"
            />
          </div>
        </div>

        {/* Wavy Cream Divider with Gold Star */}
        <div className="relative z-10">
          <svg viewBox="0 0 1440 64" className="w-full h-11 block" preserveAspectRatio="none">
            <path d="M0,24 C360,64 1080,-8 1440,30 L1440,64 L0,64 Z" fill="#FBF6EE" />
            <path d="M0,24 C360,64 1080,-8 1440,30" fill="none" stroke="#D4B475" strokeWidth="1.5" />
          </svg>
          <div className="absolute left-1/2 bottom-2.5 -translate-x-1/2">
            <GoldStar className="h-5 w-5" />
          </div>
        </div>
      </section>

      {/* Cream "Ready to make room" + Sign-in Card */}
      <section className="relative bg-[#FBF6EE] py-10 sm:py-12 overflow-hidden">
        {/* Corner Ornaments cropped from Mockup 3 */}
        <img
          src="/login/orn-mock3-ml.webp"
          loading="lazy"
          width={165}
          height={210}
          alt=""
          aria-hidden="true"
          className="pointer-events-none hidden lg:block absolute left-0 top-2 w-40 opacity-95"
        />
        <img
          src="/login/orn-mock3-br.webp"
          loading="lazy"
          width={171}
          height={200}
          alt=""
          aria-hidden="true"
          className="pointer-events-none hidden lg:block absolute right-0 bottom-0 w-44 opacity-95"
        />

        <div className="relative z-10 mx-auto max-w-[1380px] px-6 sm:px-10 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          {/* Left Copy & Features */}
          <div className="lg:col-span-6 space-y-6">
            <div>
              <h2 className="font-serif text-4xl sm:text-[48px] font-semibold text-navy-900 leading-[1.08]">
                Ready to make room for everyone?
              </h2>
              <p className="mt-3 text-base sm:text-lg text-navy-700/80">
                Open your wedding workspace or explore the demo.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-3 border-t border-gold-300/60">
              <div className="flex items-start gap-3 pt-4">
                <HeartHandshake className="h-8 w-8 text-[#6F7D63] shrink-0 mt-0.5" />
                <div className="text-base font-medium text-navy-900">
                  Guest needs stay explicit
                </div>
              </div>
              <div className="flex items-start gap-3 pt-4 sm:border-l sm:border-gold-300/60 sm:pl-6">
                <ClipboardCheck className="h-8 w-8 text-[#6F7D63] shrink-0 mt-0.5" />
                <div className="text-base font-medium text-navy-900">
                  Review every change before approval
                </div>
              </div>
            </div>
          </div>

          {/* Right Sign-in Card */}
          <div id="signin-card" className="scroll-mt-24 lg:col-span-6 flex justify-center lg:justify-end">
            <div className="w-full max-w-[460px] rounded-2xl border border-ivory-300 bg-white p-7 sm:p-8 shadow-soft">
              <div className="mb-5 grid grid-cols-2 rounded-xl bg-ivory-100 p-1" role="tablist" aria-label="Account access">
                <button type="button" role="tab" aria-selected={authMode === "signin"} onClick={() => switchAuthMode("signin")} className={cn("rounded-lg px-3 py-2 text-sm font-semibold", authMode === "signin" ? "bg-white text-navy-950 shadow-sm" : "text-navy-700 hover:text-navy-950")}>Sign in</button>
                <button type="button" role="tab" aria-selected={authMode !== "signin"} onClick={() => switchAuthMode("signup")} className={cn("rounded-lg px-3 py-2 text-sm font-semibold", authMode !== "signin" ? "bg-white text-navy-950 shadow-sm" : "text-navy-700 hover:text-navy-950")}>Create account</button>
              </div>
              <h3 className="mb-1 font-serif text-2xl text-navy-950">{authMode === "signin" ? "Welcome back" : authMode === "signup" ? "Begin your workspace" : "Confirm your email"}</h3>
              <p className="mb-5 text-sm text-navy-700/80">{authMode === "signin" ? "Sign in with your existing account." : authMode === "signup" ? "Create an account to start planning." : `Enter the code sent to ${email}.`}</p>
              {errorMsg && (
                <div
                  role="alert"
                  className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-600" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {infoMsg && (
                <div className="mb-4 flex items-start gap-2 rounded-lg border border-emerald-200 bg-sage-50 px-3.5 py-2.5 text-xs text-sage-700">
                  <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-sage-600" />
                  <span>{infoMsg}</span>
                </div>
              )}

              <form onSubmit={authMode === "signup" ? handleSignUp : authMode === "confirm" ? handleConfirmSignUp : handleSignIn} className="space-y-4" noValidate>
                {authMode !== "confirm" && <>
                <div>
                  <label htmlFor="landing-email" className="block text-xs font-semibold text-navy-900 mb-1.5">
                    Email
                  </label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-navy-700/50" />
                    <input
                      ref={emailInputRef}
                      id="landing-email"
                      type="email"
                      autoComplete="email"
                      placeholder="Enter your email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="h-11 w-full rounded-lg border border-ivory-300 bg-white pl-9 pr-3 text-sm text-navy-900 placeholder:text-navy-700/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C77A1A]"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="landing-password" className="block text-xs font-semibold text-navy-900 mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-navy-700/50" />
                    <input
                      id="landing-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete={authMode === "signup" ? "new-password" : "current-password"}
                      placeholder="Enter your password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="h-11 w-full rounded-lg border border-ivory-300 bg-white pl-9 pr-10 text-sm text-navy-900 placeholder:text-navy-700/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C77A1A]"
                    />
                    <button
                      type="button"
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-navy-700/60 hover:text-navy-900"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
                </>}

                {authMode === "signup" && <div>
                  <label htmlFor="landing-confirm-password" className="block text-xs font-semibold text-navy-900 mb-1.5">Confirm password</label>
                  <input id="landing-confirm-password" type={showPassword ? "text" : "password"} autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="Enter your password again" className="h-11 w-full rounded-lg border border-ivory-300 bg-white px-3 text-sm text-navy-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C77A1A]" />
                </div>}

                {authMode === "confirm" && <div>
                  <label htmlFor="landing-confirmation-code" className="block text-xs font-semibold text-navy-900 mb-1.5">Email confirmation code</label>
                  <input id="landing-confirmation-code" type="text" inputMode="numeric" autoComplete="one-time-code" value={confirmationCode} onChange={(e) => setConfirmationCode(e.target.value)} placeholder="Enter your code" className="h-11 w-full rounded-lg border border-ivory-300 bg-white px-3 text-sm text-navy-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C77A1A]" />
                </div>}

                <button
                  type="submit"
                  disabled={busy}
                  className="h-11 w-full rounded-xl bg-gradient-to-b from-[#D9A441] to-[#B98024] text-sm font-semibold text-navy-950 shadow-sm hover:brightness-105 transition-all disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-900"
                >
                  {busy ? "Please wait..." : authMode === "signup" ? "Create account" : authMode === "confirm" ? "Confirm account" : "Sign in to your workspace"}
                </button>
              </form>

              {authMode === "confirm" && <button type="button" disabled={busy} onClick={handleResendCode} className="mt-3 w-full text-center text-xs font-medium text-navy-700 underline underline-offset-2 hover:text-navy-900">Resend code</button>}
              {authMode === "signin" && <div className="mt-3 text-center">
                <button
                  type="button"
                  onClick={handleForgotPassword}
                  className="text-xs font-medium text-navy-700 underline underline-offset-2 hover:text-navy-900"
                >
                  Forgot password?
                </button>
              </div>}

              {!amplifyLive && <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">Account sign-in and creation require AWS Cognito configuration. You can explore this local demo without an account.</p>}

              <div className="my-4 flex items-center gap-3 text-xs italic text-navy-700/65">
                <span className="h-px flex-1 bg-ivory-300" />
                <span>or</span>
                <span className="h-px flex-1 bg-ivory-300" />
              </div>

              <button
                type="button"
                onClick={onExploreDemo}
                className="h-11 w-full rounded-xl border border-navy-900/40 bg-white text-sm font-semibold text-navy-900 hover:bg-ivory-100 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C77A1A]"
              >
                Explore demo
              </button>
              <p className="mt-2 text-center text-[11px] text-navy-700/65">
                Demo data · seeded winter hall
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Navy Footer */}
      <footer className="bg-[#0F1B33] text-ivory-200 py-5 border-t border-gold-400/20">
        <div className="mx-auto max-w-[1360px] px-6 flex items-center justify-center gap-4 text-xs">
          <BrandMark size={24} />
          <span className="font-serif font-semibold text-ivory-50">Baithak</span>
          <span className="text-white/25">|</span>
          <button type="button" onClick={() => setInfoModal("about")} className="hover:text-white">
            About
          </button>
          <span className="text-white/25">|</span>
          <button type="button" onClick={() => scrollToId("how-it-works")} className="hover:text-white">
            How it works
          </button>
          <span className="text-white/25">|</span>
          <button type="button" onClick={() => setInfoModal("privacy")} className="hover:text-white">
            Privacy
          </button>
        </div>
      </footer>

      {/* About / Privacy Modal */}
      <Dialog open={infoModal !== null} onOpenChange={(open) => !open && setInfoModal(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {infoModal === "about" ? "About Baithak · Shaadi Seating Solver" : "Privacy & Demo Data"}
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-navy-700/85 leading-relaxed">
            {infoModal === "about"
              ? "Baithak (Shaadi Seating Solver) helps wedding hosts seat every guest across warm, accessible, and draught-aware tables while gently adapting to last-minute RSVPs."
              : "This local workspace uses seeded demo data (400 synthetic guests across 56 tables). No real personal guest data is collected or stored."}
          </p>
        </DialogContent>
      </Dialog>
    </div>
  );
};
