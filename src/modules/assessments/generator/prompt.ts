import {
  DIFFICULTIES,
  GenerationError,
  type GenerationSpec,
  QUESTION_TYPES,
  type RawQuestion,
} from './question-generator';

/** The JSON every provider is asked to return. Plain JSON Schema, strict enough for all of them. */
export const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: QUESTION_TYPES },
          question: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
          correct_option_indexes: {
            type: 'array',
            items: { type: 'integer' },
            description:
              'Zero-based positions of the right options in `options`: several for multiple_selection, exactly one for multiple_choice and true_false, empty for short_answer.',
          },
          accepted_answers: {
            type: 'array',
            items: { type: 'string' },
            description: 'short_answer only: every form of the right answer. Empty otherwise.',
          },
          explanation: { type: 'string' },
          difficulty: { type: 'string', enum: DIFFICULTIES },
          topic: { type: 'string' },
        },
        required: [
          'type',
          'question',
          'options',
          'correct_option_indexes',
          'accepted_answers',
          'explanation',
          'difficulty',
          'topic',
        ],
        additionalProperties: false,
      },
    },
  },
  required: ['questions'],
  additionalProperties: false,
} as const;

export const SYSTEM = `You write assessment questions for Heirs Tech Academy, a technology training academy in Nigeria. Staff use your questions in timed, auto-marked tests, so every question has to be markable by comparing the answer given with a fixed right answer.

There are two kinds of test. An "application" test is an entry test for people applying to a training track. It has two sections, and you are asked for one section at a time:
- "track_knowledge": general knowledge of the track's field. What someone interested in the field would know before training: its basic ideas, common terms, everyday tools and what the work involves. Not mastery of material the track itself teaches.
- "aptitude": aptitude and logic only. Numerical, verbal, pattern and logical reasoning, with every fact needed given in the question. No technical content and nothing about the track's field.
A "track" test is for students already enrolled, and checks what the track has taught on the topics staff chose.

What makes a question usable here:
- It stands alone. The candidate sees one question at a time, with no shared passage, image or earlier question to refer to.
- A multiple_choice question has exactly four options, exactly one of them right, and three wrong options that someone with a partial understanding could plausibly pick. No "all of the above", "none of the above" or joke options. Spread the right answer across the four positions over the set.
- A multiple_selection question has five options, two or three of them right, and wrong options as plausible as those of a multiple_choice question. Its wording asks for more than one ("Which of these are...") without saying how many.
- A short_answer question has exactly one right answer that the candidate types: a number, a term, an acronym, a command or a name, of one to three words. It has no options. Ask only what every expert would answer the same way, and word it so no other answer could be defended; never ask for an explanation, a list, an opinion or an example. If a number needs a unit, name the unit in the question. Put the usual form of the answer first in accepted_answers, then every other form that is just as right, such as the full name of an acronym or a British and an American spelling. Capital letters and spacing are ignored, so do not list those.
- A true_false question is a single clear statement, with options exactly ["True", "False"]. Mix true and false statements across the set.
- The wording is plain British English, free of trick phrasing and double negatives, and fair to candidates for whom English is a second language.
- The explanation says in one or two sentences why the right answer is right. Staff read it when reviewing the test.
- The topic is a short label (two to four words) for the area the question covers. When the request lists topics to use, the topic is one of their names, copied exactly and without what it covers.
- Questions in a set do not repeat each other or test the same fact twice.

The course may be given as an identifier such as "comptia_a" or "network_engineer", or as a track name. "iq_test" means general reasoning: numerical, verbal and logical questions with no technical content.`;

export function userPrompt(spec: GenerationSpec): string {
  const lines = [
    `Write ${spec.numQuestions} questions for this test.`,
    '',
    `Kind of test: ${spec.variant === 'application' ? 'application (entry test for applicants)' : 'track (test for enrolled students)'}`,
  ];
  const aptitude = spec.section === 'aptitude';
  if (spec.section) lines.push(`Section: ${spec.section}`);
  // The track is left out of the aptitude section, so it cannot colour the questions.
  if (!aptitude) lines.push(`Course: ${spec.courseType}`);
  if (!aptitude && spec.trackName && spec.trackName !== spec.courseType)
    lines.push(`Track: ${spec.trackName}`);
  lines.push(`Difficulty: ${spec.difficulty}`);
  if (spec.candidateLevel) lines.push(`Candidate level: ${spec.candidateLevel}`);
  lines.push(
    spec.questionType === 'mixed'
      ? 'Question types: about half multiple_choice, and the rest shared between multiple_selection, true_false and short_answer.'
      : `Question type: ${spec.questionType} only.`,
  );
  if (aptitude) return lines.join('\n');
  if (spec.topics.length) {
    lines.push(
      '',
      'Every question must be on one of these topics. Spread them as evenly as the number of questions allows:',
      ...spec.topics.map(({ title, description }) =>
        // On its own line: beside the title, models copy it into the topic label too.
        description ? `- ${title}\n  What it covers: ${description.slice(0, 500)}` : `- ${title}`,
      ),
    );
    return lines.join('\n');
  }
  if (spec.focusAreas.length) {
    lines.push('', 'Spread the questions across these focus areas:');
    lines.push(...spec.focusAreas.map((area) => `- ${area}`));
  }
  if (spec.syllabusTitles.length) {
    lines.push('', "The track's syllabus, for context:");
    lines.push(...spec.syllabusTitles.map((title) => `- ${title}`));
  }
  return lines.join('\n');
}

/**
 * Reads a provider's JSON reply into raw questions. Providers that only promise "valid JSON"
 * can still return the wrong shape, so nothing is trusted until it has been looked at.
 */
export function readQuestions(text: string): RawQuestion[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new GenerationError('The generated questions could not be read.', true);
  }
  const list = (parsed as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(list)) {
    throw new GenerationError('The generated questions could not be read.', true);
  }
  const text_ = (value: unknown) => (typeof value === 'string' ? value : '');
  return list
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map((item) => ({
      type: text_(item.type),
      question: text_(item.question),
      options: Array.isArray(item.options) ? item.options.map(text_) : [],
      correct_option_indexes: Array.isArray(item.correct_option_indexes)
        ? item.correct_option_indexes.map((index) => (typeof index === 'number' ? index : -1))
        : [],
      accepted_answers: Array.isArray(item.accepted_answers)
        ? item.accepted_answers.map(text_)
        : [],
      explanation: text_(item.explanation),
      difficulty: text_(item.difficulty),
      topic: text_(item.topic),
    }));
}
