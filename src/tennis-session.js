import { posterFormats } from "./tennis-framing.js";
import { validatePeople } from "./tennis-evidence.js";

export const sessionSchema = "mt02-studio/v1";

const normalized = value => Number.isFinite(value) && value >= 0 && value <= 1;
const validFrame = frame => normalized(frame?.x) && normalized(frame.y) && Number.isFinite(frame.zoom) &&
  frame.zoom > 0 && frame.zoom <= 3 + 1e-9;
const validKind = kind => ["racket", "limb", "technique"].includes(kind);
const validMark = mark => Number.isSafeInteger(mark?.id) && mark.id > 0 &&
  validKind(mark.kind) && normalized(mark.x) && normalized(mark.y) && typeof mark.note === "string";

export function readSession(state) {
  const invalid = () => new Error("该版本的制片数据不完整，无法打开。");
  if (state?.schema !== sessionSchema) throw invalid();
  const { photo, poster, review, view, analysis, credit } = state;
  if (!["serve", "groundstroke", "upload"].includes(photo?.key) ||
      (photo.key === "upload" && !photo.file?.id) || typeof credit !== "string") throw invalid();

  // v1 snapshots created before portrait support always used the landscape window.
  if (!["serve", "groundstroke"].includes(poster?.scenario) ||
      !["court", "clay", "night"].includes(poster.palette) ||
      !Object.hasOwn(posterFormats, poster.format ?? "landscape") || !validFrame(poster.framing)) throw invalid();
  if (poster.framings && !Object.entries(poster.framings).every(([format, frame]) =>
    Object.hasOwn(posterFormats, format) && validFrame(frame))) throw invalid();

  if (!["pending", "pass", "reject"].includes(review?.decision) ||
      (review.decision !== "pending" && !Number.isFinite(Date.parse(review.decidedAt))) ||
      !Number.isSafeInteger(review.nextId) || !Array.isArray(review.marks) ||
      !review.marks.every(validMark)) throw invalid();
  if (!validKind(view?.kind) || !["review", "edit"].includes(view.mode)) throw invalid();
  if (!["idle", "running", "done", "error"].includes(analysis?.status)) throw invalid();
  if (analysis.status === "done") validatePeople(analysis);
  else if (analysis.people !== null) throw invalid();
  return state;
}
