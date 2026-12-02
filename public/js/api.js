async function getJson(path) {
  const response = await fetch(path);
  const body = await response.json();
  if (!response.ok) throw new Error(body.message);
  return body;
}

export const fetchRepos = async () => (await getJson('/api/repos')).repos;
export const fetchMe = async () => (await getJson('/api/me')).login;

/** Reads the newline-delimited stream, reporting progress until the result arrives. */
export async function fetchRecap(path, params, { onProgress, signal }) {
  const response = await fetch(`${path}?${new URLSearchParams(params)}`, { signal });
  if (!response.ok) throw new Error((await response.json()).message);

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const event = JSON.parse(line);
      if (event.type === 'result') return event.recap;
      if (event.type === 'error') throw new Error(event.message);
      onProgress(event);
    }
  }
  throw new Error('The connection closed before the recap was ready. Try again.');
}
