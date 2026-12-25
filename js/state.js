// state.js - session state shared across modules
export const viewState = { idx: 0, zoom: 1, tx: 0, ty: 0, rot: 0 };
export let openSequence = 0;
export function bumpOpenSequence() { return ++openSequence; }
export let showGeneration = 0;
export function bumpShowGeneration() { return ++showGeneration; }
export let bookmarks = [];
export function setBookmarks(marks) { bookmarks = marks; }
