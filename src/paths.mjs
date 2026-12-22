// Where runtime data lives: NEWSDESK_DATA (the .deb sets ~/.local/share/newsdesk), else ./data.
import path from 'node:path';
export const DATA_DIR = process.env.NEWSDESK_DATA || path.resolve(new URL('..', import.meta.url).pathname, 'data');
export const dataPath = (...p) => path.join(DATA_DIR, ...p);
