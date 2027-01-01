export const QUESTION_TYPES = ['multiple_choice', 'true_false'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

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
  /** `multiple_choice`, `true_false` or `mixed`. */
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
  /** The text of the right option, exactly as it appears in `options`. */
  correctAnswer: string;
  explanation: string;
  difficulty: string;
  topic: string;
}

/** The shape a generator's raw output must have before it is checked. */
export interface RawQuestion {
  type: string;
  question: string;
  options: string[];
  correct_option_index: number;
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

/**
 * Keeps only questions that can be marked: known type, a right answer that is one of the
 * options, no duplicate options and no repeated question. Throws when too few survive.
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

    const options =
      type === 'true_false' ? [...TRUE_FALSE_OPTIONS] : item.options.map((o) => o.trim());
    const distinct = new Set(options.map((o) => o.toLowerCase()));
    if (options.some((o) => !o) || distinct.size !== options.length) continue;
    if (type === 'multiple_choice' && options.length !== 4) continue;

    let correctAnswer: string | undefined;
    if (type === 'true_false') {
      // The model lists its own two options; map its choice onto ours by meaning, not position.
      const chosen = item.options[item.correct_option_index]?.trim().toLowerCase();
      correctAnswer = TRUE_FALSE_OPTIONS.find((o) => o.toLowerCase() === chosen);
    } else {
      correctAnswer = options[item.correct_option_index];
    }
    if (!correctAnswer) continue;

    const label = item.topic.trim();
    const topic = spec.topics.length ? chosenTopic(label, spec.topics) : label;
    // Staff chose the topics; a question on anything else is not what they asked for.
    if (topic === undefined) continue;

    seen.add(fingerprint);
    usable.push({
      type,
      question,
      options,
      correctAnswer,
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
