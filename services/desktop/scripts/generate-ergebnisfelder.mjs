#!/usr/bin/env node
// Ergebnisfelder je Werkzeug, aus den TypeScript-Typen abgelesen (Befund Patrick 2027-01-01):
// Die Bauanleitung fuer Workflows nannte zu jedem Werkzeug nur die Eingaben. Welche Felder ein
// Schritt liefert, musste das Modell raten; ein geratenes Feld faellt im Lauf nicht auf.
//
// Liest den Rueckgabetyp von `run` in jedem defineTool({...}) und schreibt
// src/main/workflows/ergebnisfelder.json:
//   { "<werkzeug>": { "kopf": { feld: typ }, "listen": { "<liste>": { feld: typ } }, "immer"?: [...], "offen"?: true, "listenOffen"?: [...] } }
// kopf   = Felder des Ergebnisses selbst, listen = Felder je Zeile jeder Liste im Ergebnis.
// immer  = Listen, die in jedem Ergebnis stehen (nur dann ist sicher, dass der Ablauf sie aufteilt).
// offen  = der Typ sagt nicht alles (Record, unknown); dann wird beim Speichern nichts beanstandet.
//
// Nie von Hand aendern. Lauf: pnpm -F @ava/desktop tools:felder (auch in build:typecheck).
// Mit --check: nur pruefen, ob die Datei aktuell ist (test:workflows).

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ZIEL = join(ROOT, "src", "main", "workflows", "ergebnisfelder.json");
const IST_WERKZEUG = /src[\\/]main[\\/]agent[\\/]tools[\\/]/;
/** Felder, die nur Ablehnung oder Fehler beschreiben, sind keine Daten eines Schritts. */
const NUR_MELDUNG = new Set(["error", "userDeclined", "message", "abgebrochen", "declined"]);

const cfg = ts.getParsedCommandLineOfConfigFile(join(ROOT, "tsconfig.node.json"), {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: (d) => {
    throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n"));
  },
});
const program = ts.createProgram(cfg.fileNames.filter((f) => IST_WERKZEUG.test(f)), { ...cfg.options, composite: false, incremental: false });
const ck = program.getTypeChecker();
const F = ts.TypeFlags;

const ohneLeer = (t) => (t.isUnion() ? t.types : [t]).filter((x) => !(x.flags & (F.Undefined | F.Null | F.Void | F.Never)));
const hatNull = (t) => (t.isUnion() ? t.types : [t]).some((x) => x.flags & F.Null);
const istListe = (t) => ck.isArrayType(t) || ck.isTupleType(t);
const unklar = (t) => Boolean(t.flags & (F.Any | F.Unknown | F.NonPrimitive));

function art(t) {
  const teile = ohneLeer(t);
  if (teile.length === 0) return hatNull(t) ? "null" : "unbekannt";
  const namen = new Set(
    teile.map((x) => {
      if (unklar(x)) return "unbekannt";
      if (x.flags & F.StringLike) return "text";
      if (x.flags & (F.NumberLike | F.BigIntLike)) return "zahl";
      if (x.flags & F.BooleanLike) return "ja/nein";
      if (istListe(x)) return "liste";
      return "objekt";
    }),
  );
  return [...namen].sort().join("|") + (hatNull(t) ? "|null" : "");
}

/**
 * `{ ...antwort, neu }`: TypeScript laesst die offene Indexangabe von `antwort` (Record) beim
 * Ausbreiten fallen, der Typ saehe vollstaendig aus. Deshalb am Objektliteral selbst nachsehen.
 */
const ausbreitungOffen = new Map();
function offenDurchAusbreitung(t) {
  const d = t.symbol?.declarations?.[0];
  if (!d || !ts.isObjectLiteralExpression(d)) return false;
  if (ausbreitungOffen.has(d)) return ausbreitungOffen.get(d);
  ausbreitungOffen.set(d, false);
  const offen = d.properties.some((p) => ts.isSpreadAssignment(p) && ohneLeer(ck.getTypeAtLocation(p.expression)).some((x) => unklar(x) || (x.flags & (F.Object | F.Intersection) && ck.getIndexInfosOfType(x).length > 0) || offenDurchAusbreitung(x)));
  ausbreitungOffen.set(d, offen);
  return offen;
}

/** Felder eines Objekttyps (Vereinigung aller Varianten); offen, wenn der Typ nicht alles nennt. */
function felderVon(t, ort) {
  const felder = {};
  let offen = false;
  for (const x of ohneLeer(t)) {
    if (unklar(x)) { offen = true; continue; }
    if (!(x.flags & (F.Object | F.Intersection)) || istListe(x)) continue;
    if (ck.getIndexInfosOfType(x).length > 0 || offenDurchAusbreitung(x)) offen = true;
    const eigene = ck.getPropertiesOfType(x).map((p) => [p.getName(), ck.getTypeOfSymbolAtLocation(p, ort)]);
    for (const [name, pt] of eigene) {
      if (ohneLeer(pt).length === 0 && !hatNull(pt)) continue; // in dieser Variante nie gesetzt
      const neu = art(pt);
      const alt = felder[name];
      felder[name] = alt && alt !== neu ? [...new Set([...alt.split("|"), ...neu.split("|")])].sort((a, b) => (a === "null") - (b === "null") || a.localeCompare(b)).join("|") : neu;
    }
  }
  return { felder, offen };
}

