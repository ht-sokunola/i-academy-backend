import { normaliseAnswer } from '../scoring';

export const QUESTION_TYPES = [
  'multiple_choice',
  'multiple_selection',
  'true_false',
  'short_answer',
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

/** What staff can ask for: one type, or a mixture of them all. */
export const QUESTION_TYPE_CHOICES = [...QUESTION_TYPES, 'mixed'] as const;

export const DIFFICULTIES = ['beginner', 'intermediate', 'advanced'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export const TRUE_FALSE_OPTIONS = ['True', 'False'] as const;

/** The two parts of an entry test, in the order applicants meet them. */
export const SECTIONS = ['track_knowledge', 'aptitude'] as const;
export type Section = (typeof SECTIONS)[number];

export interface Topic {
  title: string;
  description: string;
}

/** What staff asked for. */
export interface GenerationSpec {
  /** A course identifier such as `comptia_a`, or a track name. */
  courseType: string;
  difficulty: string;
  /** One of `QUESTION_TYPE_CHOICES`. */
  questionType: string;
  numQuestions: number;
  candidateLevel: string | null;
  focusAreas: string[];
  /** `application`: entry test for applicants. `track`: test for enrolled students. */
  variant: string;
  trackName: string | null;
  syllabusTitles: string[];
  /** The part of an entry test being written; null for a test without sections. */
  section: Section | null;
  /** When given, every question must be on one of these and labelled with its title. */
  topics: Topic[];
  /** How many questions of the same test come before these. */
  offset: number;
}

export interface GeneratedQuestion {
  type: QuestionType;
  question: string;
  options: string[];
  /** The right answer as text: for one right option, exactly as it appears in `options`. */
  correctAnswer: string;
  /** Every right option of a multiple selection, or every accepted form of a short answer. */
  correctAnswers: string[];
  explanation: string;
  difficulty: string;
  topic: string;
}

/** The shape a generator's raw output must have before it is checked. */
export interface RawQuestion {
  type: string;
  question: string;
  options: string[];
  /** Positions in `options`: one, or several for a multiple selection. */
  correct_option_indexes: number[];
  /** Every form of a short answer to accept. Empty for the other types. */
  accepted_answers: string[];
  explanation: string;
  difficulty: string;
  topic: string;
}

/**
 * A generator failed. `retryable` tells the worker whether trying again can help (a timeout,
 * a rate limit) or cannot (a bad key, a declined request).
 */
export class GenerationError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'GenerationError';
  }
}

/** Writes the questions for an assessment: the AI provider in force, or canned ones in tests. */
export abstract class QuestionGenerator {
  abstract generate(spec: GenerationSpec): Promise<GeneratedQuestion[]>;
}

/** Fewer usable questions than this share of the request counts as a failed generation. */
const MIN_USABLE_SHARE = 0.8;

/**
 * The chosen topic a label names, whatever its case. A label that goes on to describe the topic
 * ("APIs: HTTP and REST") still names it; the longest match wins, so "APIs: testing" can be a
 * topic of its own beside "APIs".
 */
function chosenTopic(label: string, topics: readonly Topic[]): string | undefined {
  const given = label.toLowerCase();
  return topics
    .map(({ title }) => title)
    .filter((title) => {
      const name = title.toLowerCase();
      return (
        given === name || (given.startsWith(name) && /^\s*[:(–—-]/.test(given.slice(name.length)))
      );
    })
    .sort((a, b) => b.length - a.length)[0];
}

type AnswerKey = Pick<GeneratedQuestion, 'options' | 'correctAnswer' | 'correctAnswers'>;

/** Longer than this and an answer is a sentence, which cannot be compared fairly. */
const MAX_SHORT_ANSWER_CHARS = 60;

/** The options and the right answer, or null when the question could not be marked. */
function answerKey(type: QuestionType, item: RawQuestion): AnswerKey | null {
  if (type === 'short_answer') {
    const accepted = item.accepted_answers.map((answer) => answer.trim()).filter(Boolean);
    const forms = new Map<string, string>();
    for (const answer of accepted) {
      const form = normaliseAnswer(answer);
      if (form && !forms.has(form)) forms.set(form, answer);
    }
    const answers = [...forms.values()];
    if (!answers.length || answers.some((a) => a.length > MAX_SHORT_ANSWER_CHARS)) return null;
    return { options: [], correctAnswer: answers[0], correctAnswers: answers };
  }

  const given = item.options.map((option) => option.trim());
  const right = [...new Set(item.correct_option_indexes)].sort((a, b) => a - b);
  if (right.some((index) => !given[index])) return null;
  if (type === 'true_false') {
    // The model lists its own two options; map its choice onto ours by meaning, not position.
    const chosen = right.length === 1 ? given[right[0]].toLowerCase() : null;
    const answer = TRUE_FALSE_OPTIONS.find((option) => option.toLowerCase() === chosen);
    return answer
      ? { options: [...TRUE_FALSE_OPTIONS], correctAnswer: answer, correctAnswers: [] }
      : null;
  }

  const distinct = new Set(given.map((option) => option.toLowerCase()));
  if (given.some((option) => !option) || distinct.size !== given.length) return null;
  const answers = right.map((index) => given[index]);
  if (type === 'multiple_choice') {
    if (given.length !== 4 || answers.length !== 1) return null;
    return { options: given, correctAnswer: answers[0], correctAnswers: [] };
  }
  // At least two right and one wrong: otherwise "select all that apply" gives the answer away.
  if (given.length < 4 || given.length > 6) return null;
  if (answers.length < 2 || answers.length === given.length) return null;
  return { options: given, correctAnswer: answers.join('; '), correctAnswers: answers };
}

/**
 * Keeps only questions that can be marked: known type, a right answer that is one of the
 * options (or a short answer to compare with), no duplicate options and no repeated question.
 * Throws when too few survive.
 */
export function checkQuestions(
  raw: readonly RawQuestion[],
  spec: GenerationSpec,
): GeneratedQuestion[] {
  const seen = new Set<string>();
  const usable: GeneratedQuestion[] = [];
  for (const item of raw) {
    const question = item.question.trim();
    const fingerprint = question.toLowerCase();
    if (!question || seen.has(fingerprint)) continue;

    const type = item.type as QuestionType;
    if (!QUESTION_TYPES.includes(type)) continue;
    if (spec.questionType !== 'mixed' && type !== spec.questionType) continue;

    const key = answerKey(type, item);
    if (!key) continue;

    const label = item.topic.trim();
    const topic = spec.topics.length ? chosenTopic(label, spec.topics) : label;
    // Staff chose the topics; a question on anything else is not what they asked for.
    if (topic === undefined) continue;

    seen.add(fingerprint);
    usable.push({
      type,
      question,
      ...key,
      explanation: item.explanation.trim(),
      difficulty: item.difficulty.trim() || spec.difficulty,
      topic: (topic || spec.courseType).slice(0, 200),
    });
    if (usable.length === spec.numQuestions) break;
  }

  if (usable.length < Math.ceil(spec.numQuestions * MIN_USABLE_SHARE)) {
    throw new GenerationError(
      `Only ${usable.length} of ${spec.numQuestions} generated questions were usable.`,
      true,
    );
  }
  return usable;
}
