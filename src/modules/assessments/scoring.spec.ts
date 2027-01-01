import {
  checkQuestions,
  type GenerationSpec,
  type RawQuestion,
} from './generator/question-generator';
import { integrityScore, mark, resolveAnswer, seededShuffle } from './scoring';

const choice = {
  key: 'q1',
  type: 'multiple_choice',
  options: ['TCP', 'UDP', 'ICMP', 'ARP'],
  correctAnswer: 'UDP',
};
const statement = {
  key: 'q2',
  type: 'true_false',
  options: ['True', 'False'],
  correctAnswer: 'False',
};

describe('marking', () => {
  it('reads an answer given as text, a letter or a boolean', () => {
    expect(resolveAnswer(choice, ' udp ')).toBe('UDP');
    expect(resolveAnswer(choice, 'b')).toBe('UDP');
    expect(resolveAnswer(choice, 'E')).toBeNull();
    expect(resolveAnswer(choice, 'SCTP')).toBeNull();
    expect(resolveAnswer(choice, '')).toBeNull();
    expect(resolveAnswer(choice, undefined)).toBeNull();
    expect(resolveAnswer(statement, false)).toBe('False');
    expect(resolveAnswer(statement, 'true')).toBe('True');
  });

  it('prefers an option that is itself a single letter over the letter shorthand', () => {
    const letters = {
      key: 'q3',
      type: 'multiple_choice',
      options: ['D', 'C', 'B', 'A'],
      correctAnswer: 'A',
    };
    expect(resolveAnswer(letters, 'A')).toBe('A');
  });

  it('counts unanswered questions as wrong and applies the pass mark inclusively', () => {
    const result = mark([choice, statement], { q1: 'UDP' }, 50);
    expect(result).toMatchObject({
      totalQuestions: 2,
      correctAnswers: 1,
      incorrectAnswers: 1,
      scorePercentage: 50,
      passed: true,
    });
    expect(result.results).toEqual({
      q1: { answer: 'UDP', is_correct: true },
      q2: { answer: null, is_correct: false },
    });
    expect(mark([choice, statement], { q1: 'UDP' }, 51).passed).toBe(false);
    expect(mark([], {}, 0).scorePercentage).toBe(0);
  });

  it('rounds the percentage to two places', () => {
    const three = [choice, { ...choice, key: 'q2' }, { ...choice, key: 'q3' }];
    expect(mark(three, { q1: 'UDP' }, 70).scorePercentage).toBe(33.33);
  });
});

describe('proctoring', () => {
  it('takes ten points per violation and stops at zero', () => {
    expect(integrityScore(0)).toBe(100);
    expect(integrityScore(3)).toBe(70);
    expect(integrityScore(25)).toBe(0);
  });
});

describe('shuffling', () => {
  it('gives the same order for the same seed and keeps every item', () => {
    const items = ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8'];
    const once = seededShuffle(items, 'session-a');
    expect(seededShuffle(items, 'session-a')).toEqual(once);
    expect([...once].sort()).toEqual(items);
    expect(seededShuffle(items, 'session-b')).not.toEqual(once);
  });
});

describe('checking generated questions', () => {
  const spec: GenerationSpec = {
    courseType: 'cybersecurity',
    difficulty: 'beginner',
    questionType: 'mixed',
    numQuestions: 2,
    candidateLevel: null,
    focusAreas: [],
    variant: 'application',
    trackName: null,
    syllabusTitles: [],
    section: null,
    topics: [],
    offset: 0,
  };
  const raw = (overrides: Partial<RawQuestion> = {}): RawQuestion => ({
    type: 'multiple_choice',
    question: 'Which protocol is connectionless?',
    options: ['TCP', 'UDP', 'ICMP', 'ARP'],
    correct_option_index: 1,
    explanation: 'UDP sends datagrams without a handshake.',
    difficulty: 'beginner',
    topic: 'Networking',
    ...overrides,
  });

  it('keeps markable questions and maps a true/false answer by meaning', () => {
    const questions = checkQuestions(
      [
        raw(),
        raw({
          type: 'true_false',
          question: 'A firewall encrypts traffic.',
          options: ['False', 'True'],
          correct_option_index: 0,
        }),
      ],
      spec,
    );
    expect(questions[0]).toMatchObject({
      correctAnswer: 'UDP',
      options: ['TCP', 'UDP', 'ICMP', 'ARP'],
    });
    expect(questions[1]).toMatchObject({ correctAnswer: 'False', options: ['True', 'False'] });
  });

  it('drops repeats and unmarkable questions, and fails when too few are left', () => {
    const bad = [
      raw(),
      raw({ question: 'which protocol is connectionless?' }),
      raw({ question: 'Out of range?', correct_option_index: 7 }),
      raw({ question: 'Three options?', options: ['A', 'B', 'C'] }),
      raw({ question: 'Repeated option?', options: ['A', 'a', 'B', 'C'] }),
    ];
    expect(() => checkQuestions(bad, spec)).toThrow('Only 1 of 2');
    expect(checkQuestions(bad, { ...spec, numQuestions: 1 })).toHaveLength(1);
  });

  it('keeps only the type that was asked for', () => {
    expect(() =>
      checkQuestions([raw()], { ...spec, questionType: 'true_false', numQuestions: 1 }),
    ).toThrow('Only 0 of 1');
  });
});
