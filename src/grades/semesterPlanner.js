import { normalizeSemesterLabel } from '../academicYear.js';
import { LETTER_POINTS, letterThresholds } from './gradeLetters.js';

// Semester IP/IPK planner. For every current-semester course with SKS it
// looks at which letters are still possible (from the letter already
// guaranteed up to the best reachable one) and how hard each is (the
// average needed on the course's remaining weight). It then picks the
// combination that reaches the needed IP with the least effort: first the
// lowest single hardest requirement, then the lowest SKS-weighted total.

const EPSILON = 1e-9;
const POINTS_BY_LETTER = new Map(LETTER_POINTS.map(({ letter, points }) => [letter, points]));
const tenths = (points) => Math.round(points * 10);
const round4 = (value) => (Number.isFinite(value) ? Math.round(value * 1e4) / 1e4 : value);

export function resolveCurrentSemester(now = new Date(), timeZone = 'Asia/Jakarta') {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric' }).formatToParts(now);
  const year = Number(parts.find((part) => part.type === 'year').value);
  const month = Number(parts.find((part) => part.type === 'month').value);
  // January still belongs to Gasal (finals); Genap runs February-June.
  if (month >= 7) return `Gasal ${year}/${year + 1}`;
  if (month === 1) return `Gasal ${year - 1}/${year}`;
  return `Genap ${year - 1}/${year}`;
}

export function requiredSemesterGpa(profile, semesterCredits) {
  if (Number.isFinite(profile?.targetSemesterGpa)) return { requiredIp: profile.targetSemesterGpa, basis: 'target_ip' };
  const { targetGpa, previousGpa, previousCredits } = profile || {};
  if (![targetGpa, previousGpa, previousCredits].every(Number.isFinite) || semesterCredits <= 0) {
    return { requiredIp: null, basis: 'not_set' };
  }
  const requiredIp = (targetGpa * (previousCredits + semesterCredits) - previousGpa * previousCredits) / semesterCredits;
  return { requiredIp, basis: 'target_ipk' };
}

/** Letters a course can still end with, each with the effort it needs. */
export function courseOptions(gradebook) {
  const letters = gradebook.summary?.letters;
  const thresholds = letterThresholds(gradebook);
  const order = LETTER_POINTS.map(({ letter }) => letter);
  const guaranteedIndex = Math.max(0, order.indexOf(letters?.guaranteedLetter ?? 'E'));
  const bestIndex = letters?.bestPossibleLetter ? order.indexOf(letters.bestPossibleLetter) : 0;
  const targets = new Map((letters?.targets ?? []).map((target) => [target.letter, target]));

  const options = [];
  for (let index = bestIndex; index <= guaranteedIndex; index += 1) {
    const letter = order[index];
    const target = targets.get(letter);
    let requiredAverage = 0;
    let requiredAverageInScale = 0;
    let estimated = false;
    if (index < guaranteedIndex && target) {
      if (target.status === 'impossible') continue;
      if (target.status === 'indeterminate') {
        // Weights are incomplete: assume the whole course still has to
        // average the letter's threshold.
        requiredAverage = thresholds[index].minPercent;
        requiredAverageInScale = thresholds[index].min;
        estimated = true;
      } else if (target.status !== 'already_achieved') {
        requiredAverage = target.requiredAverage;
        requiredAverageInScale = target.requiredAverageInScale;
      }
    }
    options.push({ letter, points: POINTS_BY_LETTER.get(letter), requiredAverage, requiredAverageInScale, estimated });
  }
  return options;
}

function better(candidate, current) {
  if (!current) return true;
  if (candidate.maxEffort !== current.maxEffort) return candidate.maxEffort < current.maxEffort - EPSILON;
  if (Math.abs(candidate.sumEffort - current.sumEffort) > EPSILON) return candidate.sumEffort < current.sumEffort;
  return candidate.total < current.total;
}

export function planSemester({ gradebooks, profile = {}, now = new Date() }) {
  const semester = resolveCurrentSemester(now);
  const included = [];
  const excluded = [];
  for (const gradebook of gradebooks) {
    if (gradebook.status === 'archived') continue;
    if (!Number.isInteger(gradebook.credits) || gradebook.credits <= 0) {
      excluded.push({ gradebookId: gradebook.id, courseName: gradebook.courseName, reason: 'NO_CREDITS' });
    } else if (gradebook.semester && (normalizeSemesterLabel(gradebook.semester) ?? gradebook.semester) !== semester) {
      excluded.push({ gradebookId: gradebook.id, courseName: gradebook.courseName, reason: 'OTHER_SEMESTER' });
    } else {
      included.push({ gradebook, options: courseOptions(gradebook) });
    }
  }

  const semesterCredits = included.reduce((total, { gradebook }) => total + gradebook.credits, 0);
  const ipFor = (key) => (semesterCredits > 0
    ? included.reduce((total, course) => total + course.gradebook.credits * course.options[key(course.options)].points, 0) / semesterCredits
    : null);
  const guaranteedIp = round4(ipFor((options) => options.length - 1));
  const maxIp = round4(ipFor(() => 0));
  const { requiredIp, basis } = requiredSemesterGpa(profile, semesterCredits);

  const base = { semester, semesterCredits, requiredIp, basis, guaranteedIp, maxIp, excluded };
  if (included.length === 0) return { ...base, status: 'no_courses', courses: [] };
  if (requiredIp === null) return { ...base, status: 'no_target', courses: summarizeChoice(included, included.map((course) => course.options.length - 1)) };

  const requiredTotal = Math.ceil(requiredIp * semesterCredits * 10 - EPSILON);
  // Dynamic programming over the SKS-weighted grade-point total (tenths).
  let states = new Map([[0, { maxEffort: 0, sumEffort: 0, total: 0, choice: [] }]]);
  for (const { gradebook, options } of included) {
    const next = new Map();
    for (const state of states.values()) {
      options.forEach((option, optionIndex) => {
        const total = state.total + gradebook.credits * tenths(option.points);
        const candidate = {
          maxEffort: Math.max(state.maxEffort, option.requiredAverage),
          sumEffort: state.sumEffort + option.requiredAverage * gradebook.credits,
          total,
          choice: [...state.choice, optionIndex],
        };
        if (better(candidate, next.get(total))) next.set(total, candidate);
      });
    }
    states = next;
  }

  let best = null;
  for (const state of states.values()) if (state.total >= requiredTotal && better(state, best)) best = state;
  if (!best) return { ...base, status: 'impossible', courses: summarizeChoice(included, included.map(() => 0)) };

  const resultingIp = round4(best.total / 10 / semesterCredits);
  const status = best.maxEffort <= EPSILON ? 'already_guaranteed' : 'achievable';
  const resultingGpa = [profile.previousGpa, profile.previousCredits].every(Number.isFinite)
    ? (profile.previousGpa * profile.previousCredits + resultingIp * semesterCredits) / (profile.previousCredits + semesterCredits)
    : null;
  return { ...base, status, resultingIp, resultingGpa: round4(resultingGpa), courses: summarizeChoice(included, best.choice) };
}

function summarizeChoice(included, choice) {
  return included.map(({ gradebook, options }, index) => ({
    gradebookId: gradebook.id,
    courseName: gradebook.courseName,
    credits: gradebook.credits,
    finalScale: gradebook.finalScale || 'hundred',
    guaranteedLetter: options.at(-1)?.letter ?? null,
    bestPossibleLetter: options[0]?.letter ?? null,
    ...options[choice[index]],
  }));
}