const werkzeuge = {};
function aufnehmen(name, ret, ort) {
  const teile = ohneLeer(ret).filter((x) => {
    if (!(x.flags & (F.Object | F.Intersection)) || istListe(x) || ck.getIndexInfosOfType(x).length > 0) return true;
    const gesetzt = ck.getPropertiesOfType(x).filter((p) => ohneLeer(ck.getTypeOfSymbolAtLocation(p, ort)).length > 0);
    return !(gesetzt.length > 0 && gesetzt.every((p) => NUR_MELDUNG.has(p.getName())));
  });
  const kopf = {};
  const listen = {};
  const listenOffen = new Set();
  let immer = null;
  let offen = teile.length === 0;
  const listeDazu = (schluessel, elementTyp) => {
    const r = felderVon(elementTyp, ort);
    listen[schluessel] = { ...(listen[schluessel] ?? {}), ...r.felder };
    if (r.offen || Object.keys(r.felder).length === 0) listenOffen.add(schluessel);
  };
  for (const x of teile) {
    if (istListe(x)) {
      listeDazu("", ck.getTypeArguments(x)[0]);
      immer = new Set();
      continue;
    }
    const sicher = new Set();
    if (x.flags & (F.Object | F.Intersection)) {
      for (const p of ck.getPropertiesOfType(x)) {
        const pt = ck.getTypeOfSymbolAtLocation(p, ort);
        if (!(p.flags & ts.SymbolFlags.Optional) && (pt.isUnion() ? pt.types : [pt]).every((y) => istListe(y))) sicher.add(p.getName());
      }
    }
    immer = immer === null ? sicher : new Set([...immer].filter((k) => sicher.has(k)));
    const r = felderVon(x, ort);
    if (r.offen || !(x.flags & (F.Object | F.Intersection))) offen = true;
    for (const [k, v] of Object.entries(r.felder)) kopf[k] = kopf[k] && kopf[k] !== v ? [...new Set([...kopf[k].split("|"), ...v.split("|")])].join("|") : v;
    if (x.flags & (F.Object | F.Intersection)) {
      for (const p of ck.getPropertiesOfType(x)) {
        for (const pt of ohneLeer(ck.getTypeOfSymbolAtLocation(p, ort))) if (istListe(pt)) listeDazu(p.getName(), ck.getTypeArguments(pt)[0]);
      }
    }
  }
  const sortiert = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
  werkzeuge[name] = {
    kopf: sortiert(kopf),
    ...(Object.keys(listen).length > 0 ? { listen: Object.fromEntries(Object.entries(listen).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sortiert(v)])) } : {}),
    ...(immer && immer.size > 0 ? { immer: [...immer].sort() } : {}),
    ...(offen ? { offen: true } : {}),
    ...(listenOffen.size > 0 ? { listenOffen: [...listenOffen].sort() } : {}),
  };
}

for (const sf of program.getSourceFiles()) {
  if (!IST_WERKZEUG.test(sf.fileName)) continue;
  const besuch = (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "defineTool" && n.arguments[0] && ts.isObjectLiteralExpression(n.arguments[0])) {
      const finde = (k) => n.arguments[0].properties.find((p) => p.name?.getText(sf) === k);
      const nameP = finde("name");
      const runP = finde("run");
      if (nameP && ts.isPropertyAssignment(nameP) && ts.isStringLiteralLike(nameP.initializer) && runP) {
        const t = ck.getTypeAtLocation(ts.isPropertyAssignment(runP) ? runP.initializer : runP);
        const ret = t.getCallSignatures()[0]?.getReturnType();
        if (ret) aufnehmen(nameP.initializer.text, ck.getAwaitedType(ret) ?? ret, runP);
      }
    }
    ts.forEachChild(n, besuch);
  };
  besuch(sf);
}

const text = `{\n${Object.keys(werkzeuge).sort().map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(werkzeuge[k])}`).join(",\n")}\n}\n`;
if (Object.keys(werkzeuge).length < 300) throw new Error(`Nur ${Object.keys(werkzeuge).length} Werkzeuge gefunden, Datei bleibt unveraendert.`);
if (process.argv.includes("--check")) {
  let alt = "";
  try { alt = readFileSync(ZIEL, "utf8"); } catch { /* fehlt */ }
  if (alt !== text) {
    console.error("[ergebnisfelder] veraltet: bitte `pnpm -F @ava/desktop tools:felder` ausfuehren");
    process.exit(1);
  }
  console.log(`[ergebnisfelder] aktuell (${Object.keys(werkzeuge).length} Werkzeuge)`);
} else {
  writeFileSync(ZIEL, text);
  console.log(`[ergebnisfelder] ${Object.keys(werkzeuge).length} Werkzeuge geschrieben`);
}
