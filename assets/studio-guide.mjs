export const challenges = [
  ['Answer a question with several parts', ['S07']],
  ['Connect facts across documents', ['S08']],
  ['Explore what is in a collection', ['S09']],
  ['Find a value buried in a PDF', ['S10']],
  ['Find something from a picture', ['S11']],
  ['Put the most relevant result first', ['S04']],
  ['Apply business rules', ['S05', 'S06']],
  ['Search basics: exact words and everyday language', ['S01', 'S02', 'S03']],
];

export const featureGuide = {
  S01: ['Looks for words and known synonyms, not just an exact phrase.', 'Names, model numbers, or slightly different wording.', 'Look for the requested item, not just a result that shares the same identifier.', 'Matching useful terms can recover results the exact phrase misses.'],
  S02: ['Looks for similar meaning even when few words match.', 'People describe what they need instead of naming a product or term.', 'Look for results that describe the intended use.', 'Meaning can recover differently worded results; exact identifiers can still favor keywords.'],
  S03: ['Combines exact-word and meaning-based matches into one ranking.', 'A question mixes an exact term or limit with an everyday description.', 'Check whether added results fit the intent and respect any shared filters.', 'The two searches can recover different relevant results without relaxing shared requirements.'],
  S04: ['Reorders candidate passages by how well their text answers the question.', 'Useful evidence can be buried below weaker matches.', 'Compare the ranks of the same evidence on both sides.', 'Reranking can bring useful evidence into view without indexing new documents.'],
  S05: ['Narrows results to eligible items and groups them by useful attributes.', 'Only certain locations, prices, products, or document categories qualify.', 'Check which constraints apply and whether the returned items meet them.', 'Eligibility and relevant categories matter more than a high-ranked but unusable match.'],
  S06: ['Promotes results with properties that matter for the task.', 'The latest, closest, in-stock, or otherwise preferred match should come first.', 'Check which eligible items move up and which tradeoffs remain.', 'A preference changes the order; it does not exclude every lower-priority result.'],
  S07: ['Can break a question into searches for different pieces of evidence.', 'One search might find a similar case but miss the policy that decides it.', 'Look for the source that answers each part and check how early it appears.', 'The follow-up searches can surface relevant evidence a single search misses or buries.'],
  S08: ['Follows explicit relationships across records and cites the returned paths.', 'You need to know how a case, product, lot, policy, or other records connect.', 'Read the cited path first. Check which entity connects the facts; use the graph to trace it.', 'A connection returned with sources is easier to verify than separate passages that mention its pieces.'],
  S09: ['Spreads results across themes or reports the themes and their share of the collection.', 'You need a collection overview, not ten variations of the same passage.', 'Compare theme coverage, or read the share of indexed passages for each theme.', 'A broader set of themes can fill gaps; a theme share is not a count of questions or incidents.'],
  S10: ['Keeps table rows, headings, and values together in a PDF.', 'A value depends on picking the right row and column.', 'Check the number against the cited row, not just nearby words.', 'Preserved layout makes it easier to tell which value belongs to which item.'],
  S11: ['Uses visual similarity instead of relying on product text alone.', 'You have a picture or can describe a look, but do not know the product name.', 'Check visible or recorded attributes of the top matches. Similarity does not guarantee identity.', 'Image similarity can find matches that product names and descriptions do not mention.'],
};

export const story = [
  { id: 'S07', query: "My drill's power brick croaked seven weeks in. Do I get my money back?",
    label: 'Find the policy', focus: 'A battery stopped charging after seven weeks. What does the return policy let the customer do?' },
  { id: 'S08', query: 'Which drill, battery pack, cell and production lots are exposed to the supplier cell incident, and which current recall guidance applies to those lots?',
    label: 'Trace the recall', focus: 'If it is the DCD796, check the battery lot before giving recall advice.' },
  { id: 'S10', query: 'What is the maximum concrete drilling diameter of model DCD796?',
    label: 'Verify the specification', focus: 'If the customer also asks what the drill can handle, check the DCD796 manual instead of guessing from a similar model.' },
];

export function evidenceVerdict(reviewed, parts) {
  const summary = side => {
    const ranks = [...reviewed[side].keys()].sort((a, b) => a - b).map(index => index + 1);
    const covered = new Set([...reviewed[side].values()].map(item => item.part).filter(Boolean));
    return { ranks, covered: covered.size };
  };
  const before = summary('baseline'), after = summary('enhanced');
  const keyOf = ({ id, spans }) => JSON.stringify([id, [...spans].sort()]);
  const prior = new Map([...reviewed.baseline].map(([index, item]) => [keyOf(item), index + 1]));
  const changes = [...reviewed.enhanced].flatMap(([index, item]) => {
    const rank = prior.get(keyOf(item));
    return rank && rank !== index + 1 ? [{ title: item.title, before: rank, after: index + 1 }] : [];
  }).sort((a, b) => Math.abs(b.before - b.after) - Math.abs(a.before - a.after));
  let takeaway;
  if (parts && before.covered !== after.covered) takeaway = after.covered > before.covered
    ? 'AFTER surfaces more of the reviewed evidence.' : 'BEFORE surfaces more of the reviewed evidence.';
  else if (!before.ranks.length && !after.ranks.length) takeaway = 'No ranked snippet matches were marked for this example.';
  else if (!before.ranks.length || !after.ranks.length) takeaway = `${after.ranks.length ? 'AFTER' : 'BEFORE'} is the only arm with marked snippet evidence in these results.`;
  else if (before.ranks[0] !== after.ranks[0]) takeaway = `${after.ranks[0] < before.ranks[0] ? 'AFTER' : 'BEFORE'} puts the first marked evidence higher, so it takes less reading to find.`;
  else takeaway = 'Both arms put their first marked evidence at the same rank.';
  return { before, after, takeaway, changes };
}
