import {
  checkQuestions,
  type GenerationSpec,
  type RawQuestion,
} from './generator/question-generator';
import { integrityScore, mark, normaliseAnswer, resolveAnswer, seededShuffle } from './scoring';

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

describe('marking several options', () => {
  const several = {
    key: 'q1',
    type: 'multiple_selection',
    options: ['TCP', 'HTTP', 'UDP', 'FTP'],
    correctAnswer: 'TCP; UDP',
    correctAnswers: ['TCP', 'UDP'],
  };
  const right = (answer: string | string[]) => mark([several], { q1: answer }, 50).results.q1;

  it('needs every right option and no wrong one, in any order', () => {
    expect(right(['udp', 'TCP'])).toEqual({ answer: ['TCP', 'UDP'], is_correct: true });
    expect(right(['TCP', 'TCP', 'UDP']).is_correct).toBe(true);
    expect(right(['TCP']).is_correct).toBe(false);
    expect(right('TCP').is_correct).toBe(false);
    expect(right(several.options).is_correct).toBe(false);
    expect(right([])).toEqual({ answer: null, is_correct: false });
    expect(right(['SCTP'])).toEqual({ answer: null, is_correct: false });
  });
});

describe('marking a typed answer', () => {
  const short = (...accepted: string[]) => ({
    key: 'q1',
    type: 'short_answer',
    options: [],
    correctAnswer: accepted[0],
    correctAnswers: accepted,
  });
  const right = (question: ReturnType<typeof short>, answer: string) =>
    mark([question], { q1: answer }, 50).results.q1.is_correct;

  it('ignores how an answer is written, not what it says', () => {
    const dns = short('DNS', 'Domain Name System');
    for (const answer of ['dns', ' DNS. ', '"DNS"', 'domain  name system']) {
      expect(right(dns, answer)).toBe(true);
    }
    for (const answer of ['', ' ', 'DNS server', 'DHCP', 'D'])
      expect(right(dns, answer)).toBe(false);
  });

  it('reads a number however it is written', () => {
    for (const answer of ['1024', '1,024', '1024.0'])
      expect(right(short('1024'), answer)).toBe(true);
    for (const answer of ['1025', '10,24', '1024 MB'])
      expect(right(short('1024'), answer)).toBe(false);
    // A leading zero matters in a code or a binary number.
    expect(right(short('0101'), '101')).toBe(false);
    expect(normaliseAnswer('192.168.1.1')).toBe('192.168.1.1');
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
    correct_option_indexes: [1],
    accepted_answers: [],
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
          correct_option_indexes: [0],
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
      raw({ question: 'Out of range?', correct_option_indexes: [7] }),
      raw({ question: 'Three options?', options: ['A', 'B', 'C'] }),
      raw({ question: 'Repeated option?', options: ['A', 'a', 'B', 'C'] }),
    ];
    expect(() => checkQuestions(bad, spec)).toThrow('Only 1 of 2');
    expect(checkQuestions(bad, { ...spec, numQuestions: 1 })).toHaveLength(1);
  });

  it('keeps a multiple selection with two or more right options and at least one wrong', () => {
    const select = (indexes: number[], question: string) =>
      raw({ type: 'multiple_selection', question, correct_option_indexes: indexes });
    const kept = checkQuestions(
      [
        select([2, 0], 'Two?'),
        select([1], 'One?'),
        select([0, 1, 2, 3], 'All?'),
        select([0, 9], 'Out?'),
      ],
      { ...spec, numQuestions: 1 },
    );
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ correctAnswer: 'TCP; ICMP', correctAnswers: ['TCP', 'ICMP'] });
  });

  it('keeps a short answer that is short, with each accepted form once', () => {
    const short = (accepted_answers: string[], question: string) =>
      raw({
        type: 'short_answer',
        question,
        options: [],
        correct_option_indexes: [],
        accepted_answers,
      });
    const kept = checkQuestions(
      [
        short(['DNS', 'Domain Name System', 'dns'], 'Which service?'),
        short([], 'No answer?'),
        short(['x'.repeat(61)], 'An essay?'),
      ],
      { ...spec, numQuestions: 1 },
    );
    expect(kept).toHaveLength(1);
    expect(kept[0].options).toEqual([]);
    expect(kept[0].correctAnswers).toEqual(['DNS', 'Domain Name System']);
  });

  it('keeps only the type that was asked for', () => {
    expect(() =>
      checkQuestions([raw()], { ...spec, questionType: 'true_false', numQuestions: 1 }),
    ).toThrow('Only 0 of 1');
  });
});
