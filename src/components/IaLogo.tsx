import { useId } from "react";

interface IaLogoProps {
  className?: string;
}

/**
 * Official IA monogram emblem with interlocking cyan-to-magenta-to-coral gradient
 * and sweeping 3D orbital swoosh matching the approved Iqraful brand reference.
 */
export function IaLogo({ className = "h-10 w-12" }: IaLogoProps) {
  const uid = useId().replace(/:/g, "");
  const gradI = `iq-i-${uid}`;
  const gradA = `iq-a-${uid}`;
  const gradOrbit = `iq-o-${uid}`;

  return (
    <svg
      viewBox="0 0 120 88"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label="IA Official Logo"
    >
      <defs>
        <linearGradient id={gradI} x1="16" y1="8" x2="34" y2="74" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#00F0FF" />
          <stop offset="50%" stopColor="#2563EB" />
          <stop offset="100%" stopColor="#4F46E5" />
        </linearGradient>
        <linearGradient id={gradA} x1="40" y1="8" x2="98" y2="76" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0EA5E9" />
          <stop offset="32%" stopColor="#4F46E5" />
          <stop offset="68%" stopColor="#9333EA" />
          <stop offset="100%" stopColor="#EC4899" />
        </linearGradient>
        <linearGradient id={gradOrbit} x1="6" y1="54" x2="112" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="35%" stopColor="#EC4899" />
          <stop offset="72%" stopColor="#F43F5E" />
          <stop offset="100%" stopColor="#F97316" />
        </linearGradient>
      </defs>

      {/* Back portion of orbital ring */}
      <path
        d="M14 55C22 39 58 26 98 32"
        stroke={`url(#${gradOrbit})`}
        strokeWidth="5"
        strokeLinecap="round"
        opacity="0.72"
      />

      {/* Sleek geometric I */}
      <path
        d="M22 14H37L34 73H19L22 14Z"
        fill={`url(#${gradI})`}
      />
      <path
        d="M22 14H29L27.5 42H20.5L22 14Z"
        fill="#FFFFFF"
        fillOpacity="0.22"
      />

      {/* Sleek geometric A */}
      <path
        d="M55 12H72L101 73H83L77.2 59.5H52.5L47 73H30L55 12ZM64.2 31L57.2 47.5H72L64.2 31Z"
        fill={`url(#${gradA})`}
      />
      <path
        d="M55 12H64L53 40L44 40L55 12Z"
        fill="#FFFFFF"
        fillOpacity="0.18"
      />

      {/* Front glossy orbital swoosh */}
      <path
        d="M108 33C116 42 96 63 59 69C24 75 5 64 13 51C16 46 21 43 27 40"
        stroke={`url(#${gradOrbit})`}
        strokeWidth="6.2"
        strokeLinecap="round"
      />
      <path
        d="M106 34C112 41 94 59 60 65C29 70 11 63 14 53"
        stroke="#FFFFFF"
        strokeWidth="1.4"
        strokeLinecap="round"
        opacity="0.55"
      />
    </svg>
  );
}
