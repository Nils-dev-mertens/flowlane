export function buildPRDescription(
  id: string,
  title: string,
  url: string | undefined,
  vcsProvider: string,
): string {
  // GitHub only links/auto-closes an issue when a closing keyword is directly
  // followed by the `#id` (e.g. `Closes #28`); extra words in between break the
  // parser. Azure DevOps links via the PR's workItemRefs, so its body text is
  // only descriptive.
  const closesLine = vcsProvider === 'github'
    ? `Closes #${id}`
    : `Closes work item #${id}`;
  return [
    '## Summary',
    '',
    `${closesLine}: ${title}`,
    url ? `Work item: ${url}` : '',
    '',
    '## Changes',
    '',
    '<!-- Describe your changes here -->',
    '',
    '## Test Plan',
    '',
    '<!-- How was this tested? -->',
  ]
    .filter((l) => l !== undefined)
    .join('\n');
}
