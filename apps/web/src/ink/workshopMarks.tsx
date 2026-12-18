import { useId, type CSSProperties, type ReactNode } from "react";

import { observeVisibleAnimation } from "../lib/visibleAnimation";
import type { BotActivity } from "./botRoster.logic";
import "./workshopMarks.css";

// Only the active portrait attaches a listener. Keep pointer traffic out of React and the viewer.
export function followPointer(svg: SVGSVGElement | null) {
  const win = svg?.ownerDocument.defaultView;
  if (!svg || !win) return;
  const stopObserving = observeVisibleAnimation(svg);
  let frame = 0;
  let timer = 0;
  const rest = () => {
    win.cancelAnimationFrame(frame);
    win.clearTimeout(timer);
    frame = 0;
    svg.style.removeProperty("--look-x");
    svg.style.removeProperty("--look-y");
  };
  const move = (event: PointerEvent) => {
    if (
      event.pointerType === "touch" ||
      event.buttons !== 0 ||
      svg.style.getPropertyValue("--visible-animation-state") !== "running"
    )
      return;
    win.cancelAnimationFrame(frame);
    frame = win.requestAnimationFrame(() => {
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = event.clientX - rect.left - rect.width / 2;
      const y = event.clientY - rect.top - rect.height / 2;
      const length = Math.hypot(x, y, 60);
      svg.style.setProperty("--look-x", String(x / length));
      svg.style.setProperty("--look-y", String(y / length));
      win.clearTimeout(timer);
      timer = win.setTimeout(rest, 1800);
    });
  };
  win.addEventListener("pointermove", move, { passive: true });
  win.addEventListener("blur", rest);
  svg.ownerDocument.addEventListener("pointerleave", rest);

  return () => {
    rest();
    win.removeEventListener("pointermove", move);
    win.removeEventListener("blur", rest);
    svg.ownerDocument.removeEventListener("pointerleave", rest);
    stopObserving?.();
  };
}

function Joint({
  pin,
  turn,
  nod,
  wave,
  children,
}: {
  pin: string;
  turn: number;
  nod: number;
  wave: number;
  children: ReactNode;
}) {
  const style = {
    transformOrigin: pin,
    "--turn": `${turn}deg`,
    "--nod": `${nod}deg`,
    "--wave": `${wave}deg`,
  } as CSSProperties;
  return (
    <g data-joint="" style={style}>
      {children}
    </g>
  );
}

// Neutral artwork colors stay fixed against both sidebar backgrounds.
export const PORCELAIN = {
  highlight: "#ffffff",
  face: "#f8f8f8",
  shadow: "#e3e3e3",
  cursor: "#fbfbfb",
  ink: "#252525",
};
const outline = `light-dark(${PORCELAIN.ink}, var(--bot-accent))`;

const metal = `light-dark(${PORCELAIN.ink}, #d8d8d8)`;

function Shell({ d }: { d: string }) {
  return <path data-face="" d={d} fill="var(--bot-paper)" stroke={outline} strokeWidth="5.8" />;
}

function NibHand() {
  return (
    <path
      data-hand=""
      d="M-9 0C-9 -6 -5 -9 1 -9C6 -9 10 -5 10 0C10 6 6 9 -1 9Q-10 9 -9 0Z"
      fill="var(--bot-paper)"
      stroke={outline}
      strokeWidth="5.2"
    />
  );
}

function Wheel({ x }: { x: number }) {
  return (
    <Joint pin={`${x}px 102px`} turn={62} nod={0} wave={85}>
      <circle cx={x} cy="102" r="10.5" fill="var(--bot-paper)" stroke="none" />
      <path d={`M${x} 102l6 -3`} strokeWidth="3.6" />
      <circle cx={x} cy="102" r="3.8" fill={PORCELAIN.ink} stroke="none" />
    </Joint>
  );
}

