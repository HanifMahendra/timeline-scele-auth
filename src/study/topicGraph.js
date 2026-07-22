export function validateTopicGraph(topics, subjectId) {
  const topicById = new Map(topics.map((topic) => [topic.id, topic]));
  const issues = [];
  for (const topic of topics) {
    for (const prerequisiteId of topic.prerequisiteTopicIds ?? []) {
      if (prerequisiteId === topic.id) issues.push({ code: 'SELF_PREREQUISITE', topicId: topic.id, prerequisiteId });
      const prerequisite = topicById.get(prerequisiteId);
      if (!prerequisite) issues.push({ code: 'PREREQUISITE_NOT_FOUND', topicId: topic.id, prerequisiteId });
      else if (prerequisite.subjectId !== subjectId || topic.subjectId !== subjectId) issues.push({ code: 'CROSS_SUBJECT_PREREQUISITE', topicId: topic.id, prerequisiteId });
    }
  }
  if (issues.length) return { valid: false, issues, order: [] };

  const visiting = new Set();
  const visited = new Set();
  const order = [];
  function visit(id, path) {
    if (visiting.has(id)) {
      issues.push({ code: 'PREREQUISITE_CYCLE', topicId: id, path: [...path, id] });
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    const entry = topicById.get(id);
    for (const prerequisiteId of entry?.prerequisiteTopicIds ?? []) visit(prerequisiteId, [...path, id]);
    visiting.delete(id);
    visited.add(id);
    if (entry) order.push(id);
  }
  for (const topic of [...topics].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) visit(topic.id, []);
  return { valid: issues.length === 0, issues, order };
}
