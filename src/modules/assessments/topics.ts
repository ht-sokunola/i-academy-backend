import type { Topic } from './generator/question-generator';

/** A track's syllabus as the topics its questions can be on: titled items, each title once. */
export function syllabusTopics(syllabus: unknown): Topic[] {
  if (!Array.isArray(syllabus)) return [];
  const topics = new Map<string, Topic>();
  for (const item of syllabus as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const { title, description } = item as Record<string, unknown>;
    const name = typeof title === 'string' ? title.trim() : '';
    const key = name.toLowerCase();
    if (!name || topics.has(key)) continue;
    topics.set(key, {
      title: name,
      description: typeof description === 'string' ? description.trim() : '',
    });
  }
  return [...topics.values()];
}
