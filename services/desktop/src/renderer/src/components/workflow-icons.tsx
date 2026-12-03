// Symbole fuer den Workflow-Bereich (Liste, Editor, Canvas). Linien-Symbole
// im Stil der uebrigen App (components/icons.tsx): 24er-Raster, Strichstaerke 2,
// Farbe vom Elternelement. Ein Symbol je Schritt-Art, damit man einen Ablauf
// im Canvas an der Form lesen kann und nicht erst am Text.

import type { JSX, SVGProps } from "react";
import type { WorkflowNodeType, WorkflowTrigger } from "../../../shared/workflow-types";

type IconProps = Omit<SVGProps<SVGSVGElement>, "children" | "ref"> & { size?: number };

function Linie({ size = 16, children, ...rest }: IconProps & { children: JSX.Element | JSX.Element[] }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={rest["aria-label"] ? undefined : true}
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const PlayIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <polygon points="6 3 20 12 6 21 6 3" />
  </Linie>
);
export const ZapIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />
  </Linie>
);
export const ClockIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <circle cx="12" cy="12" r="10" />
    <polyline points="12 6 12 12 16 14" />
  </Linie>
);
export const ChatIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  </Linie>
);
export const FilterIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
  </Linie>
);
export const BranchIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <line x1="6" x2="6" y1="3" y2="15" />
    <circle cx="18" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M18 9a9 9 0 0 1-9 9" />
  </Linie>
);
export const RepeatIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="m17 2 4 4-4 4" />
    <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
    <path d="m7 22-4-4 4-4" />
    <path d="M21 13v1a4 4 0 0 1-4 4H3" />
  </Linie>
);
export const MergeIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <circle cx="18" cy="18" r="3" />
    <circle cx="6" cy="6" r="3" />
    <path d="M6 21V9a9 9 0 0 0 9 9" />
  </Linie>
);
export const SparklesIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
    <path d="M20 3v4" />
    <path d="M22 5h-4" />
  </Linie>
);
export const HourglassIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="M5 22h14" />
    <path d="M5 2h14" />
    <path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22" />
    <path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" />
  </Linie>
);
export const UserCheckIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <polyline points="16 11 18 13 22 9" />
  </Linie>
);
export const StopIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <rect width="14" height="14" x="5" y="5" rx="2" />
  </Linie>
);
export const SubworkflowIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <rect width="8" height="8" x="3" y="3" rx="2" />
    <path d="M7 11v4a2 2 0 0 0 2 2h4" />
    <rect width="8" height="8" x="13" y="13" rx="2" />
  </Linie>
);
export const NoteIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8Z" />
    <path d="M15 3v4a2 2 0 0 0 2 2h4" />
  </Linie>
);
export const WrenchIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
  </Linie>
);
export const ShuffleIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22" />
    <path d="m18 2 4 4-4 4" />
    <path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2" />
    <path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8" />
    <path d="m18 14 4 4-4 4" />
  </Linie>
);
export const CheckIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="M20 6 9 17l-5-5" />
  </Linie>
);
export const CrossIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="M18 6 6 18M6 6l12 12" />
  </Linie>
);
export const PauseIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <rect x="14" y="4" width="4" height="16" rx="1" />
    <rect x="6" y="4" width="4" height="16" rx="1" />
  </Linie>
);
export const SkipIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="M5 12h14" />
  </Linie>
);
export const AlertIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
    <path d="M12 9v4" />
    <path d="M12 17h.01" />
  </Linie>
);
export const UndoIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="M9 14 4 9l5-5" />
    <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" />
  </Linie>
);
export const RedoIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="m15 14 5-5-5-5" />
    <path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13" />
  </Linie>
);
export const ChevronLeftIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="m15 18-6-6 6-6" />
  </Linie>
);
export const ArrowRightIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="M5 12h14" />
    <path d="m12 5 7 7-7 7" />
  </Linie>
);
export const CursorIcon = (p: IconProps): JSX.Element => (
  <Linie {...p}>
    <path d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z" />
  </Linie>
);

/** Symbol je Ausloeser-Art (Workflow-Karte, Start-Schritt). */
export function TriggerIcon({ kind, ...p }: IconProps & { kind: WorkflowTrigger["kind"] }): JSX.Element {
  if (kind === "schedule") return <ClockIcon {...p} />;
  if (kind === "event") return <ZapIcon {...p} />;
  if (kind === "chat") return <ChatIcon {...p} />;
  return <PlayIcon {...p} />;
}

/** Symbol je Schritt-Art im Canvas. */
export function NodeIcon({ type, ...p }: IconProps & { type: WorkflowNodeType }): JSX.Element {
  switch (type) {
    case "trigger":
      return <PlayIcon {...p} />;
    case "filter":
      return <FilterIcon {...p} />;
    case "transform":
      return <ShuffleIcon {...p} />;
    case "if":
    case "switch":
      return <BranchIcon {...p} />;
    case "loop":
      return <RepeatIcon {...p} />;
    case "merge":
      return <MergeIcon {...p} />;
    case "ai":
      return <SparklesIcon {...p} />;
    case "wait":
      return <HourglassIcon {...p} />;
    case "human":
      return <UserCheckIcon {...p} />;
    case "stop":
      return <StopIcon {...p} />;
    case "subworkflow":
      return <SubworkflowIcon {...p} />;
    case "note":
      return <NoteIcon {...p} />;
    default:
      return <WrenchIcon {...p} />;
  }
}

/** Farbfamilie je Schritt-Art (CSS: .wf-node__icon--<gruppe>). */
export function nodeGruppe(type: WorkflowNodeType): "start" | "werkzeug" | "ablauf" | "ki" | "warten" | "stopp" | "notiz" {
  if (type === "trigger") return "start";
  if (type === "ai") return "ki";
  if (type === "wait" || type === "human") return "warten";
  if (type === "stop") return "stopp";
  if (type === "note") return "notiz";
  if (type === "tool" || type === "subworkflow") return "werkzeug";
  return "ablauf";
}

/** Lesbarer Name der Schritt-Art (Unterzeile im Canvas). */
export const NODE_ART: Record<WorkflowNodeType, string> = {
  trigger: "Auslöser",
  tool: "Werkzeug",
  filter: "Filter",
  transform: "Umformen",
  if: "Bedingung",
  switch: "Verzweigung",
  loop: "Schleife",
  merge: "Zusammenführen",
  ai: "KI-Schritt",
  wait: "Warten",
  human: "Freigabe",
  stop: "Stopp",
  subworkflow: "Unter-Workflow",
  note: "Notiz",
};
