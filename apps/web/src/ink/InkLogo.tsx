import { type CSSProperties, useId } from "react";

import { PORCELAIN } from "./workshopMarks";
import "./inkLogo.css";

const ink = "var(--app-theme-accent, light-dark(#ce5826, #f47b46))";

// Keep the approved letter spacing even when the system has no Inter installed.
const lettering =
  "M20.31 -100V0H-0.02V-100ZM52.46 -40.34V0H32.91V-71.8H51.98L52.05 -53.32H49.17Q52.46 -62.74 58.64 -67.95Q64.82 -73.16 74.41 -73.16Q82.02 -73.16 87.66 -69.87Q93.29 -66.58 96.41 -60.32Q99.52 -54.06 99.52 -45.12V0H79.96V-41.61Q79.96 -48.77 76.49 -52.57Q73.01 -56.36 66.68 -56.36Q62.52 -56.36 59.31 -54.63Q56.1 -52.89 54.28 -49.35Q52.46 -45.8 52.46 -40.34ZM129.37 -20.94V-44.13H131.61L156.68 -71.8H179.59L147.34 -35.77H142.86ZM111.64 0V-100H131.19V0ZM158.12 0 135.48 -31.44 148.46 -45.14 181.09 0ZM213.47 0V-100H253.29Q264.1 -100 271.57 -96.74Q279.04 -93.48 282.9 -87.71Q286.75 -81.94 286.75 -74.27Q286.75 -68.48 284.53 -64.04Q282.3 -59.6 278.3 -56.68Q274.29 -53.77 268.89 -52.39V-52.06Q274.87 -51.58 279.77 -48.59Q284.67 -45.61 287.59 -40.42Q290.5 -35.23 290.5 -28.04Q290.5 -19.8 286.52 -13.47Q282.54 -7.14 274.76 -3.57Q266.97 0 255.58 0ZM233.47 -16.2H252.57Q260.89 -16.2 265.3 -19.65Q269.71 -23.11 269.71 -29.3Q269.71 -33.54 267.71 -36.66Q265.7 -39.78 261.96 -41.5Q258.21 -43.22 252.94 -43.22H233.47ZM233.47 -58.26H251.52Q256.08 -58.26 259.43 -59.82Q262.79 -61.39 264.61 -64.28Q266.44 -67.18 266.44 -71.13Q266.44 -76.91 262.51 -80.37Q258.58 -83.83 251.61 -83.83H233.47ZM324.47 1.36Q316.92 1.36 311.25 -1.93Q305.58 -5.21 302.47 -11.49Q299.35 -17.77 299.35 -26.68V-71.8H318.91V-30.19Q318.91 -23.05 322.42 -19.24Q325.92 -15.43 332.2 -15.43Q336.36 -15.43 339.57 -17.17Q342.77 -18.9 344.59 -22.47Q346.41 -26.04 346.41 -31.45V-71.8H365.97V0H346.89L346.83 -18.48H349.7Q346.41 -9.06 340.23 -3.85Q334.06 1.36 324.47 1.36ZM378.08 0V-71.8H397.63V0ZM387.83 -81.04Q383.07 -81.04 379.88 -84.03Q376.7 -87.03 376.7 -91.46Q376.7 -95.91 379.88 -98.88Q383.07 -101.85 387.8 -101.85Q392.59 -101.85 395.78 -98.89Q398.97 -95.92 398.97 -91.44Q398.97 -87.02 395.77 -84.03Q392.58 -81.04 387.83 -81.04ZM429.31 -100V0H409.76V-100ZM468.95 1.43Q459.86 1.43 452.93 -3.16Q446.01 -7.75 442.16 -16.14Q438.3 -24.53 438.3 -35.92Q438.3 -47.25 442.23 -55.62Q446.15 -63.98 453.05 -68.57Q459.96 -73.16 468.82 -73.16Q473.84 -73.16 477.82 -71.72Q481.79 -70.28 484.8 -67.64Q487.81 -65 489.85 -61.34H490.07V-100H509.62V0H490.35V-11.13H490.05Q488.14 -7.25 485.1 -4.43Q482.06 -1.61 478.01 -0.09Q473.96 1.43 468.95 1.43ZM474.19 -14.49Q479.29 -14.49 483.04 -17.15Q486.79 -19.81 488.84 -24.64Q490.89 -29.47 490.89 -35.94Q490.89 -42.45 488.84 -47.24Q486.8 -52.03 483.05 -54.67Q479.29 -57.32 474.19 -57.32Q469.26 -57.32 465.65 -54.75Q462.03 -52.18 460.08 -47.41Q458.13 -42.64 458.13 -35.94Q458.13 -29.26 460.08 -24.45Q462.04 -19.64 465.66 -17.06Q469.28 -14.49 474.19 -14.49Z";

/** The signature the nib signs, ending in the loop his pen lifts from. */
const SIGNATURE =
  "M123 104C136 98 144 94 156 98C185 107 185 113 226 102C263 92 279 92 307 103C338 115 351 104 374 99C406 91 419 102 447.36 102C459.84 102 478.56 77.04 466.08 79.12C452.56 81.2 457.76 107.2 478.56 107.2Q492.08 107.2 505.6 100.96";

/**
 * The splash screen's loop-free wave, narrowed to end flush under the `d` (its round cap meets the
 * letter's right edge), for the wordmark without the nib, where the signing loop has no pen to join.
 */
