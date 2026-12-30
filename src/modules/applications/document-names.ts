const slug = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

/** The extension of a file name, with its dot, or nothing when it has none worth keeping. */
function extensionOf(fileName: string): string {
  const match = /\.([A-Za-z0-9]{1,8})$/.exec(fileName);
  return match ? `.${match[1].toLowerCase()}` : '';
}

/**
 * The name a stored document is given: whose it is, what it is and when it arrived, for example
 * `ada-obi_passport_2027-01-20T11-00-00.000Z.pdf`. The kind falls back to the uploaded file's
 * own name.
 */
export function documentFileName(
  person: { firstName: string; lastName: string },
  kind: string | undefined,
  originalFileName: string,
  now: Date,
): string {
  const owner = slug(`${person.firstName}-${person.lastName}`) || 'unknown';
  const what = slug(kind || originalFileName.replace(/\.[^.]*$/, '')) || 'document';
  const when = now.toISOString().replace(/:/g, '-');
  return `${owner}_${what}_${when}${extensionOf(originalFileName)}`;
}
