import Anthropic from '@anthropic-ai/sdk';
import { betaJSONSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/beta/json-schema';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AssessmentConfig } from '../../../config';
import {
  checkQuestions,
  DIFFICULTIES,
  type GeneratedQuestion,
  GenerationError,
  type GenerationSpec,
  QUESTION_TYPES,
  QuestionGenerator,
} from './question-generator';

const OUTPUT_SCHEMA = {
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
          correct_option_index: {
            type: 'integer',
            description: 'Zero-based position of the right answer in `options`.',
          },
          explanation: { type: 'string' },
          difficulty: { type: 'string', enum: DIFFICULTIES },
          topic: { type: 'string' },
        },
        required: [
          'type',
          'question',
          'options',
          'correct_option_index',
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

const SYSTEM = `You write assessment questions for Heirs Tech Academy, a technology training academy in Nigeria. Staff use your questions in timed, auto-marked tests, so every question has to be markable by comparing the chosen option with one right answer.

There are two kinds of test. An "application" test is an entry test for people applying to a training track: it measures aptitude and readiness for the track (reasoning, basic digital literacy, the fundamentals the track builds on), not mastery of material the track itself teaches. A "track" test is for students already enrolled, and checks what the track has taught.

What makes a question usable here:
- It stands alone. The candidate sees one question at a time, with no shared passage, image or earlier question to refer to.
- A multiple_choice question has exactly four options, exactly one of them right, and three wrong options that someone with a partial understanding could plausibly pick. No "all of the above", "none of the above" or joke options. Spread the right answer across the four positions over the set.
- A true_false question is a single clear statement, with options exactly ["True", "False"]. Mix true and false statements across the set.
- The wording is plain British English, free of trick phrasing and double negatives, and fair to candidates for whom English is a second language.
- The explanation says in one or two sentences why the right answer is right. Staff read it when reviewing the test.
- The topic is a short label (two to four words) for the area the question covers.
- Questions in a set do not repeat each other or test the same fact twice.

The course may be given as an identifier such as "comptia_a" or "network_engineer", or as a track name. "iq_test" means general reasoning: numerical, verbal and logical questions with no technical content.`;

function userPrompt(spec: GenerationSpec): string {
  const lines = [
    `Write ${spec.numQuestions} questions for this test.`,
    '',
    `Kind of test: ${spec.variant === 'application' ? 'application (entry test for applicants)' : 'track (test for enrolled students)'}`,
    `Course: ${spec.courseType}`,
  ];
  if (spec.trackName && spec.trackName !== spec.courseType) lines.push(`Track: ${spec.trackName}`);
  lines.push(`Difficulty: ${spec.difficulty}`);
  if (spec.candidateLevel) lines.push(`Candidate level: ${spec.candidateLevel}`);
  lines.push(
    spec.questionType === 'mixed'
      ? 'Question types: mostly multiple_choice, with roughly a quarter true_false.'
      : `Question type: ${spec.questionType} only.`,
  );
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

/** Ten minutes: long sets with thinking can take several. The SDK retries twice on its own. */
const REQUEST_TIMEOUT_MS = 10 * 60_000;

@Injectable()
export class ClaudeQuestionGenerator extends QuestionGenerator {
  private readonly logger = new Logger(ClaudeQuestionGenerator.name);
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(config: ConfigService) {
    super();
    const { anthropicApiKey, model } = config.getOrThrow<AssessmentConfig>('assessment');
    this.client = new Anthropic({ apiKey: anthropicApiKey });
    this.model = model;
  }

  async generate(spec: GenerationSpec): Promise<GeneratedQuestion[]> {
    let response;
    try {
      response = await this.client.beta.messages.parse(
        {
          model: this.model,
          // About twice the largest expected set, so the schema-constrained output is never cut.
          max_tokens: 32_000,
          // If the model declines for policy reasons the API retries on its default fallback.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          thinking: { type: 'adaptive' },
          output_config: { effort: 'medium', format: betaJSONSchemaOutputFormat(OUTPUT_SCHEMA) },
          system: SYSTEM,
          messages: [{ role: 'user', content: userPrompt(spec) }],
        },
        { timeout: REQUEST_TIMEOUT_MS },
      );
    } catch (err) {
      throw toGenerationError(err);
    }

    this.logger.log(
      {
        model: response.model,
        stopReason: response.stop_reason,
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      },
      'Question generation finished',
    );

    if (response.stop_reason === 'refusal') {
      throw new GenerationError('The model declined to write these questions.', false);
    }
    if (response.stop_reason === 'max_tokens') {
      throw new GenerationError('The questions did not fit in one response.', false);
    }
    if (response.stop_reason !== 'end_turn' || !response.parsed_output) {
      // Includes `schema_enforcement_failed`: the output is unusable, but a resend can succeed.
      throw new GenerationError(`No usable output (${String(response.stop_reason)}).`, true);
    }
    return checkQuestions(response.parsed_output.questions, spec);
  }
}

function toGenerationError(err: unknown): GenerationError {
  if (err instanceof GenerationError) return err;
  if (
    err instanceof Anthropic.AuthenticationError ||
    err instanceof Anthropic.PermissionDeniedError ||
    err instanceof Anthropic.BadRequestError ||
    err instanceof Anthropic.NotFoundError
  ) {
    return new GenerationError(`The question service rejected the request (${err.status}).`, false);
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new GenerationError('The question service is rate limited.', true);
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new GenerationError('The question service could not be reached.', true);
  }
  if (err instanceof Anthropic.APIError) {
    return new GenerationError(`The question service failed (${String(err.status)}).`, true);
  }
  // `parse()` throws a plain error when the JSON was cut short.
  return new GenerationError('The generated questions could not be read.', true);
}