const UNDERLINE =
  "M123 104C135.43 98 143.08 94 154.56 98C182.29 107 182.29 113 221.49 102C256.88 92 272.18 92 298.95 103C328.59 115 341.02 104 363.02 99C393.62 91 404.14 102 429 102";

/**
 * The lettering with its orange signature. The nib character signs it by default; `nib={false}`
 * drops him for the splash screen's plain wave and crops the viewBox to the lettering, for the
 * corners where he would crowd the header. The bots keep him through `InkNibLogo`.
 */
export function InkBuildWordmark({
  className = "h-9 w-auto shrink-0",
  nib = true,
}: {
  className?: string;
  nib?: boolean;
}) {
  return (
    <svg
      role="img"
      aria-label="Ink Build"
      viewBox={nib ? "114 -31 500 155" : "114 12 324 106"}
      className={className}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        transform="translate(120 80.6204) scale(.612409)"
        d={lettering}
        fill="var(--foreground)"
      />
      <Signature nib={nib} />
    </svg>
  );
}

export function InkNibLogo({ className }: { className?: string | undefined }) {
  return (
    <svg
      viewBox="451 -26 142 142"
      className={className}
      aria-hidden="true"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Signature icon />
    </svg>
  );
}

function Signature({ icon = false, nib = true }: { icon?: boolean; nib?: boolean }) {
  const id = useId();
  const paper = `url(#${id})`;
  const edge = `light-dark(${PORCELAIN.ink}, ${ink})`;
  return (
    <>
      <defs>
        <linearGradient id={id} x1=".15" x2=".36" y1="0" y2="1">
          <stop stopColor={PORCELAIN.highlight} />
          <stop offset=".72" stopColor={PORCELAIN.face} />
          <stop offset="1" stopColor={PORCELAIN.shadow} />
        </linearGradient>
      </defs>
      {!icon && (
        <path
          data-ink-signature=""
          pathLength="1"
          d={nib ? SIGNATURE : UNDERLINE}
          fill="none"
          stroke={ink}
          strokeWidth="6"
        />
      )}
      {nib && (
        <g
          transform="translate(505.6 100.96)"
          data-pen-track=""
          style={{ "--signature": `path("${SIGNATURE}")` } as CSSProperties}
        >
          <g transform="scale(1.04) translate(-70 -119)">
            <g data-signing-nib="" fill="none" stroke={ink} strokeWidth="6.65">
              <g transform="rotate(9.043 70 119)">
                <path
                  d="M50 74Q51 84 46 93Q62 102 67 116Q70 122 73 116Q78 102 94 93Q89 84 90 74Z"
                  fill={ink}
                  stroke={ink}
                  strokeWidth="2.1"
                />
                <path
                  d="M70 90C69 92 64.5 95 64.5 98.5A5.5 5.5 0 0 0 75.5 98.5C75.5 95 71 92 70 90Z"
                  fill={PORCELAIN.highlight}
                  stroke={PORCELAIN.highlight}
                  strokeWidth="1"
                />
                <path d="M70 101V115" fill="none" stroke={PORCELAIN.highlight} strokeWidth="3.3" />
                <path
                  d="M53 28V17Q53 9 64 9H76Q87 9 87 17V28Z"
                  fill={ink}
                  stroke={ink}
                  strokeWidth="2.1"
                />
                <path d="M63 15H77" fill="none" stroke={PORCELAIN.highlight} strokeWidth="3.1" />
                <path
                  d="M70 80C45 80 33 69 33 50C33 27 48 19 70 19C92 19 107 27 107 50C107 69 95 80 70 80Z"
                  fill={paper}
                  stroke={edge}
                  strokeWidth="5.8"
                />
                <g
                  data-gaze=""
                  transform="translate(70 49) scale(1.08) translate(-1.4 -.5)"
                  fill={PORCELAIN.ink}
                  stroke="none"
                >
                  <g data-pen-eyes="" data-eyes="">
                    {[-11, 11].map((x) => (
                      <g key={x}>
                        <rect x={x - 4.4} y="-7.5" width="8.8" height="15" rx="4.4" />
                        <circle cx={x - 1} cy="-3.2" r="1.55" fill={PORCELAIN.highlight} />
                      </g>
                    ))}
                  </g>
                  <path
                    data-pen-smile=""
                    d="M-7 9H7C6 19 -6 19 -7 9Z"
                    stroke={PORCELAIN.ink}
                    strokeWidth="1.7"
                  />
                </g>
                {[
                  "translate(40 74) rotate(31) scale(-1 1)",
                  "translate(114.872 40.289) rotate(14.608)",
                ].map((transform, index) => (
                  <g key={transform} transform={transform}>
                    <path
                      data-wave={index === 1 ? "" : undefined}
                      d="M-9 0C-9 -6 -5 -9 1 -9C6 -9 10 -5 10 0C10 6 6 9 -1 9Q-10 9 -9 0Z"
                      fill={paper}
                      stroke={PORCELAIN.ink}
                      strokeWidth="5.2"
                    />
                  </g>
                ))}
                <g transform="translate(117 30) scale(0.975) translate(-117 -30)">
                  <path d="M121 19L123 13M128 23L133 18" fill="none" stroke={ink} strokeWidth="3" />
                </g>
              </g>
            </g>
          </g>
        </g>
      )}
    </>
  );
}
