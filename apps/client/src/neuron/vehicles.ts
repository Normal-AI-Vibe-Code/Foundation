/**
 * The neuron view's vehicles (2026-12-02, Josh: "abstract vehicles animated between the node and the input and
 * output … to show that data is flowing and has different types"). Each kind of data rides its own shape, so a
 * road says what it carries at a glance, before its words: rows travel as containers, text as capsules, structured
 * values as diamonds, files and pictures as discs, numbers and signals as darts, a system's word as a hexagon.
 *
 * Every shape is centred on 0,0 and points along +x (the road's direction: `animateMotion rotate="auto"`), small
 * enough to sit inside the road's 12 px bed.
 */

export type Vehicle = "container" | "capsule" | "diamond" | "disc" | "dart" | "hex";

export const VEHICLE_SHAPES: Record<Vehicle, string> = {
  // a box car: a body and a cab, a gap between
  container: "M-8 -3.5h11v7h-11z M4.5 -3h3.5a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-3.5z",
  capsule: "M-6 -3h12a3 3 0 0 1 0 6h-12a3 3 0 0 1 0 -6z",
  diamond: "M0 -4.5L5.5 0L0 4.5L-5.5 0z",
  disc: "M-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0z",
  dart: "M6 0L-5 -4L-2.5 0L-5 4z",
  hex: "M-5 0L-2.5 -4.3h5L5 0L2.5 4.3h-5z",
};

/** what a type of data rides in */
export function vehicleOf(type: string | undefined): Vehicle {
  const t = (type ?? "").toLowerCase();
  if (/^(table|data|rows|csv|list|records?)$/.test(t)) return "container";
  if (/^(text|markdown|md|string|html|message)$/.test(t)) return "capsule";
  if (/^(image|media|file|video|audio|blob|picture|pdf|stl|cad|model|character)$/.test(t)) return "disc";
  if (/^(number|signal|event|trigger|bool|boolean|time|date|decision)$/.test(t)) return "dart";
  if (/^(bom|outside|mcp|connector|system|api)$/.test(t)) return "hex";
  return "diamond";
}
