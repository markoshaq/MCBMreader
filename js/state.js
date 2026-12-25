// state.js - session state shared across modules
export const V = { idx: 0, zoom: 1, tx: 0, ty: 0, rot: 0 };
export let openSeq = 0;
export function bumpOpenSeq() { return ++openSeq; }
export let showGen = 0;
export function bumpShowGen() { return ++showGen; }
export let bmarks = [];
export function setBmarks(v) { bmarks = v; }
