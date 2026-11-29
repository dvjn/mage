// How tool calls are judged, as other subsystems reach it: whether a call runs now, on a standing
// approval, or waits, and whether an approval given still holds.

export { approvedNow, judge } from "./judgement.ts";