function ScissorHalf() {
  return (
    <>
      <Tool
        d="M73 72L104 43C95 23 116 6 135 17C157 33 135 63 114 54L86 80Z"
        inset="M105 31Q111 15 129 19"
      />
      <ellipse cx="121" cy="34" rx="12.5" ry="11" fill="var(--bot-paper)" stroke="none" />
      <Shell d="M89 66L79 86Q68 113 41 126Q47 98 72 66Z" />
    </>
  );
}

function Rotor() {
  return (
    <>
      <path d="M0 0V26" strokeWidth="5.7" />
      <g data-motion="rotor">
        <Tool d="M0 0Q-20 -14 -28 -5Q-36 4 0 0Q19 14 28 5Q35 -4 0 0Z" />
        <circle cx="0" cy="0" r="5.6" fill="var(--bot-accent)" stroke="none" />
      </g>
    </>
  );
}

function DrillBit() {
  const clip = useId();
  return (
    <>
      <path d="M113 45H146" stroke={metal} strokeWidth="7.5" />
      <clipPath id={clip}>
        <rect x="118" y="40" width="26" height="10" rx="2" />
      </clipPath>
      <g clipPath={`url(#${clip})`}>
        <path
          data-motion="flutes"
          d="M102 49l6 -8m4 8l6 -8m4 8l6 -8m4 8l6 -8m4 8l6 -8"
          stroke={`light-dark(${PORCELAIN.highlight}, ${PORCELAIN.ink})`}
          strokeWidth="2.6"
        />
      </g>
    </>
  );
}

function Pin({ cx, cy, r }: { cx: number; cy: number; r: number }) {
  return (
    <>
      <circle cx={cx} cy={cy} r={r} fill="var(--bot-paper)" stroke={outline} strokeWidth="4.7" />
      <circle cx={cx} cy={cy} r="2.5" fill={PORCELAIN.ink} stroke="none" />
    </>
  );
}

function Tool({ d, inset }: { d: string; inset?: string }) {
  return (
    <>
      <path d={d} fill="var(--bot-accent)" strokeWidth="2.1" />
      {inset && <path d={inset} stroke={PORCELAIN.highlight} strokeWidth="3.1" />}
    </>
  );
}

function Tip({ d }: { d: string }) {
  return <path d={d} stroke={metal} strokeWidth="5.3" />;
}

function Face({ activity, at }: { activity: BotActivity; at: string }) {
  return (
    <g transform={at}>
      <g data-gaze="" stroke={PORCELAIN.ink} strokeWidth="3.5">
        <g data-eyes="" fill={PORCELAIN.ink} stroke="none">
          {[-11, 11].map((x) => (
            <g key={x}>
              <rect x={x - 4.4} y="-7.5" width="8.8" height="15" rx="4.4" />
              <circle cx={x - 1} cy="-3.2" r="1.55" fill={PORCELAIN.highlight} />
            </g>
          ))}
        </g>
        {activity === "working" ? (
          <path d="M-16 -10Q-12 -14 -7 -12M7 -14L15 -12M-4 12Q0 11 4 12" />
        ) : activity === "waiting" ? (
          <>
            <path d="M-16 -12Q-11 -16 -7 -13M7 -13Q11 -16 16 -12" />
            <ellipse cx="0" cy="12" rx="3.5" ry="3.8" />
          </>
        ) : (
          <path d="M-6 10Q0 18 6 10" />
        )}
      </g>
    </g>
  );
}

function Claw() {
  return (
    <Joint pin="52px 72px" turn={-2} nod={-3} wave={-12}>
      <g transform="rotate(-11 52 72)">
        <Tool d="M45 71L33 94Q31 102 51 119L64 108 49 94 60 75" inset="M48 82L42 94Q41 96 48 102" />
        <Pin cx={52} cy={72} r={7} />
      </g>
    </Joint>
  );
}

