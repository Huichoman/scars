// The values of docs/specification.md §6. The specification is where they are decided; this file is the
// only place in the code that holds them.
export const LIMITS = {
  queueSlots: 100,
  maxProposalBytes: 8192,
  maxIdLength: 64,
  maxToolLength: 32,
  maxSymptomLength: 500,
  maxCauseLength: 2000,
  maxFixLength: 4000,
  maxCommands: 10,
  maxArgs: 16,
  maxArgLength: 200,
  maxOpaqueRun: 64,
  minQueryLength: 3,
  maxQueryLength: 200,
  defaultResults: 5,
  maxResults: 20,
  rateAllTools: 120,
  rateProposals: 10,
} as const;
