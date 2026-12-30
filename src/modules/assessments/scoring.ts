/** Pure marking and proctoring maths: no database, no clock. */

export type AnswerValue = string | boolean;
export type AnswerMap = Record<string, AnswerValue>;

export interface MarkableQuestion {
  key: string;
  type: string;
  options: string[];
  correctAnswer: string;
}

export interface QuestionResult {
  answer: string | null;
  is_correct: boolean;
}

export interface Marked {
  totalQuestions: number;
  correctAnswers: number;
  incorrectAnswers: number;
  scorePercentage: number;
  passed: boolean;
  results: Record<string, QuestionResult>;
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The option a submitted value points at, or null when it points at none. The screens send the
 * option's text; a boolean (true/false questions) and a bare letter ("B") are also accepted.
 */
export function resolveAnswer(
  question: MarkableQuestion,
  value: AnswerValue | undefined,
): string | null {
  if (value === undefined) return null;
  const text = typeof value === 'boolean' ? (value ? 'True' : 'False') : value.trim();
  if (!text) return null;

  const exact = question.options.find((option) => same(option, text));
  if (exact) return exact;

  if (/^[a-z]$/i.test(text)) {
    return question.options[text.toUpperCase().charCodeAt(0) - 65] ?? null;
  }
  return null;
}

/** Marks the questions the session was given, in its order. Unanswered counts as wrong. */
export function mark(
  questions: readonly MarkableQuestion[],
  answers: AnswerMap,
  passingScore: number,
): Marked {
  const results: Record<string, QuestionResult> = {};
  let correct = 0;
  for (const question of questions) {
    const answer = resolveAnswer(question, answers[question.key]);
    const isCorrect = answer !== null && same(answer, question.correctAnswer);
    if (isCorrect) correct += 1;
    results[question.key] = { answer, is_correct: isCorrect };
  }
  const total = questions.length;
  const scorePercentage = total === 0 ? 0 : round2((correct / total) * 100);
  return {
    totalQuestions: total,
    correctAnswers: correct,
    incorrectAnswers: total - correct,
    scorePercentage,
    passed: scorePercentage >= passingScore,
    results,
  };
}

export const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Events that count against a taker. Everything else is only a record of what happened. */
export const VIOLATION_EVENTS: ReadonlySet<string> = new Set([
  'TAB_SWITCH',
  'FOCUS_LOST',
  'COPY_ATTEMPT',
  'PASTE_ATTEMPT',
  'SCREENSHOT_ATTEMPT',
  'FULLSCREEN_EXIT',
]);

export const isViolation = (eventType: string): boolean => VIOLATION_EVENTS.has(eventType);

/** 100 with no violations, ten points off for each, never below zero. */
export const integrityScore = (violations: number): number => Math.max(0, 100 - violations * 10);

/** A stable shuffle: the same seed always gives the same order, so a resumed session matches. */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  let state = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    state ^= seed.charCodeAt(i);
    state = Math.imul(state, 16777619);
  }
  const next = (): number => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