// Compact drawings in the order used by the saved look IDs.
export const WORKSHOP_MARKS = [
  {
    name: "Pivot",
    color: 3,
    body: (activity: BotActivity) => (
      <g transform="translate(0 1)">
        <path
          d="M24 124Q27 110 41 110L73 110Q83 110 87 122Q69 128 24 124Z"
          fill="var(--bot-paper)"
          stroke={outline}
          strokeWidth="5.2"
        />
        <Joint pin="55px 109px" turn={7} nod={2} wave={-7}>
          <g transform="rotate(-12 55 109)">
            <Tool d="M50 110L22 67Q17 58 26 56Q31 55 36 62L62 104Z" inset="M37 77L46 92" />
            <Joint pin="28px 62px" turn={-3} nod={7} wave={10}>
              <Tool d="M25 56L74 29Q81 25 85 32Q88 39 79 42L32 68Z" inset="M43 54L60 44" />
              <Pin cx={28} cy={62} r={9} />
              <Joint pin="76px 40px" turn={-2} nod={-4} wave={-9}>
                <g transform="rotate(9 81 37)">
                  <Shell d="M74 37Q74 13 103 14C133 13 142 27 143 45Q147 59 126 65Q102 72 82 61Q68 56 74 37Z" />
                  <Face activity={activity} at="translate(112 39) rotate(-4) scale(.96)" />
                  <Tool d="M139 48L154 51 142 56" />
                  <Pin cx={76} cy={40} r={6.7} />
                </g>
              </Joint>
            </Joint>
          </g>
        </Joint>
        <Pin cx={55} cy={108} r={8} />
      </g>
    ),
  },
  {
    name: "Pulse",
    color: 7,
    body: (activity: BotActivity) => (
      <>
        <Joint pin="56px 96px" turn={-12} nod={-9} wave={19}>
          <path d="M56 96C44 125 9 112 15 87Q17 76 26 77" />
        </Joint>
        <Joint pin="79px 98px" turn={4} nod={5} wave={-6}>
          <path d="M79 98C85 142 139 125 127 96Q120 82 118 99C118 111 140 106 131 73" />
          <g transform="rotate(23 130 70)">
            <Tool d="M126 81L123 49 136 48 137 81Z" inset="M130 56L131 72" />
            <Tip d="M130 48L129 27" />
          </g>
        </Joint>
        <Joint pin="65px 69px" turn={5} nod={-2} wave={6}>
          <g transform="rotate(-10 65 69)">
            <Shell d="M29 35Q28 20 47 20L86 22Q105 22 104 44L101 88Q100 105 82 105L42 102Q25 103 27 86Z" />
            <Face activity={activity} at="translate(65 56) scale(1.28)" />
          </g>
        </Joint>
      </>
    ),
  },
  {
    name: "Patch",
    color: 9,
    body: (activity: BotActivity) => (
      <>
        <Joint pin="79px 68px" turn={4} nod={-2} wave={-5}>
          <g transform="rotate(-6 79 68)">
            <path d="M41 33Q13 25 21 50Q26 63 9 67Q25 69 20 88Q14 110 40 105M115 32Q142 25 135 50Q130 63 147 65Q132 70 137 86Q143 105 121 104" />
            <Shell d="M49 34Q40 34 40 49L39 85Q39 97 54 98L100 98Q117 96 116 84L114 48Q114 34 102 35Z" />
            <Face activity={activity} at="translate(76 61) scale(1.08)" />
          </g>
        </Joint>
        <Joint pin="57px 99px" turn={-6} nod={10} wave={-12}>
          <path d="M57 99Q49 129 72 119L100 111" />
          <Joint pin="100px 111px" turn={11} nod={3} wave={17}>
            <path
              d="M92 90L121 102 110 107 118 118 111 123 103 112 97 121Z"
              fill={PORCELAIN.cursor}
              strokeWidth="5.9"
            />
          </Joint>
        </Joint>
      </>
    ),
  },
  {
    name: "Hoist",
    color: 4,
    body: (activity: BotActivity) => (
      <>
        <path d="M18 23L141 22" />
        <Joint pin="77px 23px" turn={-9} nod={1} wave={6}>
          <path d="M53 56L77 23L102 52" />
          <Pin cx={77} cy={23} r={7} />
          <g transform="translate(0 7)">
            <Shell d="M40 57C38 22 81 15 103 32C122 47 113 64 101 77Q80 99 61 84Q40 69 40 57Z" />
            <Face activity={activity} at="translate(78 51)" />
            <Joint pin="80px 88px" turn={-10} nod={-7} wave={-18}>
              <Tool
                d="M76 90L76 97C59 104 72 126 89 114Q96 109 93 99Q85 109 81 103L84 90Z"
                inset="M75 104Q74 114 84 112"
              />
            </Joint>
          </g>
        </Joint>
      </>
    ),
  },
  {
    name: "Pinch",
    color: 10,
    body: (activity: BotActivity) => (
      <Joint pin="80px 48px" turn={5} nod={1} wave={6}>
        <g transform="rotate(-9 80 70)">
          <path
            d="M62 34L62 12Q79 9 98 12L97 32"
            fill="var(--bot-paper)"
            stroke={outline}
            strokeWidth="5.2"
          />
          <Shell d="M46 70Q32 62 35 43Q37 28 56 27Q91 25 109 31Q131 37 123 58Q120 72 107 73Z" />
          <Face activity={activity} at="translate(80 48) scale(.97 .86)" />
          <g transform="translate(160 0) scale(-1 1)">
            <Claw />
          </g>
          <Claw />
        </g>
      </Joint>
    ),
  },
  {
    name: "Scribe",
    color: 8,
    body: (activity: BotActivity) => (
      <Joint pin="80px 49px" turn={7} nod={1} wave={9}>
        <g transform="rotate(-6 80 69)">
          <path
            d="M75 33L74 11Q79 8 87 10L87 32"
            fill="var(--bot-paper)"
            stroke={outline}
            strokeWidth="5.2"
          />
          <Joint pin="80px 48px" turn={-2} nod={4} wave={-10}>
            <Tool d="M72 57L30 117 49 111 83 66" inset="M64 79L49 100" />
            <Tip d="M30 117L22 127" />
          </Joint>
          <Joint pin="80px 48px" turn={-2} nod={-4} wave={9}>
            <Tool d="M82 61L111 113 126 116 97 56Z" inset="M100 78L112 101" />
            <Tip d="M120 115L126 127" />
          </Joint>
          <Shell d="M52 48C49 25 85 16 106 30C126 45 112 66 93 70C73 75 54 68 52 48Z" />
          <Face activity={activity} at="translate(83 47) scale(.88 .8)" />
        </g>
      </Joint>
    ),
  },
  {
    name: "Nib",
    color: 3,
    body: (activity: BotActivity) => (
      <>
        <path d="M14 120C26 120 44 96 32 98C19 100 24 125 44 125Q57 125 70 119" strokeWidth="5.7" />
        <Joint pin="70px 119px" turn={7} nod={-4} wave={-5}>
          <g transform="rotate(14 70 119)">
            <Tool d="M50 74Q51 84 46 93Q62 102 67 116Q70 122 73 116Q78 102 94 93Q89 84 90 74Z" />
            <path
              d="M70 90C69 92 64.5 95 64.5 98.5A5.5 5.5 0 0 0 75.5 98.5C75.5 95 71 92 70 90Z"
              fill={PORCELAIN.highlight}
              stroke="none"
            />
            <path d="M70 101V115" stroke={PORCELAIN.highlight} strokeWidth="3.3" />
            <Tool d="M53 28V17Q53 9 64 9H76Q87 9 87 17V28Z" inset="M63 15H77" />
            <Shell d="M70 80C45 80 33 69 33 50C33 27 48 19 70 19C92 19 107 27 107 50C107 69 95 80 70 80Z" />
            <Face activity={activity} at="translate(70 49) scale(1.08)" />
            <g transform="translate(40 74) rotate(31) scale(-1 1)">
              <NibHand />
            </g>
            <Joint pin="78px 46px" turn={-6} nod={4} wave={-55}>
              <g transform="translate(100 74) rotate(-31)">
                <NibHand />
              </g>
            </Joint>
          </g>
        </Joint>
      </>
    ),
  },
  {
    name: "Rover",
    color: 8,
    body: (activity: BotActivity) => (
      <>
        <Tool d="M42 83Q79 80 119 83C144 87 142 121 119 121L42 121C17 121 17 86 42 85Z" />
        <Wheel x={43} />
        <Wheel x={118} />
        <path d="M63 103H97" stroke={PORCELAIN.highlight} strokeWidth="4" />
        <Joint pin="80px 84px" turn={4} nod={-2} wave={3}>
          <g transform="rotate(-6 80 84)">
            <Joint pin="60px 41px" turn={12} nod={-8} wave={-18}>
              <path d="M60 44L46 21" strokeWidth="5.7" />
              <circle cx="46" cy="21" r="8" fill="var(--bot-accent)" stroke="none" />
              <circle cx="44" cy="19" r="2.4" fill={PORCELAIN.highlight} stroke="none" />
            </Joint>
            <Tool d="M33 51L47 51L48 74H33Q27 61 33 51ZM115 51H129Q135 61 129 74H115Z" />
            <Shell d="M41 54Q41 36 59 35L102 35Q119 35 120 53L120 69Q118 85 101 85H57Q39 84 41 67Z" />
            <Face activity={activity} at="translate(81 57) scale(1.02)" />
          </g>
        </Joint>
      </>
    ),
  },
  {
    name: "Loupe",
    color: 10,
    body: (activity: BotActivity) => (
      <Joint pin="124px 119px" turn={7} nod={3} wave={-8}>
        <Tool d="M85 86L98 73L133 105Q143 116 133 124Q126 131 116 122Z" inset="M104 88L127 111" />
        <path d="M95 94L107 81" stroke={metal} strokeWidth="5.1" />
        <g transform="rotate(-10 63 57)">
          <circle cx="63" cy="57" r="40" fill="var(--bot-paper)" stroke={outline} strokeWidth="6" />
          <path d="M32 57Q33 37 55 28" strokeWidth="4.6" />
          <Face activity={activity} at="translate(65 55) scale(1.2)" />
        </g>
        <Joint pin="51px 19px" turn={8} nod={4} wave={5}>
          <path d="M35 15L28 8M22 28L10 24" strokeWidth="5.2" />
        </Joint>
      </Joint>
    ),
  },
  {
    name: "Zip",
    color: 4,
    body: (activity: BotActivity) => (
      <>
        <Joint pin="88px 96px" turn={1} nod={0} wave={0}>
          <g data-motion="tape">
            <Tool d="M77 88L148 88V106H77Z" inset="M105 90V97M115 90V101M125 90V97M135 90V101" />
            <path d="M149 84V111" stroke={metal} strokeWidth="6.5" />
          </g>
        </Joint>
        <Joint pin="62px 103px" turn={-3} nod={1} wave={-5}>
          <Tool d="M45 36L48 24Q48 20 53 20L75 22Q80 22 80 27L79 35Z" inset="M55 27L72 28" />
          <Shell d="M18 76C14 47 37 28 61 30Q94 31 96 66L99 95Q100 108 88 109L50 109Q20 110 18 76Z" />
          <g transform="rotate(5 60 68)">
            <Face activity={activity} at="translate(58 64) scale(1.17)" />
          </g>
          <path d="M33 91Q39 99 54 99H83" strokeWidth="5.5" />
        </Joint>
      </>
    ),
  },
  {
    name: "Spool",
    color: 9,
    body: (activity: BotActivity) => (
      <Joint pin="65px 69px" turn={5} nod={-3} wave={-5}>
        <g transform="rotate(-11 65 69)">
          <Joint pin="94px 90px" turn={-6} nod={6} wave={9}>
            <path
              d="M89 82C122 83 103 118 129 118C151 118 150 84 136 87Q126 89 129 99"
              strokeWidth="5.7"
            />
          </Joint>
          <Tool d="M24 31H108V105H24Z" inset="M29 48H103M29 61H103M29 74H103M29 87H103" />
          <Shell d="M21 35Q14 34 14 26Q14 18 23 18H109Q117 18 117 26Q117 34 110 35ZM21 100L109 100Q117 100 117 108Q117 117 109 117H22Q14 117 14 109Q14 101 21 100Z" />
          <Shell d="M38 57Q39 44 52 44H80Q94 44 94 58V79Q93 91 81 91H51Q38 91 38 78Z" />
          <Face activity={activity} at="translate(66 65) scale(0.93)" />
        </g>
      </Joint>
    ),
  },
  {
    name: "Vane",
    color: 7,
    body: (activity: BotActivity) => (
      <Joint pin="80px 70px" turn={6} nod={2} wave={-7}>
        <g transform="rotate(5 80 70)">
          <g transform="translate(36 34)">
            <Rotor />
          </g>
          <g transform="translate(124 34)">
            <Rotor />
          </g>
          <path d="M36 60L53 72M124 60L107 72" strokeWidth="8" />
          <Joint pin="61px 88px" turn={3} nod={4} wave={14}>
            <path d="M61 88L49 109H38" strokeWidth="7" />
          </Joint>
          <Joint pin="99px 88px" turn={-3} nod={-4} wave={-14}>
            <path d="M99 88L111 109H122" strokeWidth="7" />
          </Joint>
          <Shell d="M41 70Q41 49 59 48L100 48Q119 49 119 68Q119 93 99 95H62Q42 95 41 70Z" />
          <Face activity={activity} at="translate(80 69)" />
        </g>
      </Joint>
    ),
  },
  {
    name: "Bit",
    color: 8,
    body: (activity: BotActivity) => (
      <Joint pin="64px 106px" turn={4} nod={4} wave={-5}>
        <g transform="rotate(-7 65 67)">
          <Tool d="M39 61L74 60L61 106L34 106Z" inset="M48 77L42 97" />
          <path d="M69 67L77 69Q75 81 66 80" stroke={metal} strokeWidth="5.6" />
          <Shell d="M23 106Q24 101 32 101H68Q76 101 78 109L80 119H21Z" />
          <DrillBit />
          <Tool d="M91 27L106 28L119 37V53L106 62L91 64Z" inset="M106 36V54" />
          <Tool d="M32 28H22Q15 44 21 60H33Z" inset="M23 38V50" />
          <Shell d="M29 34Q29 18 46 18L81 20Q98 21 98 36V56Q97 71 81 71L43 70Q28 69 28 56Z" />
          <Face activity={activity} at="translate(65 42) scale(1.01)" />
        </g>
      </Joint>
    ),
  },
  {
    name: "Hug",
    color: 10,
    body: (activity: BotActivity) => (
      <Joint pin="75px 70px" turn={4} nod={3} wave={-4}>
        <g transform="rotate(6 77 70)">
          <g data-motion="screw">
            <path d="M112 61V122" stroke={metal} strokeWidth="7" />
            <path d="M107 71L117 67M107 80L117 76M107 89L117 85" strokeWidth="3.7" />
            <Tool d="M98 55Q112 52 126 55V62H98Z" />
            <g data-motion="lever">
              <path d="M88 122L136 122" strokeWidth="5.5" />
              <circle cx="88" cy="122" r="5.8" fill="var(--bot-accent)" stroke="none" />
              <circle cx="136" cy="122" r="5.8" fill="var(--bot-accent)" stroke="none" />
            </g>
          </g>
          <Tool
            d="M126 18V33H107L100 29H65Q51 29 51 45V72Q51 85 66 85H99V79H125V100H98V96L53 101Q27 103 27 77V40Q27 15 52 15Z"
            inset="M56 22H93M59 93L89 91"
          />
          <path d="M100 34H126" stroke={metal} strokeWidth="5.6" />
          <Shell d="M15 48Q16 33 31 33H58Q74 34 74 51V70Q73 84 58 85L30 86Q14 86 14 69Z" />
          <Face activity={activity} at="translate(44 56) scale(0.96)" />
        </g>
      </Joint>
    ),
  },
  {
    name: "Chip",
    color: 4,
    body: (activity: BotActivity) => (
      <g data-motion="plane">
        <g transform="rotate(-4 78 86)">
          <Tool
            d="M24 85C40 68 37 56 26 43Q16 34 31 29C54 24 65 50 57 72L54 86Z"
            inset="M36 37Q54 45 47 66"
          />
          <Tool
            d="M114 85L113 69C94 56 110 44 120 45Q144 46 129 68L128 84Z"
            inset="M117 53Q125 51 126 58"
          />
          <path d="M58 53L81 85" stroke={metal} strokeWidth="10" />
          <Joint pin="86px 74px" turn={3} nod={4} wave={9}>
            <path
              d="M86 77C78 54 111 47 96 26C84 10 59 22 68 37Q75 47 83 38Q86 33 81 31"
              strokeWidth="6.6"
            />
          </Joint>
          <Shell d="M13 73Q14 67 24 67H135Q146 67 146 79L141 103Q140 113 128 113L26 112Q15 112 14 102Z" />
          <Face activity={activity} at="translate(80 87) scale(0.98)" />
          <path d="M15 116H141" strokeWidth="6" />
        </g>
      </g>
    ),
  },
  {
    name: "Snip",
    color: 7,
    body: (activity: BotActivity) => (
      <g transform="rotate(-7 80 70)">
        <Joint pin="80px 72px" turn={1} nod={0} wave={-27}>
          <ScissorHalf />
        </Joint>
        <g transform="translate(160 0) scale(-1 1)">
          <Joint pin="80px 72px" turn={-1} nod={0} wave={-27}>
            <ScissorHalf />
          </Joint>
        </g>
        <Joint pin="80px 72px" turn={5} nod={2} wave={3}>
          <circle
            cx="80"
            cy="71"
            r="29"
            fill="var(--bot-paper)"
            stroke={outline}
            strokeWidth="5.8"
          />
          <Face activity={activity} at="translate(80 69) scale(0.98)" />
        </Joint>
      </g>
    ),
  },
  {
    name: "Tick",
    color: 9,
    body: (activity: BotActivity) => (
      <Joint pin="81px 67px" turn={-3} nod={3} wave={-5}>
        <g transform="rotate(-10 80 67)">
          <Tool
            d="M14 48L149 48V65H14Z"
            inset="M52 50V57M63 50V61M74 50V57M85 50V61M96 50V57M107 50V61M118 50V57M129 50V61M140 50V57"
          />
          <Tool d="M14 27L32 13V48H37V68H32V107L14 87Z" inset="M21 37V80L26 88" />
          <path d="M33 72V106" stroke={metal} strokeWidth="5.2" />
          <g data-motion="slide">
            <Tool d="M65 13L83 30V87L65 107Z" inset="M74 79V90" />
            <path d="M65 73V106" stroke={metal} strokeWidth="5.2" />
            <circle cx="101" cy="84" r="8" fill="var(--bot-accent)" stroke="none" />
            <path d="M98 85H104" stroke={PORCELAIN.highlight} strokeWidth="2.8" />
            <Shell d="M56 45Q57 35 69 35H104Q117 35 117 47V70Q117 79 104 79H68Q56 79 56 68Z" />
            <Face activity={activity} at="translate(87 54) scale(0.95)" />
          </g>
        </g>
      </Joint>
    ),
  },
  {
    name: "Tap",
    color: 3,
    body: (activity: BotActivity) => (
      <Joint pin="59px 119px" turn={6} nod={2} wave={-13}>
        <g data-motion="tap">
          <g transform="rotate(25 78 73)">
            <Tool d="M68 58L88 58L90 116Q90 129 78 129Q66 129 66 116Z" inset="M74 78V115" />
            <Tool
              d="M42 24L24 22Q17 22 17 31V64Q17 74 25 73L43 71ZM114 24L132 22Q139 22 139 31V64Q139 74 131 73L113 71Z"
              inset="M25 33V61M131 33V61"
            />
            <Shell d="M41 32Q41 20 52 20H104Q115 20 115 32V62Q115 75 103 75H52Q41 75 41 63Z" />
            <Face activity={activity} at="translate(78 44) scale(1.09)" />
          </g>
        </g>
      </Joint>
    ),
  },
] as const;
