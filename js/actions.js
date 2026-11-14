// actions.js - late-bound calls across module tiers. providers assign
// function declarations here during eval; callers only invoke them from
// event handlers, so registration order never matters and no import
// cycle is needed for genuinely bidirectional runtime calls
export const actions = {};
