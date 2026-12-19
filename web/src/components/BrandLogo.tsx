import React from "react";
import { cn } from "../lib/utils";

interface BrandMarkProps {
  size?: number;
  className?: string;
}

/**
 * Baithak custom geometric crest:
 * An Indian jharokha/mandap arch crowning a golden banquet table surrounded
 * by six seat jewels (marigold for warmth, sage for step-free care, ivory for family).
 */
export const BrandMark: React.FC<BrandMarkProps> = ({ size = 38, className }) => {
  const uid = React.useId().replace(/:/g, "");
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      <defs>
        <linearGradient id={`baithak-bg-${uid}`} x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1B2E54" />
          <stop offset="100%" stopColor="#0B1528" />
        </linearGradient>
        <linearGradient id={`baithak-gold-${uid}`} x1="12" y1="10" x2="52" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F9E8C8" />
          <stop offset="50%" stopColor="#DDA643" />
          <stop offset="100%" stopColor="#AE6E18" />
        </linearGradient>
      </defs>

      {/* Deep midnight squircle crest */}
      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="16"
        fill={`url(#baithak-bg-${uid})`}
        stroke={`url(#baithak-gold-${uid})`}
        strokeWidth="2.4"
      />
      <rect
        x="5.5"
        y="5.5"
        width="53"
        height="53"
        rx="13"
        stroke="#E6CFA3"
        strokeOpacity="0.22"
        strokeWidth="1"
      />

      {/* Mandap / Jharokha crowning arch */}
      <path
        d="M14 27 C14 19, 24 17, 32 11 C40 17, 50 19, 50 27"
        stroke={`url(#baithak-gold-${uid})`}
        strokeWidth="2.2"
        strokeLinecap="round"
      />

      {/* Golden round banquet table */}
      <circle
        cx="32"
        cy="36"
        r="10.2"
        fill="#1E345B"
        stroke={`url(#baithak-gold-${uid})`}
        strokeWidth="2.3"
      />

      {/* Hospitality diya/diamond flame at center */}
      <path d="M32 30.5 L35.4 36 L32 41.5 L28.6 36 Z" fill={`url(#baithak-gold-${uid})`} />

      {/* Six banquet seat pearls around the table */}
      <circle cx="32" cy="19.5" r="2.7" fill="#E6A546" />
      <circle cx="46.3" cy="27.8" r="2.7" fill="#F3E3C3" />
      <circle cx="46.3" cy="44.2" r="2.7" fill="#6FB37C" />
      <circle cx="32" cy="52.5" r="2.7" fill="#F3E3C3" />
      <circle cx="17.7" cy="44.2" r="2.7" fill="#6FB37C" />
      <circle cx="17.7" cy="27.8" r="2.7" fill="#F3E3C3" />
    </svg>
  );
};

interface BrandLogoProps {
  name?: string;
  tagline?: string;
  size?: "sm" | "md";
  tone?: "light" | "dark";
  className?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({
  name = "Baithak",
  tagline = "Shaadi Seating",
  size = "md",
  tone = "light",
  className,
}) => {
  const iconPx = size === "sm" ? 32 : 38;
  return (
    <span className={cn("inline-flex items-center gap-2.5 select-none", className)}>
      <BrandMark size={iconPx} className="drop-shadow-[0_4px_14px_rgba(217,164,65,0.28)]" />
      <span className="leading-none text-left">
        <span
          className={cn(
            "flex items-center gap-1.5 font-serif font-semibold tracking-tight",
            size === "sm" ? "text-[17px]" : "text-[20px]",
            tone === "light" ? "text-ivory-50" : "text-navy-900"
          )}
        >
          <span>{name}</span>
          <span
            aria-hidden="true"
            className="inline-block h-1.5 w-1.5 rounded-full bg-[#D9A441]"
          />
        </span>
        {tagline && (
          <span
            className={cn(
              "mt-0.5 block text-[10px] font-medium uppercase tracking-[0.16em]",
              tone === "light" ? "text-gold-300/85" : "text-amberbrand-700"
            )}
          >
            {tagline}
          </span>
        )}
      </span>
    </span>
  );
};
