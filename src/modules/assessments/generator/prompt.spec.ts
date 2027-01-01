import { userPrompt } from './prompt';
import { checkQuestions, type GenerationSpec } from './question-generator';

const spec: GenerationSpec = {
  courseType: 'Cybersecurity',
  difficulty: 'beginner',
  questionType: 'multiple_choice',
  numQuestions: 1,
  candidateLevel: null,
  focusAreas: ['Networks'],
  variant: 'application',
  trackName: 'Cybersecurity',
  syllabusTitles: ['Networks', 'Forensics'],
  section: null,
  topics: [],
  offset: 0,
};
const raw = (topic: string) => ({
  type: 'multiple_choice',
  question: `About ${topic}?`,
  options: ['a', 'b', 'c', 'd'],
  correct_option_indexes: [0],
  accepted_answers: [],
  explanation: 'x',
  difficulty: 'beginner',
  topic,
});

describe('question prompts', () => {
  it('asks for the track in its own section and keeps it out of the aptitude one', () => {
    expect(userPrompt({ ...spec, section: 'track_knowledge' })).toContain('Course: Cybersecurity');
    const aptitude = userPrompt({ ...spec, section: 'aptitude' });
    expect(aptitude).toContain('Section: aptitude');
    expect(aptitude).not.toMatch(/Cybersecurity|Networks|Forensics/);
  });

  it('names only the chosen topics, and drops a question on any other', () => {
    const chosen = {
      ...spec,
      variant: 'track',
      topics: [{ title: 'Networks', description: 'IP' }],
    };
    const prompt = userPrompt(chosen);
    expect(prompt).toContain('- Networks\n  What it covers: IP');
    expect(prompt).not.toContain('Forensics');
    const kept = checkQuestions([raw('Forensics'), raw('networks')], chosen);
    expect(kept.map((q) => q.topic)).toEqual(['Networks']);
  });

  it('accepts a label that goes on to describe its topic, but not one that only starts alike', () => {
    const topics = ['APIs', 'APIs: testing'].map((title) => ({ title, description: '' }));
    const labels = ['APIs: HTTP and REST', 'apis: testing', 'APIs in Java', 'Other'];
    const kept = checkQuestions(labels.map(raw), { ...spec, topics, numQuestions: 2 });
    expect(kept.map((q) => q.topic)).toEqual(['APIs', 'APIs: testing']);
  });
});
