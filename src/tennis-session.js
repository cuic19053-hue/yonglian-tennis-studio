import { posterFormats } from "./tennis-framing.js";
import { validatePeople } from "./tennis-evidence.js";

export const sessionSchema = "mt02-studio/v1";

const normalized = value => Number.isFinite(value) && value >= 0 && value <= 1;
const validFrame = frame => normalized(frame?.x) && normalized(frame.y) && Number.isFinite(frame.zoom) &&
  frame.zoom > 0 && frame.zoom <= 3 + 1e-9;
const validKind = kind => ["racket", "limb", "technique"].includes(kind);
function validBounds({left,top,right,bottom}, x, y) {
  return [left,top,right,bottom].every(normalized) && left < right && top < bottom &&
    Math.abs((left+right)/2-x)<1e-9 && Math.abs((top+bottom)/2-y)<1e-9;
}
const validMark = mark => Number.isSafeInteger(mark?.id) && mark.id > 0 &&
  validKind(mark.kind) && normalized(mark.x) && normalized(mark.y) && typeof mark.note === "string" &&
  (mark.bounds === undefined || Boolean(mark.bounds && validBounds(mark.bounds,mark.x,mark.y)));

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
      !review.marks.every(validMark) || new Set(review.marks.map(m=>m.id)).size !== review.marks.length) throw invalid();
  if (!validKind(view?.kind) || !["review", "edit"].includes(view.mode)) throw invalid();
  if (!["idle", "running", "done", "error"].includes(analysis?.status)) throw invalid();
  if (analysis.status === "done") validatePeople(analysis);
  else if (analysis.people !== null) throw invalid();
  if (review.byFormat !== undefined) {
    const {byFormat, subject} = review;
    if (!byFormat || !Object.hasOwn(byFormat,poster.format ?? "landscape") ||
        typeof review.scope !== "string" || typeof review.incomplete !== "boolean" ||
        !(subject === null || (Number.isInteger(subject) && subject >= 0 && analysis.people?.[subject]))) throw invalid();
    for (const [format,e] of Object.entries(byFormat)) {
      if (!Object.hasOwn(posterFormats,format) || (format !== (poster.format ?? "landscape") && !poster.framings?.[format]) ||
          !/^[a-f0-9]{16}$/.test(e?.id) || !["pending","pass","reject"].includes(e.decision) ||
          (e.decision === "pending" ? e.decidedAt !== null : !Number.isFinite(Date.parse(e.decidedAt))) ||
          typeof e.comment !== "string" || typeof e.action !== "boolean" || typeof e.rights !== "boolean" ||
          typeof e.reason !== "string" || (e.correction!==undefined && typeof e.correction!=="string")) throw invalid();
    }
  }
  return state;
}
